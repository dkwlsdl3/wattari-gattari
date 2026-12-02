import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeContext, handoffText } from "./work-context.mjs";
import { APP_ID } from "./product.mjs";
import { validateWorkPlan } from './work-plan.mjs';
import { withFileLock } from './file-lock.mjs';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail = (status, message) => Object.assign(new Error(message), { status });
const digest = value => crypto.createHash("sha256")
  .update(value.replaceAll("\r\n", "\n").replaceAll("\r", "\n")).digest("hex");

// Instructions are work metadata. Native transcripts and run evidence keep their owners.
export class WorkStore {
  constructor(directory = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), APP_ID, "works"), {
    attachmentsOnly = false, maxPerSession = attachmentsOnly ? Infinity : 500,
  } = {}) {
    this.directory = directory;
    this.attachmentsOnly = attachmentsOnly;
    this.maxPerSession = maxPerSession;
  }
  #file(id) {
    if (!UUID.test(id ?? "")) throw fail(400, "잘못된 작업 ID입니다.");
    return path.join(this.directory, `${id}.json`);
  }
  read(id) {
    let fd;
    try { fd = fs.openSync(this.#file(id), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
    catch (error) { if (error.code === "ENOENT") throw fail(404, "작업 기록이 없습니다."); throw error; }
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > 256 * 1024) throw fail(500, "작업 기록을 읽을 수 없습니다.");
      const row = JSON.parse(fs.readFileSync(fd, "utf8"));
      if (row?.version !== 1 || row.id !== id || typeof row.session?.id !== "string"
        || (row.submitAttemptedAt && !Array.isArray(row.baseline))
        || (row.attachments !== undefined && !Array.isArray(row.attachments))) throw fail(500, "작업 기록 형식이 잘못됐습니다.");
      return row;
    } finally { fs.closeSync(fd); }
  }
  #transaction(action) {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(this.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw fail(500, "작업 경로는 본인 소유 비공개 디렉터리여야 합니다.");
    try { return withFileLock(path.join(this.directory, ".records"), action); }
    catch (error) {
      if (error.code === "FILE_LOCK_BUSY") throw fail(409, "다른 요청이 작업을 저장 중입니다. 다시 확인해 주세요.");
      throw error;
    }
  }
  #write(row) {
    const data = JSON.stringify(row);
    if (Buffer.byteLength(data) > 256 * 1024) throw fail(413, "작업 기록 용량 한도입니다.");
    const file = this.#file(row.id), temporary = `${file}.${crypto.randomUUID()}.tmp`;
    try { fs.writeFileSync(temporary, data, { flag: "wx", mode: 0o600 }); fs.renameSync(temporary, file); }
    finally { fs.rmSync(temporary, { force: true }); }
    return row;
  }
  #update(id, mutate) {
    this.#file(id);
    return this.#transaction(() => {
      const row = this.read(id);
      return mutate(row) === false ? row : this.#write(row);
    });
  }
  list(sessionId) {
    let files;
    try { files = fs.readdirSync(this.directory, { withFileTypes: true }); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
    return files.filter(file => file.isFile() && file.name.endsWith(".json") && UUID.test(file.name.slice(0, -5)))
      .flatMap(file => {
        try {
          const row = this.read(file.name.slice(0, -5));
          return row.session.id === sessionId ? [row] : [];
        } catch { return []; } // An unreadable record must not hide other sessions' records.
      }).sort((a, b) => a.createdAt - b.createdAt);
  }
  create(input, session, baseline = []) {
    this.#file(input.id);
    return this.#transaction(() => this.#create(input, session, baseline));
  }
  #create({ id, instruction, parentId, contextFrom, attachments = [] }, session, baseline = [], provenance = {}) {
    if (typeof instruction !== "string" || !instruction.trim() || instruction.length > 16000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(instruction)) throw fail(400, "지시는 제어문자 없이 1~16,000자로 입력해 주세요.");
    const instructionHash = this.attachmentsOnly ? digest(instruction) : undefined;
    try {
      const previous = this.read(id);
      if (previous.session.id !== session.id || (instructionHash ? previous.instructionHash !== instructionHash : previous.instruction !== instruction) || previous.parentId !== parentId
        || previous.contextFrom !== contextFrom || JSON.stringify(previous.attachments ?? []) !== JSON.stringify(attachments)) throw fail(409, "이미 다른 지시에 사용한 작업 ID입니다.");
      return previous;
    } catch (error) { if (error.status !== 404) throw error; }
    if (Number.isFinite(this.maxPerSession) && this.list(session.id).length >= this.maxPerSession) throw fail(409, "세션별 작업 기록 한도입니다.");
    const parent = parentId ? this.read(parentId) : null;
    if (parent && parent.session.id !== session.id) throw fail(409, "같은 세션의 작업에만 변경 지시를 연결할 수 있습니다.");
    const inherited = contextFrom ? this.read(contextFrom) : parent;
    return this.#write({ ...(inherited?.context ? { deliveryText: `${instruction}\n\n[Waga 선택한 인계 자료 — 원래 지시와 구분]\n${handoffText(inherited)}` } : {}), ...(contextFrom ? { contextFrom } : {}), ...(inherited?.context ? { context: structuredClone(inherited.context), contextSource: { workId: inherited.id, revision: inherited.context.revision, capturedAt: Date.now() } } : {}), version: 1, id, rootId: parent?.rootId ?? parent?.id ?? id, ...(instructionHash ? { instructionHash } : { instruction }), ...(parentId ? { parentId } : {}), session: { id: session.id, provider: session.provider, name: session.name, cwd: session.cwd, workspace: path.resolve(session.projectCwd || session.cwd) },
      createdAt: Date.now(), delivery: "unconfirmed", references: [], ...(attachments.length ? { attachments } : {}),
      baseline: baseline.filter(row => row.role === "user").map(row => row.id).slice(-500), ...provenance });
  }
  submitted(id, sessionId) {
    return this.#update(id, row => {
      if (row.session.id !== sessionId) throw fail(409, "지시 대상 세션이 다릅니다.");
      // Persist before Enter: an interrupted acknowledgement must never trigger automatic resend.
      if (row.submitAttemptedAt) throw fail(409, "이미 전송을 시도한 지시입니다. 원래 세션에서 전달 여부를 확인해 주세요.");
      row.submitAttemptedAt = Date.now();
    });
  }
  delivered(id) { return this.#update(id, row => { row.delivery = "submitted"; }); }
  observe(message, session) {
    if (!message.id || message.role !== 'user') throw fail(400, '원문 지시를 찾을 수 없습니다.');
    return this.#transaction(() => {
      const previous = this.list(session.id).find(row => row.messageId === message.id);
      if (previous) return previous;
      return this.#create({ id: crypto.randomUUID(), instruction: message.text }, session, [], {
        origin: 'native', messageId: message.id, delivery: 'observed',
      });
    });
  }
  analysis(id, value) { return this.#update(id, row => { row.analysis = value; }); }
  plan(id, input, previousRun) {
    return this.#transaction(() => this.#plan(id, input, previousRun));
  }
  #plan(id, input, previousRun) {
    const row = this.read(id), value = validateWorkPlan(input);
    if (row.plan && (!input.replanFrom || input.replanFrom === row.plan.replanFrom) && JSON.stringify(value) === JSON.stringify({ title: row.plan.title, skill: row.plan.skill, nodes: row.plan.nodes, ...(row.plan.execution ? { execution: row.plan.execution } : {}) })) return row;
    const launched = row.plan && row.launches?.filter(launch => launch.planRevision === row.plan.revision);
    if (input.replanFrom && (!launched?.some(launch => launch.runId === input.replanFrom) || previousRun?.id !== input.replanFrom || previousRun?.workId !== id || !['needs-replan','stopped','interrupted'].includes(previousRun.state))) throw fail(409, '종료된 실패 실행을 확인한 뒤 같은 작업을 재계획해 주세요.');
    if (launched?.length && !input.replanFrom) throw fail(409, '실행으로 넘긴 계획은 실행 기록으로 관리합니다. 실패 후 변경은 replanFrom으로 해당 실행을 지정해 주세요.');
    if (input.revision !== (row.plan?.revision ?? 0)) throw fail(409, '계획이 변경됐습니다. 현재 revision을 읽은 뒤 갱신해 주세요.');
    row.plan = { ...value, ...(input.replanFrom ? { replanFrom: input.replanFrom } : {}), revision: input.revision + 1, updatedAt: Date.now(), basis: 'agent-declared' };
    return this.#write(row);
  }
  progress(id, value) {
    return this.#update(id, row => {
      if (row.progress?.state === 'continued' && value.state !== 'continued') return false;
      row.progress = value;
      delete row.trackingError;
    });
  }
  trackingError(id, value) { return this.#update(id, row => { row.trackingError = value; }); }
  generatedContext(id, input, analysisId) {
    return this.#update(id, row => {
      // A manually corrected context is never overwritten by background interpretation.
      if (row.context && row.context.origin !== 'llm') return false;
      row.context = { ...normalizeContext(input, row.context), origin: 'llm', analysisId };
    });
  }
  launched(id, launchId, runId, analysisId, planRevision) {
    this.#file(launchId);
    const row = this.#update(id, row => {
      row.launches ??= [];
      if (row.launches.some(item => item.id === launchId)) return false;
      if (row.launches.length >= 30) throw fail(409, '작업별 실행 한도입니다.');
      row.launches.push({ id: launchId, runId, ...(analysisId ? { analysisId } : {}), ...(planRevision ? { planRevision } : {}), state: "prepared", at: Date.now() });
    });
    return row.launches.find(item => item.id === launchId);
  }
  launchState(id, launchId, state, reason) {
    return this.#update(id, row => {
      const entry = row.launches?.find(item => item.id === launchId);
      if (!entry) throw fail(404, '실행 요청이 없습니다.');
      entry.state = state;
      if (reason) entry.reason = String(reason).slice(0, 2000);
    });
  }
  context(id, input) { return this.#update(id, row => { row.context = normalizeContext(input, row.context); }); }
  references(id, values) {
    if (!Array.isArray(values) || values.length > 30 || values.some(value => typeof value !== "string" || !value.trim() || value.length > 2000)) throw fail(400, "참고 자료는 2,000자 이하 출처를 최대 30개 연결할 수 있습니다.");
    return this.#update(id, row => { row.references = values.map(source => ({ source, addedAt: Date.now(), origin: "user" })); });
  }
  reconcile(sessionId, messages) {
    const rows = this.list(sessionId);
    const users = messages.filter(message => message.role === "user" && message.id && typeof message.text === "string")
      .map(message => this.attachmentsOnly ? { ...message, instructionHash: digest(message.text) } : message);
    const matches = row => !row.messageId && row.submitAttemptedAt
      ? users.filter(message => !row.baseline.includes(message.id) && (row.instructionHash
        ? message.instructionHash === row.instructionHash : message.text === (row.deliveryText ?? row.instruction))) : [];
    if (!rows.some(row => matches(row).length === 1)) return rows;
    return this.#transaction(() => {
      const current = this.list(sessionId), claimed = new Set(current.map(row => row.messageId).filter(Boolean));
      return current.map(row => {
        const candidates = matches(row);
        // Content matching is a navigation aid, never a claimed native transport acknowledgement.
        if (candidates.length !== 1 || claimed.has(candidates[0].id)) return row;
        claimed.add(candidates[0].id);
        row.messageId = candidates[0].id;
        row.messageRelation = "content-match";
        return this.#write(row);
      });
    });
  }
}

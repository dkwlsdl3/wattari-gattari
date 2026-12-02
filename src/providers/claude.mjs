import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { buildPeerEnvelope } from "../bridge/envelope.mjs";
import { readBeforeDeadline } from "../bridge/deadline.mjs";
import { readClaudeUsage } from "../claude-usage.mjs";
import { ClaudeTitleSync } from "../claude-title-sync.mjs";
import { WAGA_SESSION_INSTRUCTIONS } from "../managed-session-instructions.mjs";
import { defaultClaudeAliasPath, SessionAliasCatalog } from "../session-alias-catalog.mjs";
import { ClaudePeerEndpoint } from "./claude-peer.mjs";
import { resolveClaudeConfigDirectory } from "./claude-paths.mjs";
import { claudeReplyOffset, readClaudeContinuation, readClaudeReply, readClaudeReceipt, waitForClaudeReply } from "./claude-reply.mjs";
import { ClaudePreviewReader, readClaudeHistory, watchClaudeHistory } from "../session-preview.mjs";
import { applyClaudeExecutionSettings, normalizeProviderExecutionSettings } from "../provider-execution.mjs";
import { ClaudeInteractive } from "./claude-interactive.mjs";

const execFileAsync = promisify(execFile);
const SHORT_ID = /^[0-9a-f]{8}$/i;
const USAGE_CACHE_MS = 5 * 60_000;
const CONTINUED_WARNING = "Claude session continued in a new session; processing of this request is unconfirmed. Do not resend automatically.";
// Claude's peer identity is the real process PID, shared by all provider instances.
let peerQueue = Promise.resolve();
async function acquirePeer(deadline, now) {
  const previous = peerQueue;
  let release;
  const turn = new Promise(resolve => { release = resolve; });
  peerQueue = previous.then(() => turn);
  try {
    await readBeforeDeadline(() => previous, { deadline, now,
      error: Object.assign(Error('Claude local peer queue timed out; message was not sent'), { code: 'TARGET_BUSY_TIMEOUT' }) });
    return release;
  } catch (error) { release(); throw error; }
}

async function defaultRun(args, { cwd, signal, env } = {}) {
  return execFileAsync("claude", args, { cwd, signal, env, encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 30_000 });
}

function canonical(value) {
  const resolved = path.resolve(value);
  try { return fs.realpathSync(resolved); } catch { return resolved; }
}

function claudeProjectCwd(value) {
  const cwd = canonical(value);
  const worktreeMarker = `${path.sep}.claude${path.sep}worktrees${path.sep}`;
  const markerIndex = cwd.indexOf(worktreeMarker);
  return markerIndex > 0 ? cwd.slice(0, markerIndex) : cwd;
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

export function parseClaudeAgents(stdout) {
  let rows;
  try { rows = JSON.parse(stdout); } catch (cause) {
    throw Object.assign(new Error("Claude agents did not return valid JSON", { cause }), { code: "CLAUDE_AGENTS_INVALID" });
  }
  if (!Array.isArray(rows) || rows.some((row) => !row
    || (row.kind !== undefined && !["interactive", "background"].includes(row.kind))
    || (row.kind !== "interactive" && !SHORT_ID.test(row.id)) || typeof row.sessionId !== "string" || typeof row.cwd !== "string")) {
    throw Object.assign(new Error("Claude agents JSON does not match the expected session array"), { code: "CLAUDE_AGENTS_INVALID" });
  }
  return rows;
}

export function parseClaudeBackgroundId(stdout) {
  const match = /^backgrounded\s+·\s+([0-9a-f]{8})(?:\s+·[^\r\n]*)?\s*$/im.exec(String(stdout));
  if (!match) throw Object.assign(new Error("Claude background output is missing its session id"), { code: "CLAUDE_BACKGROUND_INVALID" });
  return match[1];
}

function statusOf(row) {
  // status is live execution; state persists after the native turn becomes idle.
  if (row.status === "busy") return "working";
  if (row.status === "waiting") return "needs-input";
  if (row.status === "idle") {
    if (row.state === "blocked") return "needs-input";
    if (row.state === "done") return "done";
    return "idle";
  }
  return "unavailable";
}

export class ClaudeProvider {
  name = "claude";
  #configDirectory;
  #run;
  #endpointFactory;
  #aliases;
  #titleSync;
  #now;
  #usageReader;
  #usageCacheMs;
  #usageCache = null;
  #usageRefresh = null;
  #previewReader = new ClaudePreviewReader();
  #interactive;

  constructor({ homeDirectory = os.homedir(), run, interactive = new ClaudeInteractive(), endpointFactory, aliasCatalog = null, titleSync = null, now = Date.now, usageReader = null, usageCacheMs = USAGE_CACHE_MS } = {}) {
    this.#interactive = interactive;
    this.#configDirectory = resolveClaudeConfigDirectory(homeDirectory);
    const env = process.env.CLAUDE_CONFIG_DIR ? { ...process.env, CLAUDE_CONFIG_DIR: this.#configDirectory } : undefined;
    this.#run = run ?? ((args, options) => defaultRun(args, { ...options, env }));
    this.#endpointFactory = endpointFactory ?? ((options) => new ClaudePeerEndpoint(options));
    this.#aliases = aliasCatalog ?? new SessionAliasCatalog(defaultClaudeAliasPath(process.env, homeDirectory));
    this.#titleSync = titleSync ?? new ClaudeTitleSync(path.join(path.dirname(defaultClaudeAliasPath(process.env, homeDirectory)), "claude-title-sync"));
    this.#now = now;
    this.#usageReader = usageReader ?? (() => readClaudeUsage({ configDirectory: this.#configDirectory, now: this.#now }));
    this.#usageCacheMs = usageCacheMs;
  }

  async list({ cwd, includeUsage = false, signal } = {}) {
    if (includeUsage) void this.#refreshUsage();
    const expectedCwd = cwd ? canonical(cwd) : null;
    const aliases = this.#aliases.load();
    const args = ["agents", "--json"];
    if (expectedCwd) args.push("--cwd", expectedCwd);
    const { stdout } = await this.#run(args, { cwd: expectedCwd ?? undefined, ...(signal ? { signal } : {}) });
    const sessions = [];
    for (const row of parseClaudeAgents(stdout)) {
      if (!processAlive(row.pid)) continue;
      let registry;
      try { registry = JSON.parse(fs.readFileSync(path.join(this.#configDirectory, "sessions", `${row.pid}.json`), "utf8")); } catch { registry = {}; }
      if (registry?.pid !== row.pid || registry.sessionId !== row.sessionId) registry = {};
      if (registry.entrypoint === "waga-bridge") continue;
      let socketPath;
      if (registry.pid === row.pid && registry.sessionId === row.sessionId && registry.peerProtocol === 1
        && typeof registry.messagingSocketPath === "string" && path.isAbsolute(registry.messagingSocketPath)) {
        try { if (fs.lstatSync(registry.messagingSocketPath).isSocket()) socketPath = registry.messagingSocketPath; } catch { /* discovery does not require messaging */ }
      }
      const sessionCwd = canonical(row.cwd);
      const nativeName = row.name ?? registry.name ?? row.id ?? row.sessionId;
      const synced = this.#titleSync.display(row.sessionId, nativeName);
      sessions.push({
        id: `claude:${row.sessionId}`,
        nativeId: row.kind === "interactive" ? row.sessionId : row.id,
        kind: row.kind ?? "background",
        pid: row.pid,
        sessionId: row.sessionId,
        provider: this.name,
        name: synced?.name ?? aliases.get(`claude:${row.sessionId}`) ?? nativeName,
        nameSync: synced?.nameSync ?? "local",
        cwd: sessionCwd,
        projectCwd: expectedCwd ?? claudeProjectCwd(sessionCwd),
        status: statusOf(row),
        updatedAt: Number(row.startedAt ?? registry.updatedAt ?? 0),
        socketPath,
      });
    }
    for (const managed of await this.#interactive.list?.() ?? []) {
      const projectCwd = claudeProjectCwd(managed.cwd);
      if (sessions.some(session => session.id === managed.id || session.pid === managed.pid)
        || (expectedCwd && projectCwd !== expectedCwd && canonical(managed.cwd) !== expectedCwd)) continue;
      const synced = this.#titleSync.display(managed.sessionId, managed.name);
      sessions.push({ ...managed, projectCwd: expectedCwd ?? projectCwd, name: synced?.name ?? aliases.get(managed.id) ?? managed.name });
    }
    return sessions;
  }

  usageSnapshot() {
    return this.#usageCache?.value ?? null;
  }

  preview(session, { signal } = {}) {
    return this.#previewReader.read(session, { configDirectory: this.#configDirectory, signal });
  }

  history(session, options = {}) {
    return readClaudeHistory(session, { ...options, configDirectory: this.#configDirectory });
  }

  watchHistory(session, options = {}) {
    return watchClaudeHistory(session, { ...options, configDirectory: this.#configDirectory });
  }

  async execution(session, options = {}) {
    const page = await readClaudeHistory(session, { ...options, configDirectory: this.#configDirectory,
      mapRecord: row => row?.sessionId === session.sessionId && (options.agentId ? row.agentId === options.agentId : !row.isSidechain) && !row.isMeta
        && ["assistant", "user"].includes(row.type) ? row : null });
    return { records: page.messages, nextCursor: page.nextCursor, skipped: page.skipped };
  }

  async #refreshUsage() {
    const checkedAt = this.#now();
    if (this.#usageCache && checkedAt - this.#usageCache.checkedAt < this.#usageCacheMs) return;
    if (this.#usageRefresh) return this.#usageRefresh;
    this.#usageRefresh = Promise.resolve().then(async () => {
      try {
        const value = await this.#usageReader();
        this.#usageCache = { checkedAt, value: value ?? this.#usageCache?.value ?? null };
      } catch {
        this.#usageCache = { checkedAt, value: this.#usageCache?.value ?? null };
      } finally {
        this.#usageRefresh = null;
      }
    });
    return this.#usageRefresh;
  }

  async create(prompt, { cwd = process.cwd(), model, effort, executionSettings } = {}) {
    const workspace = canonical(cwd);
    const settings = normalizeProviderExecutionSettings("claude", executionSettings);
    const args = settings.launchMode === "background" ? ["--bg"] : [];
    if (typeof model === "string" && model.trim()) args.push("--model", model.trim());
    if (typeof effort === "string" && effort.trim()) args.push("--effort", effort.trim());
    if (executionSettings) applyClaudeExecutionSettings(args, executionSettings);
    args.push("--settings", this.#titleSync.settings(), "--append-system-prompt", WAGA_SESSION_INSTRUCTIONS, "--", prompt);
    if (settings.launchMode === "interactive") return this.#interactive.create(args, workspace);
    const { stdout } = await this.#run(args, { cwd: workspace });
    return { provider: this.name, nativeId: parseClaudeBackgroundId(stdout) };
  }

  async archive(session) {
    if (session.kind === "interactive") {
      await this.#interactive.terminate(session);
      return { target: session.id, archived: true };
    }
    if (!SHORT_ID.test(session.nativeId)) {
      throw Object.assign(new Error(`Claude background id is invalid: ${session.nativeId}`), { code: "CLAUDE_BACKGROUND_INVALID" });
    }
    const cwd = canonical(session.projectCwd ?? session.cwd ?? process.cwd());
    await this.#run(["rm", session.nativeId], { cwd });
    return { target: session.id, archived: true };
  }

  async rename(session, name) {
    const renamed = name.trim();
    if (this.#titleSync.queue(session.sessionId, renamed)) {
      return { target: session.id, renamed: true, name: renamed, nameSync: "pending" };
    }
    this.#aliases.set(session.id, renamed);
    return { target: session.id, renamed: true, name: renamed, nameSync: "local" };
  }

  async #currentTarget(session, deadline, error = Object.assign(new Error("Claude target lookup timed out; message was not sent"), { code: "TARGET_BUSY_TIMEOUT" })) {
    const sessions = await readBeforeDeadline(signal => this.list({ cwd: session.projectCwd, signal }), { deadline, now: this.#now, error });
    const current = sessions.find(candidate => candidate.id === session.id && candidate.sessionId === session.sessionId);
    if (!current?.socketPath) throw Object.assign(new Error("Claude session has no native messaging socket"), { code: "TARGET_UNAVAILABLE" });
    if (!["idle", "working", "needs-input", "done"].includes(current.status)) throw Object.assign(new Error(`Claude target is unavailable: ${session.id}`), { code: "TARGET_UNAVAILABLE" });
    return current;
  }

  async send(session, message, { requestId, waitTimeoutMs = 30 * 60_000, onProgress = () => {} }) {
    if (!session.socketPath) throw Object.assign(new Error("Claude session has no native messaging socket"), { code: "TARGET_UNAVAILABLE" });
    const envelope = buildPeerEnvelope({ message, requestId, expectsReply: false });
    const deadline = this.#now() + waitTimeoutMs;
    const release = await acquirePeer(deadline, this.#now);
    let endpoint;
    try {
      // The local queue wait may outlive the target; never submit to a stale socket.
      const current = await this.#currentTarget(session, deadline);
      endpoint = this.#endpointFactory({ configDirectory: this.#configDirectory, cwd: process.cwd() });
      await endpoint.start({ socketDirectory: path.dirname(current.socketPath) });
      onProgress({ state: "submitting", delivery: "unknown" });
      const messageId = await endpoint.send(current.socketPath, envelope);
      onProgress({ state: "submitted", delivery: "submitted", messageId });
      const disposition = await endpoint.waitForDisposition(messageId, { timeoutMs: 150 });
      onProgress({ state: disposition.state, delivery: disposition.state, messageId });
      return { target: session.id, requestId, messageId, delivery: disposition.state };
    } finally {
      try { await endpoint?.stop(); } finally { release(); }
    }
  }

  async ask(session, message, { requestId, waitTimeoutMs, replyTimeoutMs, timeoutMs, onProgress = () => {}, onReply = async () => {} }) {
    const fallbackTimeout = timeoutMs ?? 180_000;
    // Peer priority "next" queues natively even while Claude is working.
    const identityTimeout = waitTimeoutMs ?? fallbackTimeout;
    const identityDeadline = this.#now() + identityTimeout;
    const identityError = Object.assign(new Error("Claude target lookup timed out; message was not sent"), { code: "TARGET_BUSY_TIMEOUT" });
    const release = await acquirePeer(identityDeadline, this.#now);
    let endpoint;
    try {
      const current = await this.#currentTarget(session, identityDeadline, identityError);
      endpoint = this.#endpointFactory({ configDirectory: this.#configDirectory, cwd: process.cwd() });
      await endpoint.start({ socketDirectory: path.dirname(current.socketPath) });
      const start = await claudeReplyOffset(current, this.#configDirectory);
      const since = Date.now();
      const envelope = buildPeerEnvelope({ message, requestId, expectsReply: true, replyTo: `uds:${endpoint.socketPath}` });
      onProgress({ state: "submitting", target: session.id, delivery: "unknown", fromSocket: endpoint.socketPath });
      const messageId = await endpoint.send(current.socketPath, envelope);
      onProgress({ state: "submitted", target: session.id, delivery: "submitted", messageId });
      const answerTimeout = replyTimeoutMs ?? fallbackTimeout;
      const replyDeadline = this.#now() + answerTimeout;
      const completionError = Object.assign(new Error(`Claude request did not receive a reply within ${answerTimeout}ms`), { code: "REPLY_TIMEOUT" });
      const disposition = await endpoint.waitForDisposition(messageId, { timeoutMs: Math.min(150, answerTimeout) });
      if (disposition.state === "accepted") onProgress({ state: "accepted", target: session.id, delivery: "accepted", messageId });
      const reply = await readBeforeDeadline(signal => waitForClaudeReply(current, requestId, {
        configDirectory: this.#configDirectory, since, start, fromSocket: endpoint.socketPath, signal,
        socketReply: endpoint.waitForReply(current.socketPath, messageId, { timeoutMs: Math.max(1, replyDeadline - this.#now()), requestId }),
      }), {
        deadline: replyDeadline, now: this.#now, error: completionError,
      });
      onProgress({ state: "reply-received", target: session.id, delivery: "accepted", reply: reply.text });
      await onReply(reply.text, { requestId, target: session.id });
      onProgress({ state: "replied", target: session.id, delivery: "accepted" });
      return { target: session.id, requestId, messageId, reply: reply.text, exchangeCount: 1, autoForwarded: false };
    } finally {
      try { await endpoint?.stop(); } finally { release(); }
    }
  }

  async result(record) {
    if (record.kind === "send") {
      const receipt = await readBeforeDeadline(signal => readClaudeReceipt(record, { configDirectory: this.#configDirectory, signal }), {
        deadline: this.#now() + 10_000, now: this.#now,
        error: Object.assign(new Error("Claude receipt lookup timed out"), { code: "RESULT_TIMEOUT" }),
      });
      if (receipt === "consumed") return { state: "accepted", delivery: "accepted", receipt };
      const continuedTo = await this.#continuation(record);
      if (continuedTo) return { state: "result-unknown", ...(receipt ? { delivery: "accepted", receipt } : {}), continuedTo, warning: CONTINUED_WARNING };
      return receipt ? { state: "accepted", delivery: "accepted", receipt } : {};
    }
    // After the ephemeral reply socket closes, read only an explicitly tagged
    // answer in the target's native transcript; never guess from its last reply.
    const reply = record.reply ?? await readClaudeReply(record.session, record.requestId, {
      configDirectory: this.#configDirectory, since: record.createdAt, fromSocket: record.fromSocket,
    });
    if (reply) return { state: "replied", reply };
    const continuedTo = await this.#continuation(record);
    return continuedTo ? { state: "result-unknown", continuedTo, warning: CONTINUED_WARNING } : { state: "result-unknown" };
  }

  async #continuation(record) {
    const next = await readBeforeDeadline(signal => readClaudeContinuation(record.session, { configDirectory: this.#configDirectory, since: record.createdAt, signal }), {
      deadline: this.#now() + 10_000, now: this.#now,
      error: Object.assign(new Error("Claude continuation lookup timed out"), { code: "RESULT_TIMEOUT" }),
    });
    return next ? `claude:${next}` : record.continuedTo ?? null;
  }
}

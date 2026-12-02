import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { APP_ID } from "./product.mjs";
import { withFileLock } from './file-lock.mjs';
import { UUID, isNativeSessionId } from "./bridge/session-target.mjs";

const MAX_RECORD_BYTES = 4 * 1024 * 1024;
const fail = (code, message) => Object.assign(new Error(message), { code });

// Linux /proc stat field 22; comm (in parentheses) may itself contain spaces.
function processIdentity(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return ["Z", "X"].includes(fields[0]) ? null : fields[19];
  } catch (error) {
    if (["ENOENT", "ESRCH", "EACCES", "EPERM"].includes(error.code)) return null;
    throw error;
  }
}

function syncPath(file) {
  const fd = fs.openSync(file, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function readRecord(file, label) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_RECORD_BYTES || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
      throw fail("REQUEST_RECORD_INVALID", `Invalid ${label}`);
    }
    return JSON.parse(fs.readFileSync(fd, "utf8"));
  } finally { fs.closeSync(fd); }
}

function writeRecord(file, value, { replace, durable, sizeError = "REQUEST_RECORD_TOO_LARGE" }) {
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized) > MAX_RECORD_BYTES) throw fail(sizeError, "Request storage is limited to 4 MiB per record");
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, serialized, { flag: "wx", mode: 0o600 });
    if (durable) syncPath(temporary);
    if (replace) fs.renameSync(temporary, file);
    else fs.linkSync(temporary, file);
    if (durable) syncPath(path.dirname(file));
  } finally { fs.rmSync(temporary, { force: true }); }
}

function isPending(row) {
  return row.durable && !row.finished && row.delivery === "not-sent" && typeof row.payload === "string";
}

export class RequestStore {
  constructor(directory = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), APP_ID, "requests")) {
    this.directory = directory;
  }

  file(id) {
    if (!UUID.test(id)) throw fail("REQUEST_ID_INVALID", "Expected a full Waga request UUID");
    return path.join(this.directory, `${id}.json`);
  }

  #checkDirectory({ create = false } = {}) {
    if (create) fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const directory = fs.lstatSync(this.directory);
    if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== process.getuid() || (directory.mode & 0o077)) {
      throw fail("REQUEST_STORE_UNSAFE", "Request directory must be private and owned by the current user");
    }
  }

  create(session, { untilIdle = false, kind = "ask", queued } = {}) {
    this.#checkDirectory({ create: true });
    const record = {
      ...queued,
      version: 1, requestId: crypto.randomUUID(), session, target: session.id, kind, untilIdle,
      state: queued ? "queued" : "not-sent", delivery: "not-sent", createdAt: Date.now(), finished: false,
      ...(queued ? { durable: true, owner: null } : { owner: { pid: process.pid, start: processIdentity(process.pid) } }),
    };
    writeRecord(this.file(record.requestId), record, { replace: false, durable: record.durable });
    return record;
  }

  enqueue(session, { kind, payload, origin, waitTimeoutMs, replyTimeoutMs }) {
    this.#checkDirectory({ create: true });
    return withFileLock(path.join(this.directory, "delivery-capacity"), () => {
      const now = Date.now();
      const expired = row => isPending(row) && row.createdAt + row.waitTimeoutMs <= now && !this.active(row);
      const pending = [];
      for (const row of this.#records()) {
        if (expired(row)) this.update(row, current => expired(current) ? {
          finished: true, payload: undefined,
          error: { code: "TARGET_BUSY_TIMEOUT", message: "Queued delivery expired before submission" },
        } : null);
        if (isPending(row) || (row.durable && this.active(row))) pending.push(row);
      }
      if (pending.length >= 128 || new Set([...pending.map(row => row.target), session.id]).size > 16) {
        throw fail("DELIVERY_FULL", "Pending delivery limit reached (128 messages / 16 targets)");
      }
      const sequence = Math.max(0, ...pending.map(row => row.sequence)) + 1;
      return this.create(session, { kind, queued: { payload, origin, sequence, waitTimeoutMs, replyTimeoutMs } });
    });
  }

  claim(record) {
    return this.update(record, current => {
      if (!isPending(current)) throw fail(current.error?.code ?? "DELIVERY_RECORD_INVALID", current.error?.message ?? "Request cannot be dispatched");
      return { owner: { pid: process.pid, start: processIdentity(process.pid) } };
    });
  }

  read(id) {
    const file = this.file(id);
    this.#checkDirectory();
    const record = readRecord(file, "request record");
    if (record?.version !== 1 || record.requestId !== id || typeof record.target !== "string" || record.target !== record.session?.id) {
      throw fail("REQUEST_RECORD_INVALID", "Request identity mismatch");
    }
    if (record.durable && (!isNativeSessionId(record.target)
      || !['send', 'ask'].includes(record.kind) || !Number.isFinite(record.createdAt) || !Number.isSafeInteger(record.sequence) || record.sequence <= 0
      || ![record.waitTimeoutMs, record.replyTimeoutMs].every(value => Number.isSafeInteger(value) && value > 0 && value <= 86400000)
      || (record.payload !== undefined && (typeof record.payload !== 'string' || !record.payload.trim() || Buffer.byteLength(record.payload) > 64000))
      || (record.origin && !isNativeSessionId(record.origin, "claude")))) throw fail('REQUEST_RECORD_INVALID', 'Invalid durable request');
    return record;
  }

  #readQueueEntry(id) {
    try { return this.read(id); }
    catch (error) {
      // Ignore faults confined to one historical record. Direct result reads still report them.
      if (error instanceof SyntaxError || ["ENOENT", "ELOOP", "EACCES", "REQUEST_RECORD_INVALID"].includes(error.code)) return null;
      throw error;
    }
  }

  *#records() {
    let names;
    try {
      this.#checkDirectory();
      names = fs.readdirSync(this.directory);
    } catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const name of names) {
      const id = name.slice(0, -5);
      if (!name.endsWith(".json") || !UUID.test(id)) continue;
      const row = this.#readQueueEntry(id);
      if (row) yield row;
    }
  }

  // Bounded, read-only metadata for the web workspace; never expose pending payloads.
  async recent({ limit = 50 } = {}) {
    const io = fs.promises;
    let directory;
    try { directory = await io.opendir(this.directory); }
    catch (error) { if (error.code === "ENOENT") return { records: [], limited: false }; throw error; }
    const candidates = [];
    let scanned = 0, limited = false;
    for await (const entry of directory) {
      if (++scanned > 10_000) { limited = true; break; }
      if (!entry.isFile() || !entry.name.endsWith(".json") || !UUID.test(entry.name.slice(0, -5))) continue;
      try {
        const stat = await io.lstat(path.join(this.directory, entry.name));
        if (stat.isFile()) candidates.push({ id: entry.name.slice(0, -5), modified: stat.mtimeMs });
      } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    candidates.sort((a, b) => b.modified - a.modified);
    limited ||= candidates.length > limit;
    const records = [];
    for (const { id } of candidates.slice(0, limit)) {
      try {
        const row = this.read(id);
        const answer = this.reply(id);
        records.push({ requestId: id, target: row.target, kind: row.kind, state: answer?.state ?? row.state,
          delivery: answer?.delivery ?? row.delivery, receipt: row.receipt, createdAt: row.createdAt,
          updatedAt: row.updatedAt ?? row.createdAt, reply: answer?.reply ?? row.reply, error: row.error,
          ...(row.origin || row.notification ? { notification: row.notification ?? { delivery: 'unconfirmed' } } : {}),
          ...(row.continuedTo && row.receipt !== "consumed" && !answer && row.state !== "replied" ? { continuedTo: row.continuedTo, warning: row.warning } : {}) });
      } catch { /* A malformed or concurrently removed record must not hide other requests. */ }
    }
    return { records, limited };
  }

  update(record, fields) {
    const file = this.file(record.requestId);
    return withFileLock(file, () => {
      const current = this.read(record.requestId);
      const changes = typeof fields === "function" ? fields(current) : fields;
      if (!changes) return Object.assign(record, current);
      const next = { ...current, ...changes, updatedAt: Date.now(),
        ...(current.receipt === "consumed" ? { receipt: "consumed", state: current.state, delivery: current.delivery } : {}),
      };
      writeRecord(file, next, { replace: true, durable: next.durable });
      return Object.assign(record, next);
    });
  }

  reply(id, value) {
    const file = `${this.file(id)}.reply`;
    this.#checkDirectory();
    try {
      const existing = readRecord(file, "reply record");
      if (value !== undefined) syncPath(this.directory);
      return existing;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (value === undefined) return null;
    }
    try { writeRecord(file, value, { replace: false, durable: true, sizeError: "REQUEST_REPLY_TOO_LARGE" }); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      syncPath(this.directory);
    }
    return readRecord(file, "reply record");
  }

  active(record) {
    return !record.finished && record.owner?.start != null && processIdentity(record.owner.pid) === record.owner.start;
  }

  pending(target) {
    return [...this.#records()].filter(row => row.target === target && isPending(row))
      .sort((a, b) => a.sequence - b.sequence);
  }

  async acquire(record, { timeoutMs, onProgress = () => {}, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
    // A single O_APPEND write is the admission order, shared by CLI processes.
    // No payload is queued, and a dead caller is never submitted by another process.
    const queue = path.join(this.directory, `${crypto.createHash("sha256").update(record.target).digest("hex")}.queue`);
    const fd = fs.openSync(queue, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
    try {
      const ticket = `${record.requestId}\n`;
      if (fs.writeSync(fd, ticket) !== Buffer.byteLength(ticket)) throw fail("REQUEST_QUEUE_INVALID", "Incomplete request ticket write");
    } finally { fs.closeSync(fd); }
    const deadline = Date.now() + timeoutMs;
    let reported = false;
    while (true) {
      const ids = fs.readFileSync(queue, "utf8").split("\n").filter(Boolean);
      const index = ids.indexOf(record.requestId);
      if (index < 0) throw fail("REQUEST_QUEUE_INVALID", "Request ticket is missing");
      const ahead = ids.slice(0, index).some(id => {
        const row = UUID.test(id) ? this.#readQueueEntry(id) : null;
        return row && !row.transmissionFinished && this.active(row);
      });
      if (!ahead) {
        if (Date.now() >= deadline) throw fail("TARGET_BUSY_TIMEOUT", "Local request queue timed out; message was not sent");
        return deadline - Date.now();
      }
      if (!reported) { onProgress({ state: "waiting-local", delivery: "not-sent" }); reported = true; }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw fail("TARGET_BUSY_TIMEOUT", "Local request queue timed out; message was not sent");
      await wait(Math.min(100, remaining));
    }
  }
}

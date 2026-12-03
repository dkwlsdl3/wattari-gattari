import { setImmediate as yieldTurn } from "node:timers/promises";
import { readableReply } from "./web/conversation.mjs";

const RESULT_LIMIT = 100;
const REFRESH_MS = 10_000;
const searchable = row => row?.id && (row.role === "user" || row.role === "assistant") && typeof row.text === "string";
const historyKey = source => JSON.stringify([source.id, source.cwd]);

async function openIndex() {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE messages (
        rowid INTEGER PRIMARY KEY, scope TEXT NOT NULL, id TEXT NOT NULL,
        role TEXT NOT NULL, time INTEGER NOT NULL, cursor TEXT, text TEXT NOT NULL,
        UNIQUE(scope, id)
      );
      CREATE VIRTUAL TABLE message_text USING fts5(text, content=messages, content_rowid=rowid, tokenize='trigram');
      CREATE TRIGGER index_new AFTER INSERT ON messages BEGIN
        INSERT INTO message_text(rowid,text) VALUES (new.rowid,new.text);
      END;
      CREATE TRIGGER index_edit AFTER UPDATE OF text ON messages WHEN new.text <> old.text BEGIN
        INSERT INTO message_text(message_text,rowid,text) VALUES ('delete',old.rowid,old.text);
        INSERT INTO message_text(rowid,text) VALUES (new.rowid,new.text);
      END;
      CREATE TRIGGER index_remove AFTER DELETE ON messages BEGIN
        INSERT INTO message_text(message_text,rowid,text) VALUES ('delete',old.rowid,old.text);
      END;
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    db,
    position: db.prepare("SELECT cursor FROM messages WHERE scope = ? AND id = ?"),
    forget: db.prepare("DELETE FROM messages WHERE scope = ? AND id = ?"),
    save: db.prepare(`
      INSERT INTO messages(scope,id,role,time,cursor,text) VALUES (?,?,?,?,?,?)
      ON CONFLICT(scope,id) DO UPDATE SET time=excluded.time,cursor=excluded.cursor,text=excluded.text
    `),
  };
}

function queryIndex(db, scopes, text) {
  const words = text.trim().split(/\s+/u);
  const long = words.filter(word => Array.from(word).length >= 3);
  const short = words.filter(word => Array.from(word).length < 3);
  // FTS operators are syntax. Quote each keyword so entered punctuation stays literal.
  const match = long.map(word => `"${word.replaceAll('"', '""')}"`).join(" AND ");
  const snippet = match ? "snippet(message_text, 0, '', '', ' … ', 22)"
    : "substr(m.text, max(1, instr(lower(m.text), lower(?)) - 60), 220)";
  const shortMatches = short.map(() => "AND instr(lower(m.text), lower(?)) > 0").join(" ");
  return db.prepare(`
    SELECT m.scope, m.id, m.role, m.time, ${snippet} AS excerpt
    FROM messages m ${match ? "JOIN message_text ON message_text.rowid=m.rowid" : ""}
    WHERE m.scope IN (SELECT value FROM json_each(?))
      ${match ? "AND message_text MATCH ?" : ""}
      ${shortMatches}
    ORDER BY m.time DESC, m.rowid ASC LIMIT ${RESULT_LIMIT + 1}
  `).all(...(match ? [scopes, match] : [short[0], scopes]), ...short);
}

// Derived cache. Provider history remains the source of truth and no copy is written to disk.
export function conversationSearch(now = Date.now) {
  const states = new Map(), queue = [];
  const stop = new AbortController();
  let indexPromise, running = false;

  async function scan(index) {
    if (running) return;
    running = true;
    try {
      while (queue.length && !stop.signal.aborted) {
        const state = queue.shift(), source = state.source;
        try {
          const page = await source.read({ cursor: state.cursor, signal: stop.signal });
          if (stop.signal.aborted) break;
          const rows = page.messages.filter(searchable);
          const files = await source.matchMessageFiles?.(rows);
          if (stop.signal.aborted) break;
          let overlap = false;
          const save = (row, text) => {
            if (state.refresh && !overlap) overlap = Boolean(index.position.get(state.key, row.id));
            const date = typeof row.timestamp === "number" ? row.timestamp : Date.parse(row.timestamp);
            index.save.run(state.key, row.id, row.role, Number.isFinite(date) ? date : 0, state.cursor, text);
          };
          index.db.exec("BEGIN");
          try {
            for (const row of rows) {
              if (!files?.has(row.id)) save(row, row.role === "assistant" ? readableReply(row.text) : row.text);
            }
            index.db.exec("COMMIT");
          } catch (error) {
            index.db.exec("ROLLBACK");
            throw error;
          }
          for (const row of rows) {
            const file = files?.get(row.id);
            if (!file) continue;
            const text = await source.readMessageFile(file);
            if (stop.signal.aborted) break;
            save(row, text ? `${row.text}\n${text}` : row.text);
          }
          if (stop.signal.aborted) break;
          state.skipped ||= Boolean(page.skipped);
          if ((state.refresh && overlap) || !page.nextCursor) {
            state.pending = false;
            state.complete = true;
            state.finishedAt = now();
          } else {
            if (state.visited.has(page.nextCursor)) throw new Error("대화 기록의 페이지가 반복됐습니다.");
            state.visited.add(page.nextCursor);
            state.cursor = page.nextCursor;
            queue.push(state);
          }
        } catch {
          state.pending = false;
          state.failed = true;
          state.finishedAt = now();
        }
        await yieldTurn();
      }
    } finally { running = false; }
  }

  return {
    async query(sources, text, { refresh = false } = {}) {
      if (stop.signal.aborted) throw stop.signal.reason;
      const index = await (indexPromise ??= openIndex());
      if (stop.signal.aborted) throw stop.signal.reason;
      const scoped = new Map(sources.map(source => [historyKey(source), source]));
      const active = [];
      for (const [key, source] of scoped) {
        const state = states.get(key) ?? { key, complete: false };
        states.set(key, state);
        state.source = source;
        if (!state.pending && (state.finishedAt === undefined || refresh && now() - state.finishedAt >= REFRESH_MS)) {
          Object.assign(state, { pending: true, failed: false, refresh: state.complete, cursor: null, visited: new Set() });
          queue.push(state);
        }
        active.push(state);
      }
      void scan(index);
      const rows = queryIndex(index.db, JSON.stringify([...scoped.keys()]), text);
      return { results: rows.slice(0, RESULT_LIMIT).map(({ scope, ...row }) => {
        const source = scoped.get(scope);
        return { ...row, sessionId: source.id, sessionName: source.name, hostName: source.hostName };
      }), limited: rows.length > RESULT_LIMIT,
      pending: active.filter(state => state.pending).length,
      incomplete: active.filter(state => state.failed || state.skipped).length };
    },
    async locate(source, id, requestSignal) {
      const signal = requestSignal ? AbortSignal.any([requestSignal, stop.signal]) : stop.signal;
      const index = await indexPromise;
      signal.throwIfAborted();
      const key = historyKey(source), cached = index?.position.get(key, id);
      if (!cached) return null;
      if (cached.cursor) {
        try {
          const page = await source.read({ cursor: cached.cursor, signal });
          if (page.messages.some(row => row.id === id)) return page;
        } catch (error) { if (signal.aborted) throw error; }
      }
      const visited = new Set();
      let cursor = null;
      do {
        signal.throwIfAborted();
        const page = await source.read({ cursor, signal });
        if (page.messages.some(row => row.id === id)) return page;
        cursor = page.nextCursor;
        if (visited.has(cursor)) break;
        visited.add(cursor);
      } while (cursor);
      signal.throwIfAborted();
      if (!cursor) index.forget.run(key, id);
      return null;
    },
    close() {
      stop.abort();
      void indexPromise?.then(index => index.db.close(), () => {});
    },
  };
}

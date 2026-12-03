import { mergeMessages } from "./conversation.mjs";

// Fill gaps in later tail updates. The first page and pinned input load independently.
export async function mergeLatestHistory(history, latest, readOlder) {
  if (!history.loaded) return { ...latest, messages: mergeMessages(latest.messages) };
  const pages = [latest.messages];
  let nextCursor = latest.nextCursor, skipped = latest.skipped;

  const known = new Set(history.messages.map(row => row.id));
  // A Claude tool result can reference a much older tool call without proving adjacency.
  const covered = rows => rows.some(row => (row.role !== "activity" || row.tool) && known.has(row.id));
  const cursors = new Set();
  let joined = covered(latest.messages);
  while (!joined && nextCursor && cursors.size < 8 && !cursors.has(nextCursor)) {
    const page = await readOlder(nextCursor);
    if (!page) return;
    cursors.add(nextCursor);
    pages.unshift(page.messages);
    nextCursor = page.nextCursor;
    skipped ||= page.skipped;
    joined = covered(page.messages);
  }
  if (joined) return { messages: mergeMessages(history.messages, ...pages), nextCursor: history.nextCursor, skipped };
  // Keep a contiguous window on a long gap. Its cursor still lets the user read further back.
  if (cursors.has(nextCursor)) return { messages: mergeMessages(...pages), nextCursor: null, skipped: true };
  return { messages: mergeMessages(...pages), nextCursor, skipped };
}

export function initHistoryStream({ onPage, onError, EventSourceClass = EventSource }) {
  let source, identity = "", live = false;
  const close = () => { source?.close(); source = null; identity = ""; live = false; };
  return {
    sync(session) {
      const next = session ? `${session.id}:${session.cwd}` : "";
      if (next === identity) return;
      close(); if (!session) return;
      identity = next;
      const current = new EventSourceClass(`/api/sessions/${encodeURIComponent(session.id)}/events`);
      source = current;
      current.onmessage = event => {
        if (source !== current) return;
        try {
          const page = JSON.parse(event.data);
          if (page.error) { live = false; onError(page.error); return; }
          if (!Array.isArray(page.messages)) return;
          live = true; onPage(next, page);
        } catch { live = false; onError("실시간 기록을 읽지 못했습니다."); }
      };
      current.onerror = () => { if (source === current) { live = false; onError("실시간 연결 재시도 중 · 대화 기록을 주기적으로 확인합니다."); } };
    },
    live: () => live,
    close,
  };
}

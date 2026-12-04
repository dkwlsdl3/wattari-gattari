// This is a display-only prefix from buildPeerEnvelope, not a transcript parser.
const replyPrefix = /^\[WAGA REPLY ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\]\s*/i;
export function readableReply(value = "") {
  return value.replace(replyPrefix, "").trim();
}

// Claude repeats the attribute on the closing tag. Match a complete pair before the next marker.
const claudePasteBlock = /^(?:\r?\n){0,2}<pasted_content(?<marker> id="[0-9a-f]{4}")?>\r?\n(?<body>(?:(?!<\/?pasted_content[ >])[^\n]*\n)*)<\/pasted_content\k<marker>>\r?(?:\n|$)/gm;
export function readableClaudeInput(text) {
  return text.replace(claudePasteBlock, "$<body>");
}

function formatHookText(text) {
  return text.split("\n").map(line => {
    const atStart = line.startsWith("① ");
    const separator = line.indexOf(" ① ");
    if (!atStart && separator < 0) return line;
    const first = atStart ? 0 : separator + 1;

    // A standalone marker can be an error code. Only break a sequence starting at ①.
    const lines = atStart ? [] : [line.slice(0, separator)];
    let start = first;
    for (const marker of "②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳") {
      const next = line.indexOf(` ${marker} `, start + 2);
      if (next === -1) break;
      lines.push(line.slice(start, next));
      start = next + 1;
    }
    if (start === first) return line;
    lines.push(line.slice(start));
    return lines.join("\n");
  }).join("\n");
}

export function conversationItems({ history, preview, records = [], inputs = new Map(), pending, provider } = {}) {
  const exchanges = new Map();
  for (const record of [...records].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
    if (record.state === "created") continue;
    const key = record.requestId ?? record.operationId;
    const previous = exchanges.get(key);
    exchanges.set(key, { ...previous, ...record, reply: record.reply ?? previous?.reply,
      input: inputs.get(record.operationId) ?? previous?.input, at: previous?.at ?? record.at });
  }
  if (["query", "instruct"].includes(pending?.kind) && !records.some(row => row.operationId === pending.operationId)) {
    exchanges.set(pending.operationId, { operationId: pending.operationId, input: inputs.get(pending.operationId) });
  }
  const items = [];
  const tracked = [...exchanges.values()];
  if (history) {
    const lastTurnItem = new Map(), turnDurations = new Map();
    for (const row of history) {
      if (!row.turnId) continue;
      lastTurnItem.set(row.turnId, row);
      if (Number.isFinite(row.turnDurationMs)) turnDurations.set(row.turnId, row.turnDurationMs);
    }
    for (const row of history) {
      const label = row.role === "activity" ? row.tool || "도구 실행" : { user: "나", hook: "훅 메시지" }[row.role] ?? "응답";
      const text = row.role === "assistant" ? readableReply(row.text) : row.text || label;
      const displayText = row.role === "user" && provider === "claude" ? readableClaudeInput(text) : text;
      items.push({ ...row, label, text: row.role === "hook" ? formatHookText(text) : displayText });
      if (lastTurnItem.get(row.turnId) === row && turnDurations.has(row.turnId)) {
        items.push({ id: `duration:${row.turnId}`, role: "activity", kind: "session-event",
          text: "작업 소요 시간", durationMs: turnDurations.get(row.turnId) });
      }
    }
    for (const record of tracked) {
      const represented = (role, text) => history.some(row => row.role === role && (record.turnId ? row.turnId === record.turnId : row.text.trim() === text.trim()));
      if (record.input && !represented("user", record.input)) items.push({ role: "user", text: record.input, label: "나" });
      if (record.reply !== undefined && !represented("assistant", record.reply)) items.push({ role: "assistant", text: readableReply(record.reply), label: "응답" });
    }
    return items;
  }
  const output = readableReply(preview?.output);
  const previewId = preview?.output?.match(replyPrefix)?.[1];
  const duplicated = tracked.some(row => {
    if (row.reply === undefined) return false;
    const reply = readableReply(row.reply);
    return (previewId && row.requestId === previewId) || (output && output === reply)
      || (output.length >= 80 && ((preview?.limited && reply.startsWith(output)) || (row.replyLimited && output.startsWith(reply))));
  });
  if (!tracked.length && preview?.input) items.push({ role: "user", text: preview.input, label: "최근 입력" });
  for (const record of tracked) {
    if (record.input) items.push({ role: "user", text: record.input, label: "보낸 메시지" });
    if (record.reply !== undefined) items.push({ role: "assistant", text: readableReply(record.reply), label: "답변", limited: record.replyLimited });
  }
  if (output && !duplicated) items.push({ role: "assistant", text: output, label: tracked.length ? "세션의 최근 응답" : "최근 응답", limited: preview?.limited });
  return items;
}

export function mergeMessages(...pages) {
  const rows = new Map();
  for (const page of pages) for (const row of page) rows.set(row.id, { ...rows.get(row.id), ...row });
  return [...rows.values()];
}

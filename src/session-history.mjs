import { stripVTControlCharacters } from "node:util";

// Remove terminal control sequences before displaying native record text.
export function historyText(content) {
  const value = typeof content === "string" ? content : Array.isArray(content)
    ? content.filter(block => block?.type === "text" && typeof block.text === "string").map(block => block.text).join("\n") : "";
  return stripVTControlCharacters(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

export function claudeHumanInput(row) {
  const { attachment } = row;
  if (row.type === "attachment" && attachment?.type === "queued_command"
    && attachment.commandMode === "prompt" && attachment.origin?.kind === "human") return attachment.prompt;
  if (row.type !== "user" || row.isCompactSummary === true || row.toolUseResult || (row.origin && row.origin.kind !== "human")) return null;
  const content = row.message?.content;
  return Array.isArray(content) && content.some(block => block?.type === "tool_result") ? null : content;
}

export function claudeHistoryMessage(row, session, offset) {
  if (row?.sessionId !== session.sessionId || row.isSidechain || row.isMeta) return null;
  const text = historyText(row.type === "assistant" ? row.message?.content : claudeHumanInput(row));
  return text ? { id: row.uuid || String(offset), role: row.type === "assistant" ? "assistant" : "user", text,
    ...(typeof row.timestamp === "string" && Number.isFinite(Date.parse(row.timestamp)) ? { timestamp: row.timestamp } : {}) } : null;
}

const bounded = value => {
  const text = historyText(value);
  return text.length > 12_000 ? `${text.slice(0, 12_000)}\n… (내용 일부)` : text;
};

function claudeSystemActivity(row, offset, timestamp) {
  const base = { id: row.uuid || String(offset), role: "activity", kind: "session-event", tool: "Claude", state: "completed", ...timestamp };
  if (row.subtype === "turn_duration" && Number.isFinite(row.durationMs) && row.durationMs >= 0) {
    return [{ ...base, text: "작업 소요 시간", durationMs: row.durationMs }];
  }
  const run = row.commandRun;
  if (row.subtype !== "local_command" || typeof run?.command !== "string" || !run.command.trim()) return [];
  const text = bounded(`/${run.command}${typeof run.args === "string" && run.args ? ` ${run.args}` : ""}`);
  const open = "<local-command-stdout>", close = "</local-command-stdout>";
  const { content } = row;
  const output = bounded(typeof content === "string" && content.startsWith(open) && content.endsWith(close)
    ? content.slice(open.length, -close.length) : content);
  return [{ ...base, text, output }];
}

export function claudeConversationRecord(row, session, offset) {
  if (row?.sessionId !== session.sessionId || row.isSidechain || row.isMeta) return null;
  const timestamp = typeof row.timestamp === "string" && Number.isFinite(Date.parse(row.timestamp)) ? { timestamp: row.timestamp } : {};
  if (row.type === "system") return claudeSystemActivity(row, offset, timestamp);
  const blocks = Array.isArray(row.message?.content) ? row.message.content : [];
  const message = claudeHistoryMessage(row, session, offset);
  const activities = blocks.flatMap(block => {
    if (row.type === "assistant" && block.type === "tool_use" && block.id) {
      const input = block.input ?? {};
      return [{ id: `tool:${block.id}`, role: "activity", tool: block.name,
        ...(block.name === "Bash" && typeof input.command === "string" ? { kind: "command", command: bounded(input.command) } : {}),
        ...timestamp,
        text: bounded(input.description || input.command || input.file_path || input.query || block.name), state: "running" }];
    }
    if (row.type === "user" && block.type === "tool_result" && block.tool_use_id) {
      return [{ id: `tool:${block.tool_use_id}`, role: "activity", output: bounded(block.content), state: block.is_error ? "error" : "completed" }];
    }
    return [];
  });
  return [...(message ? [message] : []), ...activities];
}

export function isCodexAnswerPhase(phase) {
  return phase == null || phase === "final_answer";
}

export function codexConversationItem(entry, fallbackId, activities = false) {
  const item = entry.item;
  if (!item) return null;
  const common = { id: item.id ?? entry.id ?? fallbackId, turnId: entry.turnId,
    ...(Number.isFinite(entry.startedAtMs) ? { timestamp: entry.startedAtMs } : {}) };
  if (["userMessage", "agentMessage"].includes(item.type)) {
    const text = historyText(item.type === "userMessage" ? item.content : item.text);
    if (!text) return null;
    return { ...common, role: item.type === "userMessage" ? "user" : "assistant", text,
      ...(item.type === "agentMessage" && typeof item.phase === "string" ? { phase: item.phase } : {}) };
  }
  if (!activities) return null;
  if (item.type === "hookPrompt") {
    if (!Array.isArray(item.fragments)) return null;
    const text = bounded(item.fragments.filter(fragment => typeof fragment?.text === "string").map(fragment => fragment.text).join("\n"));
    return text ? { ...common, role: "hook", text } : null;
  }
  const labels = { commandExecution: "명령 실행", fileChange: "파일 변경", mcpToolCall: "도구 호출", webSearch: "웹 검색", collabAgentToolCall: "에이전트 호출" };
  if (!labels[item.type]) return null;
  const state = ["failed", "declined"].includes(item.status) || (Number.isInteger(item.exitCode) && item.exitCode !== 0)
    ? "error" : item.status === "completed" || entry.completedAtMs != null ? "completed" : "running";
  return { ...common, role: "activity", tool: labels[item.type], state,
    ...(item.type === "commandExecution" ? { kind: "command" } : {}),
    text: bounded(item.command || item.tool || item.query || item.changes?.map(change => change.path).join("\n") || labels[item.type]),
    output: bounded(item.aggregatedOutput ?? "") };
}

// A result updates its original tool row, preserving position and the call's label.
export function mergeHistoryMessages(...pages) {
  const rows = new Map();
  for (const page of pages) for (const row of page) rows.set(row.id, { ...rows.get(row.id), ...row });
  return [...rows.values()];
}

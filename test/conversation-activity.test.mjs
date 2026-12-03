import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { claudeConversationRecord, codexConversationItem, mergeHistoryMessages } from "../src/session-history.mjs";

test("real Claude tool calls appear before their result and update in place without exposing reasoning", async () => {
  const fixture = JSON.parse(await fs.readFile(new URL("./fixtures/native-executions/claude.json", import.meta.url)));
  const session = { sessionId: fixture.sessionId };
  const calls = fixture.records.flatMap(row => claudeConversationRecord(row, session, 0) ?? []);
  const running = calls.find(row => row.state === "running");
  assert.ok(running); assert.match(running.text, /Wait 25 seconds/);
  const merged = mergeHistoryMessages(calls);
  const result = merged.find(row => row.id === running.id);
  assert.equal(result.state, "error"); assert.match(result.output, /Blocked/);
  assert.equal(result.text, running.text);
  assert.deepEqual(claudeConversationRecord({ type: "assistant", sessionId: session.sessionId, message: { content: [{ type: "thinking", thinking: "private" }] } }, session, 0), []);
});

test("Claude's logged local command result and elapsed time appear as session events", () => {
  const session = { sessionId: "claude-session" };
  const system = { ...session, type: "system", timestamp: "2026-12-03T02:39:39.106Z" };
  const rows = [
    { ...system, uuid: "duration", subtype: "turn_duration", durationMs: 701_476 },
    { ...system, uuid: "command-input", subtype: "local_command", content: "<command-name>/goal</command-name><command-args>clear</command-args>" },
    { ...system, uuid: "command-output", subtype: "local_command", commandRun: { command: "goal", args: "clear" },
      content: "<local-command-stdout>No goal set</local-command-stdout>" },
    { ...system, uuid: "internal", subtype: "other", content: "internal text" },
  ];
  const events = rows.flatMap(row => claudeConversationRecord(row, session, 0) ?? []);
  assert.deepEqual(events, [
    { id: "duration", role: "activity", kind: "session-event", tool: "Claude", state: "completed", timestamp: system.timestamp,
      text: "작업 소요 시간", durationMs: 701_476 },
    { id: "command-output", role: "activity", kind: "session-event", tool: "Claude", state: "completed", timestamp: system.timestamp,
      text: "/goal clear", output: "No goal set" },
  ]);
});

test("real Codex command items appear inline and changing output replaces the same item", async () => {
  const fixture = JSON.parse(await fs.readFile(new URL("./fixtures/native-executions/codex.json", import.meta.url)));
  const entry = fixture.records.find(row => row.item.type === "commandExecution");
  const result = codexConversationItem(entry, "fallback", true);
  assert.equal(result.role, "activity"); assert.equal(result.state, "completed"); assert.ok(result.text);
  assert.equal(result.kind, "command");
  const active = codexConversationItem({ ...entry, completedAtMs: null, item: { ...entry.item, status: "inProgress", exitCode: null, aggregatedOutput: "first" } }, "fallback", true);
  assert.equal(active.state, "running");
  assert.equal(mergeHistoryMessages([active], [result]).length, 1);
  assert.equal(codexConversationItem(entry, "fallback"), null);
});

test("Codex hook prompt fragments are shown in the conversation without becoming tool calls", () => {
  const entry = { turnId: "turn", item: { type: "hookPrompt", id: "hook", fragments: [
    { hookRunId: "one", text: "Response needs a verification result." },
    { hookRunId: "two", text: "Include the last verified step." },
  ] } };
  assert.equal(codexConversationItem(entry, "fallback"), null);
  assert.deepEqual(codexConversationItem(entry, "fallback", true), {
    id: "hook", turnId: "turn", role: "hook",
    text: "Response needs a verification result.\nInclude the last verified step.",
  });
});

test("native conversation timestamps survive normalization without substituting collection time", async () => {
  const codex = JSON.parse(await fs.readFile(new URL("./fixtures/native-executions/codex.json", import.meta.url)));
  const entry = codex.records.find(row => row.item.type === "agentMessage");
  assert.equal(codexConversationItem(entry, "fallback").timestamp, entry.startedAtMs);
  assert.equal(codexConversationItem({ ...entry, startedAtMs: null }, "fallback").timestamp, undefined);
  const claude = JSON.parse(await fs.readFile(new URL("./fixtures/native-executions/claude.json", import.meta.url)));
  const call = claude.records.find(row => row.message?.content?.some(block => block.type === 'tool_use'));
  assert.equal(claudeConversationRecord(call, { sessionId: claude.sessionId }, 0)[0].timestamp, call.timestamp);
  const message = { ...call, type: 'assistant', message: { content: [{ type: 'text', text: '원문 답변' }] } };
  assert.equal(claudeConversationRecord(message, { sessionId: claude.sessionId }, 0)[0].timestamp, call.timestamp);
  assert.equal(claudeConversationRecord({ ...message, timestamp: 'invalid' }, { sessionId: claude.sessionId }, 0)[0].timestamp, undefined);
});

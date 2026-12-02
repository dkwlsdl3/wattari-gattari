export const reviewSchema = { type: 'object', properties: { verdict: { type: 'string', enum: ['pass', 'fail'] }, reason: { type: 'string' } }, required: ['verdict', 'reason'], additionalProperties: false };
export function codexArguments({ prompt, model, role, review, schemaFile }) {
  return ['exec', '--ignore-user-config', '--sandbox', review || role !== 'edit' ? 'read-only' : 'workspace-write', '-c', 'approval_policy="never"', '--json', '--model', model, ...(review ? ['--output-schema', schemaFile] : []), '--', prompt];
}
// Keep only the records needed to decide the result. Tool output can be much
// larger than the bounded stdout preview returned by the process runner.
export function codexEventReader() {
  const result = {};
  const lineLimit = 1024 * 1024;
  let pending = '';
  function record(line) {
    if (line === null) { result.invalid = true; return; }
    if (!line.trim()) return;
    let event;
    try { event = JSON.parse(line); } catch { result.invalid = true; return; }
    switch (event?.type) {
      case 'thread.started':
        if (typeof event.thread_id === 'string') result.sessionId ??= event.thread_id;
        break;
      case 'turn.completed':
        result.completed = true;
        result.usage = event.usage ?? null;
        break;
      case 'item.completed':
        if (event.item?.type === 'agent_message' && typeof event.item.text === 'string') result.message = event.item.text.slice(0, 64000);
        break;
      case 'turn.failed':
      case 'error':
        result.failed ??= { code: event.error?.code ?? event.code, message: (event.error?.message ?? event.message)?.slice?.(0, 8000) };
        break;
    }
  }
  return {
    write(text) {
      const parts = text.split('\n');
      const last = parts.pop();
      for (const part of parts) {
        record(pending !== null && pending.length + part.length <= lineLimit ? pending + part : null);
        pending = '';
      }
      pending = pending !== null && pending.length + last.length <= lineLimit ? pending + last : null;
    },
    finish() { record(pending); return result; },
  };
}

export function codexResult(result, model, review, { summaryLimit = 8000 } = {}) {
  let native = result.codex;
  if (!native) {
    const reader = codexEventReader();
    reader.write(result.stdout);
    native = reader.finish();
  }
  const sessionId = native.sessionId ?? '';
  const summary = native.message ?? native.failed?.message ?? result.failure ?? (native.invalid ? 'Codex JSONL 결과를 확인할 수 없습니다.' : result.stderr) ?? '';
  let verdict;
  if (review) {
    try { verdict = JSON.parse(summary); if (typeof verdict === 'string') verdict = JSON.parse(verdict); }
    catch { /* A malformed verdict never passes. */ }
    if (verdict?.verdict === 'pass' && !(typeof verdict.reason === 'string' && verdict.reason.trim())) verdict = undefined;
  }
  return {
    provider: 'codex', model, sessionId,
    exitCode: result.failure || native.failed || native.invalid || !native.completed || !sessionId ? null : result.exitCode,
    failureKind: ['approval_required', 'permission_denied'].includes(native.failed?.code) ? 'permission' : undefined,
    signal: result.signal, summary: summary.slice(0, summaryLimit), usage: native.usage ?? null, costUsd: null,
    verdict: verdict?.verdict, reason: typeof verdict?.reason === 'string' ? verdict.reason.slice(0, 2000) : undefined,
    durationMs: result.durationMs,
  };
}

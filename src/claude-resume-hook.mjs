#!/usr/bin/env node
import { ClaudeInteractive } from "./providers/claude-interactive.mjs";

try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 256 * 1024) throw Error("Hook input too large");
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!input.agent_id) await new ClaudeInteractive().adopt(input);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.stdout.write(JSON.stringify({ decision: "block", reason: error.message, continue: false, stopReason: error.message }));
}

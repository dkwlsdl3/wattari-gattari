import os from "node:os";
import path from "node:path";

export function resolveClaudeConfigDirectory(homeDirectory = os.homedir(), env = process.env) {
  return path.resolve(env.CLAUDE_CONFIG_DIR || path.join(homeDirectory, ".claude"));
}

export function claudeTranscriptPath(session, configDirectory) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(session.sessionId)
    || typeof session.cwd !== "string" || !path.isAbsolute(session.cwd)) return null;
  const project = session.cwd.replace(/[^a-zA-Z0-9]/g, "-");
  return path.join(configDirectory, "projects", project, `${session.sessionId}.jsonl`);
}

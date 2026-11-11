import { spawn } from "node:child_process";
import path from "node:path";

import { CodexProvider } from "./providers/codex.mjs";
import { ClaudeInteractive, interactiveRetainedName } from "./providers/claude-interactive.mjs";

function defaultLaunch(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code: code ?? (signal ? 1 : 0), signal }));
  });
}

export async function openNativeAgents(provider, { cwd = process.cwd(), launch = defaultLaunch } = {}) {
  const spec = nativeAgentsCommand(provider, { cwd });
  return launch(spec.command, spec.args, { cwd: spec.cwd });
}

export function nativeAgentsCommand(provider, { cwd = process.cwd() } = {}) {
  const workspace = path.resolve(cwd);
  const command = provider === "claude" ? "claude" : provider === "codex" ? "codex" : null;
  if (!command) throw Object.assign(new Error(`Unknown provider: ${provider}`), { code: "PROVIDER_NOT_FOUND" });
  // Codex -C also overrides historical sessions opened later from Agents.
  const args = provider === "claude" ? ["agents", "--cwd", workspace] : ["agents"];
  return { command, args, cwd: workspace };
}

export async function nativeSessionCommand(session, { codexProvider = new CodexProvider(), claudeInteractive = new ClaudeInteractive(), codexExecutionMode = "default", startDaemon = true } = {}) {
  if (!session || !["claude", "codex"].includes(session.provider)) {
    throw Object.assign(new Error("Native session requires a known provider"), { code: "PROVIDER_NOT_FOUND" });
  }
  if (typeof session.nativeId !== "string" || !session.nativeId.trim()) {
    throw Object.assign(new Error("Native session is missing its provider id"), { code: "SESSION_NOT_FOUND" });
  }
  if (typeof session.cwd !== "string" || !session.cwd.trim()) {
    throw Object.assign(new Error("Native session is missing its workspace"), { code: "SESSION_NOT_FOUND" });
  }

  const cwd = path.resolve(session.cwd);
  if (session.provider === "claude") {
    if (session.kind === "interactive") {
      await claudeInteractive.verify(session);
      const prefix = process.env.TMUX ? [] : ["-L", `waga-${typeof process.getuid === "function" ? process.getuid() : "user"}`];
      return { command: "tmux", args: [...prefix, "attach-session", "-t", interactiveRetainedName(session.id)], cwd,
        reuseOnly: true, interactivePid: session.pid, interactiveId: session.id };
    }
    return { command: "claude", args: ["attach", session.nativeId], cwd };
  }

  return nativeCodexResumeCommand(cwd, { session, codexProvider, codexExecutionMode, startDaemon });
}

export async function nativeCodexResumeCommand(cwd, { session, codexProvider = new CodexProvider(), codexExecutionMode = "default", startDaemon = true } = {}) {
  const daemon = await codexProvider.daemonInfo({ start: startDaemon });
  if (daemon.status !== "running" || typeof daemon.socketPath !== "string" || !path.isAbsolute(daemon.socketPath)) {
    throw Object.assign(new Error("Codex native app-server daemon is unavailable"), { code: "CODEX_DAEMON_UNAVAILABLE" });
  }
  return {
    command: "codex",
    args: ["resume", ...(session ? [session.nativeId] : []), "--remote", `unix://${daemon.socketPath}`,
      ...(process.env.WAGA_REMOTE_HOST ? ['--no-alt-screen', '-c', 'check_for_update_on_startup=false'] : []),
      "-c", 'tui.terminal_title=["thread-id"]'],
    cwd,
    ...(session ? { afterAttach: () => codexProvider.prepareNativeSession(session, codexExecutionMode, { socketPath: daemon.socketPath }) } : {}),
  };
}

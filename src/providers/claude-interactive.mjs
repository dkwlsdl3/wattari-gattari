import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { resolveClaudeConfigDirectory } from "./claude-paths.mjs";
import { claudeInteractivePid, claudeInteractiveRegistryMatches, retainedClaudeViewMatches } from "./claude-view.mjs";
import { ClaudeTitleSync } from "../claude-title-sync.mjs";
import { defaultClaudeAliasPath } from "../session-alias-catalog.mjs";
import { applyClaudeExecutionSettings } from "../provider-execution.mjs";
import { shellCommand } from "../shell-command.mjs";
import { acquireLock } from "../workflow-recovery.mjs";

const exec = promisify(execFile);
const host = fileURLToPath(new URL("../native-session-host.mjs", import.meta.url));
const resumeHook = fileURLToPath(new URL("../claude-resume-hook.mjs", import.meta.url));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fail = (code, message) => Object.assign(new Error(message), { code });
export const interactiveRetainedName = id => `waga-retained-${crypto.createHash("sha256").update(id).digest("hex")}`;
export function interactiveUnavailable() {
  return Object.assign(new Error("Claude interactive terminal is unmanaged or has exited; Waga cannot attach, restart or archive it"), { code: "CLAUDE_INTERACTIVE_UNAVAILABLE" });
}

export class ClaudeInteractive {
  constructor({ run = (args, options) => exec("tmux", args, { ...options, encoding: "utf8", timeout: 5000 }), nativeRun = (args, options) => exec("claude", args, { ...options, encoding: "utf8", timeout: 5000, maxBuffer: 4 * 1024 * 1024 }), env = process.env } = {}) {
    this.run = run;
    this.nativeRun = nativeRun;
    this.env = env.CLAUDE_CONFIG_DIR ? { ...env, CLAUDE_CONFIG_DIR: resolveClaudeConfigDirectory(undefined, env) } : env;
    this.prefix = env.TMUX ? [] : ["-L", `waga-${typeof process.getuid === "function" ? process.getuid() : "user"}`, "-f", "/dev/null"];
  }

  async agents() {
    const { stdout } = await this.nativeRun(["agents", "--json"], { env: this.env });
    const rows = JSON.parse(stdout);
    if (!Array.isArray(rows)) throw fail("CLAUDE_AGENTS_INVALID", "Claude 실행 목록을 확인할 수 없습니다.");
    return rows;
  }

  async history(cwd, executionSettings) {
    const settings = JSON.parse(new ClaudeTitleSync(path.join(path.dirname(defaultClaudeAliasPath(this.env, os.homedir())), "claude-title-sync")).settings());
    const hooks = [{ type: "command", command: shellCommand(process.execPath, [resumeHook]), timeout: 10 }];
    settings.hooks.SessionStart.unshift({ matcher: "resume", hooks });
    settings.hooks.UserPromptSubmit.unshift({ hooks });
    const args = applyClaudeExecutionSettings([], executionSettings);
    args.push("--settings", JSON.stringify(settings));
    const id = `claude-resume:${crypto.randomUUID()}`;
    await this.launch(["--resume", ...args], cwd, id, { picker: true });
    const { stdout } = await this.run([...this.prefix, "display-message", "-p", "-t", interactiveRetainedName(id), "#{window_id}"], { env: this.env });
    return { windowId: stdout.trim() };
  }

  // Called by Claude's native SessionStart hook, before any resumed user turn.
  async adopt(input) {
    if (!uuid.test(input?.session_id ?? "") || !path.isAbsolute(input?.cwd ?? "") || !/^%[0-9]+$/.test(this.env.TMUX_PANE ?? "")) throw interactiveUnavailable();
    const pane = this.env.TMUX_PANE;
    const { stdout } = await this.run([...this.prefix, "display-message", "-p", "-t", pane,
      "#{pane_pid}\t#{@waga_session_id}\t#{@waga_claude_picker}"], { env: this.env });
    const [hostPid, previousId, picker] = stdout.trim().split("\t");
    const pid = await claudeInteractivePid(hostPid);
    if (picker !== "1" || !pid || !previousId || !await claudeInteractiveRegistryMatches(`claude:${input.session_id}`, pid, this.env)) throw interactiveUnavailable();
    const id = `claude:${input.session_id}`;
    if (previousId === id) return;
    const duplicate = (await this.agents()).find(row => row.sessionId === input.session_id && row.pid !== pid);
    if (duplicate) {
      const error = fail("CLAUDE_SESSION_RUNNING", "이미 실행 중인 대화입니다. Dock의 기존 세션으로 접속해 주세요.");
      await this.run([...this.prefix, "display-message", "-t", pane, "-d", "5000", error.message], { env: this.env });
      // Only this newly created picker frontend is ours to close.
      process.kill(pid, "SIGTERM");
      throw error;
    }
    await this.run([...this.prefix, "rename-session", "-t", interactiveRetainedName(previousId), interactiveRetainedName(id)], { env: this.env });
    await this.run([...this.prefix, "set-window-option", "-t", pane, "@waga_session_id", id,
      ";", "set-window-option", "-t", pane, "@waga_project_cwd", input.cwd,
      ";", "set-window-option", "-t", pane, "@waga_interactive", "1"], { env: this.env });
  }

  async restart(session) {
    if (session.provider !== "claude" || session.kind !== "interactive") throw interactiveUnavailable();
    const directory = path.join(path.dirname(defaultClaudeAliasPath(this.env, os.homedir())), "claude-restarts");
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, interactiveRetainedName(session.id));
    const lock = await acquireLock(file);
    try { return await this.#restart(session); }
    finally { await lock.close(); await fs.unlink(file); }
  }

  async #restart(session) {
    await this.verify(session);
    const retained = interactiveRetainedName(session.id);
    // Check the replacement before stopping the original, including PATH changes.
    await this.nativeRun(["--version"], { env: this.env });
    const saved = await this.run([...this.prefix, "display-message", "-p", "-t", retained, "#{WAGA_CLAUDE_LAUNCH}"], { env: this.env });
    const original = JSON.parse(saved.stdout);
    if (!Array.isArray(original) || original.some(arg => typeof arg !== "string") || !["--session-id", "--resume"].includes(original[0])) throw interactiveUnavailable();
    const options = original.slice(original[1]?.startsWith("--") ? 1 : 2);
    const prompt = options.indexOf("--");
    if (prompt >= 0) options.splice(prompt);
    const matches = (await this.agents()).filter(row => row.sessionId === session.sessionId);
    const current = matches.length === 1 && matches[0].pid === session.pid ? matches[0] : null;
    if (!current || current.status !== "idle" || !path.isAbsolute(current.cwd ?? "")) throw fail("CLAUDE_SESSION_BUSY", "작업·승인 대기가 끝난 뒤 F5로 재시작해 주세요.");
    const name = options.indexOf("--name");
    if (typeof current.name === "string" && current.name.trim()) {
      if (name >= 0) options.splice(name, 2);
      options.push("--name", current.name);
    }
    const args = ["--resume", session.sessionId, ...options];
    const view = await this.run([...this.prefix, "display-message", "-p", "-t", retained, "#{window_active_clients}"], { env: this.env });
    if (!/^0\s*$/.test(view.stdout)) throw fail("TMUX_VIEW_IN_USE", "다른 터미널에서 보고 있습니다. 해당 화면을 Dock으로 돌린 뒤 F5를 눌러 주세요.");
    // Keep this window and all its links while the original host exits.
    await this.verify(session);
    await this.run([...this.prefix, "set-window-option", "-t", retained, "remain-on-exit", "on"], { env: this.env });
    try {
      process.kill(session.pid, "SIGTERM");
      for (let attempt = 0; attempt < 100; attempt++) {
        const state = await this.run([...this.prefix, "display-message", "-p", "-t", retained, "#{pane_dead}"], { env: this.env });
        if (state.stdout.trim() === "1") break;
        if (attempt === 99) throw fail("CLAUDE_RESTART_TIMEOUT", "기존 Claude가 종료되지 않았습니다. 중복 실행하지 않았습니다.");
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    } catch (error) {
      await this.run([...this.prefix, "set-window-option", "-t", retained, "remain-on-exit", "off"], { env: this.env });
      throw error;
    }
    await this.run([...this.prefix, "respawn-window", "-k", "-t", retained, "-c", current.cwd,
      "-e", `PATH=${this.env.PATH}`, "-e", `CLAUDE_CONFIG_DIR=${this.env.CLAUDE_CONFIG_DIR ?? ""}`,
      "-e", `WAGA_CLAUDE_LAUNCH=${JSON.stringify(args)}`, "-e", "WAGA_CLAUDE_RESUME=1",
      process.execPath, host, "claude", session.id, "--", "claude",
      ";", "set-window-option", "-t", retained, "remain-on-exit", "off"], { env: this.env });
    for (let attempt = 0; attempt < 100; attempt++) {
      const state = await this.run([...this.prefix, "display-message", "-p", "-t", retained, "#{pane_pid}"], { env: this.env });
      const pid = await claudeInteractivePid(state.stdout.trim());
      if (pid && pid !== session.pid && (await this.agents()).some(row => row.pid === pid && row.sessionId === session.sessionId)) {
        const resumed = { ...session, pid, cwd: current.cwd };
        await this.verify(resumed);
        return resumed;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw fail("CLAUDE_RESTART_TIMEOUT", "Claude 재시작을 확인하지 못했습니다. F3에서 같은 대화를 복구할 수 있습니다.");
  }

  async verify(session) {
    try {
      const { stdout } = await this.run([...this.prefix, "list-panes", "-t", interactiveRetainedName(session.id),
        "-F", "#{pane_pid}\t#{pane_dead}\t#{@waga_session_id}\t#{@waga_interactive}"], { env: this.env });
      const rows = stdout.trimEnd().split("\n");
      const [pid, dead, id, managed] = rows[0].split("\t");
      if (rows.length !== 1 || dead !== "0" || id !== session.id || managed !== "1"
        || !await retainedClaudeViewMatches(pid, { reuseOnly: true, interactivePid: session.pid, interactiveId: session.id }, { env: this.env })) throw interactiveUnavailable();
    } catch { throw interactiveUnavailable(); }
  }

  // Kill the verified window, including all links and legacy remain-on-exit panes.
  async terminate(session) {
    await this.verify(session);
    await this.run([...this.prefix, "kill-window", "-t", interactiveRetainedName(session.id)], { env: this.env });
  }

  async list() {
    // Claude does not publish an agents row until startup trust/import prompts
    // finish. Discover our terminals too so those prompts remain reachable.
    let stdout;
    try { ({ stdout } = await this.run([...this.prefix, "list-panes", "-a", "-F",
      "#{session_name}\t#{window_id}\t#{pane_pid}\t#{pane_dead}\t#{@waga_session_id}\t#{@waga_interactive}"], { env: this.env })); }
    catch { return []; }
    const sessions = new Map();
    for (const line of stdout.trimEnd().split("\n")) {
      const [name, window, hostPid, dead, id, managed] = line.split("\t");
      if (managed !== "1" || dead !== "0" || !/^claude:[0-9a-f-]{36}$/i.test(id)
        || name !== interactiveRetainedName(id) || !/^@[0-9]+$/.test(window)) continue;
      const pid = await claudeInteractivePid(hostPid);
      if (!pid || !await claudeInteractiveRegistryMatches(id, pid, this.env)) continue;
      try {
        const result = await this.run([...this.prefix, "show-options", "-w", "-v", "-t", window, "@waga_project_cwd"], { env: this.env });
        const cwd = result.stdout.replace(/\n$/, "");
        if (!cwd.startsWith("/")) continue;
        sessions.set(id, { id, sessionId: id.slice(7), nativeId: id.slice(7), provider: "claude", kind: "interactive", pid,
          cwd, projectCwd: cwd, name: "Claude CLI 시작", status: "needs-input", updatedAt: 0 });
      } catch { /* A concurrently closed terminal is no longer discoverable. */ }
    }
    return [...sessions.values()];
  }

  async create(args, cwd, sessionId = crypto.randomUUID()) {
    const id = `claude:${sessionId}`;
    await this.launch(["--session-id", sessionId, ...args], cwd, id);
    return { provider: "claude", nativeId: sessionId, sessionId, kind: "interactive" };
  }

  async launch(args, cwd, id, { picker = false } = {}) {
    const retained = interactiveRetainedName(id);
    // tmux executes multiple command arguments directly. The prompt is passed in
    // a per-pane environment value, never interpolated into a shell command.
    try { await this.run([...this.prefix, "new-session", "-d", "-s", retained, "-x", "120", "-y", "40", "-c", cwd,
      "-e", `PATH=${this.env.PATH}`, "-e", `CLAUDE_CONFIG_DIR=${this.env.CLAUDE_CONFIG_DIR ?? ""}`,
      "-e", "WAGA_WAIT_FOR_VISIBLE=0",
      ...(!this.env.TMUX || this.env.WAGA_TMUX_MODE === "isolated" ? ["-e", "CLAUDE_CODE_TMUX_TRUECOLOR=1"] : []),
      "-e", `WAGA_CLAUDE_LAUNCH=${JSON.stringify(args)}`,
      "-e", `WAGA_CLAUDE_RESUME=${args[0] === "--resume" ? "1" : ""}`,
      process.execPath, host, "claude", id, "--", "claude",
      ";", "set-window-option", "-t", retained, "@waga_session_id", id,
      ";", "set-window-option", "-t", retained, "@waga_provider", "claude",
      ";", "set-window-option", "-t", retained, "@waga_interactive", picker ? "0" : "1",
      ";", "set-window-option", "-t", retained, "@waga_claude_picker", picker ? "1" : "0",
      ";", "set-window-option", "-t", retained, "@waga_project_cwd", cwd,
      ";", "set-window-option", "-t", retained, "remain-on-exit", "off"], { env: this.env });
    } catch (error) {
      // A timed-out tmux request may already have launched Claude. Preserve its
      // UUID without retrying, terminating it, or reporting confirmed creation.
      if (!error.killed && error.code !== "ETIMEDOUT") throw error;
      throw Object.assign(new Error(`Claude 생성 여부를 확인하지 못했습니다 (${id}). 목록을 확인하고 중복 생성하지 마세요.`, { cause: error }), {
        code: "CLAUDE_CREATION_UNCONFIRMED", nativeId: id.slice(id.indexOf(":") + 1),
      });
    }
  }
}

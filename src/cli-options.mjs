import { isNativeSessionId } from "./bridge/session-target.mjs";

const COMMANDS = new Set(["update", "host-status", "history", "web-terminal", "web-input-file", "web-file-preview", "plan", "run", "serve", "list", "agents", "send", "ask", "result", "open", "overview", "tmux-agents-view", "doctor", "help"]);
const DEFAULT_WAIT_TIMEOUT_MS = 30 * 60 * 1_000;
const DEFAULT_REPLY_TIMEOUT_MS = 3 * 60 * 1_000;

function invalid(message) {
  return Object.assign(new Error(message), { code: "INVALID_ARGUMENT" });
}

export function parseCliArgs(args) {
  const options = {
    command: "default",
    cwd: null,
    provider: null,
    backend: "auto",
    waitTimeoutMs: DEFAULT_WAIT_TIMEOUT_MS,
    replyTimeoutMs: DEFAULT_REPLY_TIMEOUT_MS,
    untilIdle: false,
    notifyOrigin: false,
    json: false,
  };
  const positional = [];
  let commandSeen = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") { options.command = "help"; commandSeen = true; continue; }
    if (arg === "--version" || arg === "-v") { options.command = "version"; commandSeen = true; continue; }
    if (arg === "--json") { options.json = true; continue; }
    if (arg === "--all") { options.all = true; continue; }
    if (arg === "--observe") { options.observe = true; continue; }
    if (arg === '--async') { options.async = true; continue; }
    if (arg === '--execute') { options.execute = true; continue; }
    if (arg === "--until-idle") { options.untilIdle = true; continue; }
    if (arg === "--notify-origin") { options.notifyOrigin = true; continue; }
    if (["--source", "--host", "--hosts", "--resume", "--port", "--cwd", "--provider", "--backend", "--timeout", "--wait-timeout", "--reply-timeout", "--cursor"].includes(arg)) {
      const value = args[++index];
      if (!value) throw invalid(`${arg} requires a value`);
      if (arg === "--host") options.host = value;
      if (arg === '--source') {
        if (!value.startsWith('/')) throw invalid('--source requires an absolute checkout path');
        options.source = value;
      }
      if (arg === "--hosts") {
        if (!value.startsWith("/")) throw invalid("--hosts requires an absolute path");
        options.hosts = value;
      }
      if (arg === "--resume") options.resume = value;
      if (arg === "--cursor") options.cursor = value;
      if (arg === "--cwd") options.cwd = value;
      if (arg === "--provider") options.provider = value;
      if (arg === "--backend") options.backend = value;
      if (arg === "--port") {
        if (!/^\d+$/.test(value) || Number(value) > 65535) throw invalid("--port must be between 0 and 65535");
        options.port = Number(value);
      }
      if (["--timeout", "--wait-timeout", "--reply-timeout"].includes(arg)) {
        const seconds = Number(value);
        if (!Number.isFinite(seconds) || seconds <= 0) throw invalid(`${arg} must be a positive number of seconds`);
        const milliseconds = Math.ceil(seconds * 1_000);
        if (!Number.isSafeInteger(milliseconds)) throw invalid(`${arg} is too large`);
        if (arg === "--timeout" || arg === "--wait-timeout") options.waitTimeoutMs = milliseconds;
        if (arg === "--timeout" || arg === "--reply-timeout") options.replyTimeoutMs = milliseconds;
      }
      continue;
    }
    if (arg.startsWith("-")) throw invalid(`Unknown option: ${arg}`);
    if (!commandSeen && COMMANDS.has(arg)) {
      options.command = arg === "agents" ? "list" : arg;
      commandSeen = true;
    } else positional.push(arg);
  }

  if (options.command === "default" && (options.json || options.provider)) options.command = "list";
  if (options.command === "serve") options.port ??= 4317;
  if (options.host && !["update", "list", "send", "ask", "result"].includes(options.command)) throw invalid("--host is only valid for update, list, send, ask and result");
  if (options.host && options.notifyOrigin) throw invalid("--notify-origin cannot use a local Claude socket across PCs; use result --host instead");
  if (options.all && options.command !== 'update') throw invalid('--all is only valid for update');
  if (options.source && options.command !== 'update') throw invalid('--source is only valid for update');
  if (options.command === 'update' && options.host && options.all) throw invalid('update cannot combine --host HOST_ID and --all');
  if (options.hosts && !options.host && !["default", "overview", "update"].includes(options.command)) throw invalid("--hosts is only valid for the interactive dock or with --host");
  if (args.includes("--port") && options.command !== "serve") throw invalid("--port is only valid for serve");
  if (options.provider && !["claude", "codex"].includes(options.provider)) throw invalid(`Unknown provider: ${options.provider}`);
  if (!["auto", "direct", "tmux"].includes(options.backend)) throw invalid(`Unknown backend: ${options.backend}`);
  if (options.backend !== "auto" && options.command !== "default") throw invalid("--backend is only valid for the interactive dock");
  if (options.untilIdle && options.command !== "ask") throw invalid("--until-idle is only valid for ask");
  if (options.async && options.command !== 'ask') throw invalid('--async is only valid for ask');
  if (options.notifyOrigin && options.command !== "ask") throw invalid("--notify-origin is only valid for ask");
  if (options.resume && options.command !== "run") throw invalid("--resume is only valid for run");
  if (options.execute && options.command !== 'plan') throw invalid('--execute is only valid for plan');
  if (options.cursor && (options.command !== "history" || options.cursor.length > 4096)) throw invalid("--cursor requires history and an opaque cursor of at most 4096 characters");
  if (options.observe && options.command !== "web-terminal") throw invalid("--observe requires web-terminal");
  if (options.command === "web-terminal") {
    options.target = positional.shift();
    if (!isNativeSessionId(options.target) || positional.length) throw invalid("web-terminal requires an exact native session ID");
  } else if (options.command === "web-file-preview") {
    [options.target, options.file] = positional;
    if (positional.length !== 2 || !isNativeSessionId(options.target) || !options.file.startsWith("/")) {
      throw invalid("web-file-preview requires an exact native session ID and an absolute file path");
    }
  } else if (options.command === "history") {
    options.target = positional.shift();
    if (!/^(claude|codex):[^\s\x00-\x1f\x7f]{1,256}$/.test(options.target ?? "") || positional.length) throw invalid("history requires a full provider-prefixed session ID");
  } else if (options.command === 'plan') {
    options.target = positional.shift(); options.manifest = positional.shift();
    if (!/^(claude|codex):.+$/.test(options.target ?? '') || positional.length) throw invalid('plan requires a full provider-prefixed session ID and an optional plan JSON file');
    if (options.execute && !options.manifest) throw invalid('--execute requires a plan JSON file');
  } else if (options.command === "run") {
    options.manifest = positional.shift();
    if (!options.manifest || positional.length) throw invalid("run requires one workflow JSON file");
    if (options.resume && !/^[0-9a-f-]{36}$/.test(options.resume)) throw invalid("--resume requires a run ID");
  } else if (["send", "ask"].includes(options.command)) {
    options.target = positional.shift();
    options.message = positional.join(" ").trim();
    if (!options.target || !options.message) throw invalid(`${options.command} requires a target and message`);
  } else if (options.command === "result") {
    options.requestId = positional.shift();
    if (!options.requestId || positional.length) throw invalid("result requires one request ID");
  } else if (options.command === "open") {
    options.provider = positional.shift() ?? options.provider;
    if (!options.provider) throw invalid("open requires claude or codex");
    if (!['claude', 'codex'].includes(options.provider)) throw invalid(`Unknown provider: ${options.provider}`);
    if (positional.length) throw invalid(`Unexpected argument: ${positional[0]}`);
  } else if (options.command === "tmux-agents-view") {
    options.windowId = positional.shift();
    if (!/^@[0-9]+$/.test(options.windowId ?? "") || positional.length) throw invalid("tmux-agents-view requires one tmux window id");
  } else if (positional.length) throw invalid(`Unexpected argument: ${positional[0]}`);
  return options;
}

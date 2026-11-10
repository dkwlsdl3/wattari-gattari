import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import * as pty from "node-pty";
import { ClaudeInteractive, interactiveRetainedName } from "../src/providers/claude-interactive.mjs";

const exec = promisify(execFile);
const hasTmux = spawnSync("tmux", ["-V"], { stdio: "ignore" }).status === 0;
async function eventually(check) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw Error("Disposable Claude did not become ready");
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "waga-proof-resume-"));
  const config = path.join(root, "config");
  fs.mkdirSync(path.join(config, "sessions"), { recursive: true });
  const env = { ...process.env, TMUX: "proof", PATH: `${root}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: config, XDG_STATE_HOME: path.join(root, "state") };
  const prefix = ["-S", path.join(root, "tmux.sock"), "-f", "/dev/null"];
  // Real tmux and host. This stand-in exposes the native JSON registry and
  // invokes the actual per-launch hook with native SessionStart input.
  fs.writeFileSync(path.join(root, "claude"), `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const { execSync } = require('node:child_process');
const args = process.argv.slice(2), directory = path.join(process.env.CLAUDE_CONFIG_DIR, 'sessions');
if (args[0] === '--version') { console.log('proof-version'); process.exit(0); }
if (args[0] === 'agents') {
  console.log(JSON.stringify(fs.readdirSync(directory).map(f => JSON.parse(fs.readFileSync(path.join(directory,f))))));
  process.exit(0);
}
const registry = path.join(directory, process.pid + '.json');
const record = path.join(${JSON.stringify(root)}, process.pid + '.invocation.json');
fs.writeFileSync(record, JSON.stringify({pid:process.pid,args,cwd:process.cwd()}));
let id = args[1]?.startsWith('--') ? null : args[1];
function register() { fs.writeFileSync(registry, JSON.stringify({ pid:process.pid, sessionId:id, cwd:process.cwd(), kind:'interactive', entrypoint:'cli', name:'waga-proof-resume', status:'idle' })); }
if (id) register();
process.on('SIGTERM', () => { fs.rmSync(registry,{force:true}); process.exit(0); });
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const selected = JSON.parse(line); id = selected.sessionId; process.chdir(selected.cwd); register();
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  const command = settings.hooks.SessionStart.find(h => h.matcher === 'resume').hooks[0].command;
  execSync(command, { input:JSON.stringify({hook_event_name:'SessionStart',session_id:id,cwd:process.cwd(),source:'resume'}), env:process.env });
});
`, { mode: 0o700 });
  const call = async args => ({ ...await exec("tmux", [...prefix, ...args], { env, encoding: "utf8", timeout: 5000 }), code: 0 });
  const cli = new ClaudeInteractive({ env, run: call });
  t.after(() => {
    spawnSync("tmux", [...prefix, "kill-server"], { stdio: "ignore", timeout: 5000 });
    fs.rmSync(root, { recursive: true, force: true });
  });
  const row = async id => (await cli.agents()).find(row => row.sessionId === id);
  const session = row => ({ ...row, id: `claude:${row.sessionId}`, nativeId: row.sessionId, provider: "claude" });
  return { root, config, env, cli, call, row, session, prefix };
}

test("F3 binds native history UUID; verified reconnect and F5 retain that identity without replaying a prompt", { skip: !hasTmux, timeout: 20_000 }, async t => {
  const f = fixture(t), id = crypto.randomUUID();
  const selectedCwd = f.root;
  const picker = await f.cli.history(f.root, { permissionMode: "acceptEdits" });
  assert.deepEqual(await f.cli.list(), [], "an unselected picker is not a new conversation");
  await f.call(["send-keys", "-t", picker.windowId, "-l", JSON.stringify({ sessionId: id, cwd: selectedCwd })]);
  await f.call(["send-keys", "-t", picker.windowId, "Enter"]);
  const selected = await eventually(async () => (await f.cli.list()).find(s => s.sessionId === id));
  assert.equal(selected.cwd, selectedCwd);
  await f.cli.verify(selected);
  const retained = interactiveRetainedName(selected.id);
  assert.equal((await f.call(["display-message", "-p", "-t", retained, "#{window_id}"])).stdout.trim(), picker.windowId);
  const resumed = await f.cli.restart(selected);
  assert.equal(resumed.id, selected.id);
  assert.notEqual(resumed.pid, selected.pid);
  const invocation = JSON.parse(fs.readFileSync(path.join(f.root, `${resumed.pid}.invocation.json`)));
  assert.equal(invocation.cwd, selectedCwd);
  assert.deepEqual(invocation.args.slice(0, 2), ["--resume", id]);
  assert.equal(invocation.args[invocation.args.indexOf("--permission-mode") + 1], "acceptEdits");
  await f.cli.verify(resumed);
  // Selecting this active UUID in a second picker closes only the new frontend.
  const second = await f.cli.history(f.root);
  await f.call(["send-keys", "-t", second.windowId, "-l", JSON.stringify({ sessionId: id, cwd: selectedCwd })]);
  await f.call(["send-keys", "-t", second.windowId, "Enter"]);
  await eventually(async () => (await f.call(["display-message", "-p", "-t", second.windowId, "#{window_id}"])).stdout.trim() !== second.windowId);
  assert.equal((await f.cli.agents()).filter(s => s.sessionId === id).length, 1);
  await f.cli.verify(resumed);
  assert.equal((await f.row(id)).pid, resumed.pid);
});

test("F5 preserves launch options and rejects busy, observed, external and concurrent restarts", { skip: !hasTmux, timeout: 20_000 }, async t => {
  const f = fixture(t), id = crypto.randomUUID();
  await f.cli.create(["--name", "waga-proof-original", "--model", "sonnet", "--permission-mode", "acceptEdits", "--", "do not repeat this prompt"], f.root, id);
  let session = f.session(await eventually(() => f.row(id)));
  const registry = path.join(f.config, "sessions", `${session.pid}.json`);
  fs.writeFileSync(registry, JSON.stringify({ ...await f.row(id), status: "working" }));
  await assert.rejects(f.cli.restart(session), { code: "CLAUDE_SESSION_BUSY" });
  assert.doesNotThrow(() => process.kill(session.pid, 0));
  fs.writeFileSync(registry, JSON.stringify({ ...await f.row(id), status: "idle", name: "waga-proof-renamed" }));
  const terminal = pty.spawn("tmux", [...f.prefix, "attach-session", "-t", interactiveRetainedName(session.id)], { name: "xterm-256color", cols: 120, rows: 40, cwd: f.root, env: f.env });
  terminal.onData(() => {});
  const exited = new Promise(resolve => terminal.onExit(resolve));
  t.after(() => { try { terminal.kill(); } catch {} });
  await eventually(async () => (await f.call(["display-message", "-p", "-t", interactiveRetainedName(session.id), "#{window_active_clients}"])).stdout.trim() === "1");
  await assert.rejects(f.cli.restart(session), { code: "TMUX_VIEW_IN_USE" });
  terminal.kill("SIGHUP"); await exited;
  await assert.rejects(f.cli.restart({ ...session, pid: process.pid }), { code: "CLAUDE_INTERACTIVE_UNAVAILABLE" });
  const results = await Promise.allSettled([f.cli.restart(session), f.cli.restart(session)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected").reason.code, "EBUSY");
  session = results.find(r => r.status === "fulfilled").value;
  const invocation = JSON.parse(fs.readFileSync(path.join(f.root, `${session.pid}.invocation.json`)));
  assert.deepEqual(invocation.args, ["--resume", id, "--model", "sonnet", "--permission-mode", "acceptEdits", "--name", "waga-proof-renamed"]);
  await f.cli.verify(session);
  const missing = new ClaudeInteractive({ env: f.env, run: f.call, nativeRun: async () => { throw Object.assign(Error("missing Claude"), { code: "ENOENT" }); } });
  await assert.rejects(missing.restart(session), { code: "ENOENT" });
  await f.cli.verify(session);
});

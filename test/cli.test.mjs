import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import test from "node:test";
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { runCli } from "../src/cli.mjs";
import { remoteCommand } from "../src/global-hosts.mjs";

function output() { let value = ""; return { write(chunk) { value += chunk; }, get value() { return value; } }; }

test('public waga launcher uses the managed installation while explicit source commands remain available', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'waga-proof-launcher-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const managed = path.join(root, '.local/share/wattari-gattari/waga');
  fs.mkdirSync(path.dirname(managed), { recursive: true });
  fs.writeFileSync(managed, `#!${process.execPath}\nconsole.log(JSON.stringify(process.argv.slice(2)));`, { mode: 0o700 });
  const source = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const publicBin = path.join(root, 'waga');
  fs.symlinkSync(source, publicBin);
  const env = { ...process.env, HOME: root };
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [publicBin, '--version', '--json'], { env })), ['--version', '--json']);
  const direct = JSON.parse(execFileSync(process.execPath, [source, '--version', '--json'], { env }));
  assert.equal(direct.root, null);
  fs.rmSync(managed);
  assert.equal(JSON.parse(execFileSync(process.execPath, [publicBin, '--version', '--json'], { env })).root, null);
});

test('update without a selector updates local and all registered PCs, including an empty registry', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'waga-proof-update-all-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'hosts.json');
  const host = { id: 'home', name: 'Home', ssh: 'home-wsl', command: '/old/waga' };
  for (const hosts of [[host], []]) {
    fs.writeFileSync(file, JSON.stringify({ version: 1, local: { id: 'here', name: 'Here' }, hosts }));
    const stdout = output(), stderr = output();
    const code = await runCli(['update', '--source', root, '--hosts', file, '--json'], { stdout, stderr,
      hostUpdater: async (targets, options) => {
        assert.deepEqual(targets, hosts); assert.equal(options.local, true);
        assert.equal(options.source, root);
        return [{ id: 'local', local: true, state: 'current', revision: 'a'.repeat(40) }];
      } });
    assert.equal(code, 0, stderr.value);
    assert.equal(JSON.parse(stdout.value).results[0].local, true);
  }
});

test("remote ask uses the owning PC cwd, exact target, receipt and timeouts without calling the local bridge", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "waga-proof-remote-cli-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const host = { id: "home", name: "Home", ssh: "home-wsl", command: "waga" };
  const file = path.join(root, "hosts.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, local: { id: "work", name: "Work" }, hosts: [host] }));
  const stdout = output(), stderr = output();
  let calls = 0;
  const args = ["ask", "claude:exact-id", "한글 인계 ' $(text)\n둘째 줄", "--cwd", "/remote/only/path", "--async", "--json", "--wait-timeout", "4", "--reply-timeout", "8"];
  const code = await runCli([...args, "--host", "home", "--hosts", file], { stdout, stderr, bridge: { discover() { throw Error("local bridge must not run"); } },
    remoteRunner: async (spec, streams) => {
      calls++;
      assert.deepEqual(spec, remoteCommand(host, { args: ["ask", args[1], args[2], "--cwd", "/remote/only/path", "--json", "--async", "--wait-timeout", "4", "--reply-timeout", "8"] }));
      assert.equal(streams.stdout, stdout);
      streams.stdout.write('{"delivery":"local-queued","requestId":"remote-request"}\n');
      return 0;
    } });
  assert.equal(code, 0);
  assert.equal(calls, 1);
  assert.equal(JSON.parse(stdout.value).requestId, "remote-request");
  assert.equal(stderr.value, "");
  assert.equal(await runCli(["send", "codex:id", "hi", "--host", "home", "--hosts", file], { stdout: output(), stderr,
    remoteRunner: async () => { calls++; return 255; } }), 255);
  assert.equal(calls, 2, "an uncertain SSH result is not retried");
  assert.match(stderr.value, /자동 재전송하지 않았습니다/);
});

test('update routes locally to the selected registered PC and persists its fixed launcher', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'waga-proof-update-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'hosts.json'), stdout = output();
  const host = { id: 'home', name: 'Home', ssh: 'home-wsl', command: '/old/waga' };
  fs.writeFileSync(file, JSON.stringify({ version: 1, local: { id: 'here', name: 'Here' }, hosts: [host] }));
  const code = await runCli(['update', '--host', 'home', '--hosts', file, '--json'], { stdout, stderr: output(),
    bridge: { discover() { throw Error('must not use a local provider'); } },
    hostUpdater: async hosts => {
      assert.deepEqual(hosts, [host]);
      return [{ id: 'home', state: 'updated', revision: 'a'.repeat(40), command: '/stable/waga', node: '/node', previous: { command: host.command, ssh: host.ssh } }];
    } });
  assert.equal(code, 0);
  assert.equal(JSON.parse(stdout.value).results[0].state, 'updated');
  assert.equal(JSON.parse(fs.readFileSync(file)).hosts[0].command, '/stable/waga');
});

test('host status exposes release information even when no provider can be discovered', async () => {
  const stdout = output();
  assert.equal(await runCli(['host-status', '--json'], { stdout, stderr: output(), bridge: { discover: async () => { throw Error('no providers'); } } }), 0);
  const status = JSON.parse(stdout.value);
  assert.equal(status.sessions, null);
  assert.match(status.warnings[0].message, /no providers/);
  assert.equal(typeof status.release.runningRevision, 'string');
  assert.ok(Array.isArray(status.release.docks));
  assert.equal(status.renameSession, true);
  assert.equal(status.codexHistory, true);
  assert.equal(status.webHistory, true);
});

test("history reads the exact native session and forwards the opaque cursor", async () => {
  const wanted = { id: "codex:exact", name: "Same name" };
  const other = { id: "codex:other", name: wanted.name };
  const page = { messages: [{ id: "answer", role: "assistant", text: "answer" }], nextCursor: "next" };
  const stdout = output(), stderr = output();
  const bridge = {
    discover: async () => ({ sessions: [other, wanted] }),
    history: async (session, options) => {
      assert.equal(session, wanted);
      assert.deepEqual(options, { cursor: "opaque", activities: true });
      return page;
    },
  };
  assert.equal(await runCli(["history", wanted.id, "--cursor", "opaque"], { bridge, stdout, stderr }), 0);
  assert.deepEqual(JSON.parse(stdout.value), { ...page, sessionId: wanted.id });
  assert.equal(await runCli(["history", "codex:missing"], { bridge, stdout: output(), stderr }), 1);
});

test("CLI errors and JSON replies preserve exit codes and stdout/stderr separation", async () => {
  const stdout = output();
  const stderr = output();
  let submissions = 0;
  const bridge = { send: async () => { submissions++; throw Object.assign(new Error("send failed"), { code: "SEND_FAILED" }); } };
  assert.equal(await runCli(["send", "codex:x", "hello"], { bridge, stdout, stderr }), 1);
  assert.equal(submissions, 1);
  assert.equal(stdout.value, "");
  assert.equal(stderr.value, "SEND_FAILED: send failed\n");
  const json = output();
  const warnings = [{ provider: "claude", message: "unavailable" }];
  assert.equal(await runCli(["list", "--json"], { stdout: json, stderr: output(), bridge: { discover: async () => ({ sessions: [], warnings }) } }), 0);
  assert.deepEqual(JSON.parse(json.value), { sessions: [], warnings });
  assert.equal(await runCli(["ask"], { stdout, stderr, bridge }), 2);
  assert.equal(submissions, 1);
});

test("text list neutralizes terminal controls and embedded field separators", async () => {
  const stdout = output();
  const row = { id: "codex:proof", status: "idle", name: "name\x1b[2J\tforged\nrow", cwd: "/tmp" };
  await runCli(["list"], { stdout, stderr: output(), bridge: { discover: async () => ({ sessions: [row], warnings: [] }) } });
  assert.equal(stdout.value.split("\n").length, 2);
  assert.equal(stdout.value.trimEnd().split("\t").length, 4);
  assert.doesNotMatch(stdout.value, /\x1b/);
  const json = output();
  await runCli(["list", "--json"], { stdout: json, stderr: output(), bridge: { discover: async () => ({ sessions: [row], warnings: [] }) } });
  assert.equal(JSON.parse(json.value).sessions[0].name, row.name);
});

test("help explains that cwd filtering is optional for the global dock", async () => {
  const stdout = output();
  assert.equal(await runCli(["--help"], { stdout, stderr: output(), bridge: {} }), 0);
  assert.match(stdout.value, /waga \[--cwd PATH\] \[--backend auto\|direct\|tmux\]/);
  assert.match(stdout.value, /global dock/);
  assert.match(stdout.value, /ask returns the request's answer, independent of session idle/);
  assert.match(stdout.value, /--until-idle is accepted for compatibility/);
});

test("list renders provider-prefixed ids", async () => {
  const stdout = output();
  const bridge = { async discover() { return { sessions: [{ id: "claude:1", status: "idle", name: "proof", cwd: "/tmp" }], warnings: [] }; } };
  assert.equal(await runCli([], { stdout, stderr: output(), bridge }), 0);
  assert.match(stdout.value, /^claude:1\tidle\tproof\t\/tmp/);
});

test("bare CLI opens the dock on an interactive terminal", async () => {
  const stdout = output();
  stdout.isTTY = true;
  const stdin = { isTTY: true };
  let seen;
  const dock = async (options) => { seen = options; return { code: 4 }; };
  const orderStore = {};
  const settingsStore = {};
  assert.equal(await runCli([], { stdin, stdout, stderr: output(), bridge: {}, dock, orderStore, settingsStore }), 4);
  assert.equal(seen.cwd, path.resolve(process.cwd()));
  assert.equal(seen.filterCwd, null);
  assert.equal(seen.backend, "auto");
  assert.equal(seen.orderStore, orderStore);
  assert.equal(seen.settingsStore, settingsStore);
});

test("interactive CLI filters the dock only when cwd is explicit", async () => {
  const stdout = output();
  stdout.isTTY = true;
  const stdin = { isTTY: true };
  let seen;
  const dock = async (options) => { seen = options; return { code: 0 }; };
  assert.equal(await runCli(["--cwd", "/tmp", "--backend", "direct"], { stdin, stdout, stderr: output(), bridge: {}, dock }), 0);
  assert.equal(seen.cwd, path.resolve("/tmp"));
  assert.equal(seen.filterCwd, path.resolve("/tmp"));
  assert.equal(seen.backend, "direct");
});

test("bare CLI keeps the text list when output is not interactive", async () => {
  const stdout = output();
  const bridge = { async discover() { return { sessions: [], warnings: [] }; } };
  assert.equal(await runCli([], { stdin: { isTTY: false }, stdout, stderr: output(), bridge }), 0);
  assert.equal(stdout.value, "");
});

test("internal overview delegates to the dashboard", async () => {
  const stdin = { isTTY: true };
  const stdout = output();
  stdout.isTTY = true;
  let seen;
  const overview = async (options) => { seen = options; return 6; };
  const orderStore = {};
  assert.equal(await runCli(["overview", "--cwd", "/tmp"], {
    stdin, stdout, stderr: output(), bridge: {}, overview, orderStore,
  }), 6);
  assert.equal(seen.filterCwd, path.resolve("/tmp"));
  assert.equal(seen.orderStore, orderStore);
});

test("internal overview discovers all projects without an explicit cwd", async () => {
  const stdin = { isTTY: true };
  const stdout = output();
  stdout.isTTY = true;
  let seen;
  const overview = async (options) => { seen = options; return 0; };
  assert.equal(await runCli(["overview"], { stdin, stdout, stderr: output(), bridge: {}, overview }), 0);
  assert.equal(seen.filterCwd, null);
  assert.equal(seen.defaultCwd, path.resolve(process.cwd()));
});

test("text list keeps provider warnings off stdout", async () => {
  const stdout = output();
  const stderr = output();
  const bridge = { async discover() { return { sessions: [{ id: "codex:1", status: "idle", name: "ok", cwd: "/tmp" }], warnings: [{ provider: "claude", message: "offline" }] }; } };
  assert.equal(await runCli([], { stdout, stderr, bridge }), 0);
  assert.doesNotMatch(stdout.value, /warning/);
  assert.match(stderr.value, /warning\tclaude\toffline/);
});

test("ask prints exactly the peer reply", async () => {
  const stdout = output();
  const stderr = output();
  const bridge = { async ask(target, message, options) {
    assert.equal(target, "codex:x");
    assert.equal(message, "ping");
    assert.equal(options.waitTimeoutMs, 1000);
    assert.equal(options.replyTimeoutMs, 1000);
    assert.equal(options.untilIdle, true);
    options.onProgress({ state: "waiting", target: "codex:x" });
    options.onProgress({ state: "submitted", target: "codex:x" });
    return { reply: "PONG" };
  } };
  assert.equal(await runCli(["ask", "codex:x", "ping", "--timeout", "1", "--until-idle"], { stdout, stderr, bridge }), 0);
  assert.equal(stdout.value, "PONG\n");
  assert.match(stderr.value, /status\twaiting\tcodex:x/);
  assert.match(stderr.value, /status\tsubmitted\tcodex:x/);
});

test("ask notifies its Claude origin when its request answer arrives", async () => {
  const stdout = output();
  const stderr = output();
  const notices = [];
  const origin = "claude:11111111-1111-1111-1111-111111111111";
  const bridge = { async ask(_target, _message, options) {
    await options.onReply("ANSWER", { requestId: "request-1", target: "claude:peer" });
    assert.deepEqual(notices, [{ origin, requestId: "request-1", target: "claude:peer", reply: "ANSWER" }]);
    return { reply: "ANSWER" };
  } };
  assert.equal(await runCli(["ask", "claude:peer", "question", "--until-idle", "--notify-origin"], {
    bridge, stdout, stderr, origin, originNotifier: async notice => { notices.push(notice); },
  }), 0);
  assert.equal(stdout.value, "ANSWER\n");
  assert.match(stderr.value, /origin-notified\tclaude:11111111-1111-1111-1111-111111111111\trequest-1/);
  assert.equal(await runCli(["ask", "claude:peer", "question", "--notify-origin"], {
    bridge, stdout: output(), stderr: output(), origin: null,
  }), 2);
});

test("open delegates to the native Agents command", async () => {
  let seen;
  const code = await runCli(["open", "codex"], { stdout: output(), stderr: output(), bridge: {}, launcher: async (provider, options) => { seen = [provider, options.cwd]; return { code: 7 }; } });
  assert.equal(code, 7);
  assert.deepEqual(seen, ["codex", path.resolve(process.cwd())]);
});

test("internal tmux Agents command delegates the source window", async () => {
  let seen;
  const code = await runCli(["tmux-agents-view", "@7"], {
    stdout: output(), stderr: output(), bridge: {},
    tmuxAgentsView: async (windowId) => { seen = windowId; return { code: 0 }; },
  });
  assert.equal(code, 0);
  assert.equal(seen, "@7");
});

test("run delegates only to explicit workflow runtime and preserves failure status", async () => {
  const stdout = output(), stderr = output();
  let invoked = false;
  assert.equal(await runCli(["run", "workflow.json"], { stdout, stderr, workflowRuntime: async file => { invoked = true; assert.equal(file, path.resolve("workflow.json")); return { state: "review_required" }; } }), 0);
  assert.equal(invoked, true); assert.equal(stdout.value, "review_required\n");
  assert.equal(await runCli(["run", "workflow.json"], { stdout, stderr, workflowRuntime: async () => ({ state: "needs-replan" }) }), 2);
  assert.equal(await runCli(["run", "workflow.json"], { stdout, stderr, workflowRuntime: async () => { throw new Error("explicit failure"); } }), 1);
  assert.match(stderr.value, /explicit failure/);
});

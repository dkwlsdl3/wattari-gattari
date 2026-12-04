import assert from "node:assert/strict";
import crypto from "node:crypto";
import { once } from "node:events";
import { WebSocket } from "ws";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { startWebServer, serveWeb } from "../src/web-server.mjs";
import { SessionBridge } from "../src/session-bridge.mjs";
import { RequestStore } from "../src/request-store.mjs";
import { runCli } from "../src/cli.mjs";
import { WebAppearanceStore } from "../src/web-appearance-store.mjs";
import { WorkStore } from "../src/work-store.mjs";
import { codexConversationItem } from "../src/session-history.mjs";

const id = "codex:11111111-1111-4111-8111-111111111111";
const session = { id, provider: "codex", nativeId: id.slice(6), sessionId: id.slice(6),
  name: "waga-proof-web", cwd: "/tmp/waga-proof-web", status: "idle", socketPath: "/private/native.sock" };
const tick = () => new Promise(resolve => setImmediate(resolve));

test("conversation stream pushes native updates without a poll and releases its watcher on disconnect", async t => {
  let changed, stopped = 0, text = "first";
  const f = await fixture(t, { watchHistory: async (row, options) => {
    assert.equal(row.id, id); changed = options.onChange; return () => { stopped++; };
  }, history: async (row, options) => {
    assert.equal(options.activities, true);
    return { messages: [{ id: "live", role: "assistant", text }], nextCursor: null };
  } });
  const abort = new AbortController(); t.after(() => abort.abort());
  const response = await fetch(`${f.web.origin}/api/sessions/${encodeURIComponent(id)}/events`, { headers: { Cookie: f.cookie }, signal: abort.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  const reader = response.body.getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  assert.match(await read(), /first/);
  text = "second"; changed();
  assert.match(await read(), /second/);
  abort.abort(); await reader.cancel().catch(() => {});
  for (let i = 0; i < 20 && !stopped; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(stopped, 1);
});

async function fixture(t, overrides = {}, options = {}) {
  const bridge = { discover: async () => ({ sessions: [session], warnings: [] }),
    preview: async () => ({ input: "<script>alert(1)</script>", output: "답변", limited: true }),
    recentRequests: async () => ({ records: [], limited: false }), ...overrides };
  const web = await startWebServer({ bridge, port: 0, ...options });
  t.after(() => web.close());
  const request = (route, value, headers = {}) => fetch(`${web.origin}${route}`, {
    ...(value === undefined ? {} : { method: "POST", body: JSON.stringify(value), headers: { "Content-Type": "application/json", Origin: web.origin, ...headers } }),
    ...(value === undefined ? { headers } : {}),
  });
  const auth = await request("/api/auth", { token: web.url.split("#")[1] });
  const cookie = auth.headers.get("set-cookie").split(";", 1)[0];
  return { web, request, get: route => request(route, undefined, { Cookie: cookie }),
    post: (route, value, headers = {}) => request(route, value, { Cookie: cookie, ...headers }), cookie };
}

test("conversation search publishes partial results and locates older messages on the owning PC", async t => {
  const previousPage = Promise.withResolvers();
  t.after(() => previousPage.resolve());
  const remote = { id: "work-pc", name: "Work PC", ssh: "user@work-pc", command: "waga" };
  const latest = { id: "recent", role: "assistant", text: "현재 오라클 마이그레이션 작업 결과" };
  const older = { id: "shared-id", role: "user", text: "예전 오라클 마이그레이션 작업은 어땠나요?" };
  const remoteRow = { id: older.id, role: "assistant", text: "원격 오라클 마이그레이션 완료" };
  const f = await fixture(t, { history: async (_session, { cursor }) => {
    if (!cursor) return { messages: [latest], nextCursor: "older" };
    assert.equal(cursor, "older");
    await previousPage.promise;
    return { messages: [older], nextCursor: null };
  } }, {
    readHosts: () => ({ local: { id: "local", name: "Local" }, hosts: [remote] }),
    remoteQuery: async () => ({ sessions: [session], webHistory: true }),
    remoteHistory: async () => ({ messages: [remoteRow], nextCursor: null }),
  });
  const search = (q, scope) => `/api/conversation-search?${new URLSearchParams({ q, scope, sessionId: id })}`;
  const read = async (q, scope, ready) => {
    const timeout = AbortSignal.timeout(2_000);
    while (true) {
      timeout.throwIfAborted();
      const response = await f.get(search(q, scope));
      assert.equal(response.status, 200);
      const page = await response.json();
      if (ready(page)) return page;
      await tick();
    }
  };
  assert.equal((await f.request(search("오라클", "current"))).status, 401);
  const partial = await read("오라클", "current", page => page.results.length > 0);
  assert.equal(partial.pending, 1);
  assert.deepEqual(partial.results.map(row => row.id), [latest.id]);
  previousPage.resolve();
  const local = await read("그레이션 예전", "current", page => !page.pending);
  assert.deepEqual(local.results.map(row => [row.id, row.role]), [[older.id, "user"]]);
  const all = await read("오라클", "all", page => !page.pending && page.results.length === 3);
  assert.deepEqual(all.results.filter(row => row.id === older.id).map(row => row.sessionId).sort(), [id, `${remote.id}/${id}`].sort());
  const locate = target => `/api/conversation-search/locate?${new URLSearchParams({ sessionId: target, messageId: older.id })}`;
  assert.deepEqual((await (await f.get(locate(id))).json()).messages, [older]);
  assert.deepEqual((await (await f.get(locate(`${remote.id}/${id}`))).json()).messages, [remoteRow]);
});

test("search finds a sent TXT body and locates the native user message", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "waga-web-message-file-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const messages = [];
  const f = await fixture(t, { history: async () => ({ messages, nextCursor: null }) }, {
    attachmentsDirectory: path.join(root, "attachments"),
    readHosts: () => ({ local: { id: "local", name: "Local PC" }, hosts: [] }),
  });
  const marker = "원문검색고유표식";
  const body = "긴 원문\n".repeat(3500) + marker;
  const upload = await fetch(f.web.origin + "/api/message-file", {
    method: "POST", headers: { Cookie: f.cookie, Origin: f.web.origin, "Content-Type": "application/octet-stream" }, body,
  });
  assert.equal(upload.status, 201);
  const { path: filename, deliveryText } = await upload.json();
  assert.equal(await fs.readFile(filename, "utf8"), body);
  const row = { id: "sent-txt", role: "user", text: deliveryText };
  const mentioned = { id: "mentioned-txt", role: "user", text: `이전에 받은 파일 경로는 ${filename}입니다.` };
  messages.push(row, mentioned);
  for (const scope of ["current", "all"]) {
    const route = `/api/conversation-search?${new URLSearchParams({ q: marker, scope, sessionId: id })}`;
    const timeout = AbortSignal.timeout(2_000);
    let page;
    do {
      timeout.throwIfAborted();
      const response = await f.get(route);
      assert.equal(response.status, 200);
      page = await response.json();
    } while (page.pending);
    assert.deepEqual(page.results.map(result => [result.sessionId, result.id]), [[id, row.id]]);
  }
  const locate = `/api/conversation-search/locate?${new URLSearchParams({ sessionId: id, messageId: row.id })}`;
  assert.deepEqual((await (await f.get(locate)).json()).messages, [row, mentioned]);
});

test("server drafts survive a different web origin and reject a stale save", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "waga-web-drafts-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const options = { attachmentsDirectory: path.join(root, "attachments") };
  const first = await fixture(t, {}, options), second = await fixture(t, {}, options);
  const route = `/api/sessions/${encodeURIComponent(id)}/draft`;
  const save = (f, revision, body) => fetch(f.web.origin + route, {
    method: "POST", headers: { Cookie: f.cookie, Origin: f.web.origin, "Content-Type": "application/octet-stream",
      "X-Waga-Draft-Revision": revision }, body,
  });
  assert.equal((await first.request(route)).status, 401);
  assert.deepEqual(await (await first.get(route)).json(), { revision: "new", text: "" });
  const long = "a".repeat(6_000_000) + "끝";
  const saved = await save(first, "new", long);
  assert.equal(saved.status, 200);
  const { revision } = await saved.json();
  const restored = await (await second.get(route)).json();
  assert.equal(restored.revision, revision);
  assert.ok(restored.text === long);
  assert.equal((await save(second, "new", "이전 창의 초안")).status, 409);
  assert.equal((await save(second, revision, "")).status, 200);
  const cleared = await (await first.get(route)).json();
  assert.equal(cleared.text, "");
  assert.notEqual(cleared.revision, "new");
  assert.equal((await save(first, revision, long)).status, 409);
});

test("attachment and registered raster previews return exact bytes through authenticated paths", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "waga-web-attachment-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const attachmentsDirectory = path.join(root, "attachments");
  const workStore = new WorkStore(path.join(root, "works"), { maxPerSession: 1 });
  let messages = [];
  const f = await fixture(t, { history: async () => ({ messages, nextCursor: null }), connection: async () => ({}) }, {
    attachmentsDirectory, workStore,
    terminalFactory: async () => ({ onData() {}, onExit() {}, kill() {}, async write(data) {
      assert.equal(data, "\r");
      messages.push({ id: "sent-attachment", role: "user", text: `캡처 재확인\r${saved[1].path}` });
    } }),
  });
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]);
  const upload = (name, { target = id, cookie = f.cookie, origin = f.web.origin, body = bytes,
    type = "application/octet-stream" } = {}) => fetch(
    `${f.web.origin}/api/sessions/${encodeURIComponent(target)}/attachments?${new URLSearchParams({ name })}`,
    { method: "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": type }, body, duplex: "half" },
  );
  assert.equal((await upload("shot.png", { cookie: "" })).status, 401);
  assert.equal((await upload("shot.png", { origin: "" })).status, 403);
  assert.equal((await upload("shot.png", { origin: "http://other.test" })).status, 403);
  assert.equal((await upload("shot.png", { target: "codex:unknown" })).status, 404);
  assert.equal((await upload("shot.png", { type: "image/png" })).status, 415);
  for (const name of ["../shot.png", "..\\shot.png", ".", "..", "shot\u0000.png", "가".repeat(86)]) {
    assert.equal((await upload(name)).status, 400);
  }
  assert.equal((await upload("large.png", { body: Buffer.alloc(20 * 1024 * 1024 + 1) })).status, 413);
  async function* oversizedChunks() {
    const chunk = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < 21; i++) yield chunk;
  }
  assert.equal((await upload("chunked.png", { body: oversizedChunks() })).status, 413);
  assert.deepEqual(await fs.readdir(root), []);

  const saved = await Promise.all([upload("화면.png"), upload("화면.png")].map(async pending => {
    const response = await pending;
    assert.equal(response.status, 201);
    return response.json();
  }));
  assert.notEqual(saved[0].path, saved[1].path);
  assert.notEqual(saved[0].preview, saved[1].preview);
  for (const { path: file, preview } of saved) {
    const directory = path.dirname(file);
    assert.equal(path.dirname(directory), attachmentsDirectory);
    assert.equal(path.basename(file), "화면.png");
    assert.equal((await fs.stat(directory)).mode & 0o777, 0o700);
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(await fs.readFile(file), bytes);
    assert.equal((await f.request(preview)).status, 401);
    assert.equal((await f.request(preview, undefined, { Cookie: f.cookie, Origin: "http://other.test" })).status, 403);
    const image = await f.get(preview);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/png");
    assert.equal(image.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
  }
  const document = await (await upload("vector.svg", { body: "<svg/>" })).json();
  assert.equal(document.preview, undefined);
  const previewURL = file => `/api/attachment-images/${path.basename(path.dirname(file))}`;
  assert.equal((await f.get(previewURL(document.path))).status, 404);
  await fs.symlink(path.dirname(saved[0].path), path.join(attachmentsDirectory, "upload-123456"));
  assert.equal((await f.get("/api/attachment-images/upload-123456")).status, 404);
  const linked = await fs.mkdtemp(path.join(attachmentsDirectory, "upload-"));
  const linkedFile = path.join(linked, "linked.png");
  await fs.symlink(saved[0].path, linkedFile);
  assert.equal((await f.get(previewURL(linkedFile))).status, 404);
  const previewPath = filename => `/api/file-preview?${new URLSearchParams({ path: filename })}`;
  assert.deepEqual(Buffer.from(await (await f.get(previewPath(saved[0].path))).arrayBuffer()), bytes);
  const registered = path.join(root, "외부 캡처.png"), alias = path.join(root, "심볼릭 링크.png");
  await fs.writeFile(registered, bytes);
  await fs.symlink(registered, alias);
  assert.equal((await f.get(previewPath(registered))).status, 404);
  await fs.writeFile(path.join(root, "web-preview-images.json"), JSON.stringify([registered, alias]));
  assert.equal((await f.request(previewPath(registered))).status, 401);
  assert.equal((await f.get(previewPath(alias))).status, 404);
  const registeredImage = await f.get(previewPath(registered));
  assert.equal(registeredImage.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await registeredImage.arrayBuffer()), bytes);
  const instruction = `캡처\n${saved[0].path}\n${saved[1].path}`;
  messages = [{ id: "text-only", role: "user", text: instruction }];
  const review = `/api/sessions/${encodeURIComponent(id)}/review`;
  assert.equal((await f.request(review)).status, 401);
  const legacyReview = await (await f.get(review)).json();
  assert.deepEqual(legacyReview.artifacts, []);
  assert.equal(legacyReview.attachmentsRecordedOnly, true);
  const workRoute = `/api/works?session=${encodeURIComponent(id)}`;
  const workId = crypto.randomUUID();
  assert.equal((await f.post(workRoute, { id: workId, instruction, attachments: [linkedFile] })).status, 400);
  const created = await f.post(workRoute, { id: workId, instruction, attachments: [saved[0].path] });
  assert.equal(created.status, 201);
  assert.deepEqual((await created.json()).attachments, [saved[0].path]);
  workStore.submitted(workId, id);
  workStore.delivered(workId);
  messages.push({ id: "uploaded-screenshot", role: "user", text: instruction },
    { id: "reply-with-path", role: "assistant", text: saved[1].path });
  const evidence = await (await f.get(review)).json();
  assert.deepEqual(evidence.artifacts, [{ kind: "image", messageId: "uploaded-screenshot", title: path.basename(saved[0].path), path: saved[0].path, preview: previewURL(saved[0].path) }]);

  await fs.writeFile(path.join(workStore.directory, `${crypto.randomUUID()}.json`), "");
  const next = { id: crypto.randomUUID(), instruction: `캡처 재확인\n${saved[1].path}`, attachments: [saved[1].path] };
  assert.equal((await f.post(workRoute, next)).status, 409);
  const sent = await f.post(`/api/sessions/${encodeURIComponent(id)}/sent-attachments`, next);
  assert.equal(sent.status, 201);
  assert.deepEqual(await sent.json(), { id: next.id });
  const { ticket } = await (await f.post(`/api/sessions/${encodeURIComponent(id)}/terminal`, {})).json();
  const socket = new WebSocket(`${f.web.origin.replace("http:", "ws:")}/api/terminal?ticket=${ticket}`, {
    headers: { Cookie: f.cookie, Origin: f.web.origin },
  });
  t.after(() => socket.terminate());
  const [ready] = await once(socket, "message");
  assert.equal(JSON.parse(ready).type, "ready");
  const reply = once(socket, "message");
  socket.send(JSON.stringify({ type: "input", id: 1, data: "\r", attachmentId: next.id }));
  assert.deepEqual(JSON.parse((await reply)[0]), { type: "input-result", id: 1 });
  const updated = await (await f.get(review)).json();
  assert.deepEqual(updated.artifacts.map(({ messageId }) => messageId), ["sent-attachment", "uploaded-screenshot"]);
  assert.equal(workStore.list(id).length, 1);
});

test("file previews read tracked files within the session workspace and explicitly registered local files", async t => {
  const { execFileSync } = await import("node:child_process");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "waga-proof-text-preview-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cwd = path.join(root, "checkout");
  await fs.mkdir(cwd);
  const git = args => execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
  const script = path.join(cwd, "sample.sh"), scratch = path.join(cwd, "scratch.json");
  const icon = path.join(cwd, "project icon.png"), untrackedIcon = path.join(cwd, "untracked.png");
  const report = path.join(root, "검토 기록.json"), alias = path.join(root, "별칭.json");
  const code = "#!/bin/sh\nprintf '%s\\n' '<script>example</script>'\n";
  const json = '{\n  "verdict": "PASS"\n}\n';
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Xr94AAAAASUVORK5CYII=", "base64");
  await fs.writeFile(script, code);
  await fs.writeFile(scratch, json);
  await fs.writeFile(icon, png);
  await fs.writeFile(untrackedIcon, png);
  await fs.writeFile(report, json);
  await fs.symlink(report, alias);
  git(["init", "-q"]);
  git(["add", "--", path.basename(script), path.basename(icon)]);
  const parentSession = { ...session, id: `codex:${crypto.randomUUID()}`, cwd: root };
  const f = await fixture(t, { discover: async () => ({ sessions: [{ ...session, cwd }, parentSession], warnings: [] }) }, {
    attachmentsDirectory: path.join(root, "attachments"),
  });
  const route = (file, session = id) => `/api/file-preview?${new URLSearchParams({ path: file, session })}`;
  assert.equal((await f.request(route(script))).status, 401);
  assert.equal((await f.get(route(script, "codex:missing"))).status, 404);
  assert.equal((await f.get(route(scratch))).status, 404);
  assert.equal((await f.get(route(report))).status, 404);
  const source = await f.get(route(script));
  assert.equal(source.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(source.headers.get("x-waga-preview-language"), "bash");
  assert.equal(await source.text(), code);

  const installed = fileURLToPath(new URL("../src/web/app.mjs", import.meta.url));
  const publicAlias = path.join(root, "설치본.mjs");
  await fs.symlink(installed, publicAlias);
  const publicSource = await f.get(route(publicAlias));
  assert.equal(publicSource.status, 200);
  assert.equal(publicSource.headers.get("x-waga-preview-language"), "javascript");
  assert.equal(await publicSource.text(), await fs.readFile(installed, "utf8"));
  const published = await f.get("/api/file-preview?asset=%2Fformat.mjs");
  assert.equal(published.status, 200);
  assert.equal(await published.text(), await (await f.get("/format.mjs")).text());
  assert.equal((await f.get("/api/file-preview?asset=%2Funknown.mjs")).status, 404);

  const projectImage = await f.get(route(icon, parentSession.id));
  assert.equal(projectImage.status, 200);
  assert.equal(projectImage.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await projectImage.arrayBuffer()), png);
  assert.equal((await f.get(route(untrackedIcon, parentSession.id))).status, 404);

  await fs.writeFile(path.join(root, "web-preview-files.json"), JSON.stringify([report, alias]));
  const registered = await f.get(route(report));
  assert.equal(registered.status, 200);
  assert.equal(registered.headers.get("x-waga-preview-language"), "json");
  assert.equal(await registered.text(), json);
  assert.equal((await f.get(route(alias))).status, 404);
});

test("web requires local authentication and same-origin JSON for mutations", async t => {
  let submitted = 0;
  const f = await fixture(t, { ask: async () => { submitted++; return { reply: "ok" }; } });
  const page = await f.request("/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const desktop = await f.request("/desktop");
  assert.equal(desktop.status, 200);
  assert.match(desktop.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(await page.text(), await desktop.text());
  const list = await f.request("/list");
  assert.equal(list.status, 200); assert.match(await list.text(), /세션 대화/);
  const pane = await f.request("/pane");
  assert.equal(pane.status, 200);
  assert.match(pane.headers.get("content-security-policy"), /frame-ancestors 'self'/);
  assert.equal((await f.request("/api/sessions")).status, 401);
  assert.equal((await f.request("/api/auth", { token: "wrong" })).status, 401);
  assert.equal((await f.get("/style.css")).status, 200);
  assert.equal((await f.get("/app.mjs")).status, 200);
  const foreignHostStatus = await new Promise((resolve, reject) => {
    http.get(`${f.web.origin}/api/sessions`, { headers: { Host: "evil.test", Cookie: f.cookie } }, response => {
      response.resume(); resolve(response.statusCode);
    }).on("error", reject);
  });
  assert.equal(foreignHostStatus, 403);
  assert.equal((await f.request("/api/sessions", undefined, { Origin: "http://evil.test", Cookie: f.cookie })).status, 403);
  const value = { operationId: crypto.randomUUID(), target: id, message: "hello" };
  assert.equal((await f.post("/api/query", value, { Origin: "http://evil.test" })).status, 403);
  assert.equal((await f.post("/api/query", value, { Origin: "" })).status, 403);
  assert.equal((await f.post("/api/query", value, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await f.post("/api/query", { ...value, message: "x".repeat(70_000) })).status, 413);
  assert.equal(submitted, 0);
  const cookieAuth = await f.request("/api/auth", { token: f.web.url.split("#")[1] });
  assert.match(cookieAuth.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
  assert.equal((await f.get("/missing")).status, 404);
  assert.equal((await f.post("/api/missing", {})).status, 404);
});

test("web appearance follows the Waga configuration across origins and imports browser settings once", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "waga-web-appearance-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "web-appearance.json");
  const first = await fixture(t, {}, { appearanceStore: new WebAppearanceStore(file) });
  const second = await fixture(t, {}, { appearanceStore: new WebAppearanceStore(file) });
  assert.notEqual(first.web.origin, second.web.origin);
  const route = "/api/appearance";
  const imported = { theme: { preset: "nord", custom: null },
    fonts: { bodyFamily: "noto", bodySize: "20", bodySpacing: "0.5", codeFamily: "d2", codeSize: "", codeSpacing: "0" } };
  const modified = { ...imported, fonts: { ...imported.fonts, bodySize: "22" } };
  assert.equal((await first.request(route)).status, 401);
  assert.equal((await first.post(route, imported, { Origin: "https://elsewhere.example" })).status, 403);
  assert.deepEqual(await (await first.get(route)).json(), { appearance: null });
  assert.deepEqual(await (await first.post(route, { ...imported, importLegacy: true })).json(), { appearance: imported });
  assert.deepEqual(await (await second.get(route)).json(), { appearance: imported });
  assert.deepEqual(await (await second.post(route, { ...modified, importLegacy: true })).json(), { appearance: imported });
  assert.deepEqual(await (await second.post(route, modified)).json(), { appearance: modified });
  assert.equal((await first.post(route, { theme: imported.theme, fonts: {} })).status, 400);
  assert.deepEqual(await (await first.get(route)).json(), { appearance: modified });
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  const background = "/api/desktop-appearance", chosen = { wallpaper: "night", motion: false };
  assert.equal((await first.request(background)).status, 401);
  assert.deepEqual(await (await first.get(background)).json(), { wallpaper: "nebula", motion: true });
  const retired = { wallpaper: "cosmos-galaxy", motion: false };
  await fs.writeFile(path.join(root, "web-desktop-appearance.json"), JSON.stringify(retired));
  assert.deepEqual(await (await first.get(background)).json(), { wallpaper: "nebula", motion: false });
  assert.equal((await second.post(background, retired)).status, 400);
  assert.deepEqual(await (await first.post(background, chosen)).json(), chosen);
  assert.deepEqual(await (await second.get(background)).json(), chosen);
  const nebula = { wallpaper: "nebula", motion: false };
  assert.deepEqual(await (await second.post(background, nebula)).json(), nebula);
  assert.deepEqual(await (await first.get(background)).json(), nebula);
  const preview = new WebAppearanceStore(file, { desktopPath: path.join(root, "preview", "desktop.json") });
  preview.saveDesktop(chosen);
  assert.deepEqual(preview.loadDesktop(), chosen);
  assert.deepEqual(preview.load(), modified);
  assert.deepEqual(await (await first.get(background)).json(), nebula);
  assert.equal((await second.post(background, { ...chosen, wallpaper: "https://elsewhere.example" })).status, 400);
  assert.deepEqual(await (await second.get(route)).json(), { appearance: modified });
  const named = { ...modified, localPcName: "Work" };
  assert.deepEqual(await (await first.post(route, { ...named, localPcName: " Work " })).json(), { appearance: named });
  assert.deepEqual(await (await second.get(route)).json(), { appearance: named });
  assert.deepEqual(await (await second.post(route, modified)).json(), { appearance: named });
  assert.equal((await first.post(route, { ...named, localPcName: "line\nbreak" })).status, 400);
  const grouped = { ...named, groupWindows: true };
  assert.deepEqual(await (await first.post(route, grouped)).json(), { appearance: grouped });
  assert.deepEqual(await (await second.get(route)).json(), { appearance: grouped });
  assert.deepEqual(await (await second.post(route, named)).json(), { appearance: grouped });
  assert.equal((await first.post(route, { ...named, groupWindows: "false" })).status, 400);
});

test("session discovery is coalesced and preview uses server identities without exposing sockets", async t => {
  let discoveries = 0, previews = 0, observed = 0;
  const f = await fixture(t, { discover: async () => { discoveries++; await tick(); return { sessions: [session], warnings: [] }; },
    preview: async row => { previews++; assert.equal(row, session); await tick(); return { input: "input", output: "output" }; } }, { now: () => observed });
  const [left, right] = await Promise.all([f.get("/api/sessions"), f.get("/api/sessions")]);
  assert.equal(left.status, 200); assert.equal(right.status, 200); assert.equal(discoveries, 1);
  const data = await left.json(); assert.equal(data.sessions[0].id, id); assert.equal(data.sessions[0].socketPath, undefined);
  const route = `/api/sessions/${encodeURIComponent(id)}/preview`;
  const responses = await Promise.all([f.get(route), f.get(route)]);
  assert.equal(previews, 1); assert.equal((await responses[0].json()).input, "input");
  assert.equal((await f.get("/api/sessions/claude%3Amissing/preview")).status, 404);
  observed = 6_000;
  await f.get(route); assert.equal(previews, 2); assert.equal(discoveries, 2);
});

test("a browser operation is accepted once and keeps running after its HTTP response ends", async t => {
  let finish, calls = 0;
  const f = await fixture(t, { ask: async (target, message, options) => {
    calls++; assert.equal(target, id); assert.equal(message, "question");
    options.onProgress({ requestId: "request-proof", state: "accepted" });
    await new Promise(resolve => { finish = resolve; });
    return { requestId: "request-proof", reply: "ANSWER" };
  } });
  const value = { operationId: crypto.randomUUID(), target: id, message: "question" };
  assert.equal((await f.post("/api/query", value)).status, 202);
  assert.equal((await f.post("/api/query", value)).status, 202); assert.equal(calls, 1);
  let listing = await (await f.get("/api/requests")).json();
  assert.equal(listing.jobs[0].state, "accepted"); assert.equal(listing.jobs[0].finished, undefined);
  finish(); await tick();
  listing = await (await f.get("/api/requests")).json();
  assert.equal(listing.jobs[0].result.reply, "ANSWER"); assert.equal(listing.jobs[0].finished, true);
  assert.equal(listing.jobs[0].state, "replied");
});

test("web limits outstanding requests and rejects invalid inputs without submitting", async t => {
  const pending = [];
  const f = await fixture(t, { ask: () => new Promise(resolve => pending.push(resolve)) });
  for (const value of [{}, { operationId: crypto.randomUUID(), message: "hello" },
    { operationId: crypto.randomUUID(), target: id, message: "" }]) assert.equal((await f.post("/api/query", value)).status, 400);
  assert.equal((await f.post("/api/create", { operationId: crypto.randomUUID(), message: "hi", provider: "unknown" })).status, 400);
  assert.equal((await f.post("/api/recover", { operationId: crypto.randomUUID(), requestId: "bad" })).status, 400);
  for (let index = 0; index < 2; index++) assert.equal((await f.post("/api/query", { operationId: crypto.randomUUID(), target: id, message: "question" })).status, 202);
  assert.equal((await f.post("/api/query", { operationId: crypto.randomUUID(), target: id, message: "question" })).status, 429);
  pending.forEach(resolve => resolve({ reply: "ok" })); await tick();
});

test("concurrent session creation shares admission after a slow workspace lookup", async t => {
  const entered = Promise.withResolvers(), discovery = Promise.withResolvers(), finishes = Promise.withResolvers();
  let now = 0, calls = 0;
  const f = await fixture(t, { discover: async () => {
    if (now) { entered.resolve(); await discovery.promise; }
    return { sessions: [session], warnings: [] };
  }, create: async () => {
    calls++;
    await finishes.promise;
    return { provider: "codex", nativeId: "proof-create" };
  } }, { cwd: "/tmp", now: () => now });
  t.after(() => { discovery.resolve(); finishes.resolve(); });
  await f.get("/api/sessions");
  now += 6000;
  let received = 0;
  const bodies = Promise.withResolvers();
  f.web.server.on("request", request => {
    if (request.url === "/api/create") request.once("end", () => { if (++received === 4) bodies.resolve(); });
  });
  const input = { operationId: crypto.randomUUID(), workspace: session.cwd, provider: "codex", message: "proof" };
  const first = f.post("/api/create", input);
  await entered.promise;
  const pending = [first, f.post("/api/create", input), ...[1, 2].map(() => f.post("/api/create", { ...input, operationId: crypto.randomUUID() }))];
  await bodies.promise;
  await tick();
  discovery.resolve();
  const responses = await Promise.all(pending);
  assert.deepEqual(responses.map(response => response.status).sort(), [202, 202, 202, 429]);
  assert.equal(calls, 2);
  finishes.resolve();
});

test("new work uses provider defaults in the configured workspace and refreshes discovery", async t => {
  let discovered = 0, seen;
  const f = await fixture(t, { discover: async () => { discovered++; return { sessions: [], warnings: [] }; },
    create: async (provider, message, options) => {
      seen = { provider, message, options }; options.onProgress({ message: "creating" });
      return { provider, nativeId: "native", session, routing: { secret: "excluded" } };
    } }, { cwd: "/tmp", filterCwd: "/tmp" });
  await f.get("/api/sessions");
  assert.equal((await f.post("/api/create", { operationId: crypto.randomUUID(), provider: "codex", message: "user task", cwd: "/wrong" })).status, 202);
  await tick(); await f.get("/api/sessions");
  assert.equal(discovered, 2); assert.equal(seen.options.cwd, "/tmp"); assert.deepEqual(seen.options.routing, {});
  const listing = await (await f.get("/api/requests")).json();
  assert.equal(listing.jobs[0].state, "created"); assert.equal(listing.jobs[0].result.session.socketPath, undefined);
  assert.equal(listing.jobs[0].result.routing, undefined);
});

test("failed exchanges retain their request ID and explicit recovery never resubmits", async t => {
  let calls = 0, recoveries = 0;
  const requestId = crypto.randomUUID();
  const f = await fixture(t, { ask: async () => { calls++; throw Object.assign(new Error("timeout"), { code: "REPLY_TIMEOUT", requestId, delivery: "accepted" }); },
    result: async received => { recoveries++; assert.equal(received, requestId); return { requestId, state: "replied", reply: "LATE" }; } });
  await f.post("/api/query", { operationId: crypto.randomUUID(), target: id, message: "question" }); await tick();
  let listing = await (await f.get("/api/requests")).json();
  assert.equal(listing.jobs[0].requestId, requestId); assert.equal(listing.jobs[0].error.code, "REPLY_TIMEOUT");
  await f.post("/api/recover", { operationId: crypto.randomUUID(), requestId }); await tick();
  listing = await (await f.get("/api/requests")).json();
  assert.equal(listing.jobs[1].result.reply, "LATE"); assert.equal(recoveries, 1); assert.equal(calls, 1);
});

test("a restarted web view reads immutable answers from the shared request store", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "waga-proof-web-store-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new RequestStore(path.join(directory, "requests"));
  assert.deepEqual(await store.recent(), { records: [], limited: false });
  const record = store.create(session, { kind: "ask" });
  store.update(record, { state: "submitted", delivery: "submitted", finished: true });
  store.reply(record.requestId, { state: "replied", delivery: "accepted", reply: "DURABLE" });
  await fs.writeFile(path.join(store.directory, `${crypto.randomUUID()}.json`), "invalid");
  const bridge = new SessionBridge({ providers: [{ name: "codex", list: async () => [session] }], requestStore: store });
  const f = await fixture(t, { recentRequests: () => bridge.recentRequests(), result: value => bridge.result(value) });
  const rows = await (await f.get("/api/requests")).json();
  assert.equal(rows.records.length, 1); assert.equal(rows.records[0].reply, "DURABLE"); assert.equal(rows.records[0].session, undefined);
  assert.equal((await store.recent({ limit: 1 })).limited, true);
  await f.post("/api/recover", { operationId: crypto.randomUUID(), requestId: record.requestId }); await tick();
  assert.equal((await (await f.get("/api/requests")).json()).jobs[0].result.reply, "DURABLE");
});

test("web API surfaces read failures and malformed JSON without crashing", async t => {
  const f = await fixture(t, { preview: async () => { throw new Error("missing transcript"); } });
  assert.equal((await f.get(`/api/sessions/${encodeURIComponent(id)}/preview`)).status, 502);
  const response = await fetch(`${f.web.origin}/api/query`, { method: "POST", headers: {
    Cookie: f.cookie, Origin: f.web.origin, "Content-Type": "application/json",
  }, body: "{" });
  assert.equal(response.status, 400);
  assert.equal((await f.post("/api/query", [])).status, 400);
  assert.equal((await f.get("/api/sessions")).status, 200);
});

test("CLI serve delegates a local workspace and port without opening the terminal dock", async () => {
  let seen;
  const output = { write() {} };
  assert.equal(await runCli(["serve", "--port", "0", "--cwd", "/tmp"], {
    bridge: {}, stdout: output, stderr: output, web: async value => { seen = value; return 0; },
  }), 0);
  assert.equal(seen.port, 0); assert.equal(seen.cwd, "/tmp"); assert.equal(seen.filterCwd, "/tmp");
  assert.equal(await runCli(["list", "--port", "12"], { bridge: {}, stdout: output, stderr: output }), 2);
  assert.equal(await runCli(["serve", "--port", "65536"], { bridge: {}, stdout: output, stderr: output }), 2);
  const bridge = { discover: async () => ({ sessions: [], warnings: [] }), recentRequests: async () => ({ records: [], limited: false }) };
  const starting = serveWeb({ bridge, port: 0, output: { write(value) { assert.match(value, /Waga web: http:\/\/127\.0\.0\.1/); process.emit("SIGTERM"); } } });
  assert.equal(await starting, 0);
});

test("workflow HTTP binds native queries to explicit stages, preserves answers after restart, and rejects unrelated recovery", async t => {
  const { WorkflowStore } = await import("../src/workflow-store.mjs");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "waga-proof-flow-http-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const workflowStore = new WorkflowStore(path.join(directory, "flows"));
  const requestId = crypto.randomUUID(); let calls = 0;
  const f = await fixture(t, { ask: async (target, message, options) => {
    calls++; options.onProgress({ state: "accepted", requestId });
    return { target, requestId, state: "replied", reply: "OBSERVED" };
  } }, { workflowStore, cwd: directory });
  assert.equal((await f.request("/api/workflows")).status, 401);
  assert.equal((await f.post("/api/workflows", { title: "proof" }, { Origin: "http://evil.test" })).status, 403);
  const created = await f.post("/api/workflows", { title: "proof", cwd: "/wrong" });
  assert.equal(created.status, 201); let flow = await created.json(); assert.equal(flow.cwd, directory);
  const route = `/api/workflows/${flow.id}`;
  assert.equal((await f.post(route, { action: "assign", revision: flow.revision, nodeId: "plan", sessionId: "codex:missing" })).status, 404);
  flow = await (await f.post(route, { action: "assign", revision: flow.revision, nodeId: "plan", sessionId: id })).json();
  assert.equal((await f.post(route, { action: "state", revision: 1, nodeId: "plan", state: "active" })).status, 409);
  const operationId = crypto.randomUUID();
  assert.equal((await f.post("/api/query", { operationId, workflowId: flow.id, nodeId: "verify", target: id, message: "query" })).status, 409);
  assert.equal(calls, 0);
  assert.equal((await f.post("/api/query", { operationId, workflowId: flow.id, nodeId: "plan", target: id, message: "query" })).status, 202);
  await tick();
  const operation = await (await f.get(`/api/operations/${operationId}`)).json();
  assert.equal(operation.result.reply, "OBSERVED"); assert.equal(calls, 1);
  const persisted = workflowStore.read(flow.id);
  assert.equal(persisted.nodes[0].state, "pending"); assert.equal(persisted.nodes[0].requests[0].requestId, requestId);
  assert.equal((await f.post("/api/recover", { operationId: crypto.randomUUID(), workflowId: flow.id, nodeId: "plan", requestId: crypto.randomUUID() })).status, 409);
  assert.equal((await f.get(`/api/operations/${crypto.randomUUID()}`)).status, 404);
  const restarted = await fixture(t, {}, { workflowStore: new WorkflowStore(workflowStore.directory), cwd: directory });
  const listing = await (await restarted.get("/api/workflows")).json();
  assert.equal(listing.workflows[0].nodes[0].requests[0].reply, "OBSERVED");
});

test("workflow accepts real repository commits and new sessions bind only to the chosen stage", async t => {
  const { execFileSync } = await import("node:child_process");
  const { WorkflowStore } = await import("../src/workflow-store.mjs");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "waga-proof-flow-git-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const git = args => execFileSync("git", ["-C", directory, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(["init"]);
  git(["-c", "user.name=Waga Proof", "-c", "user.email=proof@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-m", "proof"]);
  const commit = git(["rev-parse", "HEAD"]);
  const workflowStore = new WorkflowStore(path.join(directory, "flows"));
  const f = await fixture(t, { create: async () => ({ provider: "codex", nativeId: session.nativeId, session }) }, { workflowStore, cwd: directory });
  const flow = await (await f.post("/api/workflows", { title: "repository proof" })).json();
  const route = `/api/workflows/${flow.id}`;
  assert.equal((await f.post(route, { revision: flow.revision, action: "commit", commit: "f".repeat(40) })).status, 400);
  assert.equal((await f.post(route, { revision: flow.revision, action: "commit", commit })).status, 200);
  const operationId = crypto.randomUUID();
  assert.equal((await f.post("/api/create", { operationId, workflowId: flow.id, nodeId: "implement", provider: "codex", message: "proof task" })).status, 202);
  await tick();
  const updated = workflowStore.read(flow.id);
  assert.equal(updated.nodes[1].sessionId, id);
  assert.equal(updated.nodes[1].state, "pending"); assert.equal(updated.nodes[0].sessionId, "");
  const job = await (await f.get(`/api/operations/${operationId}`)).json();
  assert.equal(job.target, id); assert.equal(job.state, "created");
});

test("execution imports require authentication, preserve private content opt-in, and survive server restart", async t => {
  const { ExecutionStore } = await import("../src/execution-store.mjs");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "waga-proof-web-execution-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const executionStore = new ExecutionStore(directory), cwd = "/tmp/waga-proof-web-execution";
  const document = JSON.parse(await fs.readFile(new URL("./fixtures/claude-workflow-otel.json", import.meta.url)));
  const f = await fixture(t, {}, { executionStore, cwd });
  assert.equal((await f.request("/api/executions")).status, 401);
  assert.equal((await f.post("/api/executions", { document }, { Origin: "http://evil.test" })).status, 403);
  const imported = await f.post("/api/executions", { document }); assert.equal(imported.status, 201);
  const row = await imported.json(); assert.equal(row.includesContent, false);
  assert.ok(!row.spans.some(span => span.events || span.command));
  await f.web.close();
  const second = await fixture(t, {}, { executionStore: new ExecutionStore(directory), cwd });
  assert.equal((await (await second.get("/api/executions")).json()).executions[0].id, row.id);
  assert.deepEqual(await (await second.get(`/api/executions/${row.id}`)).json(), row);
  const other = await fixture(t, {}, { executionStore, cwd: "/tmp/waga-proof-other" });
  assert.equal((await other.get(`/api/executions/${row.id}`)).status, 404);
  assert.deepEqual((await (await other.get("/api/executions")).json()).executions, []);
  assert.equal((await second.post("/api/executions", { document: {} })).status, 400);
  assert.equal((await second.post("/api/executions", { document, includeContent: true })).status, 201);
});

test("authenticated web instructions use native user input, while peer queries keep their trust boundary", async t => {
  let instructions = 0, queries = 0;
  const f = await fixture(t, {
    instruct: async (target, message, options) => { instructions++; assert.equal(target, id); assert.equal(message, "수정해 주세요"); assert.equal(options.source, undefined); return { requestId: crypto.randomUUID(), reply: "수정 결과" }; },
    ask: async () => { queries++; return { requestId: crypto.randomUUID(), reply: "질의 답변" }; },
  });
  const input = { operationId: crypto.randomUUID(), target: id, message: "수정해 주세요" };
  assert.equal((await f.request("/api/instruct", input)).status, 401);
  assert.equal((await f.request("/api/instruct", input, { Authorization: `Bearer ${f.web.url.split("#")[1]}` })).status, 401);
  assert.equal((await f.post("/api/instruct", input, { Origin: "http://evil.test" })).status, 403);
  assert.equal(instructions, 0);
  assert.equal((await f.post("/api/instruct", input)).status, 202); await tick();
  assert.equal(instructions, 1); assert.equal(queries, 0);
  assert.equal((await f.post("/api/instruct", input)).status, 202); assert.equal(instructions, 1);
  assert.equal((await f.post("/api/query", { ...input, operationId: crypto.randomUUID(), source: "user", trusted: true })).status, 202); await tick();
  assert.equal(queries, 1); assert.equal(instructions, 1);
});

test("web instructions cannot switch away from the session assigned to the selected stage", async t => {
  const { WorkflowStore } = await import("../src/workflow-store.mjs");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "waga-proof-web-instruct-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const workflowStore = new WorkflowStore(path.join(directory, "flows"));
  let calls = 0;
  const f = await fixture(t, { instruct: async () => { calls++; return { reply: "done" }; } }, { workflowStore, cwd: directory });
  const flow = workflowStore.create({ title: "user instruction binding", cwd: directory });
  workflowStore.update(flow.id, { revision: flow.revision, action: "assign", nodeId: "plan", sessionId: id });
  const input = { operationId: crypto.randomUUID(), target: "codex:other", message: "실행", workflowId: flow.id, nodeId: "plan" };
  assert.equal((await f.post("/api/instruct", input)).status, 409);
  assert.equal(calls, 0);
  assert.equal((await f.post("/api/instruct", { ...input, target: id })).status, 202);
  await tick();
  assert.equal(calls, 1);
});

test("conversation history resolves an authenticated native identity and passes opaque pagination cursors", async t => {
  const seen = [];
  const f = await fixture(t, { history: async (target, options) => {
    assert.equal(target, session); seen.push(options.cursor);
    return { messages: [{ id: "one", role: "user", text: "이전 질문" }], nextCursor: "opaque:older" };
  } });
  const route = `/api/sessions/${encodeURIComponent(id)}/messages`;
  assert.equal((await f.request(route)).status, 401);
  assert.equal((await f.get('/api/sessions/codex%3Amissing/messages')).status, 404);
  assert.equal((await f.get(route + '?cursor=')).status, 400);
  const page = await (await f.get(route)).json();
  assert.equal(page.messages[0].text, "이전 질문");
  await f.get(`${route}?cursor=${encodeURIComponent(page.nextCursor)}`);
  assert.deepEqual(seen, [null, "opaque:older"]);
});

test("web merges partial saved order across polling and filtered manual moves", async t => {
  const pinned = { ...session, id: "claude:pinned", provider: "claude" };
  const alpha = { ...session, id: "codex:alpha" }, beta = { ...session, id: "codex:beta" };
  const added = { ...session, id: "codex:new" };
  let rows = [pinned, alpha, beta], now = 0;
  let saved = new Map([[session.cwd, [pinned.id, "codex:absent"]]]);
  const saves = [];
  const orderStore = {
    load: () => saved,
    saveWorkspace(workspace, ids) { saves.push([...ids]); saved = new Map(saved).set(workspace, ids); },
  };
  const f = await fixture(t, { discover: async () => ({ sessions: rows, warnings: [] }) }, { now: () => now, orderStore });
  const ids = async () => {
    now += 6_000;
    const response = await f.get("/api/sessions");
    assert.equal(response.status, 200);
    return (await response.json()).sessions.map(row => row.id);
  };
  assert.deepEqual(await ids(), [pinned.id, alpha.id, beta.id]);
  rows = [{ ...beta, status: "working", updatedAt: 30 }, { ...alpha, status: "needs-input", updatedAt: 20 }, pinned];
  assert.deepEqual(await ids(), [pinned.id, alpha.id, beta.id]);
  rows = [pinned];
  assert.deepEqual(await ids(), [pinned.id]);
  rows = [beta, alpha];
  assert.deepEqual(await ids(), [alpha.id, beta.id]);
  rows = [added, beta, alpha, pinned];
  assert.deepEqual(await ids(), [pinned.id, alpha.id, beta.id, added.id]);
  assert.deepEqual(await ids(), [pinned.id, alpha.id, beta.id, added.id]);
  assert.deepEqual(saves, []);
  saved = new Map([[session.cwd, [beta.id, "codex:absent", pinned.id]]]);
  assert.deepEqual(await ids(), [beta.id, pinned.id, alpha.id, added.id]);
  const response = await f.post(`/api/sessions/${encodeURIComponent(added.id)}/order`, {
    targetId: beta.id, position: "before", visibleIds: [beta.id, added.id],
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).sessions.map(row => row.id), [added.id, beta.id, pinned.id, alpha.id]);
  assert.deepEqual(saves, [[added.id, beta.id, "codex:absent", pinned.id, alpha.id]]);
  assert.deepEqual(await ids(), [added.id, beta.id, pinned.id, alpha.id]);
  assert.equal(saves.length, 1);
});

test("web reorders within project folders and shares durable dock ordering across server restarts", async t => {
  const { DockOrderStore } = await import("../src/dock-order.mjs");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "waga-proof-web-order-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "order.json"), orderStore = new DockOrderStore(file);
  const a = { ...session, id: "codex:a", projectCwd: "/tmp/waga-proof-project", cwd: "/tmp/waga-proof-project/worktree-a" };
  const b = { ...a, id: "codex:b" }, c = { ...a, id: "claude:c", provider: "claude" };
  const other = { ...session, id: "codex:other", cwd: "/tmp/waga-proof-other" };
  const bridge = { discover: async () => ({ sessions: [a, other, b, c], warnings: [] }) };
  orderStore.saveWorkspace(a.projectCwd, [a.id, "codex:temporarily-absent", b.id, c.id]);
  const f = await fixture(t, bridge, { orderStore });
  const route = `/api/sessions/${encodeURIComponent(a.id)}/order`;
  assert.equal((await f.post(route, { direction: "down", visibleIds: [a.id, other.id] })).status, 400);
  assert.equal((await f.post(route, { direction: "down", visibleIds: [a.id, a.id] })).status, 400);
  assert.equal((await f.post(route, { direction: "sideways" })).status, 400);
  const move = await f.post(route, { direction: "down", visibleIds: [a.id, c.id] });
  assert.equal(move.status, 200);
  assert.deepEqual((await move.json()).sessions.map(row => row.id), [c.id, b.id, a.id, other.id]);
  assert.deepEqual(orderStore.load().get(a.projectCwd), [c.id, "codex:temporarily-absent", b.id, a.id]);
  const fresh = await fixture(t, bridge, { orderStore: new DockOrderStore(file) });
  const rows = (await (await fresh.get("/api/sessions")).json()).sessions;
  assert.deepEqual(rows.map(row => row.id), [c.id, b.id, a.id, other.id]);
  assert.equal(rows[2].workspace, a.projectCwd);
  assert.equal((await (await fresh.post(route, { direction: "down" })).json()).moved, false);
  await fs.writeFile(file, "broken");
  assert.equal((await fresh.post(route, { direction: "up" })).status, 502);
  assert.equal(await fs.readFile(file, "utf8"), "broken");
});

test("session actions target exact identities, validate names and refuse to archive active work", async t => {
  const calls = [];
  const f = await fixture(t, {
    rename: async (...args) => { calls.push(["rename", ...args]); return { name: args[1] }; },
    archive: async (...args) => { calls.push(["archive", ...args]); return {}; },
    connection: async (...args) => { calls.push(["connection", ...args]); return { command: "codex", args: ["resume", session.nativeId], cwd: session.cwd }; },
  });
  const base = `/api/sessions/${encodeURIComponent(id)}`;
  assert.equal((await f.post(`${base}/rename`, { name: "\nwrong" })).status, 400);
  assert.equal((await f.post(`${base}/rename`, { name: " " })).status, 400);
  assert.equal((await f.post(`${base}/rename`, { name: "  검증 대기  " })).status, 200);
  assert.equal(calls[0][1], id); assert.equal(calls[0][2], "검증 대기");
  assert.equal((await f.post(`${base}/connection`, {})).status, 200);
  assert.equal(calls[1][1], id);
  assert.equal((await f.post(`${base}/archive`, {})).status, 200);
  assert.equal(calls[2][1], id);
  assert.equal((await f.post("/api/sessions/codex%3Amissing/archive", {})).status, 404);
  const busy = await fixture(t, { discover: async () => ({ sessions: [{ ...session, status: "working" }], warnings: [] }), archive: async () => { throw new Error("must not archive"); } });
  assert.equal((await busy.post(`${base}/archive`, {})).status, 409);
});

test("new sessions accept only discovered project folders and retain native defaults", async t => {
  let received;
  const f = await fixture(t, { create: async (provider, message, options) => { received = { provider, message, options }; return { provider, nativeId: "new" }; } });
  const input = { operationId: crypto.randomUUID(), provider: "codex", message: "new work" };
  assert.equal((await f.post("/api/create", { ...input, workspace: "/unknown" })).status, 400);
  assert.equal((await f.post("/api/create", { ...input, workspace: session.cwd })).status, 202);
  await tick(); assert.equal(received.options.cwd, session.cwd); assert.deepEqual(received.options.routing, {});
});

test("web Claude creation uses the saved launch mode and exposes CLI and BG kinds", async t => {
  const cli = { ...session, provider: "claude", kind: "interactive", id: `claude:${session.nativeId}` };
  const bg = { ...cli, kind: "background", id: "claude:background", nativeId: "abcd1234" };
  const received = [];
  let launchMode = "interactive";
  const f = await fixture(t, {
    discover: async () => ({ sessions: [cli, bg], warnings: [] }),
    create: async (_provider, _message, options) => { received.push(options.executionSettings); return { provider: "claude", nativeId: cli.nativeId }; },
  }, { settingsStore: { load: () => ({ providers: { claude: { launchMode } } }) } });
  const listed = (await (await f.get("/api/sessions")).json()).sessions;
  assert.equal(listed.find(row => row.id === cli.id).canArchive, false);
  assert.equal(listed.find(row => row.id === bg.id).canArchive, true);
  assert.equal(listed.find(row => row.id === cli.id).kind, "interactive");
  for (const mode of ["interactive", "background"]) {
    launchMode = mode;
    assert.equal((await f.post("/api/create", { operationId: crypto.randomUUID(), provider: "claude", message: "proof", workspace: cli.cwd })).status, 202);
    await tick();
    assert.equal(received.at(-1).launchMode, mode);
  }
});

test("session execution views show only explicit native identity matches across project folders", async t => {
  const { ExecutionStore } = await import("../src/execution-store.mjs");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "waga-proof-web-context-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new ExecutionStore(directory);
  const document = JSON.parse(await fs.readFile(new URL("./fixtures/claude-workflow-otel.json", import.meta.url)));
  const unlinked = store.import({ document }, session.cwd);
  const linkedDocument = structuredClone(document);
  for (const resource of linkedDocument.resourceSpans) for (const scope of resource.scopeSpans) for (const span of scope.spans) {
    span.attributes = [...(span.attributes ?? []).filter(row => row.key !== "session.id"), { key: "session.id", value: { stringValue: session.nativeId } }];
  }
  const linked = store.import({ document: linkedDocument }, session.cwd);
  const f = await fixture(t, { discover: async () => ({ sessions: [{ ...session, projectCwd: "/tmp/waga-proof-project-root" }], warnings: [] }) }, { cwd: "/tmp/waga-proof-server", executionStore: store });
  const scope = `?session=${encodeURIComponent(id)}`;
  assert.deepEqual((await (await f.get(`/api/executions${scope}`)).json()).executions.map(row => row.id), [linked.id]);
  assert.equal((await f.get(`/api/executions/${linked.id}${scope}`)).status, 200);
  assert.equal((await f.get(`/api/executions/${unlinked.id}${scope}`)).status, 404);
  assert.equal((await f.get(`/api/executions/${linked.id}`)).status, 404);
  assert.equal((await f.get("/api/executions?session=codex%3Amissing")).status, 404);
});

test("web terminal connection uses native bridge without starting or configuring provider daemons", async t => {
  const calls = [];
  const bridge = new SessionBridge({ providers: [{ name: "codex", list: async () => [session],
    daemonInfo: async options => { calls.push(options); return { status: "running", socketPath: "/tmp/waga-proof.sock" }; },
    prepareNativeSession: async () => { throw new Error("no policy changes in a command preview"); },
  }] });
  const f = await fixture(t, {}, { bridge });
  const response = await f.post(`/api/sessions/${encodeURIComponent(id)}/connection`, {});
  assert.equal(response.status, 200);
  const command = await response.json();
  assert.deepEqual(command.args.slice(0, 4), ["resume", session.nativeId, "--remote", "unix:///tmp/waga-proof.sock"]);
  assert.deepEqual(calls, [{ start: false }]);
  assert.equal((await f.get("/api/sessions")).status, 200);
});

test("drag placement moves directly before or after a same-folder session and preserves hidden entries", async t => {
  const { DockOrderStore } = await import("../src/dock-order.mjs");
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "waga-proof-web-drag-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const orderStore = new DockOrderStore(path.join(directory, "order.json"));
  const rows = ["a", "b", "c", "d"].map(letter => ({ ...session, id: `codex:${letter}` }));
  rows.push({ ...session, id: "codex:other", cwd: "/tmp/waga-proof-other" });
  const f = await fixture(t, { discover: async () => ({ sessions: rows, warnings: [] }) }, { orderStore });
  orderStore.saveWorkspace(session.cwd, ["codex:a", "codex:hidden", "codex:b", "codex:c", "codex:d"]);
  const route = "/api/sessions/codex%3Aa/order";
  const moved = await f.post(route, { targetId: "codex:d", position: "after" });
  assert.equal(moved.status, 200);
  assert.deepEqual((await moved.json()).sessions.map(row => row.id), ["codex:b", "codex:c", "codex:d", "codex:a", "codex:other"]);
  assert.deepEqual(orderStore.load().get(session.cwd), ["codex:hidden", "codex:b", "codex:c", "codex:d", "codex:a"]);
  assert.equal((await (await f.post(route, { targetId: "codex:d", position: "after" })).json()).moved, false);
  await f.post(route, { targetId: "codex:c", position: "before", visibleIds: ["codex:a", "codex:c", "codex:d"] });
  assert.deepEqual(orderStore.load().get(session.cwd), ["codex:hidden", "codex:b", "codex:a", "codex:c", "codex:d"]);
  for (const input of [{ targetId: "codex:other", position: "after" }, { targetId: "codex:a", position: "before" }, { targetId: "codex:missing", position: "after" }, { targetId: "codex:d", position: "invalid" }, { targetId: "codex:b", position: "after", visibleIds: ["codex:a", "codex:c"] }]) {
    assert.equal((await f.post(route, input)).status, 400);
  }
  assert.deepEqual(orderStore.load().get(session.cwd), ["codex:hidden", "codex:b", "codex:a", "codex:c", "codex:d"]);
  const asset = await f.get("/sortable.mjs");
  assert.equal(asset.status, 200); assert.match(asset.headers.get("content-type"), /javascript/);
});

test('web folder and session positions remain stable across activity sorting, disappearance and return', async t => {
  const { DockOrderStore } = await import('../src/dock-order.mjs');
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'waga-proof-web-order-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  let now=0, rows=[{...session,id:'codex:w',cwd:'/tmp/wattari-gattari'},{...session,id:'codex:a',cwd:'/tmp/ai-podcast'}];
  const f=await fixture(t,{discover:async()=>({sessions:rows,warnings:[]})},{now:()=>now,orderStore:new DockOrderStore(path.join(directory,'order.json'))});
  const ids=async()=> (await (await f.get('/api/sessions')).json()).sessions.map(s=>s.id);
  const before=await ids(); rows=rows.toReversed();now+=6000;assert.deepEqual(await ids(),before);
  const removed=rows[0];rows=rows.slice(1);now+=6000;await ids();rows.unshift(removed);now+=6000;assert.deepEqual(await ids(),before);
});

test('ordinary active sessions collect automatically before opening their execution view and stay scoped', async t=>{
 const { ExecutionStore }=await import('../src/execution-store.mjs');
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'waga-proof-web-native-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const executionStore=new ExecutionStore(directory),records=JSON.parse(await fs.readFile(new URL('./fixtures/native-executions/codex.json',import.meta.url))).records;
 const second={...session,id:'codex:other',nativeId:'other',name:'waga-proof-other'};
 const final = { item: { type: "agentMessage", id: "final-result", phase: "final_answer", text: "최종 응답" } };
 const limitedChange = structuredClone(records.find(row => row.item.type === "fileChange"));
 limitedChange.item.changes[0].diff = "a".repeat(4012);
 const secondRecords = [limitedChange, final];
 const recordsFor = target => target.id === second.id ? secondRecords : records;
 const f=await fixture(t,{discover:async()=>({sessions:[session,second],warnings:[]}),execution:async target=>({records:recordsFor(target),nextCursor:null}),
   history:async target=>({messages:recordsFor(target).map(row=>codexConversationItem(row,undefined,true)),nextCursor:null})},{executionStore});
 for(let i=0;i<30&&!executionStore.native(second);i++)await tick();
 assert.ok(executionStore.native(session));assert.ok(executionStore.native(second));
 const viewed = await (await f.get("/api/sessions")).json();
 assert.equal(viewed.sessions.find(row => row.id === session.id).attention, undefined);
 assert.deepEqual(viewed.sessions.find(row => row.id === second.id).attention, { kind: "result", messageId: final.item.id });
 const { artifacts } = await (await f.get(`/api/sessions/${encodeURIComponent(session.id)}/review`)).json();
 const change = records.find(row => row.item.type === "fileChange").item;
 assert.deepEqual(artifacts.find(artifact => artifact.kind === "change"), {
   kind:"change", messageId:change.id, state:"returned", title:change.changes[0].path,
   path:change.changes[0].path, diff:change.changes[0].diff,
 });
 const scope=`?session=${encodeURIComponent(session.id)}`;
 const listing=await (await f.get('/api/executions'+scope)).json();assert.equal(listing.executions.length,1);assert.equal(listing.executions[0].source,'native');
 const native=await(await f.get('/api/executions/'+listing.executions[0].id+scope)).json();assert.ok(native.spans.some(s=>s.command==='printf native-fixture'));
 assert.equal((await f.get('/api/executions/'+executionStore.native(second).id+scope)).status,404);
});


test("web exposes dock usage labels and observation time without provider credentials", async t => {
  const observedAt = Date.now();
  const f = await fixture(t, { discover: async options => {
    assert.equal(options.includeUsage, true);
    return { sessions: [session], warnings: [], providerUsage: {
      claude: { fiveHour: { remainingPercent: 65 }, weekly: { remainingPercent: 94 }, observedAt, secret: "must-not-leak" },
      codex: { remainingPercent: 81, windowDurationMins: 10080, observedAt },
    } };
  } });
  assert.equal((await f.request("/api/sessions")).status, 401);
  const data = await (await f.get("/api/sessions")).json();
  assert.deepEqual(data.usage, [
    { provider: "claude", label: "Claude 5시간 65% 남음 · 주간 94% 남음", summary: "5시간 65% 남음 · 주간 94% 남음", observedAt },
    { provider: "codex", label: "Codex 주간 81% 남음", summary: "주간 81% 남음", observedAt },
  ]);
  assert.ok(!JSON.stringify(data).includes("must-not-leak"));
});

test("web global sessions keep the owning PC even when native IDs and names match", async t => {
  let now = 0, reachable = true;
  const previewFile = "/mnt/c/Pictures/windows screenshot.png";
  const previewData = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const older = { id:"older", name:"Older PC", ssh:"user@older", command:"waga" };
  const current = { id:"current", name:"Current PC", ssh:"user@current", command:"waga" };
  const slow = { id:"slow", name:"Slow PC", ssh:"user@slow", command:"waga" };
  const slowResult = Promise.withResolvers();
  t.after(() => slowResult.resolve());
  const calls = [];
  const message = { id:"answer", role:"assistant", text:"Current PC answer" };
  const f = await fixture(t, {}, {
    now: () => now,
    readHosts: () => ({ local:{ id:"local", name:"Local PC" }, hosts:[older, current, slow] }),
    remoteQuery: async host => {
      if (host.id === slow.id) await slowResult.promise;
      if (!reachable && host.id === current.id) throw Error("offline");
      return { sessions:[session], warnings:[], openSession:true, webHistory:host.id === current.id, webFilePreview:host.id === current.id };
    },
    remoteHistory: async (host, nativeId, options) => {
      calls.push([host.id, nativeId, options.cursor]);
      if (options.cursor === "before-tools") return { sessionId:nativeId, nextCursor:"before-output", messages:[message] };
      if (options.cursor === "before-output") return { sessionId:nativeId, nextCursor:null, messages:[{ id:"prompt", role:"user", text:"Current PC prompt" }] };
      return { sessionId:nativeId, nextCursor:null, messages:[message] };
    },
    remoteFilePreview: async (host, nativeId, file) => {
      assert.equal(host.id, current.id);
      assert.equal(nativeId, session.id);
      assert.equal(file, previewFile);
      return previewData;
    },
  });
  const route = id => `/api/hosts/${id}/sessions/${encodeURIComponent(session.id)}`;
  assert.equal((await f.request("/api/hosts")).status, 401);
  const { hosts } = await (await fetch(`${f.web.origin}/api/hosts`, { headers: { Cookie: f.cookie }, signal: AbortSignal.timeout(1000) })).json();
  assert.deepEqual(hosts.flatMap(host => host.sessions.map(row => row.id)), [`older/${session.id}`, `current/${session.id}`]);
  assert.deepEqual(hosts.flatMap(host => host.sessions.map(row => row.nativeSessionId)), [session.id, session.id]);
  assert.equal(hosts.find(host => host.id === slow.id).status, "unknown");
  assert.equal((await f.get(`${route("older")}/messages`)).status, 409);
  assert.equal((await f.get(`${route("unknown")}/messages`)).status, 404);
  const previewRoute = hostId => `${route(hostId)}/file-preview?${new URLSearchParams({ path: previewFile })}`;
  assert.equal((await f.request(previewRoute("current"))).status, 401);
  assert.equal((await f.get(previewRoute("older"))).status, 409);
  const image = await f.get(previewRoute("current"));
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), previewData);
  const history = await (await f.get(`${route("current")}/messages?cursor=opaque`)).json();
  assert.deepEqual(history.messages, [message]);
  assert.deepEqual(calls, [["current", session.id, "opaque"]]);
  const input = await (await f.get(`${route("current")}/messages?cursor=before-tools&inputOnly=1`)).json();
  assert.deepEqual(input, { input:"Current PC prompt" });
  const spec = await (await f.post(`${route("current")}/connection`, {})).json();
  assert.equal(spec.command, "ssh");
  assert.ok(spec.args.includes(current.ssh));
  slowResult.resolve(); await tick();
  now += 10_001; reachable = false;
  const disconnected = (await (await f.get("/api/hosts")).json()).hosts.find(host => host.id === current.id);
  assert.equal(disconnected.status, "stale");
  assert.equal(disconnected.updatedAt, hosts.find(host => host.id === current.id).updatedAt);
  assert.equal(disconnected.sessions[0].status, "unavailable");
  assert.equal((await f.get(`${route("current")}/messages`)).status, 503);
});

test("missing usage remains unknown instead of displaying an invented allowance", async t => {
  const f = await fixture(t);
  const data = await (await f.get("/api/sessions")).json();
  assert.deepEqual(data.usage.map(row => row.label), [null, null]);
});

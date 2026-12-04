import path from "node:path";
import { fileURLToPath } from "node:url";
import { DockOrderStore } from "./dock-order.mjs";
import { applyOverviewOrder, reconcileOverviewOrder, moveOverviewSession, formatClaudeUsage, formatCodexUsage } from "./overview.mjs";
import crypto from "node:crypto";
import { NativeExecutionCollector, nativeExecution, nativeSpanIdentity } from "./native-execution.mjs";
import http from "node:http";
import { constants as fsFlags } from "node:fs";
import fs from "node:fs/promises";
import { isUtf8 } from "node:buffer";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { launchWorkflow, workflowRunning } from "./workflow-launch.mjs";
import { staleNodes } from "./workflow-evidence.mjs";
import { RunStore } from "./run-store.mjs";
import { handoffText } from "./work-context.mjs";
import { WorkStore } from "./work-store.mjs";
import { WorkAssistant, workSources, sourceVersion } from "./work-assistant.mjs";
import { WorkTracker, needsWorkObservation } from "./work-tracker.mjs";
import { sampleResources } from "./resource-gate.mjs";
import { ExecutionStore } from "./execution-store.mjs";
import { WorkflowStore } from "./workflow-store.mjs";
import { installWebTerminal } from "./web-terminal.mjs";
import { sharedNativeTerminal } from "./web-native-terminal.mjs";
import { openRemoteTerminal, uploadRemoteMessage } from "./web-remote-terminal.mjs";
import { uploadLimit as ATTACHMENT_LIMIT, attachmentDirectory, messageFileName, messageFileIntro, messageFilePrompt, readWebUpload, storeWebUpload } from "./web-upload.mjs";
import { isNativeSessionId } from "./bridge/session-target.mjs";
import { historyStreams } from "./history-stream.mjs";
import { conversationSearch } from "./conversation-search.mjs";
import { claudeConversationRecord, codexConversationItem, isCodexAnswerPhase } from "./session-history.mjs";
import { previewText } from "./session-preview.mjs";
import { WagaSettingsStore } from "./waga-settings.mjs";
import { WebDraftStore } from "./web-draft-store.mjs";
import { WebAppearanceStore } from "./web-appearance-store.mjs";
import { spanChanges } from "./web/executions.mjs";
import { GlobalDock } from "./global-dock.mjs";
import { loadHosts, queryHost, queryHostFilePreview, queryHostHistory, remoteCommand } from "./global-hosts.mjs";

const ASSETS = new Map([
  ["/", ["desktop.html", "text/html; charset=utf-8"]],
  ["/list", ["index.html", "text/html; charset=utf-8"]],
  ["/pane", ["index.html", "text/html; charset=utf-8"]],
  ["/desktop", ["desktop.html", "text/html; charset=utf-8"]],
  ["/desktop.mjs", ["desktop.mjs", "text/javascript; charset=utf-8"]],
  ["/desktop.css", ["desktop.css", "text/css; charset=utf-8"]],
  ["/codex-icon.png", ["codex-icon.png", "image/png"]],
  ["/claude-icon.svg", ["claude-icon.svg", "image/svg+xml"]],
  ["/provider-icon.mjs", ["provider-icon.mjs", "text/javascript; charset=utf-8"]],
  ["/galaxy-3.4.0.min.js", ["vendor/galaxy-3.4.0.min.js", "text/javascript; charset=utf-8"]],
  ["/afterlight-engine.mjs", ["vendor/afterlight-engine.mjs", "text/javascript; charset=utf-8"]],
  ["/cosmos-wallpaper.mjs", ["cosmos-wallpaper.mjs", "text/javascript; charset=utf-8"]],
  ["/cosmos-nebula.mjs", ["cosmos-nebula.mjs", "text/javascript; charset=utf-8"]],
  ["/cosmos-radial-noise.png", ["vendor/cosmos-radial-noise.png", "image/png"]],
  ["/milky-way.jpg", ["milky-way.jpg", "image/jpeg"]],
  ["/api.mjs", ["api.mjs", "text/javascript; charset=utf-8"]],
  ["/drafts.mjs", ["drafts.mjs", "text/javascript; charset=utf-8"]],
  ["/image-editor.mjs", ["image-editor.mjs", "text/javascript; charset=utf-8"]],
  ["/conversation.mjs", ["conversation.mjs", "text/javascript; charset=utf-8"]],
  ["/conversation-search.mjs", ["conversation-search.mjs", "text/javascript; charset=utf-8"]],
  ["/format.mjs", ["format.mjs", "text/javascript; charset=utf-8"]],
  ["/theme.mjs", ["theme.mjs", "text/javascript; charset=utf-8"]],
  ["/fonts.mjs", ["fonts.mjs", "text/javascript; charset=utf-8"]],
  ["/settings.mjs", ["settings.mjs", "text/javascript; charset=utf-8"]],
  ["/markdown-it.mjs", [new URL(import.meta.resolve("markdown-it/browser")), "text/javascript; charset=utf-8"]],
  ["/highlight.mjs", [new URL(import.meta.resolve("@highlightjs/cdn-assets/es/highlight.min.js")), "text/javascript; charset=utf-8"]],
  ["/history-stream.mjs", ["history-stream.mjs", "text/javascript; charset=utf-8"]],
  ["/sortable.mjs", [new URL(import.meta.resolve("sortablejs/modular/sortable.esm.js")), "text/javascript; charset=utf-8"]],
  ["/app.mjs", ["app.mjs", "text/javascript; charset=utf-8"]],
  ["/native-question.mjs", ["native-question.mjs", "text/javascript; charset=utf-8"]],
  ["/terminal.mjs", ["terminal.mjs", "text/javascript; charset=utf-8"]],
  ["/xterm.mjs", [new URL(import.meta.resolve("@xterm/xterm/lib/xterm.mjs")), "text/javascript; charset=utf-8"]],
  ["/xterm-fit.mjs", [new URL(import.meta.resolve("@xterm/addon-fit/lib/addon-fit.mjs")), "text/javascript; charset=utf-8"]],
  ["/xterm.css", [new URL(import.meta.resolve("@xterm/xterm/css/xterm.css")), "text/css; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
]);
const webAssetURL = file => file instanceof URL ? file : new URL(`./web/${file}`, import.meta.url);
const publicAssetPaths = new Set(Array.from(ASSETS.values(), ([file]) => fileURLToPath(webAssetURL(file))));
const LEGACY_COOKIE = "waga_web";
const fail = (status, message) => Object.assign(new Error(message), { status });
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function sameSecret(left, right) {
  return typeof left === "string" && Buffer.byteLength(left) === Buffer.byteLength(right)
    && crypto.timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

async function body(request, limit = 64 * 1024) {
  if (request.headers["content-type"]?.split(";", 1)[0] !== "application/json") throw fail(415, "JSON 요청이 필요합니다.");
  const pieces = [];
  let size = 0;
  for await (const piece of request) {
    size += piece.length;
    if (size > limit) throw fail(413, "입력이 너무 큽니다.");
    pieces.push(piece);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(pieces).toString("utf8")); }
  catch { throw fail(400, "JSON을 읽을 수 없습니다."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail(400, "잘못된 요청입니다.");
  return value;
}

const TEXT_PREVIEW_LIMIT = 512 * 1024;
const imageTypes = new Map([
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".webp", "image/webp"],
]);
const textLanguages = new Map([
  [".sh", "bash"], [".json", "json"], [".jsonl", ""], [".md", "markdown"], [".txt", ""], [".log", ""],
  [".js", "javascript"], [".mjs", "javascript"], [".cjs", "javascript"], [".jsx", "javascript"],
  [".ts", "typescript"], [".tsx", "typescript"], [".css", "css"], [".html", "xml"],
  [".py", "python"], [".rs", "rust"], [".toml", "ini"], [".yaml", "yaml"], [".yml", "yaml"],
]);
const isImage = filename => imageTypes.has(path.extname(filename).toLowerCase());
function previewFormat(filename) {
  const extension = path.extname(filename).toLowerCase();
  const type = imageTypes.get(extension);
  if (type) return { type, limit: ATTACHMENT_LIMIT };
  const language = textLanguages.get(extension);
  if (language !== undefined) return { type: "text/plain; charset=utf-8", language, limit: TEXT_PREVIEW_LIMIT };
}
const uploadId = /^upload-[a-zA-Z0-9]{6}$/;
const imagePreview = id => `/api/attachment-images/${id}`;

async function attachmentImageFile(directory, id) {
  const upload = path.join(directory, id);
  try {
    if (!(await fs.lstat(upload)).isDirectory()) return null;
    const entries = await fs.readdir(upload, { withFileTypes: true });
    const file = entries[0];
    if (entries.length !== 1 || !file.isFile()) return null;
    return isImage(file.name) ? path.join(upload, file.name) : null;
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) return null;
    throw error;
  }
}

async function resolveAttachmentImage(directory, filename) {
  if (typeof filename !== "string" || !path.isAbsolute(filename)) return null;
  const { dir } = path.parse(path.relative(directory, filename));
  if (!uploadId.test(dir)) return null;
  const file = await attachmentImageFile(directory, dir);
  return file === filename ? { title: path.basename(file), path: file, preview: imagePreview(dir) } : null;
}

async function reviewArtifacts(directory, rows, spans, session, works) {
  const byId = new Map(spans.map(span => [span.id, span]));
  const attachments = new Map(works.filter(work => work.session.cwd === session.cwd && work.messageId && work.attachments?.length)
    .map(work => [work.messageId, work.attachments]));
  const artifacts = [];
  for (const row of rows.toReversed()) {
    if (row.role === "user") {
      for (const filename of attachments.get(row.id) ?? []) {
        const image = await resolveAttachmentImage(directory, filename);
        if (image) artifacts.push({ kind: "image", messageId: row.id, ...image });
        if (artifacts.length >= 20) return artifacts;
      }
    }
    if (row.role !== "activity") continue;
    const span = byId.get(nativeSpanIdentity(session, row.id).id);
    if (span) for (const change of spanChanges(span)) {
      if (!change.unavailable) artifacts.push({ kind: "change", messageId: row.id, title: change.path, state: span.state, ...change });
      if (artifacts.length >= 20) return artifacts;
    }
    if (row.kind === "command" && row.output && row.state !== "running") {
      artifacts.push({ kind: "output", messageId: row.id, title: row.command || row.text, state: row.state, text: row.output });
    }
    if (artifacts.length >= 20) return artifacts;
  }
  return artifacts;
}

const previewNotFound = () => fail(404, "미리 볼 수 있는 파일을 찾을 수 없습니다.");

async function readPreviewFile(file, { canonical, limit }) {
  try {
    const handle = await fs.open(file, fsFlags.O_RDONLY | fsFlags.O_NOFOLLOW | fsFlags.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > limit) throw previewNotFound();
      // Read the verified descriptor and cap the range even when a log grows after stat.
      if (canonical && await fs.realpath(`/proc/self/fd/${handle.fd}`) !== file) throw previewNotFound();
      const pieces = [];
      for await (const piece of handle.createReadStream({ start: 0, end: limit, autoClose: false })) pieces.push(piece);
      const data = Buffer.concat(pieces);
      if (data.length > limit) throw previewNotFound();
      return data;
    } finally { await handle.close(); }
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP", "EACCES"].includes(error.code)) throw previewNotFound();
    throw error;
  }
}

async function registeredPreview(filename, directory) {
  const root = path.dirname(directory);
  const registries = isImage(filename) ? ["web-preview-images.json", "web-preview-files.json"] : ["web-preview-files.json"];
  for (const registry of registries) {
    try {
      const entries = JSON.parse(await fs.readFile(path.join(root, registry), "utf8"));
      if (Array.isArray(entries) && entries.includes(filename)) return true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return false;
}

async function trackedPreviewFile(filename, session) {
  const workspace = workspaceOf(session);
  const relative = path.relative(workspace, filename);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return false;
  const { dir, base } = path.parse(filename);
  try {
    const { stdout } = await promisify(execFile)("git",
      ["--literal-pathspecs", "-C", dir, "ls-files", "-z", "--", base],
      { timeout: 2000, maxBuffer: 64 * 1024 });
    return stdout === `${base}\0`;
  } catch (error) {
    if (error.code === 128 || error.code === "ENOENT") return false;
    throw error;
  }
}

function filePreviewFormat(filename) {
  const format = filename && path.isAbsolute(filename) && !filename.includes("\0") && previewFormat(filename);
  if (!format) throw previewNotFound();
  return format;
}

export async function readWebFilePreview(filename, { attachmentRoot = attachmentDirectory(), findSession, attached = false }) {
  const format = filePreviewFormat(filename);
  const real = await fs.realpath(filename).catch(error => {
    if (["ENOENT", "ENOTDIR", "ELOOP", "EACCES"].includes(error.code)) throw previewNotFound();
    throw error;
  });
  // Only files already published as web assets may bypass the workspace rule.
  if (publicAssetPaths.has(real)) return { format, data: await readPreviewFile(real, { canonical: true, limit: format.limit }) };
  const attachment = attached || await resolveAttachmentImage(attachmentRoot, filename);
  if (!attachment && !await registeredPreview(filename, attachmentRoot)) {
    const session = await findSession();
    if (!session || !await trackedPreviewFile(filename, session)) throw previewNotFound();
  }
  return { format, data: await readPreviewFile(filename, { canonical: !attachment, limit: format.limit }) };
}

function replyFilePreview(response, format, data) {
  if (format.language) response.setHeader("X-Waga-Preview-Language", format.language);
  response.writeHead(200, { "Content-Type": format.type, "Cross-Origin-Resource-Policy": "same-origin" });
  response.end(data);
}

async function readUpload(request, response, label = "첨부 파일") {
  if (request.headers["content-type"] !== "application/octet-stream") throw fail(415, "파일 바이트가 필요합니다.");
  const tooLarge = () => {
    response.setHeader("Connection", "close");
    return fail(413, `${label}은 20 MiB까지 저장할 수 있습니다.`);
  };
  if (Number(request.headers["content-length"]) > ATTACHMENT_LIMIT) throw tooLarge();

  // An early return from this iterator leaves the socket available for the 413.
  const data = await readWebUpload(request.iterator({ destroyOnReturn: false }), tooLarge);
  if (!request.complete || response.destroyed) throw fail(400, "파일 전송이 중단됐습니다.");
  return data;
}

async function saveAttachment(request, response, directory, name) {
  if (!name || name === "." || name === ".." || /[\\/\p{Cc}]/u.test(name) || Buffer.byteLength(name) > 255) {
    throw fail(400, "올바른 파일 이름이 필요합니다.");
  }
  const data = await readUpload(request, response);
  const filename = await storeWebUpload(directory, name, data);
  if (response.destroyed) {
    await fs.rm(path.dirname(filename), { recursive: true, force: true });
    throw fail(400, "파일 전송이 중단됐습니다.");
  }
  return filename;
}

const workspaceOf = session => path.resolve(session.projectCwd || session.cwd);

function publicSession(session) {
  const { id, provider, name, cwd, status, updatedAt } = session;
  return { id, provider, name, cwd, workspace: workspaceOf(session), status, updatedAt, canControl: true,
    ...(session.kind ? { kind: session.kind, canArchive: session.kind !== "interactive" } : {}) };
}

// Native providers own sessions and decisions; the web attaches their frontend.
export async function startWebServer({ bridge, cwd = process.cwd(), filterCwd, port = 4317, appearanceStore = new WebAppearanceStore(),
  token = crypto.randomBytes(32).toString("hex"), now = Date.now, settingsStore = new WagaSettingsStore(), workflowStore = new WorkflowStore(), executionStore = new ExecutionStore(), runStore = new RunStore(), workStore = new WorkStore(), orderStore = new DockOrderStore(), launch = launchWorkflow, running = workflowRunning, assistant = new WorkAssistant({ store: workStore }), terminalFactory,
  readHosts = loadHosts, remoteQuery = queryHost, remoteHistory = queryHostHistory, remoteTerminal = openRemoteTerminal, remoteMessageFile = uploadRemoteMessage,
  remoteFilePreview = queryHostFilePreview,
  attachmentsDirectory = attachmentDirectory() } = {}) {
  if (!bridge) throw new TypeError("A session bridge is required");
  const attachmentRoot = path.resolve(attachmentsDirectory);
  const webDrafts = new WebDraftStore(path.join(path.dirname(attachmentRoot), "web-drafts"));
  let promptFiles;
  async function matchMessageFiles(rows) {
    const prompts = rows.filter(row => row.role === "user" && row.text.startsWith(messageFileIntro));
    if (!prompts.length) return;
    let info;
    try { info = await fs.stat(attachmentRoot); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    if (!promptFiles || promptFiles.ino !== info.ino || promptFiles.mtime !== info.mtimeMs) {
      const paths = new Map();
      for (const entry of await fs.readdir(attachmentRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || !uploadId.test(entry.name)) continue;
        const file = path.join(attachmentRoot, entry.name, messageFileName);
        paths.set(messageFilePrompt(file), file);
      }
      promptFiles = { ino: info.ino, mtime: info.mtimeMs, paths };
    }
    // Compare with the complete prompt emitted for a Waga upload. Transcript text never chooses a path.
    const matched = new Map();
    for (const { id, text } of prompts) {
      const prompt = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
      const file = promptFiles.paths.get(prompt);
      if (file) matched.set(id, file);
    }
    return matched;
  }
  async function readMessageFile(file) {
    try { return (await readPreviewFile(file, { canonical: true, limit: ATTACHMENT_LIMIT })).toString("utf8"); }
    catch (error) { if (error.status === 404) return ""; throw error; }
  }
  // Match native user messages by fingerprint and explicit upload metadata.
  const sentAttachments = new WorkStore(path.join(attachmentRoot, "sent"), { attachmentsOnly: true });
  async function validateAttachments(files) {
    if (!Array.isArray(files)) throw fail(400, "첨부 이미지 목록이 필요합니다.");
    const paths = [...new Set(files)];
    for (const filename of paths) {
      if (!await resolveAttachmentImage(attachmentRoot, filename)) throw fail(400, "저장된 첨부 이미지를 찾을 수 없습니다.");
    }
    return paths;
  }
  const [settingsDialog, searchDialog] = await Promise.all(["settings-dialog.html", "conversation-search-dialog.html"]
    .map(file => fs.readFile(new URL(`./web/${file}`, import.meta.url), "utf8")));
  const assets = new Map(await Promise.all([...ASSETS].map(async ([route, [file, type]]) => {
    const url = webAssetURL(file);
    const data = type.startsWith("text/html")
      ? (await fs.readFile(url, "utf8")).replace("<!-- waga-settings-dialog -->", () => settingsDialog)
        .replace("<!-- waga-search-dialog -->", () => searchDialog)
      : await fs.readFile(url);
    return [route, { type, data }];
  })));
  const wmkit = new URL("./", import.meta.resolve("@surdeddd/wmkit"));
  for (const entry of await fs.readdir(wmkit, { withFileTypes: true })) {
    if (!entry.isFile() || (entry.name !== "index.js" && !/^chunk-[A-Z0-9]+\.js$/.test(entry.name))) continue;
    assets.set(`/wmkit/${entry.name}`, { type: "text/javascript; charset=utf-8", data: await fs.readFile(new URL(entry.name, wmkit)) });
  }
  const cosmos = fileURLToPath(new URL("./", import.meta.resolve("@eluvade/cosmos")));
  for (const entry of await fs.readdir(cosmos, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    const file = path.join(entry.parentPath, entry.name);
    const route = `/cosmos/${path.relative(cosmos, file).split(path.sep).join("/")}`;
    assets.set(route, { type: "text/javascript; charset=utf-8", data: await fs.readFile(file) });
  }
  const jobs = new Map(), previews = new Map(), attention = new Map();
  let viewOrder = new Map();
  const orderedSessions = sessions => {
    viewOrder = reconcileOverviewOrder(viewOrder, [...sessions].sort((a, b) => workspaceOf(a).localeCompare(workspaceOf(b))), orderStore.load());
    return applyOverviewOrder(sessions, viewOrder);
  };
  let snapshot = null, discovering = null, readingRequests = null, requestsSnapshot = null;
  let active = 0, closing = false, closed = null;
  let globalDock, nextHostsRefresh = 0;
  const search = conversationSearch(now);
  async function connectedHosts() {
    if (!globalDock || now() >= nextHostsRefresh && !globalDock.pending) {
      const config = readHosts();
      if (!globalDock) globalDock = new GlobalDock(config, { query: remoteQuery });
      else globalDock.config = config;
      nextHostsRefresh = now() + 10_000;
      const first = Promise.withResolvers();
      await Promise.race([globalDock.refresh(first.resolve), first.promise]);
    }
    return globalDock.rows();
  }
  async function resolveRemoteSession(hostId, sessionId) {
    const host = (await connectedHosts()).find(row => !row.local && row.id === hostId);
    if (!host) throw fail(404, "등록된 PC를 찾을 수 없습니다.");
    if (!["available", "partial"].includes(host.status)) throw fail(503, "원격 PC의 연결을 확인해 주세요.");
    if (!host.summary?.sessions.some(row => row.id === sessionId)) throw fail(404, "등록된 PC에서 세션을 찾을 수 없습니다.");
    return host;
  }
  const checkRemoteInput = (host, sessionId) => {
    if (!host.summary.webInput || !isNativeSessionId(sessionId)) throw fail(409, "이 PC의 Waga는 웹 입력을 지원하지 않습니다.");
  };
  async function handleDraft(id, request, response) {
    if (request.method === "GET") { json(response, 200, webDrafts.read(id)); return; }
    if (request.method !== "POST") throw fail(405, "허용되지 않은 초안 요청입니다.");
    const revision = request.headers["x-waga-draft-revision"];
    if (revision !== "new" && !/^[a-f0-9]{64}$/.test(revision ?? "")) throw fail(400, "초안을 다시 조회해 주세요.");
    const data = await readUpload(request, response, "초안");
    if (!isUtf8(data)) throw fail(400, "초안은 UTF-8 텍스트여야 합니다.");
    json(response, 200, webDrafts.save(id, revision, data));
  }
  const noteAttention = (session, rows) => {
    const latestInput = rows.findLastIndex(row => row.role === "user");
    const result = rows.slice(latestInput + 1).findLast(row => row.id && (
      row.role === "assistant" && (session.provider !== "codex" || isCodexAnswerPhase(row.phase))
      || row.role === "activity" && row.state === "error"));
    if (result) attention.set(session.id, { messageId: result.id, kind: result.role === "assistant" ? "result" : "error" });
    else attention.delete(session.id);
  };
  const webSessions = sessions => orderedSessions(sessions).map(session => ({ ...publicSession(session), attention: attention.get(session.id) }));
  const collector = new NativeExecutionCollector({ bridge, store: executionStore, onRecords(session, records) {
    const rows = session.provider === "claude"
      ? records.flatMap(row => claudeConversationRecord(row, session, "") ?? [])
      : records.map(row => codexConversationItem(row, undefined, true)).filter(Boolean);
    noteAttention(session, rows);
  } });
  const tracker = new WorkTracker({ bridge, store: workStore, executions: executionStore, now });
  const trackPage = (session, page) => {
    noteAttention(session, page.messages);
    try { page.work = tracker.observe({ ...session, status: tracker.sessions.get(session.id)?.status ?? session.status }, page); }
    catch (error) { page.workTrackingError = error.message; }
  };
  const streams = historyStreams(bridge, { onPage: trackPage });
  const discover = async () => {
    if (snapshot && now() - snapshot.at < 5_000) return snapshot.value;
    if (!discovering) discovering = Promise.resolve().then(() => bridge.discover({ cwd: filterCwd, includeUsage: true }))
      .then(value => { snapshot = { at: now(), value }; return value; }).finally(() => { discovering = null; });
    return discovering;
  };
  async function conversationSources(all, sessionId) {
    const sources = [];
    let unavailableHosts = 0;
    if (all || !sessionId?.includes("/")) {
      for (const row of (await discover()).sessions) {
        if (all || row.id === sessionId) sources.push({ ...row, read: options => bridge.history(row, { ...options, activities: true }),
          matchMessageFiles, readMessageFile });
      }
    }
    if (all || sessionId?.includes("/")) {
      for (const host of (await connectedHosts()).filter(row => !row.local)) {
        if (!all && !sessionId.startsWith(`${host.id}/`)) continue;
        if (!["available", "partial"].includes(host.status) || !host.summary?.webHistory) {
          unavailableHosts++;
          continue;
        }
        for (const row of host.summary.sessions) {
          const id = `${host.id}/${row.id}`;
          if (all || id === sessionId) sources.push({ ...row, id, hostName: host.name, read: options => remoteHistory(host, row.id, options) });
        }
      }
    }
    // Search the open conversation first even when the scope covers all PCs.
    sources.sort((a, b) => Number(b.id === sessionId) - Number(a.id === sessionId));
    return { sources, unavailableHosts };
  }
  const recent = async () => {
    if (requestsSnapshot && now() - requestsSnapshot.at < 2_000) return requestsSnapshot.value;
    if (!readingRequests) readingRequests = Promise.resolve().then(() => bridge.recentRequests())
      .then(value => { requestsSnapshot = { at: now(), value }; return value; }).finally(() => { readingRequests = null; });
    return readingRequests;
  };
  const preview = async (session, inputOnly) => {
    const key = `${session.id}\n${session.cwd}\n${inputOnly}`;
    const existing = previews.get(key);
    if (existing && (existing.pending || now() - existing.at < 5_000)) return existing.pending ?? existing.value;
    const entry = { at: now() };
    entry.pending = Promise.resolve().then(() => bridge.preview(session, { inputOnly })).then(value => {
      entry.value = inputOnly ? { input: value.input }
        : { input: value.input, output: value.output, limited: Boolean(value.limited), observedAt: now() };
      return entry.value;
    }).catch(error => { previews.delete(key); throw error; }).finally(() => { entry.pending = null; });
    previews.set(key, entry);
    if (previews.size > 20) previews.delete(previews.keys().next().value);
    return entry.pending;
  };
  const json = (response, status, value) => {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    response.end(JSON.stringify(value));
  };
  let origin, cookieName;
  const authenticated = request => {
    const cookies = request.headers.cookie?.split(/;\s*/) ?? [];
    const value = name => cookies.find(cookie => cookie.startsWith(`${name}=`))?.slice(name.length + 1);
    return sameSecret(value(cookieName) ?? value(LEGACY_COOKIE), token);
  };
  const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 15_000 }, async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    try {
      if (request.headers.host !== new URL(origin).host) throw fail(403, "로컬 주소로 접속해 주세요.");
      if (request.headers.origin && request.headers.origin !== origin) throw fail(403, "다른 웹사이트의 요청은 허용하지 않습니다.");
      const url = new URL(request.url, origin);
      const ancestors = url.pathname === "/pane" ? "'self'" : "'none'";
      response.setHeader("Content-Security-Policy", `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob:; frame-ancestors ${ancestors}; base-uri 'none'; form-action 'self'`);
      if (request.method === "GET" && assets.has(url.pathname)) {
        const asset = assets.get(url.pathname);
        response.writeHead(200, { "Content-Type": asset.type }); response.end(asset.data); return;
      }
      const runMatch = /^\/api\/runs\/([^/]+)(?:\/(events|traces|control))?$/.exec(url.pathname);
      const bearer = request.headers.authorization?.startsWith("Bearer ") ? request.headers.authorization.slice(7) : "";
      const nativeRun = !request.headers.origin && ((url.pathname === "/api/runs" && sameSecret(bearer, token))
        || (runMatch && runMatch[2] !== "control" && runStore.authenticates(runMatch[1], bearer)));
      if (request.method === "POST" && !nativeRun && request.headers.origin !== origin) throw fail(403, "동일한 웹 화면에서 요청해 주세요.");
      if (request.method === "POST" && url.pathname === "/api/auth") {
        if (!sameSecret((await body(request)).token, token)) throw fail(401, "실행 시 표시된 접속 링크를 열어 주세요.");
        response.setHeader("Set-Cookie", `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/`);
        json(response, 200, { authenticated: true }); return;
      }
      if (!nativeRun && !authenticated(request)) throw fail(401, "실행 시 표시된 접속 링크를 열어 주세요.");
      if (closing) throw fail(503, "웹 서버가 종료 중입니다.");
      if (url.pathname === "/api/appearance") {
        if (request.method === "GET") { json(response, 200, { appearance: appearanceStore.load() }); return; }
        if (request.method === "POST") {
          const input = await body(request, 8192);
          json(response, 200, { appearance: appearanceStore.save(input, { importLegacy: input.importLegacy === true }) }); return;
        }
      }
      if (url.pathname === "/api/desktop-appearance") {
        if (request.method === "GET") { json(response, 200, appearanceStore.loadDesktop()); return; }
        if (request.method === "POST") { json(response, 200, appearanceStore.saveDesktop(await body(request, 1024))); return; }
      }
      if (request.method === "GET" && url.pathname === "/api/hosts") {
        const [local, ...remote] = await connectedHosts();
        json(response, 200, { local: { id: local.id, name: local.name }, hosts: remote.map(host => ({
          id: host.id, name: host.name, status: host.status, updatedAt: host.updatedAt,
          sessions: (host.summary?.sessions ?? []).map(session => ({
            ...publicSession(session), id: `${host.id}/${session.id}`, nativeSessionId: session.id, hostId: host.id, hostName: host.name,
            status: ["available", "partial"].includes(host.status) ? session.status : "unavailable",
            canControl: ["available", "partial"].includes(host.status) && host.summary.webInput === true && isNativeSessionId(session.id),
            hostReachable: ["available", "partial"].includes(host.status), webHistory: host.summary.webHistory === true,
            canConnect: ["available", "partial"].includes(host.status) && host.summary.openSession === true,
          })),
        })) }); return;
      }
      if (request.method === "GET" && url.pathname === "/api/conversation-search") {
        const q = url.searchParams.get("q")?.trim(), scope = url.searchParams.get("scope");
        if (!q || q.length > 200 || q.includes("\0") || !["current", "all"].includes(scope)) throw fail(400, "검색어와 검색 범위를 확인해 주세요.");
        const { sources, unavailableHosts } = await conversationSources(scope === "all", url.searchParams.get("sessionId"));
        try {
          const result = await search.query(sources, q, { refresh: url.searchParams.get("refresh") === "1" });
          json(response, 200, { ...result, unavailableHosts }); return;
        } catch (error) {
          if (error.code === "ERR_UNKNOWN_BUILTIN_MODULE") throw fail(503, "대화 검색은 SQLite를 지원하는 Node.js가 필요합니다.");
          throw error;
        }
      }
      if (request.method === "GET" && url.pathname === "/api/conversation-search/locate") {
        const sessionId = url.searchParams.get("sessionId"), id = url.searchParams.get("messageId");
        if (!sessionId || !id) throw fail(400, "세션과 메시지를 확인해 주세요.");
        const { sources } = await conversationSources(false, sessionId);
        if (!sources.length) throw fail(404, "세션의 대화 기록을 읽을 수 없습니다.");
        const controller = new AbortController();
        response.once("close", () => controller.abort());
        const page = await search.locate(sources[0], id, controller.signal);
        if (!page) throw fail(404, "원문에서 메시지를 찾을 수 없습니다. 다시 검색해 주세요.");
        json(response, 200, page); return;
      }
      const remote = /^\/api\/hosts\/([^/]+)\/sessions\/([^/]+)\/(messages|connection|terminal|draft|message-file|file-preview)$/.exec(url.pathname);
      if (remote) {
        const hostId = decodeURIComponent(remote[1]), sessionId = decodeURIComponent(remote[2]);
        const host = await resolveRemoteSession(hostId, sessionId);
        const target = `${hostId}/${sessionId}`;
        if (request.method === "GET" && remote[3] === "file-preview") {
          if (!host.summary.webFilePreview || !isNativeSessionId(sessionId)) throw fail(409, "파일을 보려면 이 PC의 Waga를 업데이트해 주세요.");
          const filename = url.searchParams.get("path"), format = filePreviewFormat(filename);
          const controller = new AbortController();
          response.once("close", () => controller.abort());
          const data = await remoteFilePreview(host, sessionId, filename, { limit: format.limit, signal: controller.signal });
          replyFilePreview(response, format, data); return;
        }
        if (remote[3] === "draft") {
          checkRemoteInput(host, sessionId);
          await handleDraft(target, request, response); return;
        }
        if (request.method === "POST" && remote[3] === "terminal") {
          checkRemoteInput(host, sessionId);
          const input = await body(request);
          json(response, 200, terminals.ticket(target, { observe: input.observe === true })); return;
        }
        if (request.method === "POST" && remote[3] === "message-file") {
          checkRemoteInput(host, sessionId);
          const data = await readUpload(request, response);
          json(response, 201, await remoteMessageFile(host, data)); return;
        }
        if (request.method === "POST" && remote[3] === "connection") {
          if (!host.summary.openSession) throw fail(409, "이 PC의 Waga는 세션 직접 연결을 지원하지 않습니다.");
          json(response, 200, remoteCommand(host, { interactive: true, sessionId })); return;
        }
        if (request.method === "GET" && remote[3] === "messages") {
          if (!host.summary.webHistory) throw fail(409, "이 PC의 Waga는 웹 대화 조회를 지원하지 않습니다.");
          const cursor = url.searchParams.get("cursor");
          if (cursor !== null && (!cursor || cursor.length > 4096)) throw fail(400, "잘못된 대화 위치입니다.");
          try {
            if (url.searchParams.get("inputOnly") !== "1") {
              json(response, 200, await remoteHistory(host, sessionId, { cursor }));
            } else {
              const signal = AbortSignal.timeout(8_000), seen = new Set();
              let next = cursor, input = "";
              do {
                signal.throwIfAborted();
                seen.add(next);
                const page = await remoteHistory(host, sessionId, { cursor: next, signal });
                input = page.messages.findLast(row => row.role === "user")?.text ?? "";
                next = page.nextCursor;
              } while (!input && next && !seen.has(next));
              json(response, 200, { input: previewText(input) });
            }
          }
          catch { throw fail(502, "원격 대화를 읽지 못했습니다. PC의 Waga 연결 상태를 확인해 주세요."); }
          return;
        }
        throw fail(405, "허용되지 않은 원격 요청입니다.");
      }
      const scopeId = url.searchParams.get("session");
      const scopeSession = scopeId ? (await discover()).sessions.find(row => row.id === scopeId) : null;
      if (scopeId && !scopeSession) throw fail(404, "세션을 찾을 수 없습니다.");
      const scopeCwd = scopeSession ? workspaceOf(scopeSession) : cwd;
      const scopeFolders = scopeSession ? [...new Set([scopeCwd, scopeSession.cwd])] : [cwd];
      const belongs = row => {
        if (!scopeSession) return true;
        if (row.workId && workStore.read(row.workId).session.id === scopeSession.id) return true;
        const ids = new Set([scopeSession.id, scopeSession.nativeId, scopeSession.sessionId].filter(Boolean));
        const spans = row.spans ?? row.traceSpans ?? [];
        return ids.has(row.sessionId) || spans.some(span => [span.attributes?.["session.id"], span.attributes?.["gen_ai.conversation.id"]].some(id => ids.has(id)))
          || row.nodes?.some(node => node.sessions?.some(session => ids.has(session.id)) || node.attempts.some(attempt => ids.has(attempt.worker?.sessionId) || ids.has(attempt.review?.sessionId)));
      };
      const runInScope = row => belongs(row) && (scopeFolders.includes(row.cwd)
        || Boolean(scopeSession && row.workId && workStore.read(row.workId).session.id === scopeSession.id));
      if (request.method === "GET" && url.pathname === "/api/resources") { json(response, 200, sampleResources()); return; }
      if (url.pathname === "/api/works") {
        if (!scopeSession) throw fail(400, "작업의 담당 세션이 필요합니다.");
        if (request.method === "POST") {
          const input = await body(request, 128 * 1024);
          if (input.nativeMessageId) {
            if (typeof input.nativeMessageId !== 'string' || input.nativeMessageId.length > 500) throw fail(400, '원문 메시지 ID를 확인해 주세요.');
            const bundle = await workSources(bridge, scopeSession, input.nativeMessageId, executionStore.native(scopeSession), '');
            if (!bundle.message) throw fail(404, '원문 지시를 현재 기록에서 찾을 수 없습니다.');
            workStore.reconcile(scopeSession.id, [bundle.message]);
            json(response, 200, workStore.observe(bundle.message, scopeSession)); return;
          }
          if (input.attachments !== undefined) input.attachments = await validateAttachments(input.attachments);
          const history = await bridge.history(scopeSession, { activities: false });
          json(response, 201, workStore.create(input, scopeSession, history.messages)); return;
        }
        if (request.method === "GET") {
          const history = workStore.list(scopeSession.id).some(row => !row.messageId && row.submitAttemptedAt) ? await bridge.history(scopeSession, { activities: false }) : null;
          json(response, 200, { works: history ? workStore.reconcile(scopeSession.id, history.messages) : workStore.list(scopeSession.id) }); return;
        }
      }
      const workMatch = /^\/api\/works\/([^/]+)$/.exec(url.pathname);
      if (workMatch) {
        const work = workStore.read(workMatch[1]);
        if (!scopeSession || work.session.id !== scopeSession.id) throw fail(404, "현재 세션의 작업이 아닙니다.");
        if (request.method === "POST") { const input = await body(request);
          if (input.plan) {
            const previous = input.plan.replanFrom ? runStore.read(input.plan.replanFrom) : undefined;
            if (previous && await running(previous.id)) throw fail(409, '이전 실행기가 끝난 뒤 재계획해 주세요.');
            if (previous && runStore.read(previous.id).revision !== previous.revision) throw fail(409, '이전 실행 상태가 변경됐습니다. 다시 확인해 주세요.');
            json(response, 200, workStore.plan(work.id, input.plan, previous)); return;
          }
          if (input.analyze) {
            const bundle = await workSources(bridge, scopeSession, work.messageId, executionStore.native(scopeSession), work.instruction, work.context);
            json(response, 202, assistant.start(work, bundle, { refresh: input.refresh === true })); return;
          }
          if (input.launch || input.analysisId || input.executePlan !== undefined) {
            if ([input.launch !== undefined, input.analysisId !== undefined, input.executePlan !== undefined].filter(Boolean).length !== 1) throw fail(400, '실행할 계획은 하나의 경로로 지정해 주세요.');
            if (!UUID.test(input.launchId ?? '')) throw fail(400, '실행 요청 ID가 필요합니다.');
            const previous = workStore.read(work.id).launches?.find(item => item.id === input.launchId || input.analysisId && item.analysisId === input.analysisId || input.executePlan && item.planRevision === input.executePlan);
            if (previous) { json(response, 200, previous); return; }
            let definition = input.launch;
            if (input.executePlan !== undefined) {
              if (!Number.isInteger(input.executePlan) || input.executePlan !== work.plan?.revision || !work.plan.execution) throw fail(409, '현재 실행 가능한 계획 revision이 아닙니다.');
              const fresh = (await bridge.discover()).sessions.find(session => session.id === scopeSession.id);
              if (!fresh || fresh.cwd !== work.session.cwd || fresh.provider !== work.session.provider) throw fail(409, '작업을 계획한 세션 연결이 변경됐습니다.');
              const bundle = await workSources(bridge, scopeSession, work.messageId, executionStore.native(scopeSession), work.instruction, work.context);
              if (!bundle.message) throw fail(409, '원래 사용자 지시를 확인할 수 없습니다.');
              if (!work.plan.execution.nodes.every(node => bundle.checks.some(check => JSON.stringify(check.argv) === JSON.stringify(node.check)))) throw fail(400, '실행 검사 명령은 프로젝트에 등록된 test·check·lint 또는 cargo test --jobs 1을 사용해 주세요.');
              const version = await sourceVersion(work.session.cwd);
              if (!version.clean) throw fail(409, '격리 실행의 기준 저장소를 먼저 커밋해 주세요.');
              definition = work.plan.execution;
            }
            if (input.analysisId) {
              const analysis = work.analysis;
              if (!analysis || analysis.id !== input.analysisId || analysis.state !== 'ready' || !analysis.manifest) throw fail(409, '현재 실행 가능한 계획이 아닙니다.');
              const fresh = (await bridge.discover()).sessions.find(session => session.id === scopeSession.id);
              if (!fresh || fresh.cwd !== work.session.cwd || fresh.provider !== work.session.provider) throw fail(409, '현재 세션 연결을 다시 확인해 주세요.');
              if (fresh.status === 'working') throw fail(409, '원래 세션이 작업 중입니다. 같은 지시를 별도로 중복 실행하지 않습니다.');
              const bundle = await workSources(bridge, scopeSession, work.messageId, executionStore.native(scopeSession), work.instruction, work.context);
              const version = await sourceVersion(work.session.cwd);
              if (JSON.stringify(version) !== JSON.stringify(analysis.version) || crypto.createHash('sha256').update(JSON.stringify(bundle.sources)).digest('hex') !== analysis.sourcesHash) throw fail(409, '계획 후 코드·대화가 변경됐습니다. 작업 정리를 갱신해 주세요.');
              if (!version.clean) throw fail(409, '원본 작업 폴더에 미커밋 변경이 있습니다. 현재 세션에서 변경을 정리한 뒤 실행해 주세요.');
              definition = analysis.manifest;
            }
            const latest = workStore.read(work.id);
            const concurrent = latest.launches?.find(item => item.id === input.launchId || input.analysisId && item.analysisId === input.analysisId || input.executePlan && item.planRevision === input.executePlan);
            if (concurrent) { json(response, 200, concurrent); return; }
            if (input.analysisId && (latest.analysis?.id !== input.analysisId || JSON.stringify(latest.context) !== JSON.stringify(work.context))) throw fail(409, '계획·인계가 변경됐습니다. 최신 작업을 확인해 주세요.');
            if (input.executePlan && (latest.plan?.revision !== input.executePlan || JSON.stringify(latest.context) !== JSON.stringify(work.context))) throw fail(409, '실행 전에 계획·인계가 변경됐습니다. 최신 계획을 확인해 주세요.');
            const created = runStore.create({ ...definition, workId: work.id, sourceCwd: work.session.cwd }, cwd);
            runStore.context(created.id, { workId: work.id, snapshot: work.context ?? null, text: handoffText(work) });
            const saved = workStore.launched(work.id, input.launchId, created.id, input.analysisId, input.executePlan);
            try { await launch(runStore.read(created.id), created.secret, origin); }
            catch (error) { workStore.launchState(work.id, input.launchId, 'uncertain', error.message); throw error; }
            workStore.launchState(work.id, input.launchId, 'started');
            json(response, 201, { ...saved, state: 'started' }); return;
          }
          json(response, 200, input.context ? workStore.context(work.id, input.context) : workStore.references(work.id, input.references)); return; }
        if (request.method === "GET") {
          const instructions = workStore.list(work.session.id).filter(row => (row.rootId ?? row.id) === (work.rootId ?? work.id));
          const ids = new Set(instructions.map(row => row.id));
          const runs = runStore.list(cwd).map(row => runStore.read(row.id)).filter(row => ids.has(row.workId));
          const observations = await workSources(bridge, scopeSession, work.messageId, executionStore.native(scopeSession), work.instruction, work.context);
          json(response, 200, { ...work, handoff: handoffText(work), observations, instructions: instructions.map(({ id, instruction, createdAt, parentId }) => ({ id, instruction, createdAt, parentId })), runs }); return;
        }
      }
      if (request.method === "GET" && url.pathname === "/api/runs") { json(response, 200, { runs: [...new Set([...scopeFolders, cwd])].flatMap(folder => runStore.list(folder)).filter(row => runInScope(runStore.read(row.id))) }); return; }
      if (request.method === "POST" && url.pathname === "/api/runs") {
        const input = await body(request);
        if (input.workId) {
          const work = workStore.read(input.workId);
          if (![work.session.cwd, work.session.workspace].includes(input.sourceCwd ?? cwd)) throw fail(409, "지시를 받은 작업 폴더를 sourceCwd에 지정해 주세요.");
        }
        const created = runStore.create(input, cwd);
        if (input.workId) runStore.context(created.id, { workId: input.workId, snapshot: workStore.read(input.workId).context ?? null, text: handoffText(workStore.read(input.workId)) });
        json(response, 201, { ...runStore.read(created.id), secret: created.secret }); return;
      }
      if (runMatch) {
        const row = runStore.read(runMatch[1]);
        const superseded = () => { if (!row.workId) return false; const work = workStore.read(row.workId), link = work.launches?.find(item => item.runId === row.id); return Boolean(link?.planRevision && link.planRevision !== work.plan?.revision); };
        if (!runInScope(row)) throw fail(404, "현재 세션의 실행이 아닙니다.");
        if (request.method === "GET" && !runMatch[2]) {
          if (superseded()) { json(response, 200, { ...row, superseded: true }); return; }
          let current = row;
          if (['review_required', 'approved'].includes(row.state)) { const stale = await staleNodes(row); if (stale.length) current = runStore.event(row.id, { type: 'invalidate', eventId: crypto.randomUUID(), nodes: stale }); }
          else if (['planned','running','waiting-resource'].includes(row.state) && row.workId && workStore.read(row.workId).launches?.some(item => item.runId === row.id && item.state === 'started') && !await running(row.id) && runStore.read(row.id).revision === row.revision) {
            for (const node of row.nodes.filter(node => ['working', 'checking', 'verifying', 'waiting-resource', 'paused'].includes(node.state))) runStore.event(row.id, { type: 'phase', nodeId: node.id, state: 'interrupted', eventId: crypto.randomUUID() });
            current = runStore.event(row.id, { type: 'end', reason: '실행기가 종료됐습니다. 재개하면 기존 명령 결과를 먼저 회수합니다.', kind: 'interrupted', eventId: crypto.randomUUID() });
          }
          json(response, 200, { ...current, superseded: superseded() }); return;
        }
        if (request.method === "POST") {
          if (runMatch[2] === "traces") { const input = await body(request, 4 * 1024 * 1024); if (superseded()) throw fail(409, '재계획 전 실행 기록은 변경할 수 없습니다.'); runStore.trace(row.id, input); json(response, 200, {}); return; }
          if (runMatch[2] === "events") { const input = await body(request); if (superseded()) throw fail(409, '재계획 전 실행 기록은 변경할 수 없습니다.'); json(response, 200, runStore.event(row.id, input)); return; }
          if (runMatch[2] === "control" && !nativeRun) { const input = await body(request);
            if (superseded()) throw fail(409, '재계획 전 실행은 제어할 수 없습니다. 현재 작업을 확인해 주세요.');
            if (input.action === 'resume' && row.workId) {
              const work = workStore.read(row.workId), link = work.launches?.find(item => item.runId === row.id);
              if (link?.planRevision && link.planRevision !== work.plan?.revision) throw fail(409, '재계획 전 실행은 다시 시작할 수 없습니다. 현재 작업을 확인해 주세요.');
            }
            if (input.action === 'approve') { const stale = await staleNodes(row); if (stale.length) { runStore.event(row.id, { type: 'invalidate', eventId: crypto.randomUUID(), nodes: stale }); throw fail(409, '검증 후 코드·자료가 변경됐습니다. 재검사가 필요합니다.'); } }
            const updated = runStore.control(row.id, input);
            if (input.action === 'resume' && row.workId && workStore.read(row.workId).launches?.some(item => item.runId === row.id)) {
              try { await launch(updated, undefined, origin); } catch (error) { if (error.status !== 409) throw error; }
            }
            json(response, 200, updated); return; }
        }
      }
      if (request.method === "GET" && url.pathname === "/api/executions") {
        json(response, 200, { executions: scopeFolders.flatMap(folder => executionStore.list(folder)).filter(row => belongs(executionStore.read(row.id))) }); return;
      }
      if (request.method === "POST" && url.pathname === "/api/executions") {
        json(response, 201, executionStore.import(await body(request, 4 * 1024 * 1024), scopeCwd)); return;
      }
      const executionMatch = /^\/api\/executions\/([^/]+)$/.exec(url.pathname);
      if (request.method === "GET" && executionMatch) {
        const row = executionStore.read(executionMatch[1]);
        if (!scopeFolders.includes(row.cwd) || !belongs(row)) throw fail(404, "현재 세션의 기록이 아닙니다.");
        json(response, 200, row); return;
      }
      if (request.method === "GET" && url.pathname === "/api/workflows") {
        json(response, 200, { workflows: workflowStore.list(cwd) }); return;
      }
      if (request.method === "POST" && url.pathname === "/api/workflows") {
        json(response, 201, workflowStore.create({ title: (await body(request)).title, cwd })); return;
      }
      const workflowMatch = /^\/api\/workflows\/([^/]+)$/.exec(url.pathname);
      if (request.method === "POST" && workflowMatch) {
        const input = await body(request), id = workflowMatch[1];
        if (workflowStore.read(id).cwd !== cwd) throw fail(404, "현재 작업 폴더의 기록이 아닙니다.");
        if (input.action === "assign" && input.sessionId && !(await discover()).sessions.some(row => row.id === input.sessionId)) throw fail(404, "연결할 세션을 찾을 수 없습니다.");
        if (input.action === "commit") {
          if (!/^[0-9a-f]{40}$/i.test(input.commit ?? "")) throw fail(400, "전체 Git SHA가 필요합니다.");
          try { await promisify(execFile)("git", ["-C", cwd, "cat-file", "-e", `${input.commit}^{commit}`], { timeout: 2000, maxBuffer: 4096 }); }
          catch { throw fail(400, "현재 저장소에 존재하는 커밋을 지정해 주세요."); }
        }
        json(response, 200, workflowStore.update(id, input)); return;
      }
      const operationMatch = /^\/api\/operations\/([^/]+)$/.exec(url.pathname);
      if (request.method === "GET" && operationMatch) {
        const job = jobs.get(operationMatch[1]);
        if (!job) throw fail(404, "웹 실행 기록이 없습니다. 연결한 작업 단계에서 답변을 확인해 주세요.");
        json(response, 200, job); return;
      }
      if (request.method === "GET" && url.pathname === "/api/sessions") {
        const { sessions, warnings, providerUsage = {} } = await discover();
        const usage = [["claude", formatClaudeUsage], ["codex", formatCodexUsage]].map(([provider, format]) => ({
          provider, label: format(providerUsage[provider]), summary: format(providerUsage[provider], { includeProvider: false }),
          observedAt: providerUsage[provider]?.observedAt ?? null,
        }));
        json(response, 200, { sessions: webSessions(sessions), warnings, cwd, usage }); return;
      }
      const draftMatch = /^\/api\/sessions\/([^/]+)\/draft$/.exec(url.pathname);
      if (draftMatch && ["GET", "POST"].includes(request.method)) {
        const id = decodeURIComponent(draftMatch[1]);
        if (!(await discover()).sessions.some(row => row.id === id)) throw fail(404, "세션을 찾을 수 없습니다.");
        await handleDraft(id, request, response); return;
      }
      const sentMatch = /^\/api\/sessions\/([^/]+)\/sent-attachments$/.exec(url.pathname);
      if (request.method === "POST" && sentMatch) {
        const selected = (await discover()).sessions.find(row => row.id === decodeURIComponent(sentMatch[1]));
        if (!selected) throw fail(404, "세션을 찾을 수 없습니다.");
        const { id, instruction, attachments } = await body(request, 128 * 1024);
        const files = await validateAttachments(attachments);
        if (!files.length) throw fail(400, "첨부 이미지가 필요합니다.");
        const history = await bridge.history(selected, { activities: false });
        const saved = sentAttachments.create({ id, instruction, attachments: files }, selected, history.messages);
        json(response, 201, { id: saved.id }); return;
      }
      if (request.method === "POST" && url.pathname === "/api/message-file") {
        const filename = await saveAttachment(request, response, attachmentRoot, messageFileName);
        promptFiles = undefined;
        json(response, 201, { path: filename, deliveryText: messageFilePrompt(filename) }); return;
      }
      const attachmentMatch = /^\/api\/sessions\/([^/]+)\/attachments$/.exec(url.pathname);
      if (request.method === "POST" && attachmentMatch) {
        const id = decodeURIComponent(attachmentMatch[1]);
        if (!(await discover()).sessions.some(row => row.id === id)) throw fail(404, "세션을 찾을 수 없습니다.");
        const filename = await saveAttachment(request, response, attachmentRoot, url.searchParams.get("name"));
        const preview = isImage(filename) ? imagePreview(path.basename(path.dirname(filename))) : undefined;
        json(response, 201, { path: filename, preview }); return;
      }
      const imageMatch = /^\/api\/attachment-images\/(upload-[a-zA-Z0-9]{6})$/.exec(url.pathname);
      if (request.method === "GET" && (imageMatch || url.pathname === "/api/file-preview")) {
        if (!imageMatch && url.searchParams.has("asset")) {
          const route = url.searchParams.get("asset"), entry = ASSETS.get(route);
          const format = entry && previewFormat(fileURLToPath(webAssetURL(entry[0])));
          const data = assets.get(route)?.data;
          if (!format || !data || Buffer.byteLength(data) > format.limit) throw previewNotFound();
          replyFilePreview(response, format, data); return;
        }
        const filename = imageMatch ? await attachmentImageFile(attachmentRoot, imageMatch[1]) : url.searchParams.get("path");
        const { format, data } = await readWebFilePreview(filename, {
          attachmentRoot, attached: Boolean(imageMatch),
          findSession: async () => (await discover()).sessions.find(row => row.id === url.searchParams.get("session")),
        });
        replyFilePreview(response, format, data); return;
      }
      const actionMatch = /^\/api\/sessions\/([^/]+)\/(order|rename|archive|connection|terminal)$/.exec(url.pathname);
      if (request.method === "POST" && actionMatch) {
        const input = await body(request), { sessions } = await discover();
        const selected = sessions.find(row => row.id === decodeURIComponent(actionMatch[1]));
        if (!selected) throw fail(404, "세션을 찾을 수 없습니다.");
        const action = actionMatch[2];
        if (action === "terminal") { json(response, 200, terminals.ticket(selected.id, { observe: input.observe === true })); return; }
        if (action === "order") {
          if (input.targetId === undefined && !["up", "down"].includes(input.direction)) throw fail(400, "이동할 위치를 지정해 주세요.");
          orderedSessions(sessions);
          const workspace = workspaceOf(selected), order = viewOrder;
          const peers = applyOverviewOrder(sessions, order).filter(row => workspaceOf(row) === workspace).map(row => row.id);
          const visible = input.visibleIds ?? peers;
          if (!Array.isArray(visible) || !visible.includes(selected.id) || new Set(visible).size !== visible.length || visible.some(id => !peers.includes(id))) throw fail(400, "같은 폴더의 세션만 이동할 수 있습니다.");
          // The server's current saved order is authoritative, including during concurrent browser requests.
          let moved;
          if (input.targetId !== undefined) {
            if (input.targetId === selected.id || !visible.includes(input.targetId) || !["before", "after"].includes(input.position)) throw fail(400, "같은 폴더 안의 놓을 위치를 지정해 주세요.");
            const previous = order.get(workspace), ids = previous.filter(id => id !== selected.id);
            const destination = ids.indexOf(input.targetId) + (input.position === "after" ? 1 : 0);
            ids.splice(destination, 0, selected.id);
            moved = ids.some((id, index) => id !== previous[index]) ? new Map(order).set(workspace, ids) : null;
          } else moved = moveOverviewSession(order, workspace, selected.id, input.direction, peers.filter(id => visible.includes(id)));
          if (moved) orderStore.saveWorkspace(workspace, moved.get(workspace));
          json(response, 200, { moved: Boolean(moved), sessions: webSessions(sessions) }); return;
        }
        if (action === "connection") { json(response, 200, await bridge.connection(selected.id, { cwd: filterCwd })); return; }
        if (action === "rename") {
          if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 200 || /[\x00-\x1f]/.test(input.name)) throw fail(400, "이름은 줄바꿈 없이 1~200자로 입력해 주세요.");
          const result = await bridge.rename(selected.id, input.name.trim(), { cwd: filterCwd });
          snapshot = null; json(response, 200, { result }); return;
        }
        if (selected.status === "working" || [...jobs.values()].some(job => !job.finished && job.target === selected.id)) throw fail(409, "작업 중인 세션은 보관할 수 없습니다.");
        const result = await bridge.archive(selected.id, { cwd: filterCwd });
        snapshot = null; json(response, 200, { result }); return;
      }
      const match = /^\/api\/sessions\/([^/]+)\/preview$/.exec(url.pathname);
      if (request.method === "GET" && match) {
        const session = (await discover()).sessions.find(row => row.id === decodeURIComponent(match[1]));
        if (!session) throw fail(404, "세션을 찾을 수 없습니다.");
        json(response, 200, await preview(session, url.searchParams.get("inputOnly") === "1")); return;
      }
      const eventsMatch = /^\/api\/sessions\/([^/]+)\/events$/.exec(url.pathname);
      if (request.method === "GET" && eventsMatch) {
        const session = (await discover()).sessions.find(row => row.id === decodeURIComponent(eventsMatch[1]));
        if (!session) throw fail(404, "세션을 찾을 수 없습니다.");
        await streams.open(session, response); return;
      }
      const historyMatch = /^\/api\/sessions\/([^/]+)\/messages$/.exec(url.pathname);
      if (request.method === "GET" && historyMatch) {
        const session = (await discover()).sessions.find(row => row.id === decodeURIComponent(historyMatch[1]));
        if (!session) throw fail(404, "세션을 찾을 수 없습니다.");
        const cursor = url.searchParams.get("cursor");
        if (cursor !== null && (!cursor || cursor.length > 4096)) throw fail(400, "잘못된 대화 페이지입니다.");
        const page = await bridge.history(session, { cursor, activities: true, includeProgress: !cursor && session.provider === "codex" });
        if (!cursor) trackPage(session, page);
        json(response, 200, page); return;
      }
      const reviewMatch = /^\/api\/sessions\/([^/]+)\/review$/.exec(url.pathname);
      if (request.method === "GET" && reviewMatch) {
        const session = (await discover()).sessions.find(row => row.id === decodeURIComponent(reviewMatch[1]));
        if (!session) throw fail(404, "세션을 찾을 수 없습니다.");
        const page = await bridge.history(session, { activities: true });
        let spans = executionStore.native(session)?.spans ?? [], warning;
        if (typeof bridge.execution === "function") {
          try { spans = nativeExecution(session, (await bridge.execution(session)).records, spans); }
          catch { warning = "변경 기록을 갱신하지 못했습니다. 수집된 내용만 표시합니다."; }
        }
        const attachments = [
          ...workStore.reconcile(session.id, page.messages),
          ...sentAttachments.reconcile(session.id, page.messages),
        ];
        if (spans.some(span => span.events?.some(event => event.name === "changes-limited"))) {
          warning = [warning, "변경 파일은 도구 호출별로 처음 40개까지 표시합니다."].filter(Boolean).join(" ");
        }
        json(response, 200, {
          artifacts: await reviewArtifacts(attachmentRoot, page.messages, spans, session, attachments),
          warning,
          attachmentsRecordedOnly: page.messages.some(row => row.role === "user"),
        });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/requests") {
        const listing = await recent();
        json(response, 200, { ...listing, jobs: [...jobs.values()] }); return;
      }
      if (request.method !== "POST" || !["/api/instruct", "/api/query", "/api/create", "/api/recover"].includes(url.pathname)) throw fail(404, "없는 경로입니다.");
      const input = await body(request);
      if (!UUID.test(input.operationId ?? "")) throw fail(400, "요청 식별자가 필요합니다.");
      const accept = () => json(response, 202, { operationId: input.operationId });
      if (jobs.has(input.operationId)) { accept(); return; }
      const kind = url.pathname.slice(5);
      if (kind !== "recover" && (typeof input.message !== "string" || !input.message.trim() || input.message.length > 16_000)) throw fail(400, "1~16,000자의 내용을 입력해 주세요.");
      if (["query", "instruct"].includes(kind) && !/^(claude|codex):[^\s]{1,200}$/.test(input.target ?? "")) throw fail(400, "세션 ID가 필요합니다.");
      if (kind === "create" && !["claude", "codex"].includes(input.provider)) throw fail(400, "Claude 또는 Codex를 선택해 주세요.");
      if (kind === "recover" && !UUID.test(input.requestId ?? "")) throw fail(400, "요청 ID가 필요합니다.");
      if (input.workflowId !== undefined) {
        const flow = workflowStore.read(input.workflowId), node = flow.nodes.find(row => row.id === input.nodeId);
        if (flow.cwd !== cwd || !node) throw fail(404, "작업 단계를 찾을 수 없습니다.");
        if (["query", "instruct"].includes(kind) && node.sessionId !== input.target) throw fail(409, "단계에 연결된 세션과 질의 대상이 다릅니다.");
        if (kind === "recover" && !node.requests.some(row => row.requestId === input.requestId)) throw fail(409, "이 단계의 요청만 조회할 수 있습니다.");
        if (kind === "recover") input.target = node.requests.find(row => row.requestId === input.requestId).sessionId ?? node.sessionId;
        input.commit = flow.commit;
      }
      let createCwd = cwd;
      if (kind === "create" && input.workspace !== undefined) {
        if (input.workspace !== cwd && !(await discover()).sessions.some(row => workspaceOf(row) === input.workspace)) throw fail(400, "목록에 있는 프로젝트 폴더를 선택해 주세요.");
        createCwd = input.workspace;
      }
      // Admission happens after asynchronous validation, in the same turn as reservation.
      if (jobs.has(input.operationId)) { accept(); return; }
      if (active >= 2) throw fail(429, "진행 중인 요청이 끝난 뒤 보내 주세요.");
      const job = { operationId: input.operationId, kind, target: input.target, provider: input.provider,
        workflowId: input.workflowId, nodeId: input.nodeId,
        requestId: input.requestId, state: "starting", createdAt: now(), updatedAt: now(), events: [] };
      while (jobs.size >= 100) {
        const removable = [...jobs.values()].find(row => row.finished);
        if (!removable) break;
        jobs.delete(removable.operationId);
      }
      jobs.set(job.operationId, job); active++;
      const attach = () => {
        if (job.workflowId) workflowStore.attach(job.workflowId, job.nodeId, {
          operationId: job.operationId, requestId: job.requestId, state: job.state, reply: job.result?.reply, error: job.error?.message, commit: input.commit, sessionId: job.target,
        });
      };
      const progress = event => {
        // Persisted RequestStore metadata remains the recovery authority after restart.
        const previousRequestId = job.requestId;
        job.state = event.state ?? job.state; job.requestId = event.requestId ?? job.requestId;
        job.updatedAt = now();
        job.events.push({ state: event.state, message: event.message, at: job.updatedAt });
        if (job.events.length > 40) job.events.shift();
        if (job.requestId && job.requestId !== previousRequestId) {
          try { attach(); } catch (error) { job.storageError = error.message; }
        }
      };
      const operation = async () => {
        try {
          attach();
          if (["query", "instruct"].includes(kind)) job.result = await bridge[kind === "instruct" ? "instruct" : "ask"](input.target, input.message, {
            cwd: filterCwd, waitTimeoutMs: 30_000, replyTimeoutMs: kind === "instruct" ? 30 * 60_000 : 180_000, onProgress: progress,
          });
          else if (kind === "create") {
            const executionSettings = input.provider === "claude" ? settingsStore.load().providers.claude : undefined;
            const created = await bridge.create(input.provider, input.message, { cwd: createCwd, routing: {}, onProgress: progress,
              ...(executionSettings ? { executionSettings } : {}) });
            job.result = { provider: created.provider, nativeId: created.nativeId, turnId: created.turnId,
              session: created.session ? publicSession(created.session) : undefined };
            job.target = created.session?.id ?? `${created.provider}:${created.nativeId}`;
            snapshot = null;
            if (job.workflowId) {
              const flow = workflowStore.read(job.workflowId);
              workflowStore.update(job.workflowId, { revision: flow.revision, action: "assign", nodeId: job.nodeId,
                sessionId: created.session?.id ?? `${created.provider}:${created.nativeId}` });
            }
          } else job.result = await bridge.result(input.requestId);
          job.requestId = job.result.requestId ?? job.requestId;
          job.state = job.result.state ?? (kind === "create" ? "created" : "replied");
        } catch (error) {
          job.state = "error"; job.requestId = error.requestId ?? job.requestId;
          job.error = { code: error.code ?? "REQUEST_FAILED", message: (error.stderr?.trim() || error.message).slice(0, 1_000), delivery: error.delivery };
        } finally {
          job.finished = true; job.updatedAt = now(); requestsSnapshot = null; active--;
          try { attach(); } catch (error) { job.storageError = `단계 기록 저장 실패: ${error.message}`; }
        }
      };
      // The response does not own the exchange: browser disconnection never resends or cancels it.
      void operation();
      accept();
    } catch (error) {
      if (!response.headersSent) json(response, error.status ?? 502, { error: { message: error.message, code: error.code } });
      else response.end();
    }
  });
  const terminals = installWebTerminal(server, {
    now,
    terminalFactory: (spec, options) => spec.remoteHost ? remoteTerminal(spec.remoteHost, spec.sessionId, options)
      : (terminalFactory ?? sharedNativeTerminal)(spec, options),
    beforeSubmit: (id, target, attachment) => (attachment ? sentAttachments : workStore).submitted(id, target),
    afterSubmit: (id, attachment) => {
      if (attachment) { sentAttachments.delivered(id); return; }
      const work = workStore.delivered(id);
      tracker.watch(work.session);
      void tracker.tick();
    },
    authorize: request => request.headers.host === new URL(origin).host && request.headers.origin === origin
      && authenticated(request),
    connection: async target => {
      if (!target.includes("/")) return bridge.connection(target, { cwd: filterCwd });
      const [hostId, sessionId] = target.split("/");
      const remoteHost = await resolveRemoteSession(hostId, sessionId);
      checkRemoteInput(remoteHost, sessionId);
      return { remoteHost, sessionId };
    },
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  cookieName = `waga_web_${server.address().port}`;
  const restored = new Set();
  const collect = async () => { try {
    if (closing) return;
    const { sessions } = await discover();
    const activeIds = new Set(sessions.map(session => session.id));
    for (const id of attention.keys()) if (!activeIds.has(id)) attention.delete(id);
    for (const session of sessions) if (!restored.has(session.id)) {
      restored.add(session.id);
      if (workStore.list(session.id).some(needsWorkObservation)) tracker.watch(session);
    }
    if (typeof bridge.execution === "function") await collector.sweep(sessions);
  } catch { /* Discovery errors remain visible through the sessions API. */ } };
  const collectionTimer = setInterval(() => { void collect(); }, 5_000); collectionTimer.unref();
  void collect();
  const trackingTimer = setInterval(() => { void tracker.tick(); }, 2000); trackingTimer.unref();
  return { server, origin, url: `${origin}/#${token}`, close() {
    closing = true;
    clearInterval(collectionTimer); collector.close();
    clearInterval(trackingTimer); tracker.close();
    streams.close(); terminals.close(); search.close();
    closed ??= new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return closed;
  } };
}

export async function serveWeb(options) {
  const web = await startWebServer(options);
  await new Promise(resolve => {
    const stop = () => { void web.close().then(resolve); };
    process.once("SIGINT", stop); process.once("SIGTERM", stop);
    web.server.once("close", () => {
      process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); resolve();
    });
    options.output?.write(`Waga web: ${options.showToken === false ? `${web.origin}/` : web.url}\n`);
  });
  return 0;
}

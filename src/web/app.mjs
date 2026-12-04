import Sortable from "/sortable.mjs";
import { initTerminal } from "./terminal.mjs";
import { DraftStore, ServerDraftStore } from "./drafts.mjs";
import { conversationItems, mergeMessages, readableClaudeInput } from "./conversation.mjs";
import { initHistoryStream, mergeLatestHistory } from "./history-stream.mjs";
import { initConversationSearch, revealSearchHit } from "./conversation-search.mjs";
import { formatCommand, formatFileSource, formatMarkdown, formatToolOutput, pngPreviewLinks } from "./format.mjs";
import { initSettings } from "./settings.mjs";
import { initImageEditor } from "./image-editor.mjs";
import { api } from "./api.mjs";
import { providerBrands, providerIcon } from "./provider-icon.mjs";
const $ = selector => document.querySelector(selector);
const messageViewport = $("#messages"), latestMessages = $("#latest-messages");
const sessionMenu = $("#session-menu");
const transcript = $("#transcript");
const pinnedInput = $("#pinned-input"), pinnedInputText = pinnedInput.querySelector("p");
let latestUserBubble;
let followingLatest = true;
const embedded = location.pathname === "/pane" && window.parent !== window;
const paneSession = embedded ? new URLSearchParams(location.search).get("session") : null;
const creationPane = embedded && paneSession === null;
let paneActive = !embedded, paneCreated = false;
let waitingFocusRequested = false;
if (embedded) document.body.classList.add("window-pane");
function notifyDesktop(type, detail) {
  if (embedded) window.parent.postMessage({ type, detail }, location.origin);
}
const nativeStates = { "needs-input": "입력 대기", error: "오류", working: "작업 중", idle: "대기 중", done: "완료", unavailable: "연결 불가" };
const sessionViewKey = "waga:session-view";
const seenAttentionKey = "waga:seen-attention";
const inlineMessageLimit = 16_000;
let sessions = [], refreshing = false, ready = false;
let remoteHosts = [], hostView = "", refreshingHosts = false;
let createOperationId = "";
let sending = false, activityTimer, streamWarning = "";
let directSessionId = paneSession ?? "", composerRecipient = "", composerSession, promptHistory, previewKey = "", previewIdentity = "", warning = "";
let browserStorage; try { browserStorage = localStorage; } catch {}
const histories = new Map(), drafts = new DraftStore(browserStorage);
const serverDrafts = new ServerDraftStore({
  read: id => api(draftRoute(id)),
  write: (id, revision, text) => uploadFile(`/api/${draftRoute(id)}`, new Blob([text]), {
    "X-Waga-Draft-Revision": revision,
  }),
  changed(id, restored) {
    if (inputSession()?.id !== id) return;
    if (restored) {
      promptHistory = undefined;
      $("#message").value = serverDrafts.get(id);
      resizeComposer();
    }
    renderAttachment();
  },
});
let anchoredHistory;
const operations = new Map();
const seenAttention = new Map();
let attentionTarget;
let reviewRequest;
let orderVersion = 0, dragging = false;
let sortables = [];
let filter = "all", moving = false, actionTarget = "", sidebarKey = "", sessionView = "project";
const collapsed = new Set(), scrollPositions = new Map();
const formattedText = new WeakMap();
let attachmentPicker, uploading, attachmentFeedback;
let composerFiles = [];
const pendingImages = new Map();
const editableImageTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
try {
  if (!embedded) directSessionId = browserStorage.getItem("waga:selected-session") || "";
  if (directSessionId.includes("/")) hostView = "*";
  if (browserStorage.getItem(sessionViewKey) === "status") sessionView = "status";
  for (const [id, messageId] of JSON.parse(browserStorage.getItem(seenAttentionKey) || "[]")) seenAttention.set(id, messageId);
} catch {}
function clearStreamWarning() {
  if (streamWarning && $("#notice").textContent === streamWarning) notice();
  streamWarning = "";
}
function syncHistoryStream() {
  const selected = ready && paneActive && !document.hidden ? localSession() : null;
  historyStream.sync(selected);
  if (!selected) clearStreamWarning();
}
function openControls() {
  const id = inputSession()?.id;
  syncHistoryStream();
  if (!id || !paneActive) return;
  void controls.observe().catch(error => { if (session()?.id === id) notice(error.message); });
}
function visibleSessions() {
  const needle = $("#session-search").value.trim().toLocaleLowerCase();
  return hostSessions().filter(row => (filter === "all" || row.status === filter)
    && `${row.name} ${row.workspace} ${row.provider} ${row.hostName ?? ""}`.toLocaleLowerCase().includes(needle));
}
function showSessionSidebar(open) {
  document.body.classList.toggle("sessions-open", open);
  $("#toggle-sessions").setAttribute("aria-expanded", String(open));
}
async function selectSession(id) {
  showSessionSidebar(false);
  if (directSessionId === id) return;
  if (id !== attentionTarget?.sessionId) attentionTarget = null;
  if (!anchoredHistory) scrollPositions.set(previewIdentity, $("#messages").scrollTop);
  anchoredHistory = undefined;
  directSessionId = id;
  try { browserStorage.setItem("waga:selected-session", id); } catch {}
  notice(); render();
  openControls();
  await loadHistory();
}
async function moveSession(id, direction) {
  const selected = sessions.find(row => row.id === id); if (!selected) return;
  const visible = visibleSessions().filter(row => row.workspace === selected.workspace);
  const index = visible.findIndex(row => row.id === id), target = visible[index + (direction === "up" ? -1 : 1)];
  if (target) await placeSession(id, target.id, direction === "up" ? "before" : "after");
}
async function placeSession(id, targetId, position) {
  if (moving || dragging) return;
  const selected = sessions.find(row => row.id === id); if (!selected) return;
  const visibleIds = visibleSessions().filter(row => row.workspace === selected.workspace).map(row => row.id);
  if (!visibleIds.includes(targetId) || targetId === id) return;
  const previous = sessions;
  sessions = sessions.filter(row => row.id !== id);
  sessions.splice(sessions.findIndex(row => row.id === targetId) + (position === "after" ? 1 : 0), 0, selected);
  moving = true; orderVersion++; renderSidebar();
  try { const result = await api(`sessions/${encodeURIComponent(id)}/order`, { targetId, position, visibleIds }); sessions = result.sessions; }
  catch (error) { sessions = previous; notice(`순서 저장 실패: ${error.message}`); }
  finally { moving = false; renderSidebar(); }
}
const workspaceName = workspace => workspace.split("/").filter(Boolean).at(-1) || "/";
const workspaceKey = row => row.hostId ? `${row.hostId}:${row.workspace}` : row.workspace;
function attentionItem(row) {
  if (row.hostId) return null;
  if (row.status === "needs-input") return { kind: "input", label: "승인·입력 대기" };
  const event = row.attention;
  if (event?.kind === "error" && seenAttention.get(row.id) !== event.messageId) return { ...event, label: "도구 실패" };
  if (row.status === "error") return { kind: "error", label: "세션 오류" };
  if (event?.kind === "result" && row.status !== "working" && seenAttention.get(row.id) !== event.messageId) return { ...event, label: "새 결과" };
  return null;
}
function renderAttention(rows, nav) {
  const entries = rows.map(row => ({ row, item: attentionItem(row) })).filter(entry => entry.item);
  if (!entries.length) return;
  const priority = { input: 0, error: 1, result: 2 };
  entries.sort((a, b) => priority[a.item.kind] - priority[b.item.kind]);
  const group = el("section", undefined, "session-group attention-group");
  const heading = el("h2", "확인할 일", "status-heading");
  group.append(heading);
  for (const { row, item } of entries) {
    const button = el("button", undefined, "attention-choice");
    button.type = "button"; button.dataset.sessionId = row.id; button.dataset.action = "attention";
    button.append(el("span", row.name), el("small", item.label, item.kind === "result" ? "state-done" : "state-error"));
    button.onclick = async () => {
      attentionTarget = { ...item, sessionId: row.id };
      await selectSession(row.id);
      focusAttention();
    };
    group.append(button);
  }
  nav.append(group);
}
function focusAttention() {
  const item = attentionTarget;
  if (!item || item.sessionId !== session()?.id) return;
  const target = item.messageId ? $(`#transcript [data-message-id="${CSS.escape(item.messageId)}"]`)
    : item.kind === "input" ? $("#session-question:not([hidden])") || $("#native-fallback:not([hidden])") : $("#session-status");
  if (!target) return;
  attentionTarget = null;
  if (item.messageId) {
    seenAttention.delete(item.sessionId);
    seenAttention.set(item.sessionId, item.messageId);
    if (seenAttention.size > 100) seenAttention.delete(seenAttention.keys().next().value);
    try { browserStorage.setItem(seenAttentionKey, JSON.stringify([...seenAttention])); } catch {}
    sidebarKey = "";
    renderSidebar();
  }
  target.tabIndex = -1;
  target.scrollIntoView({ block: "nearest" });
  target.focus({ preventScroll: true });
}
function setSessionView(view) {
  if (view === sessionView || dragging) return;
  sessionView = view;
  if (view === "project" && session()) collapsed.delete(workspaceKey(session()));
  try { browserStorage.setItem(sessionViewKey, view); } catch {}
  renderSidebar();
  $("#session-list .selected")?.scrollIntoView({ block: "nearest" });
}
function renderSidebar() {
  if (dragging) return;
  const byStatus = sessionView === "status";
  const rows = visibleSessions(), key = JSON.stringify([rows, directSessionId, moving, [...collapsed], sessionView, hostView]);
  if (key === sidebarKey) return; sidebarKey = key;
  for (const button of $("#session-view").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.view === sessionView));
  }
  $("#session-order-help").hidden = byStatus || Boolean(hostView);
  const nav = $("#session-list"), groups = new Map(byStatus ? Object.keys(nativeStates).map(status => [status, []]) : []);
  nav.dataset.view = sessionView;
  for (const row of rows) {
    const status = Object.hasOwn(nativeStates, row.status) ? row.status : "unavailable";
    const group = byStatus ? status : workspaceKey(row);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(row);
  }
  const focused = document.activeElement?.dataset, focusId = focused?.sessionId, focusAction = focused?.action;
  const top = nav.scrollTop;
  for (const sortable of sortables) sortable.destroy(); sortables = [];
  nav.replaceChildren();
  if (byStatus) renderAttention(rows, nav);
  for (const [groupKey, items] of groups) {
    if (!items.length) continue;
    const group = el("section", undefined, "session-group");
    const closed = !byStatus && collapsed.has(groupKey);
    const count = el("small", String(items.length));
    if (byStatus) {
      const heading = el("h2", undefined, "status-heading");
      heading.append(el("span", groupKey === "unavailable" ? "연결 불가·미확인" : nativeStates[groupKey], `state-${groupKey}`), count);
      group.append(heading);
    } else {
      const heading = el("button", undefined, "project-heading");
      heading.setAttribute("aria-expanded", String(!closed));
      heading.title = groupKey;
      const source = items[0], project = workspaceName(source.workspace);
      heading.append(el("span", `${closed ? "▸" : "▾"} ${project}${source.hostName ? ` · ${source.hostName}` : ""}`), count);
      heading.addEventListener("click", () => { if (closed) collapsed.delete(groupKey); else collapsed.add(groupKey); renderSidebar(); });
      group.append(heading);
    }
    const list = el("div", undefined, "session-rows"); group.append(list);
    if (!closed) items.forEach(row => {
      const line = el("div", undefined, `session-row${row.id === directSessionId ? " selected" : ""}`);
      line.dataset.id = row.id;
      const button = el("button", undefined, "session-choice"); button.dataset.sessionId = row.id; button.dataset.action = "select"; button.setAttribute("aria-current", String(row.id === directSessionId));
      button.title = `${row.name}
${row.cwd}`;
      const providerMode = row.provider === "claude" ? ({ interactive: "CLI", background: "BG" })[row.kind] : undefined;
      const status = el("small", undefined, "session-state");
      const context = byStatus
        ? el("span", `${row.hostName ? `${row.hostName} · ` : ""}${workspaceName(row.workspace)}`, "session-project")
        : el("span", nativeStates[row.status] ?? "상태 미확인", `state-${row.status}`);
      if (byStatus) context.title = row.workspace;
      status.append(providerLabel(row.provider, providerMode), " · ", context);
      button.append(el("span", row.name, "session-name"), status);
      button.addEventListener("click", () => { void selectSession(row.id); }); line.append(button);
      list.append(line);
    });
    if (!byStatus && !closed && !hostView) sortables.push(new Sortable(list, {
      group: { name: groupKey, pull: false, put: false }, draggable: ".session-row", disabled: moving,
      animation: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 150,
      delay: 200, delayOnTouchOnly: true, touchStartThreshold: 5,
      ghostClass: "session-placeholder", chosenClass: "session-chosen", dragClass: "session-dragging",
      onStart() { dragging = true; },
      onEnd(event) {
        dragging = false; sidebarKey = "";
        const point = event.originalEvent?.changedTouches?.[0] ?? event.originalEvent;
        const outside = point && Number.isFinite(point.clientX) && Number.isFinite(point.clientY)
          && document.elementFromPoint(point.clientX, point.clientY)?.closest(".session-group") !== group;
        const id = event.item.dataset.id;
        const next = event.item.nextElementSibling?.dataset.id, previous = event.item.previousElementSibling?.dataset.id;
        queueMicrotask(() => {
          if (outside || event.oldDraggableIndex === event.newDraggableIndex || (!next && !previous)) { renderSidebar(); return; }
          void placeSession(id, next || previous, next ? "before" : "after");
        });
      },
    }));
    nav.append(group);
  }
  if (!rows.length) nav.append(el("p", "조건에 맞는 세션이 없습니다.", "conversation-empty"));
  nav.scrollTop = top;
  if (focusId) [...nav.querySelectorAll("button[data-session-id]")].find(button => button.dataset.sessionId === focusId && button.dataset.action === focusAction)?.focus({ preventScroll: true });
}
const hostSessions = () => hostView === "" ? sessions : [
  ...(hostView === "*" ? sessions : []),
  ...remoteHosts.filter(host => hostView === "*" || host.id === hostView).flatMap(host => host.sessions),
];
const findSession = id => sessions.find(row => row.id === id)
  ?? remoteHosts.flatMap(host => host.sessions).find(row => row.id === id);
const session = () => findSession(directSessionId);
const localSession = () => session()?.hostId ? null : session();
const inputSession = () => session()?.canControl ? session() : null;
const sessionRoute = row => row.hostId
  ? `hosts/${encodeURIComponent(row.hostId)}/sessions/${encodeURIComponent(row.nativeSessionId)}`
  : `sessions/${encodeURIComponent(row.id)}`;
const readSessionHistory = (row, cursor, signal) => api(
  `${sessionRoute(row)}/messages${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, undefined, { signal });
function draftRoute(id) {
  const selected = findSession(id);
  if (!selected) throw new Error("초안 대상 세션의 연결을 확인해 주세요.");
  return `${sessionRoute(selected)}/draft`;
}
const activeKey = () => `direct:${directSessionId}`;
const recipientKey = () => `${activeKey()}:${directSessionId || "unassigned"}`;
function resizeComposer() {
  const input = $("#message");
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}
const pendingForSession = () => operations.get(activeKey());
function el(tag, text, className) {
  const item = document.createElement(tag); if (text !== undefined) item.textContent = text; if (className) item.className = className; return item;
}
function providerLabel(provider, text) {
  const label = el("span", undefined, "provider-label");
  label.append(providerIcon(provider));
  if (text) label.append(text);
  return label;
}
function renderFormatted(node, text, format) {
  if (formattedText.get(node) === text) return;
  node.innerHTML = format(text);
  formattedText.set(node, text);
}
function notice(message = "") { $("#notice").textContent = message; $("#notice").hidden = !message; }
function render() { renderSidebar(); renderDetail(); }
function nearLatest() {
  return messageViewport.scrollHeight - messageViewport.scrollTop - messageViewport.clientHeight <= 24;
}
function updatePinnedInput() {
  const bubble = latestUserBubble?.getBoundingClientRect();
  const viewport = messageViewport.getBoundingClientRect();
  pinnedInput.hidden = !pinnedInputText.textContent || Boolean(bubble && bubble.bottom > viewport.top && bubble.top < viewport.bottom);
}
function updateLatestButton() {
  followingLatest = !anchoredHistory && nearLatest();
  latestMessages.hidden = followingLatest;
  updatePinnedInput();
}
function keepLatestInView() {
  if (followingLatest && !anchoredHistory) messageViewport.scrollTop = messageViewport.scrollHeight;
  updateLatestButton();
}
function updateConversationEnd(update) {
  update();
  keepLatestInView();
}
function elapsedLabel(seconds) {
  return seconds < 60 ? `${seconds}초` : `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}
function renderSessionStatus() {
  const selected = session(), status = $("#session-status");
  const goalStatus = $("#native-goal-status"), goalNotice = selected ? controls.goalNotice() : "";
  const history = selected && histories.get(`${selected.id}:${selected.cwd}`);
  const progress = history?.progress;
  const needsInput = selected?.status === "needs-input" || !$("#session-question").hidden;
  const state = needsInput ? "needs-input" : progress ? "working" : selected?.status ?? "unavailable";
  let label = selected ? nativeStates[state] || "상태 미확인" : "";
  if (progress && state === "working") {
    if (Number.isFinite(progress.startedAt)) label += ` (${elapsedLabel(Math.max(0, Math.floor((Date.now() - progress.startedAt) / 1000)))})`;
    if (progress.backgroundTerminals > 0) label += ` · 백그라운드 터미널 ${progress.backgroundTerminals}개 실행 중`;
  } else if (state === "working") {
    const activity = history?.messages.findLast(row => row.role === "activity" && row.kind !== "session-event");
    if (activity?.state === "running") {
      label += ` · ${activity.tool || "도구 실행"}`;
      const seconds = Math.floor((Date.now() - new Date(activity.timestamp).getTime()) / 1000);
      if (seconds >= 0) label += ` · ${elapsedLabel(seconds)}`;
    }
  }
  if (status.textContent === label && status.dataset.state === state && goalStatus.textContent === goalNotice) return;
  updateConversationEnd(() => {
    goalStatus.textContent = goalNotice;
    goalStatus.hidden = !goalNotice;
    status.textContent = label;
    status.dataset.state = state;
    status.hidden = !selected;
  });
}
function renderNativeInput() {
  const terminal = $("#native-fallback"), needsInput = controls.needsInput();
  if (terminal.hidden === needsInput) {
    const hadFocus = terminal.contains(document.activeElement);
    updateConversationEnd(() => { terminal.hidden = terminal.inert = !needsInput; });
    if (!needsInput && hadFocus) (session() ? $("#message") : $("#session-search")).focus({ preventScroll: true });
  }
  controls.syncInput();
  focusAttention();
  focusWaitingInput();
}
function focusWaitingInput() {
  if (!waitingFocusRequested || !paneActive || $("dialog[open]")) return;
  const target = $("#session-question:not([hidden]) #question-choices button:enabled")
    || $("#native-fallback:not([hidden]) #terminal-viewport")
    || (session()?.hostId && $("#connect-session:enabled"));
  if (!target) return;
  waitingFocusRequested = false;
  target.focus();
}
function attachmentMessage(text, files) {
  const parts = files.map(file => file.path);
  if (text.trim()) parts.unshift(text);
  return parts.join("\n");
}
function renderAttachment() {
  const key = recipientKey(), input = $("#message"), status = $("#attachment-status");
  const text = attachmentMessage(input.value, composerFiles);
  $("#attach").disabled = !localSession() || sending || Boolean(uploading);
  for (const button of $("#draft-attachments").querySelectorAll("button")) {
    button.disabled = sending || (Boolean(uploading) && button.classList.contains("attachment-thumbnail"));
  }
  status.textContent = uploading === key ? "파일 저장 중…" : attachmentFeedback?.key === key ? attachmentFeedback.message
    : serverDrafts.status(inputSession()?.id) || (text.length > inlineMessageLimit ? "긴 입력은 TXT 파일에 저장해 전송합니다." : "");
  status.hidden = !status.textContent;
}
function renderAttachmentList() {
  const list = $("#draft-attachments"), key = recipientKey(), files = drafts.getFiles(key);
  composerFiles = files;
  const pending = uploading === key ? [...pendingImages.values()] : [];
  list.replaceChildren(...files.map(file => {
    const item = el("li"), name = el("span", file.name), remove = el("button", "×", "attachment-remove");
    name.title = file.name;
    remove.type = "button";
    remove.setAttribute("aria-label", `${file.name} 첨부 제거`);
    remove.onclick = () => {
      if (sending || key !== recipientKey()) return;
      drafts.setFiles(key, drafts.getFiles(key).filter(row => row.path !== file.path));
      renderAttachmentList();
      renderAttachment();
      $("#message").focus({ preventScroll: true });
    };
    if (file.preview) {
      const edit = el("button", undefined, "attachment-thumbnail");
      edit.type = "button";
      edit.setAttribute("aria-haspopup", "dialog");
      edit.setAttribute("aria-label", `${file.name} 표시 편집`);
      edit.title = edit.getAttribute("aria-label");
      edit.append(thumbnail(file));
      edit.onclick = () => editAttachment(file, attachmentTarget());
      item.classList.add("image-attachment");
      item.append(edit, remove);
    } else item.append(name, remove);
    return item;
  }), ...pending.map(file => {
    const item = el("li", undefined, "image-attachment");
    item.title = file.name;
    item.append(thumbnail(file));
    return item;
  }));
  list.hidden = !(files.length || pending.length);
}
function thumbnail(file, loading = "eager") {
  const image = el("img");
  image.loading = loading;
  image.src = file.preview;
  image.alt = file.name;
  image.draggable = false;
  return image;
}
function renderMessagePreviews(message, links) {
  message.parentElement.querySelector(":scope > .message-previews")?.remove();
  if (!links.length) return;
  const previews = el("div", undefined, "message-previews");
  for (const { path, href } of links) {
    const link = el("a"), name = path.slice(path.lastIndexOf("/") + 1);
    link.href = href;
    link.title = path;
    link.dataset.filePreview = "";
    link.setAttribute("aria-haspopup", "dialog");
    const image = thumbnail({ name, preview: href }, "lazy");
    image.addEventListener("error", () => {
      if (link.isConnected) updateConversationEnd(() => link.remove());
    }, { once: true });
    link.append(image);
    previews.append(link);
  }
  message.before(previews);
}
function renderDetail() {
  controls.sync(inputSession()?.id ?? "");
  syncHistoryStream();
  const recipientChanged = composerRecipient !== recipientKey();
  if (recipientChanged) {
    sessionMenu.hidePopover();
    composerRecipient = recipientKey();
    renderAttachmentList();
  }
  const draftSession = inputSession()?.id;
  const draftChanged = composerSession !== draftSession;
  if (draftChanged) {
    composerSession = draftSession;
    promptHistory = undefined;
    $("#message").value = draftSession ? serverDrafts.load(draftSession, drafts.get(composerRecipient) ?? "") : "";
  }
  $("#message").disabled = !draftSession;
  $("#query-form").hidden = Boolean(session()?.hostId && !draftSession);
  renderAttachment();
  $("#detail").hidden = false; $("#node-title").textContent = session()?.name ?? "세션 대화";
  if (draftChanged) resizeComposer();
  const selected = session();
  $("#open-review").disabled = !localSession();
  if (reviewRequest && reviewRequest.sessionId !== selected?.id) closeReview();
  const pending = pendingForSession();
  $("#connect-session").disabled = !selected || selected.hostId && !selected.canConnect;
  renderNativeInput();
  $("#rename-session").disabled = !localSession();
  $("#archive-session").disabled = !localSession() || selected.canArchive === false || Boolean(pending) || selected.status === "working";
  renderConversation();
  const status = $("#operation-status");
  status.hidden = !pending;
  status.textContent = pending ? "세션 생성 중…" : "";
}
function closeReview() {
  reviewRequest = null;
  $("#review-panel").hidden = true;
  $("#open-review").setAttribute("aria-expanded", "false");
  if (!embedded) resizeComposer();
}
function quoteArtifact(artifact, content) {
  const draft = $("#message");
  if (artifact.kind === "image") {
    const key = recipientKey(), files = drafts.getFiles(key);
    if (sending || uploading === key || files.some(file => file.path === artifact.path)) return;
    drafts.setFiles(key, [...files, { name: artifact.title, path: artifact.path, preview: artifact.preview }]);
    renderAttachmentList();
    renderAttachment();
    draft.focus({ preventScroll: true });
    return;
  }
  const selection = document.getSelection();
  const excerpt = content && selection && content.contains(selection.anchorNode) && content.contains(selection.focusNode) ? selection.toString() : "";
  const reference = `[원문 ${artifact.messageId}] ${artifact.title}\n${excerpt || content.textContent}`;
  const text = [draft.value, reference].filter(Boolean).join("\n\n");
  draft.value = text;
  draft.dispatchEvent(new Event("input"));
  draft.focus({ preventScroll: true });
}
async function openReview() {
  const selected = session();
  if (!selected) return;
  if (reviewRequest?.sessionId === selected.id) { closeReview(); return; }
  const request = { sessionId: selected.id };
  reviewRequest = request;
  const panel = $("#review-panel"), items = $("#review-items");
  panel.hidden = false;
  $("#open-review").setAttribute("aria-expanded", "true");
  $("#close-review").focus({ preventScroll: true });
  if (!embedded) resizeComposer();
  items.replaceChildren(el("p", "산출물 확인 중…", "muted"));
  try {
    const { artifacts, warning, attachmentsRecordedOnly } = await api(`sessions/${encodeURIComponent(selected.id)}/review`);
    if (reviewRequest !== request) return;
    items.replaceChildren();
    for (const artifact of artifacts) {
      const card = el("article", undefined, "review-card");
      const label = artifact.kind === "image" ? "첨부 이미지" : artifact.kind === "change"
        ? artifact.requested ? "변경 요청 기록" : "변경 diff"
        : artifact.state === "error" ? "실패 출력" : "명령 출력";
      card.append(el("small", label, "muted"), el("h3", artifact.title));
      let content;
      if (artifact.kind === "image") {
        const image = el("img");
        image.src = artifact.preview; image.alt = artifact.title; image.loading = "lazy";
        card.append(image);
      } else {
        const text = artifact.text ?? artifact.diff ?? [artifact.before, artifact.after].filter(value => value !== undefined).join("\n\n");
        content = el("pre", text);
        card.append(content);
      }
      if (artifact.limited) card.append(el("p", "기록 한도로 일부만 표시합니다.", "muted"));
      const quote = el("button", "후속 지시에 넣기");
      quote.type = "button";
      // Moving pointer focus to the button would collapse the selected source text.
      quote.onpointerdown = event => { if (content) event.preventDefault(); };
      quote.onclick = () => quoteArtifact(artifact, content);
      card.append(quote);
      items.append(card);
    }
    if (!artifacts.length) items.append(el("p", "최근 대화에 연결된 산출물이 없습니다.", "muted"));
    if (attachmentsRecordedOnly && !artifacts.some(artifact => artifact.kind === "image")) {
      items.append(el("p", "기록이 남은 웹 전송의 첨부 이미지가 표시됩니다.", "muted"));
    }
    if (warning) items.append(el("p", warning, "muted"));
  } catch (error) {
    if (reviewRequest === request) items.replaceChildren(el("p", error.message, "muted"));
  }
}
function renderConversation() {
  const selected = session(), messages = $("#messages");
  const identity = selected ? `${selected.id}:${selected.cwd}` : activeKey();
  const anchored = anchoredHistory?.identity === identity;
  const history = anchored ? anchoredHistory : histories.get(identity);
  const items = conversationItems({ history: history?.messages ?? [], provider: selected?.provider });
  renderSessionStatus();
  const key = JSON.stringify([identity, anchored, history?.nextCursor, history?.loading, history?.pinnedInput,
    selected?.hostId && [selected.webHistory, selected.hostReachable], items]); if (key === previewKey) return;
  const scrollTop = messages.scrollTop;
  const changed = identity !== previewIdentity;
  const follow = changed || (!anchored && followingLatest);
  previewIdentity = identity; previewKey = key;
  if (changed) transcript.replaceChildren();
  const existing = new Map([...transcript.children].map(node => [node.dataset.messageId, node]));
  const previewHref = selected && (file => selected.hostId
    ? `/api/${sessionRoute(selected)}/file-preview?${new URLSearchParams({ path: file })}`
    : `/api/file-preview?${new URLSearchParams({ path: file, session: selected.id })}`);
  const formatAssistant = text => formatMarkdown(text, previewHref);
  const ordered = [];
  if (history?.nextCursor) {
    const older = existing.get("older") || el("button", undefined, "older-messages");
    older.dataset.messageId = "older"; older.textContent = history.loading ? "이전 대화 불러오는 중…" : "이전 대화 불러오기";
    older.disabled = history.loading; older.onclick = () => { void loadHistory(true); }; ordered.push(older);
  }
  let previousDay = "";
  for (const [index, item] of items.entries()) {
    const timestamp = item.timestamp ? new Date(item.timestamp) : null;
    const validTime = timestamp && Number.isFinite(timestamp.getTime());
    if (validTime) {
      const day = timestamp.toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "long", day: "numeric", weekday: "short" });
      if (day !== previousDay) {
        const id = `day:${item.id || index}`, separator = existing.get(id) || el("div", day, "conversation-day");
        separator.dataset.messageId = id; separator.textContent = day; ordered.push(separator); previousDay = day;
      }
    }
    const id = item.id || `${item.role}:${index}`;
    const sessionEvent = item.role === "activity" && item.kind === "session-event";
    let bubble = existing.get(id);
    if (!bubble) {
      bubble = el("article", undefined, `bubble ${item.role}`); bubble.dataset.messageId = id;
      if (item.role === "hook") {
        bubble.classList.add("hook-message");
        bubble.append(el("small", item.label), el("p"));
      } else if (sessionEvent) {
        bubble.classList.add("session-event");
        const label = el(Number.isFinite(item.durationMs) ? "span" : "code", undefined, "session-event-label");
        const line = el("p");
        line.append(label, el("span", undefined, "session-event-output"));
        bubble.append(line);
      } else if (item.role === "activity") {
        const details = el("details"), summary = el("summary"), output = el("pre");
        summary.addEventListener("click", event => {
          if (event.detail > 0 && !event.ctrlKey) event.preventDefault();
        });
        summary.append(el("span", "", "activity-label"), el("code", "", "activity-command"));
        details.append(summary, output); bubble.append(details, el("p", "", "activity-preview"));
      } else bubble.append(el("small", item.label), el(item.role === "assistant" ? "div" : "p", "", "message-copy"));
    }
    if (item.role === "hook") {
      const message = bubble.querySelector("p");
      if (message.textContent !== item.text) message.textContent = item.text;
    } else if (sessionEvent) {
      const label = bubble.querySelector(".session-event-label"), output = bubble.querySelector(".session-event-output");
      const caption = Number.isFinite(item.durationMs) ? `${item.text} · ${elapsedLabel(Math.floor(item.durationMs / 1000))}` : item.text;
      const result = item.output ? ` → ${item.output}` : "";
      if (label.textContent !== caption) label.textContent = caption;
      if (output.textContent !== result) output.textContent = result;
    } else if (item.role === "activity") {
      const toolState = item.state === "running" ? "실행 중" : item.state === "error" ? "오류" : "완료";
      const label = `${toolState} · ${item.label}`;
      const caption = bubble.querySelector(".activity-label");
      if (caption.textContent !== label) caption.textContent = label;
      const command = bubble.querySelector(".activity-command");
      if (item.kind === "command") renderFormatted(command, item.command ?? item.text, formatCommand);
      else if (command.textContent !== item.text) command.textContent = item.text;
      command.hidden = !command.textContent || command.textContent === item.label;
      const output = bubble.querySelector("pre");
      output.hidden = !item.output;
      renderFormatted(output, item.output ?? "", formatToolOutput);
      const preview = bubble.querySelector(".activity-preview");
      const excerpt = item.state === "running" ? (item.output || "").trim().slice(-240) : "";
      if (preview.textContent !== excerpt) preview.textContent = excerpt;
      preview.hidden = !excerpt;
      bubble.dataset.state = item.state;
    } else {
      const message = bubble.querySelector(".message-copy");
      if (item.role === "assistant") renderFormatted(message, item.text, formatAssistant);
      else if (message.textContent !== item.text) {
        message.textContent = item.text;
        if (item.role === "user") renderMessagePreviews(message, pngPreviewLinks(item.text, selected?.hostId ? undefined : previewHref));
      }
      const label = bubble.querySelector(":scope > small");
      const caption = `${item.label}${validTime ? ` · ${timestamp.toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}`;
      if (label.textContent !== caption) label.textContent = caption;
    }
    ordered.push(bubble);
  }
  if (!items.length) ordered.push(el("p", selected ? (selected.hostId && !selected.hostReachable ? "원격 PC의 연결을 확인해 주세요."
    : selected.hostId && !selected.webHistory ? `이 PC의 Waga는 웹 대화 조회를 지원하지 않습니다.${selected.canConnect ? " 터미널 연결로 이어갈 수 있습니다." : ""}`
    : history?.loading ? "대화 불러오는 중…" : "대화 기록이 없습니다.") : "세션을 선택하거나 새 세션을 만드세요.", "conversation-empty"));
  const retained = new Set(ordered);
  for (const child of [...transcript.children]) if (!retained.has(child)) child.remove();
  for (const [index, node] of ordered.entries()) if (transcript.children[index] !== node) transcript.insertBefore(node, transcript.children[index] || null);
  const lastInput = anchored ? undefined : ordered.findLast(node => node.matches(".bubble.user"));
  const lastInputText = lastInput?.querySelector(".message-copy").textContent ?? (anchored ? "" : history?.pinnedInput ?? "");
  if (lastInput !== latestUserBubble || pinnedInputText.textContent !== lastInputText) {
    latestUserBubble = lastInput;
    pinnedInputText.textContent = lastInputText;
    pinnedInput.scrollTop = 0;
  }
  messages.scrollTop = changed && scrollPositions.has(identity) ? scrollPositions.get(identity) : follow ? messages.scrollHeight : scrollTop;
  updateLatestButton();
  focusAttention();
}
async function loadPinnedInput(selected, identity, history) {
  const cursor = history.nextCursor;
  if (!cursor || history.pinnedInputCursor === cursor || history.messages.some(row => row.role === "user")) return;
  history.pinnedInputCursor = cursor;
  const query = new URLSearchParams({ inputOnly: "1" });
  if (selected.hostId) query.set("cursor", cursor);
  const route = `${sessionRoute(selected)}/${selected.hostId ? "messages" : "preview"}?${query}`;
  try {
    const { input } = await api(route, undefined, { signal: AbortSignal.timeout(10_000) });
    if (history.pinnedInputCursor !== cursor) return;
    history.pinnedInput = input && selected.provider === "claude" ? readableClaudeInput(input) : input;
    if (`${session()?.id}:${session()?.cwd}` === identity && histories.get(identity) === history) renderConversation();
  } catch { /* The transcript remains usable if a supplemental lookup expires. */ }
}
async function loadHistory(older = false, streamedPage) {
  const selected = session(), identity = selected ? `${selected.id}:${selected.cwd}` : "";
  if (!selected || selected.hostId && (!selected.webHistory || !selected.hostReachable)) return;
  const anchor = older && anchoredHistory?.identity === identity ? anchoredHistory : undefined;
  const current = anchor ?? histories.get(identity) ?? { messages: [], nextCursor: null, loading: false };
  if (streamedPage) current.latestPage = streamedPage;
  if (current.loading || (older && !current.nextCursor)
    || (!older && !streamedPage && Date.now() - (current.lastReadAt ?? 0) < (selected.hostId ? 5000 : 750))) return;
  if (!anchor) {
    histories.set(identity, current);
    if (histories.size > 20) histories.delete(histories.keys().next().value);
  }
  const isCurrent = () => session()?.id === selected.id && session()?.cwd === selected.cwd && (!anchor || anchoredHistory === anchor);
  const readPage = cursor => readSessionHistory(selected, cursor);
  const showSkipped = page => { if (page.skipped && isCurrent()) notice("일부 로그 항목을 읽지 못했습니다."); };
  const showError = error => { if (isCurrent()) notice(`대화 조회 실패: ${error.message}`); };
  current.lastReadAt = Date.now();
  current.loading = true;
  if (!current.loaded || older) renderConversation();
  const container = $("#messages"), oldHeight = container.scrollHeight, oldTop = container.scrollTop;
  try {
    if (!streamedPage) {
      try {
        const page = await readPage(older ? current.nextCursor : null);
        if (older) {
          current.messages = mergeMessages(page.messages, current.messages);
          current.nextCursor = page.nextCursor;
          if (isCurrent()) {
            renderConversation();
            container.scrollTop = oldTop + container.scrollHeight - oldHeight;
          }
          showSkipped(page);
        } else current.latestPage ??= page;
      } catch (error) { showError(error); }
    }
    while (current.latestPage && isCurrent()) {
      const page = current.latestPage;
      current.latestPage = null;
      try {
        const merged = await mergeLatestHistory(current, page, cursor => isCurrent() ? readPage(cursor) : null);
        if (!merged) break;
        Object.assign(current, merged, { loaded: true, progress: page.progress });
        showSkipped(merged);
      } catch (error) { showError(error); }
    }
  } finally {
    current.loading = false;
    if (isCurrent()) {
      renderConversation();
      if (!older) void loadPinnedInput(selected, identity, current);
    }
  }
}

async function openSearchResult(result, signal) {
  const selector = `#transcript [data-message-id="${CSS.escape(result.id)}"]`;
  const currentMatch = session()?.id === result.sessionId && $(selector);
  $("#transcript .search-hit")?.classList.remove("search-hit");
  if (currentMatch) { attentionTarget = null; return currentMatch; }

  let selected = findSession(result.sessionId);
  if (!selected && result.sessionId.includes("/")) {
    await refreshHosts();
    selected = findSession(result.sessionId);
  }
  if (!selected) throw new Error("대화가 있는 세션을 찾을 수 없습니다.");
  const identity = `${selected.id}:${selected.cwd}`;
  const known = histories.get(identity)?.messages.some(row => row.id === result.id);
  const query = new URLSearchParams({ sessionId: selected.id, messageId: result.id });
  const page = known ? null : await api(`conversation-search/locate?${query}`, undefined, { signal });
  signal.throwIfAborted();
  if (!hostSessions().some(row => row.id === selected.id)) {
    hostView = "*";
    $("#host-picker").value = hostView;
  }
  attentionTarget = null;
  await selectSession(selected.id);
  signal.throwIfAborted();
  if (session()?.id !== selected.id || session()?.cwd !== selected.cwd) throw new Error("선택한 세션이 바뀌었습니다.");
  anchoredHistory = page ? { identity, ...page, loaded: true } : undefined;
  renderConversation();
  const target = $(selector);
  if (!target) throw new Error("대화 위치를 찾을 수 없습니다.");
  return target;
}
if (!embedded) initConversationSearch({ api, sessionId: () => session()?.id, openResult: openSearchResult });

async function refreshHosts() {
  if (refreshingHosts) return;
  refreshingHosts = true;
  try {
    const { local, hosts } = await api("hosts");
    const previousInput = inputSession()?.id;
    remoteHosts = hosts;
    const picker = $("#host-picker");
    const options = [["", `이 PC · ${local.name}`], ["*", "전체 PC"], ...hosts.map(host => [host.id, host.name])];
    if (JSON.stringify([...picker.options].map(option => [option.value, option.text])) !== JSON.stringify(options)) {
      picker.replaceChildren(...options.map(([id, label]) => new Option(label, id)));
    }
    if (!options.some(([id]) => id === hostView)) hostView = "";
    picker.value = hostView;
    $("#host-view").hidden = !hosts.length;
    const disconnected = hosts.filter(host => (hostView === "*" || host.id === hostView) && !["available", "partial"].includes(host.status));
    const status = $("#host-status");
    status.textContent = disconnected.map(host => host.updatedAt
      ? `${host.name} · 마지막 확인 ${new Date(host.updatedAt).toLocaleTimeString("ko-KR")}` : `${host.name} · 조회 불가`).join(" · ");
    status.hidden = !status.textContent;
    render();
    if (session()?.hostId) {
      if (inputSession()?.id !== previousInput) openControls();
      void loadHistory();
    }
  } catch (error) {
    if (hostView) notice(`PC 조회 실패: ${error.message}`);
  } finally { refreshingHosts = false; }
}
async function refresh() {
  if (!ready || refreshing) return; refreshing = true;
  if (!embedded || hostView) void refreshHosts();
  try {
    const version = orderVersion, discovery = await api("sessions");
    if (version === orderVersion && !moving) sessions = discovery.sessions;
    const usage = $("#provider-usage"); usage.replaceChildren();
    for (const row of discovery.usage ?? []) {
      const item = providerLabel(row.provider, row.summary || "사용량 미확인");
      item.title = row.observedAt ? `마지막 조회: ${new Date(row.observedAt).toLocaleString()}` : "아직 사용량을 받지 못했습니다.";
      usage.append(item);
    }
    warning = discovery.warnings.map(row => `${row.provider}: ${row.message}`).join(" · ");
    for (const [key, operation] of operations) {
      let job;
      try { job = await api(`operations/${operation.operationId}`); }
      catch (error) {
        if (error.status !== 404) throw error;
        operations.delete(key);
        if (operation.operationId === createOperationId) {
          createOperationId = ""; $("#create-error").textContent = error.message; setCreateBusy(false);
        }
        notice(error.message); continue;
      }
      if (job.storageError) notice(job.storageError);
      if (job.finished && job.target && key === activeKey() && !creationPane) {
        if (job.result?.session && !sessions.some(row => row.id === job.target)) sessions.push(job.result.session);
        directSessionId = job.target;
        try { browserStorage.setItem("waga:selected-session", directSessionId); } catch {}
      }
      if (job.operationId === createOperationId) {
        $("#create-error").textContent = job.error?.message ?? (job.finished ? "" : "세션 생성 중…");
        if (job.finished) {
          createOperationId = ""; setCreateBusy(false);
          if (!job.error) {
            if (creationPane && job.target) {
              paneCreated = true;
              notifyDesktop("waga:session-created", { id: job.target });
            }
            $("#create-dialog").close(); $("#create-message").value = "";
          }
        }
      }
      if (job.finished) { operations.delete(key); if (job.error) notice(job.error.message); }
      else operations.set(key, job);
    }
    const projectPicker = $("#create-workspace"), previousWorkspace = projectPicker.value;
    const workspaces = [...new Set([discovery.cwd, ...sessions.map(row => row.workspace)])].filter(Boolean);
    if (JSON.stringify([...projectPicker.options].map(option => option.value)) !== JSON.stringify(workspaces)) {
      projectPicker.replaceChildren();
      for (const workspace of workspaces) { const option = el("option", workspace); option.value = workspace; projectPicker.append(option); }
      projectPicker.value = workspaces.includes(previousWorkspace) ? previousWorkspace : discovery.cwd;
    }
    if (!embedded && !directSessionId && !hostView && sessions.length) {
      directSessionId = sessions[0].id;
      try { browserStorage.setItem("waga:selected-session", directSessionId); } catch {}
    }
    render(); await loadHistory(); $("#connection").textContent = "연결됨";
    if (!document.hidden && session()) openControls();
    if (warning) notice(warning);
  } catch (error) { $("#connection").textContent = "갱신 실패"; notice(error.message); }
  finally { refreshing = false; }
}
document.querySelectorAll("[data-close]").forEach(button => button.addEventListener("click", () => $(`#${button.dataset.close}`).close()));
$("#session-search").addEventListener("input", renderSidebar);
const syncControlHover = event => transcript.classList.toggle("control-held", event.ctrlKey);
transcript.addEventListener("pointermove", syncControlHover, { passive: true });
document.addEventListener("keydown", syncControlHover);
document.addEventListener("keyup", syncControlHover);
window.addEventListener("blur", () => transcript.classList.remove("control-held"));
$("#host-picker").addEventListener("change", event => {
  hostView = event.target.value;
  $("#new-session").disabled = hostView !== "" && hostView !== "*";
  const current = hostSessions();
  if (!current.some(row => row.id === directSessionId)) void selectSession(current[0]?.id ?? "");
  renderSidebar();
  void refreshHosts();
});
for (const button of $("#session-view").querySelectorAll("button")) {
  button.addEventListener("click", () => setSessionView(button.dataset.view));
}
document.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.repeat || event.isComposing || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.code !== "KeyV" && !["v", "ㅍ"].includes(event.key.toLowerCase())) return;
  if (document.querySelector("dialog[open]") || event.target.closest?.("#native-fallback")) return;
  event.preventDefault();
  if (matchMedia("(max-width: 800px)").matches) showSessionSidebar(true);
  setSessionView(sessionView === "project" ? "status" : "project");
});
$("#session-filters").addEventListener("click", event => {
  const value = event.target.dataset.filter; if (!value) return; filter = value;
  for (const button of $("#session-filters").children) button.setAttribute("aria-pressed", String(button.dataset.filter === filter)); renderSidebar();
});
$("#session-list").addEventListener("keydown", event => {
  if (event.target.dataset.action === "attention" && ["ArrowUp", "ArrowDown"].includes(event.key)) {
    const next = event.key === "ArrowDown" ? event.target.nextElementSibling : event.target.previousElementSibling;
    if (next?.dataset.action === "attention") { event.preventDefault(); next.focus(); }
  }
  if (!hostView && sessionView === "project" && event.shiftKey && ["ArrowUp", "ArrowDown"].includes(event.key)) { const id = event.target.dataset.sessionId; if (id) { event.preventDefault(); void moveSession(id, event.key === "ArrowUp" ? "up" : "down"); } }
});
$("#toggle-sessions").addEventListener("click", () => showSessionSidebar(!document.body.classList.contains("sessions-open")));
$("#close-sessions").addEventListener("click", () => { showSessionSidebar(false); $("#toggle-sessions").focus(); });
const historyStream = initHistoryStream({ onPage(identity, page) {
  if (`${session()?.id}:${session()?.cwd}` !== identity) return;
  clearStreamWarning();
  void loadHistory(false, page);
}, onError: message => { streamWarning = message; notice(message); } });
const controls = initTerminal({ api, selected: inputSession, route: row => `${sessionRoute(row)}/terminal`,
  onChange: renderDetail, onGoalNotice: renderSessionStatus, onView: renderNativeInput, onActivity: () => {
  if (!document.hidden && !historyStream.live() && !activityTimer) activityTimer = setTimeout(() => { activityTimer = null; if (!document.hidden && !historyStream.live()) void loadHistory(); }, 250);
} });
$("#connect-session").addEventListener("click", async () => {
  try {
    const selected = session();
    if (!selected) return;
    const spec = await api(`${sessionRoute(selected)}/connection`, {});
    if (session()?.id !== selected.id) return;
    // POSIX single-quote serialization; this string is copied, never executed by the web server.
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    const command = [spec.command, ...spec.args].map(quote).join(" ");
    $("#connect-command").value = spec.cwd ? `cd ${quote(spec.cwd)} && ${command}` : command;
    $("#copy-command").textContent = "명령 복사"; $("#connect-dialog").showModal();
  } catch (error) { notice(error.message); }
});
$("#copy-command").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#connect-command").value); $("#copy-command").textContent = "복사됨"; }
  catch { $("#connect-command").select(); notice("선택한 명령을 복사해 주세요."); }
});
$("#rename-session").addEventListener("click", () => { actionTarget = directSessionId; $("#session-name").value = session().name; $("#rename-dialog").showModal(); });
$("#archive-session").addEventListener("click", () => { actionTarget = directSessionId; $("#archive-name").textContent = session().name; $("#archive-dialog").showModal(); });
for (const action of ["rename", "archive"]) $(`#${action}-form`).addEventListener("submit", async event => {
  event.preventDefault(); const button = event.submitter; button.disabled = true;
  try { const response = await api(`sessions/${encodeURIComponent(actionTarget)}/${action}`, action === "rename" ? { name: $("#session-name").value } : {});
    if (response.result?.nameSync === "pending") notice("이름 변경을 접수했습니다. 네이티브 세션과 동기화 중입니다.");
    $(`#${action}-dialog`).close();
    if (action === "archive" && directSessionId === actionTarget) { directSessionId = ""; previewKey = ""; }
    await refresh();
  } catch (error) { notice(error.message); } finally { button.disabled = false; }
});
messageViewport.addEventListener("scroll", () => {
  updateLatestButton();
  if (!anchoredHistory) scrollPositions.set(previewIdentity, messageViewport.scrollTop);
  while (scrollPositions.size > 20) scrollPositions.delete(scrollPositions.keys().next().value);
  if (messageViewport.scrollTop < 80) void loadHistory(true);
});
let selectionStart;
document.addEventListener("pointerdown", event => {
  if (event.pointerType !== "mouse" || event.button !== 0) return;
  selectionStart = event.target.closest("#transcript, #pinned-input")
    ? { x: event.clientX, y: event.clientY } : null;
});
document.addEventListener("pointerup", async event => {
  if (event.pointerType !== "mouse" || event.button !== 0) return;
  const start = selectionStart;
  selectionStart = null;
  if (!start || (event.clientX === start.x && event.clientY === start.y)) return;
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed) return;
  const node = selection.getRangeAt(0).commonAncestorContainer;
  if (!transcript.contains(node) && !pinnedInput.contains(node)) return;
  const text = selection.toString();
  if (!text.trim()) return;
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return;
    }
    // The Clipboard API is unavailable on Waga's plain HTTP addresses.
    if (document.execCommand("copy")) return;
  } catch { /* Let the user know below when the browser denies the write. */ }
  notice("자동 복사를 할 수 없습니다. Ctrl+C로 복사해 주세요.");
});
const conversationResize = new ResizeObserver(entries => {
  if (entries.some(entry => entry.target === messageViewport)) keepLatestInView();
  else updatePinnedInput();
});
conversationResize.observe(messageViewport);
conversationResize.observe(transcript);
function openSessionMenu(x, y) {
  if (!session() || $("dialog[open]")) return;
  sessionMenu.showPopover();
  sessionMenu.style.left = `${Math.max(8, Math.min(x, innerWidth - sessionMenu.offsetWidth - 8))}px`;
  sessionMenu.style.top = `${Math.max(8, Math.min(y, innerHeight - sessionMenu.offsetHeight - 8))}px`;
  sessionMenu.querySelector("button:enabled")?.focus({ preventScroll: true });
}
$("main").addEventListener("contextmenu", event => {
  if (!session() || !event.target.closest(".session-content, #review-panel")) return;
  if (event.target.closest("a[href]")) {
    sessionMenu.hidePopover();
    return;
  }
  event.preventDefault();
  openSessionMenu(event.clientX, event.clientY);
});
$("main").addEventListener("keydown", event => {
  if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
  if (!session() || event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey
    || !event.target.closest(".session-content, #review-panel")) return;
  event.preventDefault();
  const bounds = event.target.getBoundingClientRect();
  openSessionMenu(bounds.left, bounds.bottom);
});
sessionMenu.addEventListener("click", event => {
  if (event.target.closest("button:enabled")) sessionMenu.hidePopover();
}, { capture: true });
sessionMenu.addEventListener("keydown", event => {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  const items = [...sessionMenu.querySelectorAll("button:enabled")];
  if (!items.length) return;
  event.preventDefault();
  const step = event.key === "ArrowUp" ? -1 : 1;
  items[(items.indexOf(event.target) + step + items.length) % items.length].focus();
});
window.addEventListener("resize", () => {
  sessionMenu.hidePopover();
  resizeComposer();
});
latestMessages.onclick = () => {
  if (anchoredHistory) {
    anchoredHistory = undefined;
    renderConversation();
    void loadHistory();
  }
  messageViewport.scrollTop = messageViewport.scrollHeight;
  messageViewport.focus({ preventScroll: true });
  updateLatestButton();
};
const filePreview = $("#file-preview"), previewImage = $("#preview-image"), previewText = $("#preview-text"), previewStatus = $("#preview-file-status");
const previewCode = $("#preview-code"), previewNumbers = $("#preview-line-numbers"), previewLine = $("#preview-line");
const previewJsonFormat = $("#preview-json-format");
let previewRequest, previewImageURL, previewSource;
function renderFileSource() {
  const { text, language, line, indented, formatted } = previewSource;
  const source = formatted ? indented : text;
  const lineCount = source.split("\n").length;
  previewCode.innerHTML = formatFileSource(source, language);
  previewNumbers.textContent = Array.from({ length: lineCount }, (_, index) => index + 1).join("\n");
  previewJsonFormat.hidden = indented === undefined;
  previewJsonFormat.textContent = formatted ? "원본 보기" : "들여쓰기 보기";
  previewText.hidden = false;
  const jump = !formatted && Number.isSafeInteger(line) && line > 0;
  previewStatus.textContent = jump && line > lineCount ? `${line}번째 줄을 찾을 수 없습니다.` : "";
  previewLine.hidden = !(jump && line <= lineCount);
  previewText.scrollTop = 0;
  previewText.scrollLeft = 0;
  if (!previewLine.hidden) {
    previewLine.dataset.line = String(line);
    previewLine.style.setProperty("--preview-line", line);
    previewLine.scrollIntoView({ block: "center", inline: "nearest" });
  } else delete previewLine.dataset.line;
}
previewJsonFormat.addEventListener("click", () => {
  previewSource.formatted = !previewSource.formatted;
  renderFileSource();
});

$("#transcript").addEventListener("click", async event => {
  const link = event.target.closest("a[data-file-preview]");
  if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const name = link.querySelector("img")?.alt ?? link.textContent.trim();
  $("#file-preview-heading").textContent = "파일 미리보기";
  $("#preview-file-name").textContent = name;
  previewImage.hidden = true;
  previewText.hidden = true;
  previewJsonFormat.hidden = true;
  previewStatus.textContent = "파일 불러오는 중…";
  filePreview.showModal();
  const controller = new AbortController();
  previewRequest = controller;
  try {
    const response = await fetch(link.href, { signal: controller.signal });
    if (!response.ok) {
      const issue = await response.json().catch(() => null);
      throw new Error(issue?.error?.message ?? `미리보기를 열 수 없습니다 (${response.status}).`);
    }
    const file = await response.blob();
    if (controller.signal.aborted) return;
    if (file.type.startsWith("image/")) {
      $("#file-preview-heading").textContent = "이미지 미리보기";
      previewImage.alt = name;
      previewImageURL = URL.createObjectURL(file);
      previewImage.src = previewImageURL;
      return;
    }
    const text = await file.text();
    if (controller.signal.aborted) return;
    const language = response.headers.get("X-Waga-Preview-Language");
    let indented;
    if (language === "json") {
      try { indented = JSON.stringify(JSON.parse(text), null, 2); }
      catch { /* Preserve malformed JSON as original text. */ }
    }
    previewSource = { text, language, line: Number(link.dataset.previewLine), indented, formatted: false };
    renderFileSource();
  } catch (error) {
    if (!controller.signal.aborted) previewStatus.textContent = error.message;
  } finally {
    if (previewRequest === controller) previewRequest = undefined;
  }
});
previewImage.addEventListener("load", () => {
  previewImage.hidden = false;
  previewStatus.textContent = "";
});
previewImage.addEventListener("error", () => {
  previewStatus.textContent = "미리 볼 수 있는 이미지를 찾을 수 없습니다.";
});
filePreview.addEventListener("close", () => {
  previewRequest?.abort();
  previewImage.removeAttribute("src");
  if (previewImageURL) {
    URL.revokeObjectURL(previewImageURL);
    previewImageURL = undefined;
  }
  previewSource = undefined;
  previewCode.replaceChildren();
  previewNumbers.replaceChildren();
});

function attachmentTarget() {
  const selected = localSession();
  return selected ? { id: selected.id, key: recipientKey() } : null;
}
const openImageEditor = initImageEditor($("#image-editor"));
$("#image-editor").addEventListener("close", () => {
  if (document.activeElement === document.body) $("#message").focus({ preventScroll: true });
});
function editAttachment(file, target) {
  if (!target || sending || uploading) return;
  const { id, key } = target, original = file.original ?? file;
  void openImageEditor(original.preview, file.marks ?? [], async (png, marks) => {
    const name = original.name.replace(/\.[^.]+$/, ".png");
    const next = png ? { ...await uploadAttachment(new File([png], name, { type: png.type }), id), original, marks } : original;
    drafts.setFiles(key, drafts.getFiles(key).map(row => row.path === file.path ? next : row));
    if (key === recipientKey()) { renderAttachmentList(); renderAttachment(); }
  });
}
async function uploadFile(route, content, headers) {
  const response = await fetch(route, {
    method: "POST", headers: { "Content-Type": "application/octet-stream", ...headers }, body: content,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message ?? "파일을 저장하지 못했습니다.");
  return result;
}
async function uploadAttachment(file, id) {
  const result = await uploadFile(`/api/sessions/${encodeURIComponent(id)}/attachments?${new URLSearchParams({ name: file.name })}`, file);
  return { name: file.name, path: result.path, preview: result.preview };
}
async function prepareMessage(message, selected) {
  if (message.length <= inlineMessageLimit) return message;
  const route = selected?.hostId ? `/api/${sessionRoute(selected)}/message-file` : "/api/message-file";
  const { deliveryText } = await uploadFile(route, new Blob([message]));
  return deliveryText;
}
async function saveAttachments(files, target) {
  if (!files.length || !target || uploading || sending) return;
  const { id, key } = target;
  uploading = key;
  attachmentFeedback = undefined;
  for (const file of files) {
    if (editableImageTypes.has(file.type)) pendingImages.set(file, { name: file.name, preview: URL.createObjectURL(file) });
  }
  if (key === composerRecipient) renderAttachmentList();
  renderAttachment();
  try {
    for (const file of files) {
      const saved = await uploadAttachment(file, id);
      drafts.setFiles(key, [...drafts.getFiles(key), saved]);
      const pending = pendingImages.get(file);
      if (pending) URL.revokeObjectURL(pending.preview);
      pendingImages.delete(file);
      if (key === composerRecipient) { renderAttachmentList(); renderAttachment(); }
    }
  } catch (error) {
    attachmentFeedback = { key, message: error.message };
  } finally {
    for (const file of pendingImages.values()) URL.revokeObjectURL(file.preview);
    pendingImages.clear();
    uploading = undefined;
    if (key === composerRecipient) renderAttachmentList();
    renderAttachment();
  }
}
$("#attach").onclick = () => {
  attachmentPicker = attachmentTarget();
  $("#attachment-file").click();
};
$("#attachment-file").onchange = event => {
  void saveAttachments([...event.target.files], attachmentPicker);
  event.target.value = "";
  attachmentPicker = undefined;
};
$("#message").addEventListener("paste", event => {
  const files = [...(event.clipboardData?.files ?? [])].filter(file => file.type.startsWith("image/"));
  if (files.length && localSession() && !uploading && !sending) {
    event.preventDefault();
    void saveAttachments(files, attachmentTarget());
  }
});
$("#query-form").addEventListener("dragover", event => {
  if (localSession() && event.dataTransfer.types.includes("Files")) event.preventDefault();
});
$("#query-form").addEventListener("drop", event => {
  const files = [...event.dataTransfer.files];
  if (!files.length || !localSession()) return;
  event.preventDefault();
  void saveAttachments(files, attachmentTarget());
});
window.addEventListener("storage", event => {
  if (event.storageArea !== browserStorage || event.key !== drafts.storageKey(recipientKey())) return;
  renderAttachmentList();
  renderAttachment();
});
$("#message").addEventListener("input", () => {
  promptHistory = undefined;
  resizeComposer();
  serverDrafts.set(inputSession()?.id, $("#message").value);
});
$("#message").addEventListener("blur", () => { void serverDrafts.flush(inputSession()?.id); });
window.addEventListener("beforeunload", event => {
  if (!serverDrafts.hasUnsaved()) return;
  event.preventDefault();
  event.returnValue = "";
});
const userInputs = rows => rows.filter(row => row.role === "user" && row.text?.trim()).reverse();
async function recallPrompt(event) {
  const input = event.currentTarget, selected = inputSession();
  const step = event.key === "ArrowUp" ? 1 : -1;
  if (!selected || sending || event.defaultPrevented || event.isComposing
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    || (!promptHistory && (input.value || step < 0))) return;
  event.preventDefault();
  if (!promptHistory) {
    const history = histories.get(`${selected.id}:${selected.cwd}`);
    promptHistory = {
      entries: userInputs(history?.messages ?? []), index: -1,
      cursor: history?.loaded ? history.nextCursor ?? null : "", visited: new Set(),
    };
  }
  const browse = promptHistory, next = browse.index + step;
  if (browse.loading) return;
  if (next >= browse.entries.length && browse.cursor !== null) {
    browse.loading = true;
    const signal = AbortSignal.timeout(10_000);
    try {
      while (next >= browse.entries.length && browse.cursor !== null && !browse.visited.has(browse.cursor)) {
        const cursor = browse.cursor;
        const page = await readSessionHistory(selected, cursor, signal);
        if (promptHistory !== browse || sending) return;
        browse.visited.add(cursor);
        browse.cursor = page.nextCursor ?? null;
        const known = new Set(browse.entries.map(row => row.id));
        browse.entries.push(...userInputs(page.messages).filter(row => !known.has(row.id)));
      }
    } catch (error) {
      if (promptHistory === browse) notice(`이전 입력 조회 실패: ${error.message}`);
      return;
    } finally { browse.loading = false; }
  }
  if (next >= browse.entries.length) {
    if (browse.index === -1) promptHistory = undefined;
    return;
  }
  browse.index = next;
  const text = browse.entries[next]?.text ?? "";
  input.value = selected.provider === "claude" ? readableClaudeInput(text) : text;
  input.setSelectionRange(input.value.length, input.value.length);
  if (next < 0) promptHistory = undefined;
  resizeComposer();
}
$("#message").addEventListener("keydown", event => {
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    void recallPrompt(event);
    return;
  }
  if (event.key === "Escape" && paneActive && !sending && $("#session-status").dataset.state === "working"
    && !event.defaultPrevented && !event.isComposing
    && !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
    && !$("dialog[open]") && !sessionMenu.matches(":popover-open")) {
    const id = inputSession()?.id;
    if (!id) return;
    event.preventDefault();
    void controls.interrupt().catch(error => {
      if (paneActive && inputSession()?.id === id) notice(error.message);
    });
    return;
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!event.repeat) $("#query-form").requestSubmit();
  }
});
$("#question-choices").addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === "Escape") {
    event.preventDefault();
    if (!event.repeat) $("#message").focus({ preventScroll: true });
    return;
  }
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  const choices = [...event.currentTarget.querySelectorAll("button:enabled")];
  const index = choices.indexOf(event.target);
  const step = event.key === "ArrowUp" ? -1 : 1;
  choices[index + step]?.focus();
});
$("#query-form").addEventListener("submit", async event => {
  event.preventDefault();
  const input = $("#message"), text = input.value, recipient = recipientKey();
  const files = composerFiles, message = attachmentMessage(text, files);
  const selected = inputSession();
  if (!selected || sending || uploading === recipient || !message) return;
  const attachments = files.filter(file => file.preview).map(file => file.path);
  const { id } = selected;
  sending = true; renderDetail();
  try {
    await controls.sendText(message, attachments.length || message.length > inlineMessageLimit ? async () => {
      const deliveryText = await prepareMessage(message, selected);
      if (!attachments.length) return { deliveryText };
      const registration = await api(`sessions/${encodeURIComponent(id)}/sent-attachments`, {
        id: crypto.randomUUID(), instruction: deliveryText, attachments,
      });
      return { attachmentId: registration.id, deliveryText: registration.deliveryText ?? deliveryText };
    } : undefined);
    const sent = new Set(files.map(file => file.path));
    if (sent.size) drafts.setFiles(recipient, drafts.getFiles(recipient).filter(file => !sent.has(file.path)));
    if (serverDrafts.get(id) === text) {
      serverDrafts.set(id, "");
      void serverDrafts.flush(id);
    }
    if (recipient === recipientKey()) {
      if (input.value === text) {
        promptHistory = undefined;
        input.value = serverDrafts.get(id);
      }
      renderAttachmentList();
      resizeComposer();
    }
  } catch (error) { notice(error.message); }
  finally {
    sending = false; renderDetail();
    if (embedded && !paneActive) controls.disconnect();
  }
});
const createProviders = $("#create-provider");
for (const provider of providerBrands.keys()) {
  const option = el("label", undefined, "provider-option");
  const radio = el("input");
  radio.type = "radio";
  radio.name = "provider";
  radio.value = provider;
  radio.defaultChecked = provider === "codex";
  option.append(radio, providerIcon(provider));
  createProviders.append(option);
}
$("#new-session").addEventListener("click", () => {
  $("#create-workspace").value = localSession()?.workspace ?? $("#create-workspace").value;
  $("#create-error").textContent = ""; $("#create-dialog").showModal(); $("#create-message").focus();
});
function setCreateBusy(busy) {
  for (const id of ["create-workspace", "create-provider", "create-message", "create-submit"]) $(`#${id}`).disabled = busy;
  $("#create-submit").textContent = busy ? "생성 중…" : "생성";
}
$("#create-form").addEventListener("submit", async event => {
  event.preventDefault(); if (createOperationId) return; const originKey = activeKey();
  const input = { provider: createProviders.querySelector("input:checked").value, workspace: $("#create-workspace").value, message: $("#create-message").value };
  notice(); setCreateBusy(true);
  $("#create-error").textContent = input.message.length > inlineMessageLimit ? "긴 입력을 TXT 파일에 저장하는 중…" : "";
  try {
    const operationId = crypto.randomUUID();
    await api("create", { ...input, message: await prepareMessage(input.message), operationId });
    createOperationId = operationId;
    operations.set(originKey, { operationId, kind: "create", state: "starting" });
    $("#create-error").textContent = "세션 생성 중…"; await refresh();
  } catch (error) { $("#create-error").textContent = error.message; }
  finally { if (!createOperationId) setCreateBusy(false); }
});
$("#refresh").addEventListener("click", () => { void refresh(); });
$("#open-review").onclick = () => { void openReview(); };
$("#close-review").onclick = () => { closeReview(); $("#message").focus({ preventScroll: true }); };
async function start() {
  try {
    const token = location.hash.slice(1);
    history.replaceState(null, "", `${location.pathname}${location.search}`);
    if (token) await api("auth", { token });
    void loadSettings();
    ready = true;
    await refresh();
    if (paneSession) notifyDesktop("waga:pane-ready");
    if (creationPane) $("#new-session").click();
    if (session()) openControls();
  }
  catch (error) { notice(error.message); $("#connection").textContent = "접속 링크 필요"; }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
setInterval(() => {
  if (!ready || document.hidden || !paneActive) return;
  renderSessionStatus();
  if (!historyStream.live()) void loadHistory();
}, 1000);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { syncHistoryStream(); if (!sending) controls.disconnect(); }
  else if (session()) openControls();
});
if (embedded) {
  document.addEventListener("pointerdown", () => notifyDesktop("waga:window-focus"), { passive: true });
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey
      || document.querySelector("dialog[open]") || event.target.closest?.("#native-fallback")) return;
    const shortcut = event.code === "F10" ? !event.altKey && !event.shiftKey : event.altKey && (
      !event.shiftKey && ["KeyF", "KeyN", "KeyW", "KeyS", "KeyI", "KeyD"].includes(event.code)
      || event.shiftKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.code)
    );
    if (!shortcut) return;
    event.preventDefault();
    notifyDesktop("waga:window-shortcut", { code: event.code, shiftKey: event.shiftKey });
  });
  window.addEventListener("message", event => {
    if (event.origin !== location.origin || event.source !== window.parent) return;
    if (event.data?.type === "waga:appearance-saved") { void loadSettings(); return; }
    if (event.data?.type === "waga:open-session-menu" && paneSession && paneActive) {
      openSessionMenu(event.data.detail.x, event.data.detail.y);
      return;
    }
    if (event.data?.type === "waga:focus-window-input" && paneSession && paneActive && !$("dialog[open]")) {
      waitingFocusRequested = event.data.detail === "approval";
      if (waitingFocusRequested) focusWaitingInput();
      else if (event.data.detail === "composer") $("#message").focus({ preventScroll: true });
      return;
    }
    if (event.data?.type === "waga:show-search-result" && paneSession && typeof event.data.messageId === "string") {
      void openSearchResult({ sessionId: paneSession, id: event.data.messageId }, AbortSignal.timeout(30_000))
        .then(revealSearchHit, error => notice(error.message));
      return;
    }
    if (event.data?.type !== "waga:window-active") return;
    paneActive = event.data.active === true;
    if (paneActive) openControls();
    else { sessionMenu.hidePopover(); waitingFocusRequested = false; syncHistoryStream(); if (!sending) controls.disconnect(); }
  });
  if (creationPane) $("#create-dialog").addEventListener("close", () => {
    if (!paneCreated && !createOperationId) notifyDesktop("waga:close-creator");
  });
}
window.addEventListener("pagehide", () => { historyStream.close(); controls.disconnect(); });
const loadSettings = initSettings(browserStorage, {
  api,
  onColors: colors => controls.setTheme({ background: colors.bg, foreground: colors.text }),
  onFont: font => { controls.setFont(font); resizeComposer(); },
});
void start();

import { attachDesktop, createWindowManager } from "/wmkit/index.js";
import { api } from "./api.mjs";

const $ = selector => document.querySelector(selector);
const surface = $("#desktop");
const wm = createWindowManager({ historyLimit: 0, minVisible: 70 });
const controller = attachDesktop(wm, surface, { keyboard: { historyShortcuts: false } });
const creator = "new-session";
const frames = new Map();
let sessions = new Map(), localRows = [], remoteRows = [];
let refreshing = false, pickerMode = "sessions", alertKey = "";
let appearance = { wallpaper: "milky-way", motion: true };

function button(label, action) {
  const item = document.createElement("button");
  item.type = "button";
  item.textContent = label;
  if (action) item.addEventListener("click", action);
  return item;
}

function titleOf(row) {
  const provider = row.provider === "claude" ? "Claude" : "Codex";
  return [row.hostName || "이 PC", provider, row.name].join(" · ");
}

function updateActivity(forceId) {
  const activeId = document.hidden ? null : wm.getState().focusedId;
  for (const [id, entry] of frames) {
    const active = activeId === id;
    if (entry.active === active && forceId !== id) continue;
    entry.active = active;
    entry.frame.contentWindow?.postMessage({ type: "waga:window-active", active }, location.origin);
  }
}

function renderTaskbar() {
  const { focusedId } = wm.getState();
  $("#desktop-empty").hidden = frames.size > 0;
  $("#taskbar-buttons").replaceChildren(...Array.from(frames, ([id, entry]) => {
    const task = button(entry.title, () => wm.focus(id));
    task.title = entry.title;
    task.setAttribute("aria-pressed", String(id === focusedId));
    return task;
  }));
  if ($("#session-picker").open && pickerMode === "windows") renderPicker();
}

function windowButton(label, symbol, attribute) {
  const item = button(symbol);
  item.title = label;
  item.setAttribute("aria-label", label);
  item.setAttribute(attribute, "");
  return item;
}

function showWindow(id, title, bounds) {
  if (frames.has(id)) { wm.focus(id); return; }

  const element = document.createElement("section");
  element.className = "desktop-window";
  element.tabIndex = 0;
  const titlebar = document.createElement("header");
  titlebar.setAttribute("data-wm-drag", "");
  const caption = document.createElement("span");
  caption.setAttribute("data-wm-title", "");
  caption.textContent = title;
  titlebar.append(caption,
    windowButton("최소화", "−", "data-wm-minimize"),
    windowButton("최대화 또는 복원", "□", "data-wm-maximize"),
    windowButton("창 닫기", "×", "data-wm-close"));
  const content = document.createElement("div");
  content.setAttribute("data-wm-content", "");
  const frame = document.createElement("iframe");
  frame.title = title;
  frame.addEventListener("load", () => updateActivity(id));
  const pane = new URL("/pane", location.origin);
  if (id !== creator) pane.searchParams.set("session", id);
  frame.src = pane;
  content.append(frame);
  element.append(titlebar, content);
  surface.append(element);

  const { clientWidth, clientHeight } = surface;
  const small = clientWidth < 650;
  const inset = 24 + (frames.size % 5) * 22;
  const minWidth = Math.min(clientWidth, 350), minHeight = Math.min(clientHeight, 225);
  const width = Math.max(minWidth, Math.min(780, clientWidth - inset - 16));
  const height = Math.max(minHeight, Math.min(610, clientHeight - inset - 16));
  wm.open({
    id, title, width, height, minWidth, minHeight,
    x: Math.min(inset, clientWidth - width), y: Math.min(inset, clientHeight - height),
    ...(bounds ?? {}),
    ...(small ? { stage: "maximized" } : {}),
  });
  const detach = controller.attachWindow(id, element);
  frames.set(id, { frame, detach, element, title, caption });
  renderTaskbar();
  updateActivity(id);
}

function openSession(id, bounds) {
  const row = sessions.get(id);
  showWindow(id, row ? titleOf(row) : id, bounds);
}

function showSearchResult(entry) {
  if (!entry.searchReady || !entry.pendingSearch) return;
  entry.frame.contentWindow.postMessage({ type: "waga:show-search-result", ...entry.pendingSearch }, location.origin);
  entry.pendingSearch = undefined;
}

function openCreator() { showWindow(creator, "새 세션"); }

wm.on("close", ({ window }) => {
  const entry = frames.get(window.id);
  if (!entry) return;
  frames.delete(window.id);
  entry.detach();
  entry.element.remove();
  renderTaskbar();
  updateActivity();
});
wm.on("focus", () => { renderTaskbar(); updateActivity(); });
document.addEventListener("visibilitychange", () => updateActivity());

function renderPicker() {
  const search = $("#desktop-search").value.trim().toLocaleLowerCase();
  const rows = pickerMode === "windows"
    ? Array.from(frames, ([id, entry]) => ({ id, name: entry.title }))
    : Array.from(sessions.values(), row => ({ id: row.id, name: titleOf(row), workspace: row.workspace }));
  const choices = rows.filter(row => `${row.name} ${row.workspace ?? ""}`.toLocaleLowerCase().includes(search))
    .map(row => {
      const choice = button(row.name, () => {
        $("#session-picker").close();
        if (pickerMode === "windows") wm.focus(row.id);
        else openSession(row.id);
      });
      if (row.workspace) {
        const workspace = document.createElement("small");
        workspace.textContent = row.workspace;
        choice.append(workspace);
      }
      return choice;
    });
  if (!choices.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = pickerMode === "windows" ? "열린 창이 없습니다." : "조건에 맞는 세션이 없습니다.";
    choices.push(empty);
  }
  $("#picker-rows").replaceChildren(...choices);
}

function showPicker(mode) {
  pickerMode = mode;
  const dialog = $("#session-picker");
  $("#picker-heading").textContent = mode === "windows" ? "창 전환" : "세션 열기";
  $("#desktop-search").value = "";
  renderPicker();
  if (!dialog.open) dialog.showModal();
  $("#desktop-search").focus();
}

function resizeWindow(code) {
  const active = wm.get(wm.getState().focusedId);
  if (!active) return;
  if (active.stage === "maximized") wm.restore(active.id);
  const { width, height } = wm.get(active.id).bounds;
  const size = {
    ArrowLeft: { width: width - 40 }, ArrowRight: { width: width + 40 },
    ArrowUp: { height: height - 40 }, ArrowDown: { height: height + 40 },
  }[code];
  wm.resize(active.id, size);
}

function shortcut(code, shiftKey) {
  if (!shiftKey && code === "KeyF") {
    const active = frames.get(wm.getState().focusedId);
    if (!active?.searchReady) return false;
    active.frame.contentWindow.postMessage({ type: "waga:open-conversation-search" }, location.origin);
  } else if (shiftKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(code)) resizeWindow(code);
  else if (!shiftKey && code === "KeyN") openCreator();
  else if (!shiftKey && code === "KeyW") showPicker("windows");
  else if (!shiftKey && code === "KeyS") showPicker("sessions");
  else return false;
  return true;
}

document.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing || event.repeat || !event.altKey || event.ctrlKey || event.metaKey
    || document.querySelector("dialog[open]")) return;
  if (shortcut(event.code, event.shiftKey)) event.preventDefault();
}, { capture: true });
window.addEventListener("message", event => {
  if (event.origin !== location.origin) return;
  const sender = Array.from(frames).find(([, entry]) => entry.frame.contentWindow === event.source);
  if (!sender) return;
  const [id, entry] = sender, { type, detail } = event.data ?? {};
  if (type === "waga:window-focus") wm.focus(id);
  if (type === "waga:window-shortcut" && id === wm.getState().focusedId && !document.querySelector("dialog[open]")) {
    shortcut(detail?.code, detail?.shiftKey === true);
  }
  if (type === "waga:search-ready") {
    entry.searchReady = true;
    showSearchResult(entry);
  }
  if (type === "waga:open-search-result" && typeof detail?.messageId === "string") {
    if (sessions.has(detail.sessionId)) {
      openSession(detail.sessionId);
      const target = frames.get(detail.sessionId);
      target.pendingSearch = { messageId: detail.messageId, searchState: detail.searchState };
      showSearchResult(target);
    } else entry.frame.contentWindow.postMessage({ type: "waga:search-unavailable" }, location.origin);
  }
  if (id !== creator) return;
  if (type === "waga:close-creator") wm.close(creator);
  if (type === "waga:session-created" && typeof detail?.id === "string" && /^(claude|codex):[^\s/]+$/.test(detail.id)) {
    const bounds = wm.get(creator).bounds;
    wm.close(creator);
    openSession(detail.id, bounds);
    void refreshSessions();
  }
});

function refreshDesktopRows() {
  sessions = new Map([...localRows, ...remoteRows].map(row => [row.id, row]));
  let renamed = false;
  for (const [id, entry] of frames) {
    const row = sessions.get(id);
    if (!row) continue;
    const title = titleOf(row);
    if (entry.title === title) continue;
    entry.title = title;
    entry.frame.title = title;
    entry.caption.textContent = title;
    wm.update(id, { title });
    renamed = true;
  }
  if (renamed) renderTaskbar();
  if ($("#session-picker").open && pickerMode === "sessions") renderPicker();

  const alerts = [...sessions.values()].filter(row => row.status === "needs-input" && row.hostReachable !== false);
  const currentKey = JSON.stringify(alerts.map(row => [row.id, titleOf(row)]));
  if (currentKey === alertKey) return;
  alertKey = currentKey;
  $("#needs-input-count").textContent = `입력 대기 ${alerts.length}`;
  $("#needs-input-strip").hidden = alerts.length === 0;
  $("#needs-input-buttons").replaceChildren(...alerts.map(row => button(titleOf(row), () => openSession(row.id))));
}

async function refreshSessions() {
  if (refreshing || document.hidden) return;
  refreshing = true;
  try {
    const local = api("sessions").then(({ sessions }) => {
      localRows = sessions;
      $("#desktop-connection").textContent = "연결됨";
      refreshDesktopRows();
    }).catch(error => { $("#desktop-connection").textContent = error.status === 401 ? "접속 링크 필요" : error.message; });
    const remote = api("hosts").then(({ hosts }) => {
      remoteRows = hosts.flatMap(host => host.sessions);
      refreshDesktopRows();
    }).catch(() => { remoteRows = []; refreshDesktopRows(); });
    await Promise.all([local, remote]);
  } finally { refreshing = false; }
}

function showWallpaper(wallpaper, motion) {
  document.body.dataset.wallpaper = wallpaper;
  document.body.dataset.motion = String(motion);
}

function previewWallpaper() {
  showWallpaper($("#wallpaper").value, $("#wallpaper-motion").checked);
}

$("#choose-session").onclick = $("#open-first-session").onclick = () => showPicker("sessions");
$("#choose-window").onclick = () => showPicker("windows");
$("#new-window").onclick = openCreator;
$("#close-picker").onclick = () => $("#session-picker").close();
$("#desktop-search").oninput = renderPicker;
$("#desktop-search").onkeydown = event => {
  if (event.isComposing || !["Enter", "ArrowDown"].includes(event.key)) return;
  const first = $("#picker-rows button");
  if (!first) return;
  event.preventDefault();
  if (event.key === "Enter") first.click();
  else first.focus();
};
$("#wallpaper-settings").onclick = () => {
  $("#wallpaper").value = appearance.wallpaper;
  $("#wallpaper-motion").checked = appearance.motion;
  $("#background-status").textContent = "";
  $("#background-dialog").showModal();
};
$("#cancel-background").onclick = () => $("#background-dialog").close();
$("#background-dialog").onclose = () => showWallpaper(appearance.wallpaper, appearance.motion);
$("#background-form").onchange = previewWallpaper;
$("#background-form").onsubmit = async event => {
  event.preventDefault();
  event.submitter.disabled = true;
  try {
    appearance = await api("desktop-appearance", { wallpaper: $("#wallpaper").value, motion: $("#wallpaper-motion").checked });
    $("#background-dialog").close();
  } catch (error) { $("#background-status").textContent = error.message; }
  finally { event.submitter.disabled = false; }
};

try {
  const token = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  if (token) await api("auth", { token });
  void api("desktop-appearance").then(saved => {
    appearance = saved;
    showWallpaper(saved.wallpaper, saved.motion);
  }).catch(error => { $("#background-status").textContent = error.message; });
  await refreshSessions();
  setInterval(() => { void refreshSessions(); }, 4000);
  document.addEventListener("visibilitychange", () => { void refreshSessions(); });
} catch (error) { $("#desktop-connection").textContent = error.message; }

import { attachDesktop, createWindowManager } from "/wmkit/index.js";
import { api } from "./api.mjs";
import { initSettings } from "./settings.mjs";
import { initConversationSearch } from "./conversation-search.mjs";
import { providerBrands, providerIcon } from "./provider-icon.mjs";
import { initCosmosWallpaper } from "./cosmos-wallpaper.mjs";

const $ = selector => document.querySelector(selector);
const surface = $("#desktop");
const picker = $("#session-picker"), pickerSearch = $("#desktop-search"), pickerList = $("#picker-rows");
const wm = createWindowManager({ historyLimit: 0, minVisible: 70 });
let groupWindows = false;
const attachControls = () => attachDesktop(wm, surface, { grouping: groupWindows, keyboard: { historyShortcuts: false } });
let controller = attachControls();
const creator = "new-session";
const layoutKey = "waga:desktop-windows";
const frames = new Map();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const updateCosmosWallpaper = initCosmosWallpaper($("#cosmos-surface"));
let sessions = new Map(), localRows = [], remoteRows = [];
let localHostName = "", localPcName = "";
let refreshing = false, pickerMode = "sessions", pickerSelection = null, alertKey = "";
let appearance = { wallpaper: "nebula", motion: true }, nebula, afterlight;

function button(label, action) {
  const item = document.createElement("button");
  item.type = "button";
  item.textContent = label;
  if (action) item.addEventListener("click", action);
  return item;
}

function hostLabel(row) {
  return row.hostName || localPcName || localHostName || "이 PC";
}

function titleOf(row) {
  return [hostLabel(row), providerBrands.get(row.provider)?.name, row.name].filter(Boolean).join(" · ");
}

function sessionLabel(row, title) {
  const caption = document.createElement("span");
  caption.className = "session-label";
  caption.title = title;
  if (!row) { caption.textContent = title; return caption; }
  const host = document.createElement("span"), name = document.createElement("span");
  host.className = "session-label-host";
  host.textContent = hostLabel(row);
  name.className = "session-label-name";
  name.textContent = row.name;
  caption.append(host, providerIcon(row.provider), name);
  return caption;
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
    const task = button("", () => wm.focus(id));
    task.append(sessionLabel(entry.session, entry.title));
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
  const session = sessions.get(id);
  const caption = sessionLabel(session, title);
  titlebar.append(caption,
    windowButton("최소화", "−", "data-wm-minimize"),
    windowButton("최대화 또는 복원", "□", "data-wm-maximize"),
    windowButton("창 닫기", "×", "data-wm-close"));
  const content = document.createElement("div");
  content.setAttribute("data-wm-content", "");
  const frame = document.createElement("iframe");
  frame.title = title;
  frame.addEventListener("load", () => updateActivity(id));
  if (id !== creator) titlebar.addEventListener("contextmenu", event => {
    event.preventDefault();
    wm.focus(id);
    const bounds = frame.getBoundingClientRect();
    frame.contentWindow?.postMessage({ type: "waga:open-session-menu",
      detail: { x: event.clientX - bounds.left, y: event.clientY - bounds.top } }, location.origin);
  });
  const pane = new URL("/pane", location.origin);
  if (id !== creator) pane.searchParams.set("session", id);
  frame.src = pane;
  content.append(frame);
  element.append(titlebar, content);
  surface.append(element);

  if (!wm.get(id)) {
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
  }
  const detach = controller.attachWindow(id, element);
  frames.set(id, { frame, detach, element, title, caption, session });
  renderTaskbar();
  updateActivity(id);
}

function openSession(id, bounds) {
  const row = sessions.get(id);
  showWindow(id, row ? titleOf(row) : id, bounds);
}

function separateWindows() {
  const { order, focusedId } = wm.getState();
  for (const id of order) wm.ungroup(id);
  if (focusedId && wm.getState().focusedId !== focusedId) wm.focus(focusedId);
}

function restoreWindows() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(layoutKey));
    if (!saved || !wm.hydrate(saved)) return;
  } catch { return; }
  if (wm.get(creator)) wm.close(creator);
  if (!groupWindows) separateWindows();
  for (const id of wm.getState().order) {
    const row = sessions.get(id);
    const title = row ? titleOf(row) : wm.get(id).title;
    wm.update(id, { title });
    showWindow(id, title);
  }
}

function showSearchResult(entry) {
  if (!entry.paneReady || !entry.pendingSearch) return;
  entry.frame.contentWindow.postMessage({ type: "waga:show-search-result", ...entry.pendingSearch }, location.origin);
  entry.pendingSearch = undefined;
}

function focusWindowInput(id, target) {
  const entry = frames.get(id);
  if (!entry || id === creator || wm.getState().focusedId !== id || document.querySelector("dialog[open]")) return;
  if (!entry.paneReady) { entry.focusWhenReady = target; return; }
  entry.frame.contentWindow.postMessage({ type: "waga:focus-window-input", detail: target }, location.origin);
}

function waitingSessions() {
  return [...sessions.values()].filter(row => row.status === "needs-input" && row.hostReachable !== false);
}

function openWaitingSession(id) {
  openSession(id);
  focusWindowInput(id, "approval");
}

const conversationSearch = initConversationSearch({
  api,
  sessionId: () => {
    const active = wm.getState().focusedId;
    return active === creator ? null : active;
  },
  async openResult(result, signal) {
    if (!sessions.has(result.sessionId)) await refreshSessions();
    signal.throwIfAborted();
    if (!sessions.has(result.sessionId)) throw new Error("대화가 있는 세션을 찾을 수 없습니다.");
    openSession(result.sessionId);
    const entry = frames.get(result.sessionId);
    entry.pendingSearch = { messageId: result.id };
    showSearchResult(entry);
  },
});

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
window.addEventListener("pagehide", () => {
  try { sessionStorage.setItem(layoutKey, JSON.stringify(wm.serialize())); } catch {}
});

function highlightPicker(choice) {
  pickerList.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
  pickerSelection = choice?.dataset.choiceId ?? null;
  if (!choice) { pickerSearch.removeAttribute("aria-activedescendant"); return; }
  choice.setAttribute("aria-selected", "true");
  pickerSearch.setAttribute("aria-activedescendant", choice.id);
  choice.scrollIntoView({ block: "nearest" });
}

function renderPicker() {
  const search = pickerSearch.value.trim().toLocaleLowerCase();
  const rows = pickerMode === "windows"
    ? Array.from(frames, ([id, entry]) => ({ id, title: entry.title, session: entry.session }))
    : Array.from(pickerMode === "waiting" ? waitingSessions() : sessions.values(),
      session => ({ id: session.id, title: titleOf(session), workspace: session.workspace, session }));
  const choices = rows.filter(row => `${row.title} ${row.workspace ?? ""}`.toLocaleLowerCase().includes(search))
    .map((row, index) => {
      const choice = button("", () => {
        picker.close();
        if (pickerMode === "windows") {
          wm.focus(row.id);
          focusWindowInput(row.id, "composer");
        } else if (pickerMode === "waiting") openWaitingSession(row.id);
        else openSession(row.id);
      });
      choice.id = `window-choice-${index}`;
      choice.dataset.choiceId = row.id;
      choice.tabIndex = -1;
      choice.setAttribute("role", "option");
      choice.setAttribute("aria-selected", "false");
      choice.append(sessionLabel(row.session, row.title));
      if (row.workspace) {
        const workspace = document.createElement("small");
        workspace.textContent = row.workspace;
        choice.append(workspace);
      }
      return choice;
    });
  const empty = $("#picker-empty");
  empty.hidden = choices.length > 0;
  empty.textContent = pickerMode === "windows" ? "열린 창이 없습니다." : "조건에 맞는 세션이 없습니다.";
  pickerList.replaceChildren(...choices);
  highlightPicker(choices.find(choice => choice.dataset.choiceId === pickerSelection) ?? choices[0]);
}

function showPicker(mode) {
  pickerMode = mode;
  $("#picker-heading").textContent = mode === "windows" ? "창 전환" : mode === "waiting" ? "입력 대기 세션" : "세션 열기";
  pickerSearch.labels[0].textContent = mode === "windows" ? "창 검색" : "세션 검색";
  pickerSelection = null;
  pickerSearch.value = "";
  renderPicker();
  if (!picker.open) picker.showModal();
  pickerSearch.setAttribute("aria-expanded", "true");
  pickerSearch.focus();
}

function fitWindow(code) {
  const id = wm.getState().focusedId;
  if (!id) return;
  switch (code) {
    case "ArrowLeft": wm.snap(id, "left"); break;
    case "ArrowRight": wm.snap(id, "right"); break;
    case "ArrowUp": wm.maximize(id); break;
    case "ArrowDown":
      if (wm.get(id)?.stage === "normal") wm.minimize(id);
      else wm.restore(id);
      break;
  }
}

function shortcut(code, shiftKey) {
  if (code === "F10") document.body.toggleAttribute("data-bars-pinned");
  else if (!shiftKey && code === "KeyF") conversationSearch.open();
  else if (shiftKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(code)) fitWindow(code);
  else if (!shiftKey && code === "KeyN") openCreator();
  else if (!shiftKey && code === "KeyW") showPicker("windows");
  else if (!shiftKey && code === "KeyS") showPicker("sessions");
  else if (!shiftKey && code === "KeyD") wm.minimizeAll();
  else if (!shiftKey && code === "KeyI") {
    const rows = waitingSessions();
    if (!rows.length) return false;
    if (rows.length === 1) openWaitingSession(rows[0].id);
    else showPicker("waiting");
  }
  else return false;
  return true;
}

document.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey
    || document.querySelector("dialog[open]")) return;
  if (event.code === "F10" ? event.altKey || event.shiftKey : !event.altKey) return;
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
  if (type === "waga:pane-ready") {
    entry.paneReady = true;
    showSearchResult(entry);
    if (entry.focusWhenReady) {
      const target = entry.focusWhenReady;
      entry.focusWhenReady = undefined;
      focusWindowInput(id, target);
    }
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
    if (entry.session && entry.title === title) continue;
    entry.session = row;
    entry.title = title;
    entry.frame.title = title;
    const caption = sessionLabel(row, title);
    entry.caption.replaceWith(caption);
    entry.caption = caption;
    wm.update(id, { title });
    renamed = true;
  }
  if (renamed) renderTaskbar();
  if (picker.open && pickerMode !== "windows") renderPicker();

  const alerts = waitingSessions();
  const currentKey = JSON.stringify(alerts.map(row => [row.id, titleOf(row)]));
  if (currentKey === alertKey) return;
  alertKey = currentKey;
  $("#needs-input-count").textContent = `입력 대기 ${alerts.length}`;
  $("#needs-input-strip").hidden = alerts.length === 0;
  $("#needs-input-buttons").replaceChildren(...alerts.map(row => {
    const alert = button("", () => openWaitingSession(row.id));
    alert.append(sessionLabel(row, titleOf(row)));
    return alert;
  }));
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
    const remote = api("hosts").then(({ local, hosts }) => {
      localHostName = local?.name ?? "";
      remoteRows = hosts.flatMap(host => host.sessions);
      refreshDesktopRows();
    }).catch(() => { remoteRows = []; refreshDesktopRows(); });
    await Promise.all([local, remote]);
  } finally { refreshing = false; }
}

function nebulaMotionEnabled() {
  return document.body.dataset.wallpaper === "nebula" && document.body.dataset.motion === "true" && !reducedMotion.matches;
}

function syncNebula() {
  if (!nebulaMotionEnabled()) {
    nebula?.destroy();
    nebula = undefined;
    return;
  }
  if (nebula) {
    if (document.hidden) nebula.pause();
    else nebula.resume();
    return;
  }
  if (document.hidden) return;
  void import("/galaxy-3.4.0.min.js").then(() => {
    if (!nebula && nebulaMotionEnabled() && !document.hidden) {
      nebula = globalThis.Galaxy.create("nebula", $("#nebula-surface"), {
        speed: 0.55, count: 6, background: "#080b19",
        colors: ["#5647a0", "#70428f", "#344b84", "#49377e"],
      });
    }
  }).catch(() => { /* The CSS background is also the static fallback. */ });
}

function syncAfterlight() {
  const surface = $("#afterlight-surface");
  if (document.body.dataset.wallpaper !== "afterlight") {
    if (afterlight) {
      afterlight.destroy();
      afterlight = undefined;
      surface.replaceChildren();
    }
    return;
  }
  const paused = () => document.body.dataset.motion !== "true" || reducedMotion.matches;
  if (afterlight) {
    afterlight.update({ paused: paused() });
    return;
  }
  void import("/afterlight-engine.mjs").then(({ createEngine }) => {
    if (afterlight || document.body.dataset.wallpaper !== "afterlight") return;
    const canvas = document.createElement("canvas");
    surface.append(canvas);
    // Only mount the renderer. The upstream page wires pointer and keyboard input separately.
    afterlight = createEngine(canvas, { state: { speed: 0.3, intensity: 0.55, paused: paused() } });
  }).catch(() => surface.replaceChildren());
}

function syncWallpaper() {
  syncNebula();
  syncAfterlight();
  const { wallpaper, motion } = document.body.dataset;
  updateCosmosWallpaper(wallpaper, motion === "true" && !reducedMotion.matches && !document.hidden);
}

reducedMotion.addEventListener("change", syncWallpaper);
document.addEventListener("visibilitychange", syncWallpaper);
function showWallpaper(wallpaper, motion) {
  document.body.dataset.wallpaper = wallpaper;
  document.body.dataset.motion = String(motion);
  syncWallpaper();
}

function previewWallpaper() {
  showWallpaper($("#wallpaper").value, $("#wallpaper-motion").checked);
}

$("#choose-session").onclick = $("#open-first-session").onclick = () => showPicker("sessions");
$("#choose-window").onclick = () => showPicker("windows");
$("#new-window").onclick = openCreator;
$("#close-picker").onclick = () => picker.close();
picker.addEventListener("close", () => pickerSearch.setAttribute("aria-expanded", "false"));
pickerSearch.oninput = () => { pickerSelection = null; renderPicker(); };
pickerSearch.onkeydown = event => {
  if (event.isComposing || !["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
  const choices = [...pickerList.children];
  const index = choices.findIndex(choice => choice.dataset.choiceId === pickerSelection);
  if (index < 0) return;
  event.preventDefault();
  if (event.key === "Enter") { choices[index].click(); return; }
  const offset = event.key === "ArrowDown" ? 1 : -1;
  highlightPicker(choices[Math.max(0, Math.min(choices.length - 1, index + offset))]);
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

const loadSettings = initSettings({ getItem: key => localStorage.getItem(key) }, {
  api,
  onPcName(name) {
    localPcName = name;
    refreshDesktopRows();
  },
  onWindowGrouping(enabled) {
    if (groupWindows === enabled) return;
    groupWindows = enabled;
    if (!enabled) separateWindows();
    controller.destroy();
    controller = attachControls();
    for (const [id, entry] of frames) entry.detach = controller.attachWindow(id, entry.element);
  },
  onSave() {
    for (const { frame } of frames.values()) {
      frame.contentWindow?.postMessage({ type: "waga:appearance-saved" }, location.origin);
    }
  },
});
try {
  const token = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  if (token) await api("auth", { token });
  const settingsReady = loadSettings();
  void api("desktop-appearance").then(saved => {
    appearance = saved;
    showWallpaper(saved.wallpaper, saved.motion);
  }).catch(error => { $("#background-status").textContent = error.message; });
  await Promise.all([settingsReady, refreshSessions()]);
  restoreWindows();
  setInterval(() => { void refreshSessions(); }, 4000);
  document.addEventListener("visibilitychange", () => { void refreshSessions(); });
} catch (error) { $("#desktop-connection").textContent = error.message; }

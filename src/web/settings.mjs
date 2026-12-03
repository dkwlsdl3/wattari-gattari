import { initThemeSettings } from "./theme.mjs";
import { initFontSettings } from "./fonts.mjs";

export function initSettings(storage, { api, onColors = () => {}, onFont = () => {}, onPcName, onWindowGrouping, onSave }) {
  const dialog = document.getElementById("settings-dialog");
  const form = document.getElementById("settings-form");
  const open = document.getElementById("open-settings");
  const status = document.getElementById("settings-status");
  const pcName = document.getElementById("local-pc-name");
  const groupWindows = document.getElementById("group-windows");
  const tablist = form.querySelector('[role="tablist"]');
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  const theme = initThemeSettings(onColors), fonts = initFontSettings(onFont);
  let active = tabs[0], saving = false, savedPcName = "", savedGroupWindows = false;
  const read = () => ({
    theme: theme.read(), fonts: fonts.read(), localPcName: pcName.value.trim(), groupWindows: groupWindows.checked,
  });
  const apply = value => {
    theme.load(value?.theme);
    fonts.load(value?.fonts);
    savedPcName = pcName.value = value?.localPcName ?? "";
    savedGroupWindows = groupWindows.checked = value?.groupWindows === true;
    onPcName?.(savedPcName);
    onWindowGrouping?.(savedGroupWindows);
  };
  const restore = () => {
    theme.restore(); fonts.restore();
    pcName.value = savedPcName;
    groupWindows.checked = savedGroupWindows;
  };
  function legacy(key) {
    try {
      const value = JSON.parse(storage.getItem(key));
      return value && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch { return null; }
  }
  function activate(tab) {
    active = tab;
    for (const item of tabs) {
      item.setAttribute("aria-selected", String(item === tab));
      item.tabIndex = item === tab ? 0 : -1;
      document.getElementById(item.getAttribute("aria-controls")).hidden = item !== tab;
    }
    document.getElementById("theme-reset").hidden = tab.id !== "theme-tab";
    document.getElementById("font-reset").hidden = tab.id !== "font-tab";
  }
  for (const tab of tabs) tab.addEventListener("click", () => activate(tab));
  tablist.addEventListener("keydown", event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = tabs.indexOf(event.target);
    if (index < 0 || !["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    const offset = event.key === "ArrowRight" ? 1 : -1;
    const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : tabs.at((index + offset) % tabs.length);
    event.preventDefault();
    activate(next);
    next.focus();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (saving) return;
    const invalid = form.querySelector("input:invalid, select:invalid");
    if (invalid) {
      const panel = invalid.closest('[role="tabpanel"]');
      activate(tabs.find(tab => tab.getAttribute("aria-controls") === panel.id));
      invalid.reportValidity();
      return;
    }
    saving = form.inert = true;
    status.textContent = "저장 중…";
    try {
      const { appearance } = await api("appearance", read());
      apply(appearance);
      onSave?.();
      status.textContent = "";
      dialog.close();
    } catch (error) {
      status.textContent = `화면 설정 저장 실패. ${error.message}`;
    } finally {
      saving = form.inert = false;
      if (dialog.open) event.submitter?.focus();
    }
  });
  open.addEventListener("click", () => {
    dialog.showModal();
    active.focus();
  });
  document.getElementById("settings-cancel").addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (saving) event.preventDefault(); });
  dialog.addEventListener("close", restore);
  restore();
  return async function load() {
    try {
      const { appearance } = await api("appearance");
      if (appearance) apply(appearance);
      else {
        const previous = { theme: legacy("waga:web-theme.v1"), fonts: legacy("waga:web-fonts.v1") };
        if (previous.theme || previous.fonts) {
          apply(previous);
          const imported = await api("appearance", { ...read(), importLegacy: true });
          apply(imported.appearance);
        }
      }
      status.textContent = "";
    } catch (error) {
      status.textContent = `화면 설정 불러오기 실패. ${error.message}`;
    } finally { open.disabled = false; }
  };
}

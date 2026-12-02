import { initThemeSettings } from "./theme.mjs";
import { initFontSettings } from "./fonts.mjs";

export function initSettings(storage, { onColors, onFont }) {
  const dialog = document.getElementById("settings-dialog");
  const form = document.getElementById("settings-form");
  const tablist = form.querySelector('[role="tablist"]');
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  const sections = [initThemeSettings(storage, onColors), initFontSettings(storage, onFont)];
  let active = tabs[0];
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
  form.addEventListener("submit", event => {
    event.preventDefault();
    const invalid = form.querySelector("input:invalid, select:invalid");
    if (invalid) {
      const panel = invalid.closest('[role="tabpanel"]');
      activate(tabs.find(tab => tab.getAttribute("aria-controls") === panel.id));
      invalid.reportValidity();
      return;
    }
    for (const section of sections) section.save();
    dialog.close();
  });
  const restore = () => { for (const section of sections) section.restore(); };
  document.getElementById("open-settings").addEventListener("click", () => {
    dialog.showModal();
    active.focus();
  });
  document.getElementById("settings-cancel").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", restore);
  restore();
}

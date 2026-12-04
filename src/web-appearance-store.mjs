import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defaultWagaSettingsPath } from "./waga-settings.mjs";

const fontFields = ["bodyFamily", "bodySize", "bodySpacing", "codeFamily", "codeSize", "codeSpacing"];
const colorFields = ["bg", "panel", "text", "muted", "accent", "success", "alert"];
const desktopDefaults = { wallpaper: "nebula", motion: true };
const removedWallpapers = ["cosmos-black-hole", "cosmos-galaxy", "cosmos-nebula"];

function desktopAppearance(value) {
  if (!["nebula", "milky-way", "night", "plain", "afterlight"].includes(value?.wallpaper) || typeof value.motion !== "boolean") {
    throw Object.assign(new Error("배경 화면 설정을 확인해 주세요."), { status: 400 });
  }
  return { wallpaper: value.wallpaper, motion: value.motion };
}

function appearance(value) {
  const { theme, fonts, localPcName, groupWindows } = value ?? {};
  if (typeof theme?.preset !== "string" || !fontFields.every(key => typeof fonts?.[key] === "string")) {
    throw Object.assign(new Error("테마와 글꼴 설정을 확인해 주세요."), { status: 400 });
  }
  const { custom } = theme;
  const validColor = key => typeof custom.colors?.[key] === "string" && /^#[0-9a-f]{6}$/i.test(custom.colors[key]);
  if (custom !== null && (typeof custom?.base !== "string" || !colorFields.every(validColor))) {
    throw Object.assign(new Error("사용자 지정 색상 설정을 확인해 주세요."), { status: 400 });
  }
  if (localPcName !== undefined && (typeof localPcName !== "string" || localPcName.length > 80 || /\p{Cc}/u.test(localPcName))) {
    throw Object.assign(new Error("PC 표시 이름은 한 줄, 최대 80자까지 입력할 수 있습니다."), { status: 400 });
  }
  if (groupWindows !== undefined && typeof groupWindows !== "boolean") {
    throw Object.assign(new Error("창 묶기 설정을 확인해 주세요."), { status: 400 });
  }
  return {
    theme: { preset: theme.preset, custom: custom && { base: custom.base, colors: Object.fromEntries(colorFields.map(key => [key, custom.colors[key]])) } },
    fonts: Object.fromEntries(fontFields.map(key => [key, fonts[key]])),
    ...(localPcName === undefined ? {} : { localPcName: localPcName.trim() }),
    ...(groupWindows === undefined ? {} : { groupWindows }),
  };
}

export class WebAppearanceStore {
  constructor(filePath = path.join(path.dirname(defaultWagaSettingsPath()), "web-appearance.json"),
    { desktopPath = path.join(path.dirname(filePath), "web-desktop-appearance.json") } = {}) {
    this.filePath = filePath;
    this.desktopPath = desktopPath;
  }

  load() {
    try { return appearance(JSON.parse(fs.readFileSync(this.filePath, "utf8"))); }
    catch (error) {
      if (error.code === "ENOENT") return null;
      throw new Error("Waga 웹 화면 설정을 읽을 수 없습니다.", { cause: error });
    }
  }

  save(value, { importLegacy = false } = {}) {
    const saved = appearance(value);
    if (!importLegacy && (saved.localPcName === undefined || saved.groupWindows === undefined)) {
      const existing = this.load();
      if (saved.localPcName === undefined && existing?.localPcName !== undefined) saved.localPcName = existing.localPcName;
      if (saved.groupWindows === undefined && existing?.groupWindows !== undefined) saved.groupWindows = existing.groupWindows;
    }
    return this.#publish(this.filePath, saved, importLegacy) ? saved : this.load();
  }

  loadDesktop() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.desktopPath, "utf8"));
      if (removedWallpapers.includes(saved?.wallpaper)) saved.wallpaper = desktopDefaults.wallpaper;
      return desktopAppearance(saved);
    }
    catch (error) {
      if (error.code === "ENOENT") return { ...desktopDefaults };
      throw new Error("Waga 배경 설정을 읽을 수 없습니다.", { cause: error });
    }
  }

  saveDesktop(value) {
    const saved = desktopAppearance(value);
    this.#publish(this.desktopPath, saved);
    return saved;
  }

  #publish(file, saved, importLegacy = false) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(saved, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      if (!importLegacy) fs.renameSync(temporary, file);
      else {
        // Multiple origins can try importing old browser settings at the same time.
        try { fs.linkSync(temporary, file); }
        catch (error) { if (error.code !== "EEXIST") throw error; return false; }
      }
      return true;
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }
}

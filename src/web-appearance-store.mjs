import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defaultWagaSettingsPath } from "./waga-settings.mjs";

const fontFields = ["bodyFamily", "bodySize", "bodySpacing", "codeFamily", "codeSize", "codeSpacing"];
const colorFields = ["bg", "panel", "text", "muted", "accent", "success", "alert"];

function appearance(value) {
  const { theme, fonts } = value ?? {};
  if (typeof theme?.preset !== "string" || !fontFields.every(key => typeof fonts?.[key] === "string")) {
    throw Object.assign(new Error("테마와 글꼴 설정을 확인해 주세요."), { status: 400 });
  }
  const { custom } = theme;
  const validColor = key => typeof custom.colors?.[key] === "string" && /^#[0-9a-f]{6}$/i.test(custom.colors[key]);
  if (custom !== null && (typeof custom?.base !== "string" || !colorFields.every(validColor))) {
    throw Object.assign(new Error("사용자 지정 색상 설정을 확인해 주세요."), { status: 400 });
  }
  return {
    theme: { preset: theme.preset, custom: custom && { base: custom.base, colors: Object.fromEntries(colorFields.map(key => [key, custom.colors[key]])) } },
    fonts: Object.fromEntries(fontFields.map(key => [key, fonts[key]])),
  };
}

export class WebAppearanceStore {
  constructor(filePath = path.join(path.dirname(defaultWagaSettingsPath()), "web-appearance.json")) {
    this.filePath = filePath;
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
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temporary = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(saved, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      if (!importLegacy) fs.renameSync(temporary, this.filePath);
      else {
        // Multiple origins can try importing old browser settings at the same time.
        try { fs.linkSync(temporary, this.filePath); }
        catch (error) { if (error.code !== "EEXIST") throw error; return this.load(); }
      }
      return saved;
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }
}

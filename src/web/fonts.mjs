const storageKey = "waga:web-fonts.v1";
const bodyFonts = {
  system: ["시스템 기본", 'system-ui, -apple-system, "Noto Sans KR", sans-serif'],
  noto: ["Noto Sans KR", '"Noto Sans KR", "Noto Sans CJK KR", sans-serif'],
  malgun: ["맑은 고딕", '"Malgun Gothic", "Noto Sans CJK KR", sans-serif'],
  apple: ["Apple SD 산돌고딕 Neo", '"Apple SD Gothic Neo", "Noto Sans CJK KR", sans-serif'],
  inter: ["Inter", 'Inter, "Segoe UI", "Noto Sans CJK KR", sans-serif'],
  serif: ["Noto Serif KR", '"Noto Serif KR", "Noto Serif CJK KR", Batang, Georgia, serif'],
};
const codeFonts = {
  system: ["시스템 기본 고정폭", "ui-monospace, monospace"],
  d2: ["D2Coding", 'D2Coding, "D2CodingLigature Nerd Font Mono", "Noto Sans Mono CJK KR", monospace'],
  jetbrains: ["JetBrains Mono", '"JetBrains Mono", "JetBrainsMono Nerd Font Mono", "Noto Sans Mono CJK KR", monospace'],
  cascadia: ["Cascadia Mono", '"Cascadia Mono", Consolas, "Noto Sans Mono CJK KR", monospace'],
  menlo: ["Menlo", 'Menlo, "DejaVu Sans Mono", monospace'],
};

export function initFontSettings(storage, onFont) {
  const panel = document.getElementById("font-panel");
  for (const [name, fonts] of [["bodyFamily", bodyFonts], ["codeFamily", codeFonts]]) {
    const select = panel.querySelector(`[name="${name}"]`);
    for (const [id, [label]] of Object.entries(fonts)) select.add(new Option(label, id));
  }
  const fields = [...panel.querySelectorAll("input, select")];
  const values = () => Object.fromEntries(fields.map(field => [field.name, field.value]));
  const defaults = values();
  function fill(saved) {
    for (const field of fields) {
      const value = saved?.[field.name];
      field.value = typeof value === "string" ? value : defaults[field.name];
      if (!field.validity.valid) field.value = defaults[field.name];
    }
  }
  try { fill(JSON.parse(storage.getItem(storageKey))); } catch { /* Use the form defaults. */ }
  let saved = values();

  function apply() {
    if (fields.some(field => !field.validity.valid)) return;
    const { bodyFamily, bodySize, bodySpacing, codeFamily, codeSize, codeSpacing } = values();
    const style = document.documentElement.style;
    style.setProperty("--font-ui", bodyFonts[bodyFamily][1]);
    style.setProperty("--font-code", codeFonts[codeFamily][1]);
    style.setProperty("--chat-size", bodySize ? `${Number(bodySize)}px` : "");
    style.setProperty("--code-size", codeSize ? `${Number(codeSize)}px` : "");
    style.setProperty("--chat-letter-spacing", `${Number(bodySpacing)}px`);
    style.setProperty("--code-letter-spacing", `${Number(codeSpacing)}px`);
    onFont({
      fontFamily: codeFamily === "system" ? "monospace" : codeFonts[codeFamily][1],
      fontSize: codeSize ? Number(codeSize) : 14,
      letterSpacing: Number(codeSpacing),
    });
  }
  // Clearing an optional size selects the default once the edit is committed.
  panel.addEventListener("input", event => { if (event.target.value !== "") apply(); });
  panel.addEventListener("change", event => { if (event.target.value === "") apply(); });
  document.getElementById("font-reset").addEventListener("click", () => { fill(defaults); apply(); });
  return {
    restore() { fill(saved); apply(); },
    save() {
      saved = values();
      try { storage.setItem(storageKey, JSON.stringify(saved)); } catch { /* Keep the settings for this page. */ }
    },
  };
}

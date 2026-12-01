const storageKey = "waga:web-theme.v1";
const defaultTheme = "tokyo-night";
const fields = [
  ["bg", "배경색"], ["panel", "패널 색"], ["text", "글자색"], ["muted", "보조 글자색"],
  ["accent", "강조·링크 색"], ["success", "코드·완료 색"], ["alert", "경고·굵은 강조 색"],
];
const hexPattern = "#[a-fA-F0-9]{6}";
const hexColor = new RegExp(`^${hexPattern}$`);
const themes = {
  "tokyo-night": {
    name: "Tokyo Night", scheme: "dark",
    source: "https://github.com/folke/tokyonight.nvim/blob/main/extras/wezterm/tokyonight_night.toml",
    colors: { bg: "#1a1b26", panel: "#202230", text: "#c0caf5", muted: "#969ec0", accent: "#97adda", success: "#a9bf98", alert: "#d99caa" },
  },
  dracula: {
    name: "Dracula", scheme: "dark", source: "https://draculatheme.com/spec",
    colors: { bg: "#282a36", panel: "#303241", text: "#f8f8f2", muted: "#a7afca", accent: "#bd93f9", success: "#50fa7b", alert: "#ff79c6" },
  },
  nord: {
    name: "Nord", scheme: "dark", source: "https://www.nordtheme.com/docs/colors-and-palettes/",
    colors: { bg: "#2e3440", panel: "#3b4252", text: "#eceff4", muted: "#b5becf", accent: "#88c0d0", success: "#a3be8c", alert: "#e5a2a7" },
  },
  "catppuccin-mocha": {
    name: "Catppuccin Mocha", scheme: "dark", source: "https://catppuccin.com/palette/#mocha",
    colors: { bg: "#1e1e2e", panel: "#242438", text: "#cdd6f4", muted: "#a6adc8", accent: "#89b4fa", success: "#a6e3a1", alert: "#f38ba8" },
  },
  "solarized-light": {
    name: "Solarized Light", scheme: "light", source: "https://ethanschoonover.com/solarized/",
    colors: { bg: "#fdf6e3", panel: "#eee8d5", text: "#073642", muted: "#536970", accent: "#176aa5", success: "#4f6500", alert: "#ab2866" },
  },
};

function loadSettings(storage) {
  const fallback = { preset: defaultTheme, custom: null };
  try {
    const value = JSON.parse(storage.getItem(storageKey));
    const colors = value?.custom?.colors;
    const custom = Object.hasOwn(themes, value?.custom?.base)
      && fields.every(([key]) => typeof colors?.[key] === "string" && hexColor.test(colors[key]))
      ? value.custom : null;
    const preset = value?.preset;
    return { preset: (Object.hasOwn(themes, preset) || preset === "custom" && custom) ? preset : defaultTheme, custom };
  } catch {
    return fallback;
  }
}

export function initThemeSettings(storage, onColors) {
  const dialog = document.getElementById("theme-dialog");
  const form = document.getElementById("theme-form");
  const select = document.getElementById("theme-preset");
  const source = document.getElementById("theme-source");
  const reset = document.getElementById("theme-reset");
  const root = document.documentElement;
  let saved = loadSettings(storage), draft = saved;

  const base = settings => settings.preset === "custom" ? settings.custom.base : settings.preset;
  const palette = settings => settings.preset === "custom" ? settings.custom.colors : themes[settings.preset].colors;
  const apply = settings => {
    const colors = palette(settings);
    for (const [key] of fields) root.style.setProperty(`--${key}`, colors[key]);
    root.style.colorScheme = themes[base(settings)].scheme;
    onColors(colors);
  };

  for (const [id, theme] of Object.entries(themes)) select.add(new Option(theme.name, id));
  const customOption = new Option("사용자 지정", "custom");
  select.add(customOption);

  function updateSelection() {
    customOption.disabled = !draft.custom;
    select.value = draft.preset;
    reset.disabled = draft.preset !== "custom";
    source.href = themes[base(draft)].source;
  }
  function changeColor(key, value) {
    draft = { preset: "custom", custom: { base: base(draft), colors: { ...palette(draft), [key]: value } } };
    updateSelection();
    apply(draft);
  }

  const colorRows = document.getElementById("theme-colors");
  const inputs = fields.map(([key, title]) => {
    const row = document.createElement("div");
    row.className = "theme-color";
    const label = document.createElement("label");
    const color = document.createElement("input");
    const hex = document.createElement("input");
    hex.id = `theme-${key}`;
    hex.type = "text";
    hex.pattern = hexPattern;
    hex.maxLength = 7;
    hex.required = true;
    hex.spellcheck = false;
    hex.autocomplete = "off";
    hex.title = "#으로 시작하는 여섯 자리 색상 코드";
    label.htmlFor = hex.id;
    label.textContent = title;
    color.type = "color";
    color.setAttribute("aria-label", `${title} 고르기`);
    color.addEventListener("input", () => {
      hex.value = color.value;
      changeColor(key, color.value);
    });
    hex.addEventListener("input", () => {
      if (!hex.validity.valid) return;
      color.value = hex.value;
      changeColor(key, hex.value);
    });
    row.append(label, color, hex);
    colorRows.append(row);
    return [key, color, hex];
  });

  function updateForm() {
    const colors = palette(draft);
    for (const [key, color, hex] of inputs) color.value = hex.value = colors[key];
    updateSelection();
  }
  document.getElementById("open-theme").addEventListener("click", () => {
    draft = saved;
    updateForm();
    dialog.showModal();
  });
  select.addEventListener("change", () => {
    draft = { ...draft, preset: select.value };
    updateForm();
    apply(draft);
  });
  reset.addEventListener("click", () => {
    draft = { preset: base(draft), custom: null };
    updateForm();
    apply(draft);
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    saved = draft;
    try { storage.setItem(storageKey, JSON.stringify(saved)); } catch { /* Keep the theme active on this page. */ }
    dialog.close();
  });
  document.getElementById("theme-cancel").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => apply(saved));
  apply(saved);
}

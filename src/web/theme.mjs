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
    source: "https://github.com/tokyo-night/tokyo-night-vscode-theme#color-palette",
    colors: { bg: "#1a1b26", panel: "#202230", text: "#a9b1d6", muted: "#969ec0", accent: "#97adda", success: "#a9bf98", alert: "#d99caa" },
  },
  "tokyo-night-storm": {
    name: "Tokyo Night Storm", scheme: "dark",
    source: "https://github.com/folke/tokyonight.nvim/blob/main/extras/wezterm/tokyonight_storm.toml",
    colors: { bg: "#24283b", panel: "#292e42", text: "#a9b1d6", muted: "#959dbd", accent: "#7aa2f7", success: "#a9bf98", alert: "#db9caa" },
  },
  "everforest-soft": {
    name: "Everforest Soft", scheme: "dark", source: "https://github.com/sainnhe/everforest/blob/master/autoload/everforest.vim",
    colors: { bg: "#333c43", panel: "#293136", text: "#d3c6aa", muted: "#9da9a0", accent: "#7fbbb3", success: "#a7c080", alert: "#e7a19b" },
  },
  "gruvbox-material-soft": {
    name: "Gruvbox Material Soft", scheme: "dark", source: "https://github.com/sainnhe/gruvbox-material/blob/master/autoload/gruvbox_material.vim",
    colors: { bg: "#32302f", panel: "#3c3836", text: "#d4be98", muted: "#b5a793", accent: "#8bbdaf", success: "#a9b665", alert: "#ec8b83" },
  },
  "rose-pine-moon": {
    name: "Rosé Pine Moon", scheme: "dark", source: "https://rosepinetheme.com/palette/",
    colors: { bg: "#232136", panel: "#2a273f", text: "#e0def4", muted: "#9591af", accent: "#c4a7e7", success: "#9ccfd8", alert: "#eb6f92" },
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
  "flexoki-light": {
    name: "Flexoki Light", scheme: "light", source: "https://stephango.com/flexoki",
    colors: { bg: "#fffcf0", panel: "#f2f0e5", text: "#403e3c", muted: "#696863", accent: "#205ea6", success: "#536907", alert: "#af3029" },
  },
  "claude-dark": {
    name: "Claude · 다크", scheme: "dark", group: "product",
    source: "https://github.com/anthropics/skills/blob/main/skills/brand-guidelines/SKILL.md#colors",
    colors: { bg: "#211f1c", panel: "#292724", text: "#d9d3c7", muted: "#b0aea5", accent: "#dc8b70", success: "#a2ae90", alert: "#d9948a" },
  },
  "codex-light": {
    name: "Codex · 라이트", scheme: "light", group: "product",
    source: "https://cdn.openai.com/pdf/8a9f00cf-d379-4e20-b06f-dd7ba5196a11/OAI_WhitePaper_Codex-maxxing26.pdf#page=9",
    colors: { bg: "#f7f7f8", panel: "#eeeef1", text: "#34353a", muted: "#5f616b", accent: "#345ab6", success: "#34734c", alert: "#a04859" },
  },
  "vscode-dark-modern": {
    name: "VS Code · Dark Modern", scheme: "dark", group: "product",
    source: "https://github.com/microsoft/vscode/blob/main/extensions/theme-defaults/themes/dark_modern.json",
    colors: { bg: "#1f1f1f", panel: "#181818", text: "#cccccc", muted: "#9d9d9d", accent: "#4daafc", success: "#83bc86", alert: "#f08d88" },
  },
  "cursor-charcoal": {
    name: "Cursor · 차콜", scheme: "dark", group: "product",
    source: "https://forum.cursor.com/t/color-theme-cursor-dark-colors-changed/178904/6",
    colors: { bg: "#181818", panel: "#141414", text: "#cecece", muted: "#989898", accent: "#aeb9db", success: "#92ba9f", alert: "#d69b96" },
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

  for (const [id, theme] of Object.entries(themes)) {
    select.querySelector(`#theme-group-${theme.group ?? theme.scheme}`).append(new Option(theme.name, id));
  }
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

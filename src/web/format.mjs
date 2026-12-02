import MarkdownIt from "/markdown-it.mjs";
import hljs from "/highlight.mjs";

function highlight(source, language) {
  return language && source.length <= 12_000 && hljs.getLanguage(language)
    ? hljs.highlight(source, { language, ignoreIllegals: true }).value
    : "";
}

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true, highlight });
function localImagePath(value) {
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  const url = URL.parse(value, "file:///");
  if (!url || url.host || url.search || url.hash || !/\.(png|jpe?g|webp)$/i.test(url.pathname)) return null;
  try { return decodeURIComponent(url.pathname); } catch { return null; }
}
markdown.validateLink = value => {
  const url = URL.parse(value);
  return url?.protocol === "https:" || url?.protocol === "http:" || Boolean(localImagePath(value));
};
markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
markdown.renderer.rules.link_open = (tokens, index, options, { localImages }, renderer) => {
  const token = tokens[index];
  const path = localImagePath(token.attrGet("href"));
  if (path) {
    if (!localImages) {
      token.attrs = token.attrs.filter(([name]) => name !== "href");
      return renderer.renderToken(tokens, index, options);
    }
    token.attrSet("href", `/api/file-preview?${new URLSearchParams({ path })}`);
    token.attrSet("data-image-preview", "");
    token.attrSet("aria-haspopup", "dialog");
  }
  token.attrSet("target", "_blank");
  token.attrSet("rel", "noopener noreferrer");
  return renderer.renderToken(tokens, index, options);
};

export function formatMarkdown(text, localImages = false) {
  return markdown.render(text, { localImages });
}

export function formatCommand(text) {
  return highlight(text, "bash") || markdown.utils.escapeHtml(text);
}

export function formatToolOutput(text) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object") {
      const colored = highlight(text, "json");
      if (colored) return colored;
    }
  } catch {
    // Most tool outputs are plain text.
  }
  return markdown.utils.escapeHtml(text);
}

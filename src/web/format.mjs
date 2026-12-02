import MarkdownIt from "/markdown-it.mjs";
import hljs from "/highlight.mjs";
import { previewType } from "./preview-types.mjs";

function highlight(source, language) {
  return language && source.length <= 12_000 && hljs.getLanguage(language)
    ? hljs.highlight(source, { language, ignoreIllegals: true }).value
    : "";
}

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true, highlight });
function localFileLink(value) {
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  const url = URL.parse(value, "file:///");
  if (!url || url.host || url.search || url.hash) return null;
  // Terminal file links append a source line to the Markdown destination.
  const reference = /^(?<file>.*?)(?::(?<line>[1-9][0-9]*))?$/.exec(url.pathname)?.groups;
  if (!reference) return null;
  try {
    const path = decodeURIComponent(reference.file);
    const type = previewType(path);
    if (type) return { path, kind: type.startsWith("image/") ? "image" : "text", line: reference.line };
  } catch { /* invalid percent encoding */ }
  return null;
}
markdown.validateLink = value => {
  const url = URL.parse(value);
  return url?.protocol === "https:" || url?.protocol === "http:" || Boolean(localFileLink(value));
};
markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
markdown.renderer.rules.link_open = (tokens, index, options, { sessionId }, renderer) => {
  const token = tokens[index];
  const file = localFileLink(token.attrGet("href"));
  if (file) {
    if (!sessionId) {
      token.attrs = token.attrs.filter(([name]) => name !== "href");
      return renderer.renderToken(tokens, index, options);
    }
    const params = new URLSearchParams({ path: file.path });
    if (file.kind === "text") params.set("session", sessionId);
    token.attrSet("href", `/api/file-preview?${params}`);
    token.attrSet("data-file-preview", file.kind);
    if (file.line && file.kind === "text") token.attrSet("data-preview-line", file.line);
    token.attrSet("aria-haspopup", "dialog");
  }
  token.attrSet("target", "_blank");
  token.attrSet("rel", "noopener noreferrer");
  return renderer.renderToken(tokens, index, options);
};

export function formatMarkdown(text, sessionId) {
  return markdown.render(text, { sessionId });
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

import MarkdownIt from "/markdown-it.mjs";
import hljs from "/highlight.mjs";

function highlight(source, language, limit = 12_000) {
  return language && source.length <= limit && hljs.getLanguage(language)
    ? hljs.highlight(source, { language, ignoreIllegals: true }).value
    : "";
}

const markdown = new MarkdownIt({
  html: false, linkify: true, breaks: true,
  highlight: (source, language) => highlight(source, language),
});
function localFileLink(value) {
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return null;
  const url = URL.parse(value, "file:///");
  if (!url || url.host || url.search || url.hash) return null;
  // Terminal file links append a source line to the Markdown destination.
  const reference = /^(?<file>.*?)(?::(?<line>[1-9][0-9]*))?$/.exec(url.pathname)?.groups;
  if (!reference) return null;
  try {
    return { path: decodeURIComponent(reference.file), line: reference.line };
  } catch { return null; }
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
    const params = new URLSearchParams({ path: file.path, session: sessionId });
    token.attrSet("href", `/api/file-preview?${params}`);
    token.attrSet("data-file-preview", "");
    if (file.line) token.attrSet("data-preview-line", file.line);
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

export function formatFileSource(text, language) {
  return highlight(text, language, 128 * 1024) || markdown.utils.escapeHtml(text);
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

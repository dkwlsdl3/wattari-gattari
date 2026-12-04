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
markdown.renderer.rules.link_open = (tokens, index, options, { previewHref }, renderer) => {
  const token = tokens[index];
  const href = token.attrGet("href"), file = localFileLink(href), url = URL.parse(href);
  const published = url?.origin === location.origin && [".mjs", ".js", ".css"].some(extension => url.pathname.endsWith(extension));
  const preview = file ? previewHref?.(file.path)
    : published ? `/api/file-preview?${new URLSearchParams({ asset: url.pathname })}` : null;
  if (preview) {
    token.attrSet("href", preview);
    token.attrSet("data-file-preview", "");
    if (file?.line) token.attrSet("data-preview-line", file.line);
    token.attrSet("aria-haspopup", "dialog");
  } else if (file) {
    token.attrs = token.attrs.filter(([name]) => name !== "href");
  } else {
    token.attrSet("target", "_blank");
    token.attrSet("rel", "noopener noreferrer");
  }
  return renderer.renderToken(tokens, index, options);
};

export function formatMarkdown(text, previewHref) {
  return markdown.render(text, { previewHref });
}

// Plain paths in prompts have no Markdown link token. A path with spaces can
// occupy a whole line or be enclosed in backticks or a Markdown link.
const barePngPath = /(?:^|[\s<"'([])(\/[^\s<>"'()[\]]+\.png)(?=$|[\s<>"'()[\]]|[,.;!?](?=$|\s))/giu;

export function pngPreviewLinks(text, previewHref) {
  if (!previewHref || !text.toLowerCase().includes(".png")) return [];
  const paths = new Set();
  const add = value => {
    const file = localFileLink(value);
    if (file?.path.toLowerCase().endsWith(".png")) paths.add(file.path);
  };
  for (const block of markdown.parse(text, {})) {
    for (const token of block.children ?? []) {
      if (token.type === "link_open") add(token.attrGet("href"));
      else if (token.type === "image") add(token.attrGet("src"));
      else if (token.type === "code_inline") add(token.content);
      else if (token.type === "text") {
        const value = token.content.trim();
        const matches = [...value.matchAll(barePngPath)];
        if (matches.length) for (const [, path] of matches) add(path);
        else add(value);
      }
    }
  }
  return Array.from(paths, path => ({ path, href: previewHref(path) }));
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

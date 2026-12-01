import MarkdownIt from "/markdown-it.mjs";
import hljs from "/highlight.mjs";

function highlight(source, language) {
  return language && source.length <= 12_000 && hljs.getLanguage(language)
    ? hljs.highlight(source, { language, ignoreIllegals: true }).value
    : "";
}

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true, highlight });
markdown.validateLink = value => {
  const url = URL.parse(value);
  return url?.protocol === "https:" || url?.protocol === "http:";
};
markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  tokens[index].attrSet("target", "_blank");
  tokens[index].attrSet("rel", "noopener noreferrer");
  return renderer.renderToken(tokens, index, options);
};

export function formatMarkdown(text) {
  return markdown.render(text);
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

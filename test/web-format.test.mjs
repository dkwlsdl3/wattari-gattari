import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const assets = new Map([
  ["/markdown-it.mjs", import.meta.resolve("markdown-it/browser")],
  ["/highlight.mjs", import.meta.resolve("@highlightjs/cdn-assets/es/highlight.min.js")],
]);
const hooks = registerHooks({ resolve(specifier, context, next) {
  return assets.has(specifier) ? { url: assets.get(specifier), shortCircuit: true } : next(specifier, context);
} });
const { formatMarkdown, formatCommand, formatToolOutput } = await import("../src/web/format.mjs");
hooks.deregister();

test("agent responses render Markdown emphasis, code and safe links", () => {
  const result = formatMarkdown("**보완본** `22786f77` [기록](https://example.test/note)");
  assert.match(result, /<strong>보완본<\/strong>/);
  assert.match(result, /<code>22786f77<\/code>/);
  assert.match(result, /href="https:\/\/example\.test\/note" target="_blank" rel="noopener noreferrer">기록<\/a>/);
});

test("response HTML, executable links and Markdown images cannot become active content", () => {
  const source = '<img src="/internal" onerror="alert(1)">\n\n[x](jAvAsCrIpT&#58;alert(1)) [y](data:text/html,test) ![z](https://example.test/image.png)';
  const result = formatMarkdown(source);
  assert.match(result, /&lt;img src=/);
  assert.doesNotMatch(result, /<img|<a\b/i);
});

test("shell commands and JSON output are highlighted while plain output is escaped", () => {
  assert.match(formatCommand("waga result --json | jq '.status'"), /class="hljs-string"/);
  assert.match(formatToolOutput('{"status":"accepted"}'), /class="hljs-attr"/);
  assert.equal(formatToolOutput("<script>test</script>"), "&lt;script&gt;test&lt;/script&gt;");
});

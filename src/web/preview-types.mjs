const imageTypes = new Map([
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".webp", "image/webp"],
]);
const textExtensions = new Set([
  ".sh", ".json", ".jsonl", ".md", ".txt", ".log", ".js", ".mjs", ".cjs",
  ".ts", ".tsx", ".jsx", ".css", ".html", ".py", ".rs", ".toml", ".yaml", ".yml",
]);

export function previewType(filename) {
  const extension = /(?:^|\/)[^/]+(\.[a-z0-9]+)$/i.exec(filename)?.[1].toLowerCase();
  return imageTypes.get(extension) ?? (textExtensions.has(extension) ? "text/plain; charset=utf-8" : undefined);
}

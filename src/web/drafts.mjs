// Scope drafts to both the work step and the exact native recipient.
export class DraftStore {
  constructor(storage, key = "waga.drafts.v1") {
    this.storage = storage;
    this.key = key;
    this.rows = new Map();
    try {
      const rows = JSON.parse(storage.getItem(key) || "[]");
      if (!Array.isArray(rows)) return;
      for (const row of rows.slice(-100)) {
        if (!Array.isArray(row)) continue;
        const [recipient, text, savedFiles] = row;
        if (typeof recipient !== "string" || typeof text !== "string" || text.length > 16000) continue;
        const files = Array.isArray(savedFiles) ? savedFiles.filter(file => (
          typeof file?.name === "string" && typeof file.path === "string" && file.path.startsWith("/")
        )) : [];
        this.rows.set(recipient, { text, files });
      }
    } catch { /* Storage may be unavailable. In-memory drafts still work. */ }
  }
  get(key) { return this.rows.get(key)?.text || undefined; }
  getFiles(key) { return this.rows.get(key)?.files ?? []; }
  set(key, text) { this.#update(key, text?.slice(0, 16000) ?? "", this.getFiles(key)); }
  setFiles(key, files) { this.#update(key, this.get(key) ?? "", files); }
  delete(key) { this.rows.delete(key); this.#save(); }
  #update(key, text, files) {
    this.rows.delete(key);
    if (text || files.length) this.rows.set(key, { text, files });
    while (this.rows.size > 100) this.rows.delete(this.rows.keys().next().value);
    this.#save();
  }
  #save() {
    try {
      const rows = Array.from(this.rows, ([key, { text, files }]) => files.length ? [key, text, files] : [key, text]);
      this.storage.setItem(this.key, JSON.stringify(rows));
    } catch { /* Keep the current page usable if storage is full or disabled. */ }
  }
}

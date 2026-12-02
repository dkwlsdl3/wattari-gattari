// Scope drafts to both the work step and the exact native recipient.
export class DraftStore {
  constructor(storage, key = "waga.drafts.v1") {
    this.storage = storage;
    this.key = key;
    this.legacy = new Map();
    this.unsaved = new Map();
    try {
      const rows = JSON.parse(storage.getItem(key) || "[]");
      if (!Array.isArray(rows)) return;
      for (const row of rows.slice(-100)) {
        if (!Array.isArray(row)) continue;
        const [recipient, text, files] = row;
        if (typeof recipient === "string" && typeof text === "string" && text.length <= 16000) {
          this.legacy.set(recipient, { text, files });
        }
      }
    } catch { /* Storage may be unavailable. In-memory drafts still work. */ }
  }
  get(key) {
    const text = this.#read(key)?.text;
    return typeof text === "string" && text ? text.slice(0, 16000) : undefined;
  }
  getFiles(key) {
    const files = this.#read(key)?.files;
    return Array.isArray(files) ? files.filter(file => (
      typeof file?.name === "string" && typeof file.path === "string" && file.path.startsWith("/")
    )) : [];
  }
  set(key, text) { this.#save(key, text?.slice(0, 16000) ?? "", this.getFiles(key)); }
  setFiles(key, files) { this.#save(key, this.get(key) ?? "", files); }
  delete(key) { this.#save(key, "", []); }
  #read(key) {
    if (this.unsaved.has(key)) return this.unsaved.get(key);
    try {
      const value = this.storage.getItem(`${this.key}:${key}`);
      if (value != null) return JSON.parse(value);
    } catch { /* Fall back to the earlier browser format. */ }
    return this.legacy.get(key);
  }
  #save(key, text, files) {
    const row = text || files.length ? { text, files } : null;
    const storageKey = `${this.key}:${key}`;
    try {
      // A deletion must shadow a legacy row so that it cannot reappear on reload.
      if (row || this.legacy.has(key) || !this.storage.removeItem) this.storage.setItem(storageKey, JSON.stringify(row));
      else this.storage.removeItem(storageKey);
      this.unsaved.delete(key);
    } catch {
      this.unsaved.delete(key);
      this.unsaved.set(key, row);
      while (this.unsaved.size > 100) this.unsaved.delete(this.unsaved.keys().next().value);
    }
  }
}

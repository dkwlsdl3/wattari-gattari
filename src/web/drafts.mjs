const maxDrafts = 100;

// Scope drafts to both the work step and the exact native recipient.
export class DraftStore {
  constructor(storage, key = "waga.drafts.v1") {
    this.storage = storage;
    this.key = key;
    this.legacy = new Map();
    this.unsaved = new Map();
    this.lastWrittenAt = 0;
    try {
      const rows = JSON.parse(storage.getItem(key) || "[]");
      if (!Array.isArray(rows)) return;
      for (const row of rows.slice(-maxDrafts)) {
        if (!Array.isArray(row)) continue;
        const [recipient, text, files] = row;
        if (typeof recipient === "string" && typeof text === "string" && text.length <= 16000) {
          this.legacy.set(recipient, { text, files });
        }
      }
    } catch { /* Storage may be unavailable. In-memory drafts still work. */ }
  }
  storageKey(key) { return `${this.key}:${key}`; }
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
      const value = this.storage.getItem(this.storageKey(key));
      if (value != null) return JSON.parse(value);
    } catch { /* Fall back to the earlier browser format. */ }
    return this.legacy.get(key);
  }
  #save(key, text, files) {
    // Use a common time origin across tabs and keep writes in this tab in order.
    const now = performance.timeOrigin + performance.now();
    this.lastWrittenAt = Math.max(now, this.lastWrittenAt + .001);
    const row = text || files.length ? { text, files, updatedAt: this.lastWrittenAt } : null;
    const storageKey = this.storageKey(key);
    let added = false;
    try {
      if (row) {
        const previous = this.storage.getItem(storageKey);
        this.storage.setItem(storageKey, JSON.stringify(row));
        added = previous == null || previous === "null";
      } else if (this.legacy.has(key)) {
        // Keep a marker so the older bundle cannot restore this draft on reload.
        this.storage.setItem(storageKey, "null");
      }
      else this.storage.removeItem(storageKey);
      this.unsaved.delete(key);
    } catch {
      this.unsaved.delete(key);
      this.unsaved.set(key, row);
      while (this.unsaved.size > maxDrafts) this.unsaved.delete(this.unsaved.keys().next().value);
    }
    if (added) this.#prune();
  }
  #prune() {
    const { storage, legacy } = this;
    const prefix = `${this.key}:`;
    try {
      if (storage.length + legacy.size <= maxDrafts) return;
      const entries = new Map([...legacy.keys()].map(key => [`${prefix}${key}`, { value: null, updatedAt: 0 }]));
      const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
      for (const key of keys) {
        if (!key?.startsWith(prefix)) continue;
        const value = storage.getItem(key);
        let row;
        try { row = JSON.parse(value); } catch { continue; }
        if (row) entries.set(key, { value, updatedAt: row.updatedAt ?? 0 });
        else entries.delete(key);
      }
      if (entries.size <= maxDrafts) return;
      const oldest = [...entries].sort(([, left], [, right]) => left.updatedAt - right.updatedAt);
      for (const [key, { value }] of oldest.slice(0, entries.size - maxDrafts)) {
        if (storage.getItem(key) !== value) continue;
        if (legacy.has(key.slice(prefix.length))) storage.setItem(key, "null");
        else storage.removeItem(key);
      }
    } catch { /* A storage restriction does not discard the just-saved draft. */ }
  }
}

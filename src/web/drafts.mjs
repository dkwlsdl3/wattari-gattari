const maxDrafts = 100;

export class ServerDraftStore {
  constructor({ read, write, changed }) {
    this.read = read;
    this.write = write;
    this.changed = changed;
    this.rows = new Map();
  }

  load(id, legacyText) {
    if (!this.rows.has(id)) {
      const row = { text: legacyText, dirty: false };
      this.rows.set(id, row);
      void this.#restore(id, row);
    }
    return this.get(id);
  }

  get(id) { return this.rows.get(id)?.text ?? ""; }
  status(id) {
    const row = this.rows.get(id);
    return row?.error || (row?.dirty ? "초안 저장 중…" : "");
  }
  hasUnsaved() { return [...this.rows.values()].some(row => row.dirty); }

  set(id, text) {
    const row = this.rows.get(id);
    if (!row || row.text === text) return;
    row.text = text;
    row.dirty = true;
    row.error = "";
    this.changed(id);
    this.#schedule(id, row);
  }

  #schedule(id, row) {
    clearTimeout(row.timer);
    row.timer = setTimeout(() => void this.flush(id), 650);
  }

  async #restore(id, row) {
    row.restoring = true;
    let restored = false;
    try {
      const saved = await this.read(id);
      row.revision = saved.revision;
      row.error = "";
      if (!row.dirty && saved.revision !== "new") {
        row.text = saved.text;
        restored = true;
      }
      if (row.text && saved.revision === "new") row.dirty = true;
      if (row.dirty) this.#schedule(id, row);
    } catch (error) {
      row.error = `초안 조회 실패 · ${error.message}`;
    } finally {
      row.restoring = false;
      this.changed(id, restored);
    }
  }

  async flush(id) {
    const row = this.rows.get(id);
    if (!row?.dirty || row.saving || row.restoring) return;
    clearTimeout(row.timer);
    if (!row.revision) { await this.#restore(id, row); return; }
    const { text, revision } = row;
    row.saving = true;
    try {
      const saved = await this.write(id, revision, text);
      row.revision = saved.revision;
      row.dirty = row.text !== text;
      if (row.dirty) this.#schedule(id, row);
      row.error = "";
    } catch (error) {
      row.error = `초안 저장 실패 · ${error.message}`;
    } finally {
      row.saving = false;
      this.changed(id);
    }
  }
}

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
        if (typeof recipient === "string" && typeof text === "string") {
          this.legacy.set(recipient, { text, files });
        }
      }
    } catch { /* Storage may be unavailable. In-memory drafts still work. */ }
  }
  storageKey(key) { return `${this.key}:${key}`; }
  get(key) {
    const text = this.#read(key)?.text;
    return typeof text === "string" && text ? text : undefined;
  }
  getFiles(key) {
    const files = this.#read(key)?.files;
    return Array.isArray(files) ? files.filter(file => (
      typeof file?.name === "string" && typeof file.path === "string" && file.path.startsWith("/")
    )) : [];
  }
  set(key, text) { this.#save(key, text ?? "", this.getFiles(key)); }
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

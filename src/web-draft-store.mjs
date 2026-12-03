import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { withFileLock } from "./file-lock.mjs";

const hash = value => crypto.createHash("sha256").update(value).digest("hex");

export class WebDraftStore {
  constructor(directory) { this.directory = directory; }

  #file(id) { return path.join(this.directory, `${hash(id)}.txt`); }

  #read(file) {
    try {
      return fs.readFileSync(file, { flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK });
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  read(id) {
    const data = this.#read(this.#file(id));
    return data === null ? { revision: "new", text: "" } : { revision: hash(data), text: data.toString("utf8") };
  }

  save(id, expected, data) {
    const file = this.#file(id), revision = hash(data);
    return withFileLock(file, () => {
      const previous = this.#read(file);
      const current = previous === null ? "new" : hash(previous);
      if (revision === current) return { revision };
      if (expected !== current) {
        throw Object.assign(new Error("다른 창에서 초안을 변경했습니다. 이 입력은 현재 창에 남아 있습니다."), { status: 409 });
      }
      const temporary = `${file}.${crypto.randomUUID()}.tmp`;
      try {
        fs.writeFileSync(temporary, data, { flag: "wx", mode: 0o600 });
        fs.renameSync(temporary, file);
      } finally {
        fs.rmSync(temporary, { force: true });
      }
      return { revision };
    });
  }
}

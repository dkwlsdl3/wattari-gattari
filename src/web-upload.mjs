import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const uploadLimit = 20 * 1024 * 1024;
export const messageFileName = "message.txt";
export const messageFileIntro = "아래 TXT 파일의 전체 내용을 제가 보낸 메시지로 읽어 주세요.";
export const messageFilePrompt = file => `${messageFileIntro}\n${file}`;
export const attachmentDirectory = () => path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "wattari-gattari", "attachments");

export async function readWebUpload(input, tooLarge = () => new Error("첨부 파일은 20 MiB까지 저장할 수 있습니다.")) {
  const pieces = [];
  let size = 0;
  for await (const piece of input) {
    size += piece.length;
    if (size > uploadLimit) throw tooLarge();
    pieces.push(piece);
  }
  return Buffer.concat(pieces, size);
}

export async function storeWebUpload(directory, name, data) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const upload = await fs.mkdtemp(path.join(directory, "upload-"));
  const filename = path.join(upload, name);
  try {
    await fs.writeFile(filename, data, { flag: "wx", mode: 0o600 });
    return filename;
  } catch (error) {
    await fs.rm(upload, { recursive: true, force: true });
    throw error;
  }
}

import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { remoteCommand } from "./global-hosts.mjs";

// A noninteractive SSH process carries the browser's existing terminal frames.
export function openRemoteTerminal(host, target, { observe, spawnProcess = spawn } = {}) {
  const spec = remoteCommand(host, { args: ["web-terminal", target, ...(observe ? ["--observe"] : [])] });
  const child = spawnProcess(spec.command, spec.args, { stdio: ["pipe", "pipe", "pipe"] });
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const ready = Promise.withResolvers();
  const pending = new Map();
  let exited, attached = false, inputId = 0, size, frame, onData, onSize, onExit;
  const startup = setTimeout(() => stop(new Error("원격 입력 화면에 연결하는 시간이 지났습니다.")), 12_000);
  function stop(error, exitCode = 1) {
    if (exited) return;
    exited = { exitCode };
    clearTimeout(startup);
    lines.close();
    child.stdin.destroy();
    child.kill();
    const failure = error ?? new Error("원격 입력 연결이 종료됐습니다. 전달 여부는 세션에서 확인해 주세요.");
    ready.reject(failure);
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(failure); }
    pending.clear();
    onExit?.(exited);
  }
  child.once("error", stop);
  child.once("exit", code => stop(undefined, code ?? 1));
  child.stdin.on("error", stop);
  lines.on("line", line => {
    try {
      const value = JSON.parse(line);
      if (value.type === "ready" && !attached && value.target === target) {
        attached = true;
        clearTimeout(startup);
        ready.resolve({
          onData(callback) { onData = callback; if (frame !== undefined) callback(frame); },
          onSize(callback) { onSize = callback; if (size) callback(size); },
          onExit(callback) { onExit = callback; if (exited) callback(exited); },
          write(data, { question } = {}) {
            if (exited) return Promise.reject(new Error("원격 입력 연결을 확인해 주세요."));
            const id = ++inputId;
            const request = Promise.withResolvers();
            request.timer = setTimeout(() => stop(new Error("원격 입력 확인 시간이 지났습니다. 전달 여부는 세션에서 확인해 주세요.")), 5_000);
            pending.set(id, request);
            child.stdin.write(JSON.stringify({ type: "input", id, data, question }) + "\n");
            return request.promise;
          },
          kill() { stop(undefined, 0); },
        });
      } else if (value.type === "unavailable" && !attached) {
        ready.resolve(null);
        stop(undefined, 0);
      } else if (value.type === "error") {
        throw new Error(String(value.message).slice(0, 500));
      } else if (attached && value.type === "output" && typeof value.data === "string") {
        frame = value.data;
        onData?.(frame);
      } else if (attached && value.type === "size" && Number.isInteger(value.cols) && Number.isInteger(value.rows)
        && value.cols > 0 && value.cols <= 1000 && value.rows > 0 && value.rows <= 1000) {
        size = { cols: value.cols, rows: value.rows };
        onSize?.(size);
      } else if (attached && value.type === "input-result" && pending.has(value.id)) {
        const request = pending.get(value.id);
        pending.delete(value.id);
        clearTimeout(request.timer);
        request.resolve();
      } else if (attached && value.type === "exit") stop(undefined, value.exitCode);
      else throw new Error("원격 입력 연결에서 잘못된 응답을 받았습니다.");
    } catch (error) { stop(error); }
  });
  return ready.promise;
}

export function uploadRemoteMessage(host, data, { execute = execFile } = {}) {
  const spec = remoteCommand(host, { args: ["web-input-file"] });
  return new Promise((resolve, reject) => {
    const child = execute(spec.command, spec.args, { timeout: 15_000, maxBuffer: 128 * 1024 }, (error, stdout) => {
      if (error) { reject(new Error("메시지 파일을 원격 PC에 저장하지 못했습니다.")); return; }
      try {
        const file = JSON.parse(stdout);
        if (typeof file.path !== "string" || typeof file.deliveryText !== "string") throw new Error("잘못된 원격 파일 응답입니다.");
        resolve(file);
      } catch (failure) { reject(failure); }
    });
    child.stdin.on("error", () => {}); // execFile reports failed SSH or broken input.
    child.stdin.end(data);
  });
}

export async function relayNativeTerminal({ stdin, stdout, target, open }) {
  const lines = createInterface({ input: stdin, crlfDelay: Infinity });
  let terminal, ended = false;
  const send = value => stdout.write(JSON.stringify(value) + "\n");
  lines.once("close", () => { ended = true; terminal?.kill(); });
  try {
    terminal = await open();
    if (ended) return 0;
    if (!terminal) { send({ type: "unavailable" }); return 0; }
    send({ type: "ready", target });
    terminal.onData(data => send({ type: "output", data }));
    terminal.onSize?.(size => send({ type: "size", ...size }));
    terminal.onExit(({ exitCode }) => { send({ type: "exit", exitCode }); lines.close(); });
    for await (const line of lines) {
      if (ended) break;
      const value = JSON.parse(line);
      if (value.type !== "input" || !Number.isSafeInteger(value.id) || typeof value.data !== "string" || value.data.length > 16_384
        || (value.question !== undefined && typeof value.question !== "string")) throw new Error("잘못된 원격 입력입니다.");
      await terminal.write(value.data, { question: value.question });
      send({ type: "input-result", id: value.id });
    }
    return 0;
  } catch (error) {
    if (!ended) send({ type: "error", message: error.message });
    return 1;
  } finally {
    lines.close();
    terminal?.kill();
  }
}

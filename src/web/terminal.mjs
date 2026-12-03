import { Terminal } from "/xterm.mjs";
import { nativeQuestion } from "./native-question.mjs";

export function initTerminal({ api, selected, onChange = () => {}, onActivity = () => {}, onProgress = () => {}, onView = () => {} }) {
  const host = document.querySelector("#terminal-screen");
  const panel = document.querySelector("#session-question"), text = document.querySelector("#question-text"), choices = document.querySelector("#question-choices");
  const status = document.querySelector("#input-status");
  let socket, terminal, generation = 0, target = "", connecting, resolveReady, rejectReady, readyTimer, screenTimer;
  let observing = false, inputId = 0, lastInput = Promise.resolve(), pending = new Map();
  let question = null, answered = "", connected = false, progress = "", goalNotice = "";
  let hasFrame = false, composingPaste = false;
  let theme = { background: "#11181d", foreground: "#e1e8ed" };
  let font;
  const available = () => hasFrame && target === selected()?.id;
  const needsInput = () => available() && !question && !answered && selected()?.status === "needs-input";
  function syncInput() {
    if (!terminal) return;
    const writable = needsInput();
    if (!writable && !terminal.options.disableStdin) terminal.blur();
    terminal.options.disableStdin = !writable;
    terminal.textarea.tabIndex = writable ? 0 : -1;
  }
  function setStatus(nextProgress, nextGoalNotice = "") {
    if (nextProgress === progress && nextGoalNotice === goalNotice) return;
    progress = nextProgress;
    goalNotice = nextGoalNotice;
    onProgress();
  }
  const notify = message => { status.textContent = message; onChange(); };
  const lines = () => Array.from({ length: terminal.rows }, (_, i) => terminal.buffer.active.getLine(terminal.buffer.active.viewportY + i)?.translateToString(true) ?? "");
  function release(error) {
    generation++; clearTimeout(readyTimer); clearTimeout(screenTimer); screenTimer = readyTimer = null;
    if (error) rejectReady?.(error);
    else resolveReady?.(false);
    rejectReady = resolveReady = null; connecting = null; connected = false;
    socket?.close(); socket = null; terminal?.dispose(); terminal = null;
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(error ?? new Error("입력 연결이 종료됐습니다. 전송 여부를 확인해 주세요.")); }
    pending.clear(); lastInput = Promise.resolve();
    setStatus("");
    host.replaceChildren(); panel.hidden = true; question = null; answered = ""; hasFrame = false;
    onView();
  }
  function input(data, question, ws = socket, { id: workId, attachmentId } = {}) {
    if (!ws || ws !== socket || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("세션 연결을 확인해 주세요."));
    const id = ++inputId;
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new Error("입력 전달 확인 시간이 지났습니다. 다시 보내기 전에 네이티브 세션의 전송 여부와 입력창을 확인해 주세요.");
        release(error);
        notify(error.message);
      }, 5000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ type: "input", data, id, question, workId, attachmentId }));
    });
    result.catch(() => {});
    return result;
  }
  function inspect(current, session, ws) {
    if (current !== generation || !terminal || ws.readyState !== WebSocket.OPEN) return;
    const screen = lines();
    const next = nativeQuestion(screen, session.provider);
    if (next?.signature !== question?.signature) {
      question = next; answered = ""; panel.hidden = !next;
      choices.replaceChildren();
      if (next) {
        text.textContent = next.text;
        for (const choice of next.choices) {
          const item = document.createElement("li"); item.value = Number(choice.key);
          const button = document.createElement("button"); button.type = "button"; button.textContent = choice.label;
          button.addEventListener("click", () => {
            if (current !== generation || ws.readyState !== WebSocket.OPEN || answered === next.signature
              || nativeQuestion(lines(), session.provider)?.signature !== next.signature) return;
            answered = next.signature;
            for (const item of choices.querySelectorAll("button")) item.disabled = true;
            void input(`${choice.key}\r`, next.signature, ws).then(
              () => { if (current === generation) notify("응답을 전달했습니다."); },
              error => { if (current === generation) notify(error.message); });
          });
          item.append(button);
          choices.append(item);
        }
      }
      notify(next ? "승인 요청에 응답해 주세요." : "");
    }
    if (!hasFrame && screen.some(line => line.trim())) {
      hasFrame = true;
      if (observing) clearTimeout(readyTimer);
      onView();
    }
    if (!connected && screen.some(line => /[›❯]/.test(line)) && !screen.some(line => line.includes("Resuming session…"))) {
      connected = true; clearTimeout(readyTimer); resolveReady?.(true); resolveReady = rejectReady = null;
      notify(next ? "승인 요청에 응답해 주세요." : "");
    }
    setStatus(next ? "" : nativeProgress(screen), session.provider === "codex" ? nativeCodexGoalNotice(screen) : "");
    onActivity();
  }
  async function open({ observe = false } = {}) {
    const session = selected(); if (!session) throw new Error("세션을 선택해 주세요.");
    if (target === session.id && connecting && (!observing || observe)) return connecting;
    release(); observing = observe; target = session.id; const current = generation;
    connecting = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    // A selection may connect without an immediate send; retain handled rejection.
    connecting.catch(() => {});
    if (!observe) notify("세션 연결 중…");
    readyTimer = setTimeout(() => { if (current === generation) { if (observe) { release(); return; } const error = new Error("세션 연결 시간이 지났습니다. 메시지는 전송하지 않았습니다."); release(error); notify(error.message); } }, 20_000);
    void (async () => {
      try {
        const { ticket } = await api(`sessions/${encodeURIComponent(session.id)}/terminal`, { observe });
        if (current !== generation) return;
        terminal = new Terminal({ fontSize: 14, ...font, scrollback: 1000, screenReaderMode: true, disableStdin: true, theme });
        terminal.open(host);
        syncInput();
        const ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/terminal?ticket=${encodeURIComponent(ticket)}`);
        socket = ws;
        const acceptsNativeInput = () => current === generation && needsInput() && !nativeQuestion(lines(), session.provider);
        terminal.onData(data => {
          const paste = composingPaste;
          if (!paste && !acceptsNativeInput()) return;
          lastInput = lastInput.then(async () => {
            for (let start = 0; start < data.length; start += 8192) {
              if (!paste && !acceptsNativeInput()) return;
              await input(data.slice(start, start + 8192), undefined, ws);
            }
          });
          void lastInput.catch(error => { if (current === generation) notify(error.message); });
        });
        ws.addEventListener("message", event => {
          if (current !== generation) return;
          const message = JSON.parse(event.data);
          if (message.type === "output") terminal.write(message.data, () => {
            if (current !== generation) return;
            if (!screenTimer) screenTimer = setTimeout(() => { screenTimer = null; inspect(current, session, ws); }, 60);
          });
          if (message.type === "size") terminal.resize(message.cols, message.rows);
          if (message.type === "unavailable") { release(); return; }
          if (message.type === "input-result") {
            const request = pending.get(message.id);
            if (request) { clearTimeout(request.timer); pending.delete(message.id); request.resolve(); }
          }
          if (message.type === "error") { const silent = observing && pending.size === 0; release(silent ? undefined : new Error(message.message)); if (!silent) notify(message.message); }
        });
        ws.addEventListener("close", () => { if (current === generation) { const error = new Error("연결이 끊겼습니다. 다음 전송 때 다시 연결합니다."); const silent = observing && pending.size === 0; release(silent ? undefined : error); if (!silent) notify(error.message); } });
        ws.addEventListener("error", () => { if (current === generation && !observing) notify("세션에 연결하지 못했습니다."); });
      } catch (error) { if (current === generation) { const silent = observing; release(silent ? undefined : error); if (!silent) notify(error.message); } }
    })();
    return connecting;
  }
  return { open, disconnect: () => { release(); target = ""; }, observe: () => open({ observe: true }), progress: () => progress,
    goalNotice: () => goalNotice,
    setTheme(colors) { theme = colors; if (terminal) terminal.options.theme = colors; },
    setFont(options) {
      font = options;
      // The page CSP blocks xterm's generated style elements. Supply its text style through the host.
      host.style.fontFamily = options.fontFamily;
      host.style.fontSize = `${options.fontSize}px`;
      if (terminal) Object.assign(terminal.options, options);
    },
    available, needsInput, syncInput, sync(id) { if (target && target !== id) { release(); target = ""; notify(""); } }, async sendText(value, record) {
    const id = selected()?.id;
    const ready = await open();
    if (!ready || id !== selected()?.id || !connected || socket?.readyState !== WebSocket.OPEN) throw new Error("세션 연결을 확인해 주세요. 메시지는 전송하지 않았습니다.");
    if (nativeQuestion(lines(), selected().provider)) throw new Error("대기 중인 질문에 먼저 응답해 주세요. 작성한 메시지는 보관했습니다.");
    const ws = socket, current = generation;
    const recorded = record ? await record() : undefined;
    if (current !== generation || id !== selected()?.id) throw new Error("입력 대상이 변경됐습니다. 메시지는 전송하지 않았습니다.");
    if (nativeQuestion(lines(), selected().provider)) throw new Error("대기 중인 질문에 먼저 응답해 주세요. 작성한 메시지는 보관했습니다.");
    // xterm applies newline and bracketed-paste handling and emits onData synchronously.
    composingPaste = true;
    const readOnly = terminal.options.disableStdin;
    terminal.options.disableStdin = false;
    try { terminal.paste(recorded?.deliveryText ?? value); }
    finally { composingPaste = false; terminal.options.disableStdin = readOnly; }
    await lastInput;
    if (current !== generation || id !== selected()?.id) throw new Error("입력 대상이 변경됐습니다. 작성한 메시지와 이전 세션의 입력창을 확인해 주세요.");
    await input("\r", undefined, ws, recorded ?? undefined);
    notify(""); return true;
  } };
}

// Codex renders both /goal clear outcomes in the TUI without adding a thread
// item. Match the observed notice text on the ANSI-decoded screen.
export function nativeCodexGoalNotice(screen) {
  const cleared = "• Goal cleared";
  const noGoalNotice = "No goal to clear This thread does not currently have a goal.";
  const noGoal = `• ${noGoalNotice}`;
  const heading = "• No goal to clear";
  for (let index = screen.length - 1; index >= 0; index--) {
    let text = screen[index].trimEnd();
    if (text === cleared) return "Goal cleared";
    if (text !== heading && !text.startsWith(`${heading} `)) continue;
    for (let next = index + 1; next < screen.length && text.length < noGoal.length && noGoal.startsWith(text); next++) {
      text += ` ${screen[next].trim()}`;
    }
    if (text === noGoal) return noGoalNotice;
  }
  return "";
}

export function elapsedLabel(seconds) {
  return seconds < 60 ? `${seconds}초` : `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}

// Extract only the native status row confirmed by the Codex screen fixture.
// Terminal content remains transport data, never an assistant message.
export function nativeProgress(screen) {
  const working = /^\s*(?:[•◦] )?Working \(/;
  const line = screen.findLast(line => working.test(line) && line.includes("esc to interrupt"));
  if (!line) return "";
  const status = line.replace(working, "").replace(" • esc to interrupt", "")
    .replace(/^(?:(\d+)h )?(?:(\d+)m )?(\d+)s(?=\))/, (_, hours = "0", minutes = "0", seconds) =>
      elapsedLabel(Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)));
  return `작업 중 (${status}`.trimEnd().split(" · ").filter(part => !part.startsWith("/"))
    .map(part => part.replace(/^(\d+) background terminals? running$/, "백그라운드 터미널 $1개 실행 중"))
    .join(" · ").slice(0, 240);
}

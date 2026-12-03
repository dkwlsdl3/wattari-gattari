const date = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });

export function revealSearchHit(message) {
  message.classList.add("search-hit");
  message.tabIndex = -1;
  message.focus({ preventScroll: true });
  message.scrollIntoView({ block: "center" });
}

export function initConversationSearch({ api, sessionId, openResult }) {
  const dialog = document.querySelector("#conversation-search");
  const input = dialog.querySelector("input");
  const list = dialog.querySelector("#conversation-search-results");
  const status = dialog.querySelector("#conversation-search-status");
  const scopes = [...dialog.querySelectorAll("[data-search-scope]")];
  let scope = "current", scroll = 0, listKey = "", rendered = "", timer, request, navigation, nextState, restoreScroll;

  function stop() {
    clearTimeout(timer);
    request?.abort();
    request = null;
  }

  function render(results) {
    const key = JSON.stringify(results);
    if (rendered === key) return;
    rendered = key;
    const focused = document.activeElement?.dataset.result;
    list.replaceChildren(...results.map(result => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.result = JSON.stringify([result.sessionId, result.id]);
      const title = document.createElement("strong");
      title.textContent = result.sessionName;
      const info = document.createElement("small");
      info.textContent = [result.hostName, result.role === "user" ? "내 입력" : "응답",
        result.time > 0 ? date.format(result.time) : null].filter(Boolean).join(" · ");
      const excerpt = document.createElement("span");
      excerpt.textContent = result.excerpt;
      button.append(title, info, excerpt);
      button.addEventListener("click", () => void navigate(result));
      return button;
    }));
    [...list.children].find(button => button.dataset.result === focused)?.focus({ preventScroll: true });
    list.scrollTop = scroll;
  }

  async function navigate(result) {
    if (navigation) return;
    stop();
    scroll = list.scrollTop;
    const controller = new AbortController();
    navigation = controller;
    status.textContent = "대화 위치로 이동 중…";
    try {
      const message = await openResult(result, controller.signal, { q: input.value, scope, scroll });
      if (controller.signal.aborted) return;
      dialog.close();
      if (message) revealSearchHit(message);
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.message;
    } finally {
      if (navigation === controller) navigation = null;
    }
  }

  async function search(settings, refresh) {
    if (!dialog.open || navigation) return;
    const controller = new AbortController();
    request = controller;
    try {
      const query = new URLSearchParams({ ...settings, ...(refresh ? { refresh: "1" } : {}) });
      const page = await api(`conversation-search?${query}`, undefined, { signal: controller.signal });
      if (request !== controller || !dialog.open) return;
      render(page.results);
      if (restoreScroll !== null && (!page.pending || list.scrollHeight - list.clientHeight >= restoreScroll)) {
        list.scrollTop = restoreScroll;
        scroll = list.scrollTop;
        restoreScroll = null;
      }
      status.textContent = [
        page.results.length ? `${page.results.length}${page.limited ? "+" : ""}건` : "검색 결과 없음",
        page.pending ? `${page.pending}개 세션 기록 확인 중…` : "",
        page.incomplete ? `${page.incomplete}개 세션의 일부 기록을 읽지 못했습니다.` : "",
        page.unavailableHosts ? `검색할 수 없는 PC ${page.unavailableHosts}대` : "",
      ].filter(Boolean).join(" · ");
      if (page.pending) timer = setTimeout(() => void search(settings, false), 450);
    } catch (error) {
      if (request === controller && !controller.signal.aborted) status.textContent = error.message;
    }
  }

  function schedule(delay = 160, savedScroll = null) {
    stop();
    navigation?.abort();
    navigation = null;
    const settings = { q: input.value.trim(), scope, sessionId: sessionId() || "" };
    restoreScroll = savedScroll;
    const key = JSON.stringify([settings.q, scope, scope === "current" ? settings.sessionId : ""]);
    if (listKey !== key) {
      listKey = key;
      scroll = 0;
      render([]);
      status.textContent = "";
    }
    if (!settings.q || scope === "current" && !settings.sessionId) {
      status.textContent = settings.q ? "검색할 세션을 선택해 주세요." : "대화에 나온 단어를 입력하세요.";
      return;
    }
    status.textContent = "기록 확인 중…";
    timer = setTimeout(() => void search(settings, true), delay);
  }

  function paintScope(next) {
    scope = next;
    for (const button of scopes) button.setAttribute("aria-pressed", String(button.dataset.searchScope === scope));
  }

  function choose(next) {
    paintScope(next);
    input.focus();
    schedule(0);
  }

  function open() {
    if (!dialog.open) {
      if (document.querySelector("dialog[open]")) return;
      if (nextState) {
        paintScope(nextState.scope);
        input.value = nextState.q;
      }
      dialog.showModal();
      list.scrollTop = scroll;
      schedule(0, nextState?.scroll ?? null);
      nextState = undefined;
    }
    input.focus();
  }

  document.querySelector("#open-conversation-search").addEventListener("click", open);
  document.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || (event.code !== "KeyF" && event.key.toLowerCase() !== "f")) return;
    const active = document.querySelector("dialog[open]");
    if (active && active !== dialog) return;
    event.preventDefault();
    open();
  });
  for (const button of scopes) button.addEventListener("click", () => choose(button.dataset.searchScope));
  input.addEventListener("input", event => { if (!event.isComposing) schedule(); });
  input.addEventListener("compositionend", () => schedule());
  input.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      choose(scope === "current" ? "all" : "current");
    } else if (event.key === "ArrowDown" && list.firstElementChild) {
      event.preventDefault();
      list.firstElementChild.focus();
    }
  });
  list.addEventListener("keydown", event => {
    const next = event.key === "ArrowDown" ? event.target.nextElementSibling
      : event.key === "ArrowUp" ? event.target.previousElementSibling || input : null;
    if (next) { event.preventDefault(); next.focus(); }
  });
  list.addEventListener("scroll", () => { if (dialog.open) scroll = list.scrollTop; });
  dialog.addEventListener("close", () => { stop(); navigation?.abort(); navigation = null; });
  return { open, restore(state) {
    if (typeof state?.q === "string" && ["all", "current"].includes(state.scope) && Number.isFinite(state.scroll)) nextState = state;
  } };
}

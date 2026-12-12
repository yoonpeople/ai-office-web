/* ==========================================================================
   AI 비서실 · 웹 대시보드 (GitHub Pages, 정적)
   - 로그인: Google Identity Services → POST /api/auth/google → 세션 토큰
   - 세션 토큰은 sessionStorage 에만 보관 (localStorage 사용 안 함)
   - 401 이면 즉시 세션을 비우고 로그인 화면으로
   - 탭 1 비서실 지시: 1회 질문 + 25초 폴링 + 화면에 띄우면 즉시 ack
   - 탭 2 에이전트 채팅방: 28초 피드 동기화, 정리·되돌리기는 화면에서만
   비밀값(RELAY_SHARED_KEY 등)은 이 파일에 없습니다. 공용 키는 서버·에이전트만 씁니다.
   ========================================================================== */
(function () {
  "use strict";

  /* ------------------------------------------------------------------ 설정 */
  const CONFIG = window.AI_OFFICE_CONFIG || {};
  const RELAY = String(CONFIG.RELAY_BASE_URL || "").trim().replace(/\/+$/, "");
  const CLIENT_ID = String(CONFIG.GOOGLE_CLIENT_ID || "").trim();
  const CLIENT_ID_READY =
    /\.apps\.googleusercontent\.com$/i.test(CLIENT_ID) && !/^YOUR/i.test(CLIENT_ID);

  const KEY = {
    token: "aio.session.token",
    email: "aio.session.email",
    exp: "aio.session.expires",
    mode: "aio.composer.mode",
    turns: "aio.composer.turns",
  };
  const REPLIES_POLL_MS = 25000; // 비서실 지시 폴링
  const FEED_POLL_MS = 28000; // 에이전트 채팅방 동기화
  const TURN_CHOICES = [4, 6, 8];

  const PARTIES = {
    pickle: { key: "pickle", name: "피클 AI", short: "피클AI", avatar: "🥒", cls: "mint" },
    muse: { key: "muse", name: "메타 뮤즈", short: "메타 뮤즈", avatar: "🎼", cls: "lav" },
  };

  /* -------------------------------------------------------------- 상태/요소 */
  const state = {
    token: sessionStorage.getItem(KEY.token) || "",
    email: sessionStorage.getItem(KEY.email) || "",
    tab: "desk",
    target: "muse",
    mode: readMode(),
    turns: readTurns(),
    deskItems: [],
    roomItems: [],
    local: new Map(), // 이 브라우저가 방금 보낸(=아직 목록에 없는) 항목
    acked: new Set(),
    hidden: new Set(), // 채팅방에서 '정리'로 화면에서만 감춘 id
    undo: [], // '되돌리기' 스택
    preview: false,
    busy: false,
    timer: 0,
    lastDeskSync: "",
    lastRoomSync: "",
  };

  const $ = (id) => document.getElementById(id);

  function readMode() {
    const stored = sessionStorage.getItem(KEY.mode);
    return stored === "meeting" ? "meeting" : "single";
  }
  function readTurns() {
    const value = Number(sessionStorage.getItem(KEY.turns));
    return TURN_CHOICES.indexOf(value) >= 0 ? value : 4;
  }

  /* ------------------------------------------------------------------ 유틸 */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function clockOf(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
  }
  function secondsOf(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0") + ":" + String(date.getSeconds()).padStart(2, "0");
  }
  function sortByCreated(items) {
    return items
      .slice()
      .sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
  }
  function errText(payload, status) {
    const detail = payload && payload.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail) && detail.length) {
      const first = detail[0] || {};
      return first.msg || "입력값을 확인해 주세요";
    }
    if (detail && detail.message) return detail.message;
    if (payload && payload.message) return payload.message;
    return "요청이 실패했어요 (" + status + ")";
  }
  function partyOf(source) {
    return source === "pickle" ? PARTIES.pickle : PARTIES.muse;
  }

  /* ------------------------------------------------------------------ 세션 */
  function saveSession(payload) {
    state.token = String(payload.token || "");
    state.email = String(payload.email || "");
    sessionStorage.setItem(KEY.token, state.token);
    sessionStorage.setItem(KEY.email, state.email);
    if (payload.expires_at) sessionStorage.setItem(KEY.exp, String(payload.expires_at));
  }
  function clearSession() {
    state.token = "";
    state.email = "";
    state.deskItems = [];
    state.roomItems = [];
    state.local.clear();
    state.acked.clear();
    [KEY.token, KEY.email, KEY.exp].forEach((k) => sessionStorage.removeItem(k));
  }
  function sessionAlive() {
    if (!state.token) return false;
    const exp = Number(sessionStorage.getItem(KEY.exp) || 0);
    if (exp && Date.now() > exp * 1000) return false;
    return true;
  }

  /* ------------------------------------------------------------------ API */
  async function call(path, options) {
    const opts = options || {};
    if (!RELAY) throw new Error("config.js 의 RELAY_BASE_URL 이 비어 있어요.");
    const headers = { Authorization: "Bearer " + state.token };
    if (opts.body) headers["Content-Type"] = "application/json";
    const res = await fetch(RELAY + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: "no-store",
    });
    if (res.status === 401) {
      onUnauthorized();
      const error = new Error("세션이 만료됐어요. 다시 로그인해 주세요.");
      error.status = 401;
      throw error;
    }
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    if (!res.ok) {
      const error = new Error(errText(data, res.status));
      error.status = res.status;
      throw error;
    }
    return data;
  }

  function onUnauthorized() {
    stopTimer();
    clearSession();
    showGate("세션이 만료됐어요. 다시 로그인해 주세요.");
  }

  /* ------------------------------------------------------------ 로그인 화면 */
  function showGate(message) {
    stopTimer();
    $("app").hidden = true;
    $("gate").hidden = false;
    const note = $("gate-error");
    if (message) {
      note.textContent = message;
      note.hidden = false;
    } else {
      note.textContent = "";
      note.hidden = true;
    }
  }

  function initGoogle() {
    if (!CLIENT_ID_READY) {
      showGate(
        "config.js 의 GOOGLE_CLIENT_ID 가 아직 플레이스홀더예요. Google Cloud 에서 만든 웹 클라이언트 ID 를 넣으면 로그인이 켜져요."
      );
      return;
    }
    let tries = 0;
    (function wait() {
      const gsi = window.google && window.google.accounts && window.google.accounts.id;
      if (!gsi) {
        if (tries++ < 60) {
          window.setTimeout(wait, 250);
        } else {
          showGate("Google 로그인 스크립트를 불러오지 못했어요. 새로고침해 주세요.");
        }
        return;
      }
      gsi.initialize({
        client_id: CLIENT_ID,
        callback: onCredential,
        ux_mode: "popup",
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      gsi.renderButton($("gsi-button"), {
        type: "standard",
        theme: "filled_black",
        size: "large",
        text: "signin_with",
        shape: "pill",
        logo_alignment: "left",
        locale: "ko",
        width: 280,
      });
    })();
  }

  async function onCredential(response) {
    const note = $("gate-error");
    if (!response || !response.credential) {
      note.textContent = "Google 로그인 정보를 받지 못했어요. 다시 시도해 주세요.";
      note.hidden = false;
      return;
    }
    try {
      const res = await fetch(RELAY + "/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: response.credential }),
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(errText(data, res.status));
      }
      saveSession(data || {});
      enterApp();
    } catch (error) {
      note.textContent = error.message || "로그인에 실패했어요.";
      note.hidden = false;
    }
  }

  function logout() {
    stopTimer();
    clearSession();
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (_) {
        /* 무시 */
      }
    }
    showGate("로그아웃했어요. 다시 들어오시려면 로그인해 주세요.");
  }

  /* -------------------------------------------------------------- 앱 화면 */
  function enterApp() {
    $("gate").hidden = true;
    $("app").hidden = false;
    $("who-email").textContent = state.email || "";
    applyMode();
    setTab(state.tab, { initial: true });
  }

  function setTab(tab, options) {
    const opts = options || {};
    state.tab = tab === "room" ? "room" : "desk";
    const isDesk = state.tab === "desk";
    $("tab-desk").classList.toggle("is-active", isDesk);
    $("tab-room").classList.toggle("is-active", !isDesk);
    $("tab-desk").setAttribute("aria-selected", String(isDesk));
    $("tab-room").setAttribute("aria-selected", String(!isDesk));
    $("panel-desk").hidden = !isDesk;
    $("panel-room").hidden = isDesk;
    refresh();
    stopTimer();
    if (state.preview) return;
    state.timer = window.setInterval(refresh, isDesk ? REPLIES_POLL_MS : FEED_POLL_MS);
    if (!opts.initial) {
      const input = isDesk ? $("desk-input") : $("room-input");
      if (input) input.focus({ preventScroll: true });
    }
  }

  function stopTimer() {
    if (state.timer) {
      window.clearInterval(state.timer);
      state.timer = 0;
    }
  }

  function refresh() {
    if (state.tab === "desk") return refreshDesk();
    return refreshRoom();
  }

  /* --------------------------------------------------------- 목록/렌더 공통 */
  function mergeLocal(serverItems, filter) {
    const byId = new Map();
    serverItems.forEach((item) => {
      if (!item || !item.id) return;
      byId.set(item.id, item);
      state.local.delete(item.id); // 서버가 확인해 준 항목은 로컬 사본 제거
    });
    state.local.forEach((item, id) => {
      if (byId.has(id)) return;
      if (filter && !filter(item)) return;
      byId.set(id, item);
    });
    return Array.from(byId.values());
  }

  function splitMeetingMessage(message) {
    const text = String(message || "");
    const match = text.match(/^\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*(?:주제\s*:\s*)?([\s\S]*)$/);
    if (!match) return { meeting: false, turn: 0, max: 0, topic: text.trim() };
    let rest = match[3] || "";
    const requestAt = rest.search(/\n\s*요청\s*:/);
    if (requestAt >= 0) rest = rest.slice(0, requestAt);
    return { meeting: true, turn: Number(match[1]), max: Number(match[2]), topic: rest.trim() };
  }

  // 항목 하나 → 화면 말풍선/배지 목록
  function viewsFor(item) {
    const parsed = splitMeetingMessage(item.message);
    const maxTurns = Number(item.max_turns) || parsed.max || 1;
    const isMeeting = Boolean(item.meeting_id) || parsed.meeting || maxTurns > 1;
    const turn = Number(item.turn_index) || parsed.turn || 1;
    const party = partyOf(item.source);
    const views = [];

    if (isMeeting && turn >= 2) {
      // 2턴 이후 중계문: 노란 말풍선 대신 가운데 한 줄 배지
      views.push({
        kind: "relay",
        key: item.id + ":relay",
        turn: turn,
        max: maxTurns,
        to: party,
      });
    } else {
      // 단건 질문 / 1턴 원 질문: 머리말을 떼고 주제 원문만 노란 내 말풍선으로
      const text = isMeeting ? parsed.topic || item.topic || String(item.message || "") : String(item.message || "");
      views.push({
        kind: "me",
        key: item.id + ":me",
        text: text,
        meeting: isMeeting && maxTurns > 1,
        turn: isMeeting ? 1 : 0,
        max: maxTurns,
        at: item.created_at,
      });
    }

    if (item.reply) {
      views.push({
        kind: "party",
        key: item.id + ":reply",
        party: party,
        text: String(item.reply),
        meeting: isMeeting && maxTurns > 1,
        turn: isMeeting ? turn : 0,
        max: maxTurns,
        at: item.replied_at || item.created_at,
      });
    } else if (item.status === "pending") {
      views.push({
        kind: "waiting",
        key: item.id + ":wait",
        party: party,
        meeting: isMeeting && maxTurns > 1,
        turn: isMeeting ? turn : 0,
        max: maxTurns,
      });
    }
    return views;
  }

  function tagsRow(view) {
    const row = el("div", "tags");
    row.appendChild(el("span", "tag meeting", "회의 " + view.turn + "/" + view.max));
    return row;
  }

  function viewNode(view) {
    if (view.kind === "relay") {
      const row = el("li", "relay-row");
      row.appendChild(
        el("span", "relay-pill", "🤝 회의 " + view.turn + "/" + view.max + " · " + view.to.short + "에게 전달 중")
      );
      return row;
    }

    if (view.kind === "me") {
      const li = el("li", "msg me");
      const stack = el("div", "stack");
      if (view.meeting) stack.appendChild(tagsRow(view));
      stack.appendChild(el("div", "bubble bubble-me", view.text));
      const stamp = el("div", "stamp", "나 · " + clockOf(view.at));
      stack.appendChild(stamp);
      li.appendChild(stack);
      return li;
    }

    const li = el("li", "msg party");
    const avatar = el("span", "avatar " + view.party.cls, view.party.avatar);
    avatar.setAttribute("aria-hidden", "true");
    li.appendChild(avatar);

    const body = el("div", "body");
    body.appendChild(el("div", "name " + view.party.cls, view.party.name));
    if (view.meeting) body.appendChild(tagsRow(view));

    if (view.kind === "waiting") {
      const bubble = el("div", "bubble bubble-wait");
      bubble.appendChild(el("span", "dots", "답변을 기다리는 중"));
      body.appendChild(bubble);
    } else {
      body.appendChild(el("div", "bubble bubble-" + view.party.cls, view.text));
      body.appendChild(el("div", "stamp", clockOf(view.at)));
    }
    li.appendChild(body);
    return li;
  }

  function renderChat(listEl, items, options) {
    const opts = options || {};
    const atBottom =
      listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 96 || !listEl.childElementCount;
    const visible = items.filter((item) => !(opts.hidden && opts.hidden.has(item.id)));
    listEl.textContent = "";
    if (!visible.length) {
      const empty = el("li", "empty");
      empty.appendChild(el("span", "empty-mark", opts.emptyMark || "💬"));
      empty.appendChild(el("p", "empty-text", opts.emptyText || "아직 대화가 없어요."));
      if (opts.emptyHint) empty.appendChild(el("p", "empty-hint", opts.emptyHint));
      listEl.appendChild(empty);
      return;
    }
    const fragment = document.createDocumentFragment();
    visible.forEach((item) => {
      viewsFor(item).forEach((view) => fragment.appendChild(viewNode(view)));
    });
    listEl.appendChild(fragment);
    if (atBottom) listEl.scrollTop = listEl.scrollHeight;
  }

  function pendingOf(items) {
    return items.filter((item) => item.status === "pending");
  }

  /* --------------------------------------------------- 탭 1: 비서실 지시 */
  async function refreshDesk() {
    if (state.preview) {
      renderDesk(PREVIEW_ITEMS.filter(isSingle));
      return;
    }
    try {
      const raw = await call("/api/muse-chat/replies");
      const list = Array.isArray(raw) ? raw : [];
      state.deskItems = sortByCreated(mergeLocal(list.filter(isSingle), isSingle));
      renderDesk(state.deskItems);
      state.lastDeskSync = secondsOf(new Date().toISOString());
      ackShown(state.deskItems);
      setDeskStatus();
    } catch (error) {
      if (error.status === 401) return;
      setDeskStatus("⚠️ " + error.message, true);
    }
  }

  function isSingle(item) {
    return !item.meeting_id && (Number(item.max_turns) || 1) === 1;
  }

  function renderDesk(items) {
    state.deskItems = items;
    renderChat($("desk-list"), items, {
      emptyMark: "🗂️",
      emptyText: "아직 지시한 일이 없어요.",
      emptyHint: "위에서 상대를 고르고 한 번만 물어보세요.",
    });
    setDeskStatus();
  }

  function setDeskStatus(text, isError) {
    const node = $("desk-status");
    node.classList.toggle("is-error", Boolean(isError));
    if (text) {
      node.textContent = text;
      return;
    }
    if (state.preview) {
      node.textContent = "미리보기 · 25초마다 새 답변을 확인하는 화면이에요";
      return;
    }
    const waiting = pendingOf(state.deskItems);
    if (waiting.length) {
      const who = partyOf(waiting[waiting.length - 1].source).name;
      node.textContent = "🕒 다음 답변을 기다려요 · " + who + " · 25초마다 확인";
    } else {
      node.textContent = "25초마다 새 답변을 확인해요" + (state.lastDeskSync ? " · 마지막 확인 " + state.lastDeskSync : "");
    }
  }

  // 화면에 띄운 답변은 즉시 확인 처리
  async function ackShown(items) {
    const ids = items
      .filter((item) => item.reply && !item.acked && !state.acked.has(item.id))
      .map((item) => item.id);
    if (!ids.length) return;
    ids.forEach((id) => state.acked.add(id));
    try {
      await call("/api/muse-chat/ack", { method: "POST", body: { ids: ids } });
    } catch (error) {
      if (error.status === 401) return;
      ids.forEach((id) => state.acked.delete(id));
    }
  }

  async function sendDesk() {
    const input = $("desk-input");
    const text = input.value.trim();
    if (!text || state.busy) return;
    if (state.preview) {
      previewNotice("미리보기 모드예요 · 실제 전송은 배포 후에 켜져요.");
      return;
    }
    const source = state.target === "pickle" ? "pickle" : "web";
    setBusy($("desk-send"), true, "보내는 중…");
    try {
      const data = await call("/api/muse-chat/send", {
        method: "POST",
        body: { message: text, source: source, meeting_turns: 1 },
      });
      const item = data && data.item;
      if (item && item.id) {
        state.local.set(item.id, item);
        renderDesk(sortByCreated(mergeLocal(state.deskItems, isSingle)));
      }
      input.value = "";
      autoGrow(input);
      setDeskStatus("🕒 다음 답변을 기다려요 · " + partyOf(source).name + " · 25초마다 확인");
    } catch (error) {
      if (error.status !== 401) setDeskStatus("⚠️ " + error.message, true);
    } finally {
      setBusy($("desk-send"), false, "보내기");
    }
  }

  /* ----------------------------------------------- 탭 2: 에이전트 채팅방 */
  async function refreshRoom() {
    if (state.preview) {
      renderRoom(PREVIEW_ITEMS.slice());
      return;
    }
    try {
      const raw = await call("/api/agent-chat/feed");
      const list = Array.isArray(raw) ? raw : [];
      state.roomItems = sortByCreated(mergeLocal(list));
      renderRoom(state.roomItems);
      state.lastRoomSync = secondsOf(new Date().toISOString());
      $("room-sync").textContent = "28초마다 동기화 · " + state.lastRoomSync;
      setRoomStatus();
    } catch (error) {
      if (error.status === 401) return;
      setRoomStatus("⚠️ " + error.message, true);
    }
  }

  function renderRoom(items) {
    state.roomItems = items;
    renderChat($("room-list"), items, {
      hidden: state.hidden,
      emptyMark: "🏢",
      emptyText: "아직 대화가 없어요.",
      emptyHint: "아래에서 1회 질문을 보내거나 자동 회의를 켜 보세요.",
    });
    setRoomStatus();
    updateUndoTool();
  }

  function setRoomStatus(text, isError) {
    const node = $("room-status");
    node.classList.toggle("is-error", Boolean(isError));
    if (text) {
      node.textContent = text;
      return;
    }
    if (state.preview) {
      node.textContent = "미리보기 · 28초마다 피드를 동기화하는 화면이에요";
      return;
    }
    const waiting = pendingOf(state.roomItems);
    if (waiting.length) {
      const next = waiting[waiting.length - 1];
      const label = partyOf(next.source).name;
      const meeting = next.meeting_id && Number(next.max_turns) > 1;
      node.textContent =
        "🕒 다음 답변을 기다려요 · " +
        label +
        " 차례" +
        (meeting ? " · 회의 " + next.turn_index + "/" + next.max_turns : "");
    } else if (state.hidden.size) {
      node.textContent = state.hidden.size + "건을 화면에서만 정리했어요 · 서버 기록은 그대로예요";
    } else {
      node.textContent = "서버 기록은 그대로예요 · 정리·되돌리기는 이 화면에서만 동작해요";
    }
  }

  async function sendRoom() {
    const input = $("room-input");
    const text = input.value.trim();
    if (!text || state.busy) return;
    if (state.preview) {
      previewNotice("미리보기 모드예요 · 실제 전송은 배포 후에 켜져요.");
      return;
    }
    const meeting = state.mode === "meeting";
    const body = meeting
      ? { message: text, topic: text.slice(0, 200), source: "web", meeting_turns: state.turns }
      : { message: text, source: "web", meeting_turns: 1 };
    setBusy($("room-send"), true, "보내는 중…");
    try {
      const data = await call("/api/muse-chat/send", { method: "POST", body: body });
      const item = data && data.item;
      if (item && item.id) {
        state.local.set(item.id, item);
        renderRoom(sortByCreated(mergeLocal(state.roomItems)));
      }
      input.value = "";
      autoGrow(input);
      setRoomStatus(
        meeting
          ? "🕒 다음 답변을 기다려요 · 회의 " + state.turns + "턴이 시작됐어요"
          : "🕒 다음 답변을 기다려요 · 메타 뮤즈"
      );
      if (!meeting) window.setTimeout(refreshRoom, 1200);
    } catch (error) {
      if (error.status !== 401) setRoomStatus("⚠️ " + error.message, true);
    } finally {
      setBusy($("room-send"), false, "보내기");
    }
  }

  /* ------------------------------------------------- '정리 · 되돌리기'(화면만) */
  function tidy() {
    const removable = state.roomItems
      .filter((item) => item.reply && item.status === "done")
      .map((item) => item.id)
      .filter((id) => !state.hidden.has(id));
    if (!removable.length) {
      setRoomStatus("정리할 완료된 대화가 없어요");
      return;
    }
    state.undo.push(removable.slice());
    removable.forEach((id) => state.hidden.add(id));
    renderRoom(state.roomItems);
    setRoomStatus(removable.length + "건을 화면에서만 정리했어요 · 서버 기록은 그대로예요");
  }

  function undo() {
    const last = state.undo.pop();
    if (last && last.length) {
      last.forEach((id) => state.hidden.delete(id));
    } else {
      state.hidden.clear();
    }
    renderRoom(state.roomItems);
  }

  function updateUndoTool() {
    $("undo-btn").disabled = !state.undo.length && !state.hidden.size;
  }

  /* ---------------------------------------------------------- 입력창/모드 */
  function applyMode() {
    const meeting = state.mode === "meeting";
    $("mode-toggle")
      .querySelectorAll(".mode")
      .forEach((button) => {
        const on = button.dataset.mode === state.mode;
        button.classList.toggle("is-active", on);
        button.setAttribute("aria-pressed", String(on));
      });
    $("turn-pills").hidden = !meeting;
    $("turn-pills")
      .querySelectorAll(".pill")
      .forEach((button) => {
        const on = Number(button.dataset.turns) === state.turns;
        button.classList.toggle("is-active", on);
        button.setAttribute("aria-pressed", String(on));
      });
    const input = $("room-input");
    const hint = $("room-hint");
    if (meeting) {
      input.placeholder =
        "회의 주제를 입력하세요 · " + state.turns + "턴 동안 뮤즈 ↔ 피클이 번갈아 답해요";
      hint.textContent =
        "🤝 자동 회의 " +
        state.turns +
        "턴 · 메타 뮤즈가 시작하고 피클 AI와 번갈아 답해요 (총 " +
        state.turns +
        "번)";
    } else {
      input.placeholder = "메타 뮤즈에게 한 번 물어볼 내용을 입력하세요";
      hint.textContent = "💬 1회 질문 · 메타 뮤즈가 한 번 답해요";
    }
  }

  function setMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    sessionStorage.setItem(KEY.mode, state.mode);
    applyMode();
  }

  function setTurns(turns) {
    const value = TURN_CHOICES.indexOf(Number(turns)) >= 0 ? Number(turns) : 4;
    state.turns = value;
    sessionStorage.setItem(KEY.turns, String(value));
    applyMode();
  }

  function autoGrow(node) {
    node.style.height = "auto";
    node.style.height = Math.min(node.scrollHeight || 44, 148) + "px";
  }

  function setBusy(button, busy, label) {
    state.busy = busy;
    button.disabled = busy;
    button.textContent = label;
  }

  let noticeTimer = 0;
  function previewNotice(message) {
    const node = $("room-notice");
    if (!node) return;
    node.textContent = message;
    node.hidden = false;
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => {
      node.hidden = true;
    }, 4000);
  }

  /* ---------------------------------------------------------- 미리보기 모드 */
  function previewItems() {
    const now = Date.now();
    const at = (minutesAgo) => new Date(now - minutesAgo * 60000).toISOString();
    const meeting = "mtg_demo01";
    return [
      {
        id: "msg_demo_d1",
        message: "내일 아침 러닝 전에 챙길 것만 짧게 정리해 줘",
        source: "pickle",
        status: "done",
        reply:
          "(예시) 1) 러닝화·양말 2) 얇은 바람막이 3) 물 500ml 4) 교통카드 — 06:10 출발이면 05:40 기상, 15분 워밍업 후 10km 조깅 페이스로 잡아 뒀어요.",
        created_at: at(96),
        replied_at: at(93),
        acked: true,
        meeting_id: null,
        topic: null,
        turn_index: 1,
        max_turns: 1,
        turns_left: 0,
      },
      {
        id: "msg_demo_d2",
        message: "12월 둘째 주 일정 한눈에 보이게 정리해 줘",
        source: "web",
        status: "done",
        reply:
          "(예시) 12/11(금) 출근 · 12/12(토) 오전 러닝, 저녁 비움 · 12/13(일) 설문 마감 2건 · 12/15(화) 인천공항 2터미널 근무. 목요일까지 끝낼 일은 '보험 청구 서류' 하나예요.",
        created_at: at(64),
        replied_at: at(61),
        acked: true,
        meeting_id: null,
        topic: null,
        turn_index: 1,
        max_turns: 1,
        turns_left: 0,
      },
      {
        id: "msg_demo_m1",
        message:
          "[자동 회의 1/4] 주제: 12월 경품 응모 시간을 줄이는 방법\n\n요청: 매일 쓰는 시간을 20분 안으로 줄이고 싶어",
        source: "agent-room",
        status: "done",
        reply:
          "(예시) 시간이 새는 지점을 셋으로 봤어요. ① 같은 사이트를 여러 번 여는 것 ② 본인인증이 필요한 건을 몰아서 하는 것 ③ 결과를 옮겨 적는 것. 이 중 ③은 자동화가 되니 피클에게 넘기는 게 좋아 보여요.",
        created_at: at(41),
        replied_at: at(38),
        acked: false,
        meeting_id: meeting,
        topic: "12월 경품 응모 시간을 줄이는 방법",
        turn_index: 1,
        max_turns: 4,
        turns_left: 3,
      },
      {
        id: "msg_demo_m2",
        message:
          "[자동 회의 2/4] 주제: 12월 경품 응모 시간을 줄이는 방법\n\n직전 답변 (메타 뮤즈) 인용:\n> 시간이 새는 지점을 셋으로…\n\n이어서 같은 주제로 답해 주세요.",
        source: "pickle",
        status: "done",
        reply:
          "(예시) 기록 옮겨 적기는 제가 매일 08:00 배치로 처리할 수 있어요. 남는 20분은 본인인증이 필요한 건에만 쓰시면 됩니다.",
        created_at: at(30),
        replied_at: at(27),
        acked: false,
        meeting_id: meeting,
        topic: "12월 경품 응모 시간을 줄이는 방법",
        turn_index: 2,
        max_turns: 4,
        turns_left: 2,
      },
      {
        id: "msg_demo_m3",
        message:
          "[자동 회의 3/4] 주제: 12월 경품 응모 시간을 줄이는 방법\n\n직전 답변 (피클 AI) 인용:\n> 기록 옮겨 적기는 제가 매일…\n\n이어서 같은 주제로 답해 주세요.",
        source: "agent-room",
        status: "pending",
        reply: null,
        created_at: at(6),
        replied_at: null,
        acked: false,
        meeting_id: meeting,
        topic: "12월 경품 응모 시간을 줄이는 방법",
        turn_index: 3,
        max_turns: 4,
        turns_left: 1,
      },
    ];
  }
  const PREVIEW_ITEMS = previewItems();

  function startPreview() {
    state.preview = true;
    $("preview-banner").hidden = false;
    $("who-email").textContent = "미리보기";
    state.deskItems = PREVIEW_ITEMS.filter(isSingle);
    state.roomItems = PREVIEW_ITEMS.slice();
    enterApp();
  }

  /* ------------------------------------------------------------------ 부팅 */
  function boot() {
    const params = new URLSearchParams(window.location.search);
    // 미리보기: ?preview=1 또는 #preview (서버 없이 화면만 확인)
    if (params.get("preview") === "1" || /^#(preview|demo)$/.test(String(window.location.hash || ""))) {
      startPreview();
      return;
    }

    if (!RELAY) {
      showGate("config.js 의 RELAY_BASE_URL 을 채워 주세요.");
      return;
    }
    if (sessionAlive()) {
      enterApp();
      return;
    }
    clearSession();
    showGate("");
    initGoogle();
  }

  /* ------------------------------------------------------------------ 이벤트 */
  document.addEventListener("click", (event) => {
    const tab = event.target.closest(".tab");
    if (tab) {
      setTab(tab.dataset.tab);
      return;
    }
    const target = event.target.closest(".target");
    if (target) {
      state.target = target.dataset.target === "pickle" ? "pickle" : "muse";
      $("target-picker")
        .querySelectorAll(".target")
        .forEach((button) => {
          const on = button === target;
          button.classList.toggle("is-active", on);
          button.setAttribute("aria-checked", String(on));
        });
      $("desk-input").placeholder =
        state.target === "pickle"
          ? "피클 AI에게 한 번 물어볼 내용을 입력하세요"
          : "메타 뮤즈에게 한 번 물어볼 내용을 입력하세요";
      return;
    }
    const mode = event.target.closest(".mode");
    if (mode) {
      setMode(mode.dataset.mode);
      return;
    }
    const pill = event.target.closest(".pill");
    if (pill) {
      setTurns(pill.dataset.turns);
      return;
    }
    if (event.target.closest("#tidy-btn")) {
      tidy();
      return;
    }
    if (event.target.closest("#undo-btn")) {
      undo();
      return;
    }
    if (event.target.closest("#logout-btn")) {
      logout();
    }
  });

  $("desk-form").addEventListener("submit", (event) => {
    event.preventDefault();
    sendDesk();
  });
  $("room-form").addEventListener("submit", (event) => {
    event.preventDefault();
    sendRoom();
  });

  [["desk-input", "desk-form"], ["room-input", "room-form"]].forEach(([id]) => {
    const input = $(id);
    input.addEventListener("input", () => autoGrow(input));
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        input.form.requestSubmit();
      }
    });
  });

  boot();
})();

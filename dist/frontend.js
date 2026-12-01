// src/common/message-selection.js
function selectedMessageParts(range, doc = document) {
  const element = (n) => n?.nodeType === 1 ? n : n?.parentElement;
  const content = (n) => element(n)?.closest?.('[data-component="MessageContent"]');
  const first = content(range.startContainer), last = content(range.endContainer);
  if (!first || !last)
    return [];
  const parts = [], seen = new Set;
  for (const node of doc.querySelectorAll('[data-component="MessageContent"]')) {
    if (!range.intersectsNode(node))
      continue;
    const sourceId = node.closest("[data-message-id]")?.dataset.messageId;
    if (!sourceId || seen.has(sourceId))
      continue;
    const selected = range.cloneRange();
    selected.selectNodeContents(node);
    if (node === first)
      selected.setStart(range.startContainer, range.startOffset);
    if (node === last)
      selected.setEnd(range.endContainer, range.endOffset);
    const fragment = selected.cloneContents();
    if (fragment.querySelector('button, textarea, input, [contenteditable="true"], [data-spindle-mount]'))
      return [];
    const text = selected.toString().trim();
    if (text) {
      parts.push({ sourceId, text });
      seen.add(sourceId);
    }
  }
  return parts;
}

// src/shim/marinara.js
function uid(ctx) {
  if (typeof ctx?.uuid?.v4 === "function")
    return ctx.uuid.v4();
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = b[6] & 15 | 64;
  b[8] = b[8] & 63 | 128;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function responseLike(status, data) {
  const text = data === undefined ? "" : JSON.stringify(data);
  const res = { ok: status >= 200 && status < 300, status, statusText: String(status), headers: { get: () => "application/json" }, json: async () => JSON.parse(text || "null"), text: async () => text, clone: () => responseLike(status, data) };
  return res;
}
var SLOW = /^\/?(?:api\/)?generate\/raw$/;
function createLink(ctx, { timeoutMs = 60000, slowTimeoutMs = 330000, now = () => Date.now() } = {}) {
  const pending = new Map;
  const listeners = new Set;
  let alive = true;
  const off = ctx.onBackendMessage((msg) => {
    if (!alive || !msg || typeof msg !== "object")
      return;
    if (msg.event) {
      for (const fn of [...listeners]) {
        try {
          fn(msg);
        } catch {}
      }
      return;
    }
    const p = pending.get(msg.requestId);
    if (!p)
      return;
    pending.delete(msg.requestId);
    clearTimeout(p.timer);
    p.resolve(msg);
  });
  function request(method, path, body, { timeout, signal } = {}) {
    if (!alive)
      return Promise.reject(new Error("확장이 종료됐어요"));
    const requestId = `${uid(ctx)}:${now()}`;
    return new Promise((resolve, reject) => {
      const limit = timeout ?? (SLOW.test(path) ? slowTimeoutMs : timeoutMs);
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(Object.assign(new Error("서버 응답이 없어요. 잠시 뒤 다시 시도해 주세요."), { timeout: true }));
      }, limit);
      pending.set(requestId, { resolve, reject, timer });
      if (signal) {
        const abort = () => {
          if (pending.delete(requestId)) {
            clearTimeout(timer);
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          }
        };
        if (signal.aborted)
          return abort();
        signal.addEventListener("abort", abort, { once: true });
      }
      try {
        ctx.sendToBackend({ requestId, type: "api", method, path, body });
      } catch (e) {
        pending.delete(requestId);
        clearTimeout(timer);
        reject(e);
      }
    });
  }
  return {
    request,
    async call(method, path, body, o) {
      const r = await request(method, path, body, o);
      if (!r.ok)
        throw Object.assign(new Error(r.error || "요청을 처리하지 못했습니다."), { code: r.code, status: r.status });
      return r.data;
    },
    onEvent(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() {
      alive = false;
      try {
        off?.();
      } catch {}
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error("확장이 종료됐어요"));
      }
      pending.clear();
      listeners.clear();
    }
  };
}
function createFetch(link) {
  return async function shimFetch(input, init = {}) {
    const method = String(init?.method || "GET").toUpperCase();
    let body;
    if (typeof init?.body === "string" && init.body) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = undefined;
      }
    }
    const path = typeof input === "string" ? input : String(input?.url || input);
    try {
      const r = await link.request(method, path, body, { signal: init?.signal });
      if (r.ok)
        return responseLike(200, r.data ?? null);
      return responseLike(r.status && r.status >= 400 ? r.status : r.code === "permission" ? 403 : 400, { error: r.error || "요청을 처리하지 못했습니다.", ...r.code ? { code: r.code } : {} });
    } catch (error) {
      if (error?.name === "AbortError")
        throw error;
      return responseLike(503, { error: error?.message || "서버에 연결하지 못했어요." });
    }
  };
}
function createMarinara(link, { onCleanup } = {}) {
  const fetcher = createFetch(link);
  const cleanups = [];
  const api = {
    apiFetch: (path, init) => fetcher(path, init),
    fetch: () => Promise.reject(Object.assign(new Error("network disabled"), { status: 0 })),
    log: { warn: (...a) => console.warn(...a), info: (...a) => console.info(...a) },
    onCleanup: (fn) => {
      cleanups.push(fn);
      onCleanup?.(fn);
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id)
  };
  return { marinara: api, runCleanups: () => {
    for (const fn of cleanups.splice(0)) {
      try {
        fn();
      } catch {}
    }
  } };
}

// src/styles.generated.js
var MEMORY_OVERRIDES = `/* 기억 서재 — override sheet appended after the original's ui.css / theme.css (inside its shadow root).
   AGENTS 3/4: text >= 15px, secondary text >= 13px, tap targets >= 44px, no sideways overflow, contrast >= 4.5:1.
   The original sheets use !important a lot, so these rules do too, with a more specific selector (#panel + :is()). */
#panel *:not(svg):not(svg *){font-size:max(15px,1em)!important}
#panel :is(small,.hint,.eyebrow,.nav-label,.brand small,.crumb small,.file-code,.file-range,.file-spine,.chip-id,.event-no,.editor-number,.pill,.stamp,.count,.metric small,.metric span,.rail-note p,.side-bottom small,.intro small,#status),
#panel :is(small,.hint,.eyebrow,.nav-label,.brand small,.crumb small,.file-code,.file-range,.file-spine,.chip-id,.event-no,.editor-number,.pill,.stamp,.count,.metric small,.metric span,.rail-note p,.side-bottom small,.intro small,#status) *:not(svg):not(svg *){font-size:13px!important;letter-spacing:.02em!important}
#panel :is(button,select,summary,[role=button],input:not([type=checkbox]):not([type=radio]):not([type=file]),textarea){min-height:44px!important}
#panel :is(button,[role=button]){min-width:44px!important}
#panel :is(label.room-switch,label.setting-switch,label.check,label:has(input[type=checkbox]),label:has(input[type=radio])){min-height:44px!important;display:flex;align-items:center}
/* the rail is dark in both screen themes (theme.orig.css:28), so its labels must be light: --im-ink is dark in the light theme (was 1.0:1) */
#panel .sidebar .nav-label{color:#ece8df!important;opacity:.85}
#panel .theme-toggle,#panel #close{width:44px!important;height:44px!important}
/* 1.2.0-lv.1 live QA: dark-theme empty state ("채팅방을 선택해 주세요.") was --im-muted #5f5a51 (meant for a cream paper) on the #121212 table = 1.03:1,
   because theme.orig.css:158 re-colours .empty like a paper but theme.orig.css:127 keeps its background transparent. (Upstream 8d5f090 ships the same two rules.)
   On the table it takes light text; inside a paper/metric/file card it keeps the paper's dark muted text (5.6:1). */
:host([data-theme=dark]) #panel .empty{color:#c9c3b7!important}
:host([data-theme=dark]) #panel :is(.paper,.metric,.file-index,.chapter-chip) .empty{color:#5f5a51!important}
/* 1.2.0-lv.2 live QA: dark theme, "알게 된 사실" > 아는 사람 chip was #151515 on rgb(42,40,38) = 1.24:1. theme.orig.css:158 turns every .paper/.metric/.file-index/.chapter-chip into a cream card
   with #151515 text, but it leaves --im-soft / --im-paper at their dark values (ui.orig.css/theme.orig.css:15), and every nested element that paints one of them and does not name its own colour
   (.kchip, .overview-tabs, .organize-progress, .quote-review-panel, .repair-summary, .conflict-pair>div, hovered summaries/rows) inherits the card's dark text on a dark fill.
   Inside a dark card these take the light-theme fills (--im-soft #e4dfd3, --im-paper #f7f4ee) so the card's own dark text (13.7:1) and muted text (5.1:1) apply.
   .pill / a.chip stay outside this fill rule; .chip-id gets an explicit foreground/background pair below. */
:host([data-theme=dark]) #panel :is(.paper,.metric,.file-index,.chapter-chip) :is(.kchip,.overview-tabs,.organize-progress,.quote-review-panel,.repair-summary,.conflict-pair>div,.memory-details>summary:hover,a.record-row,.timeline-card,#records>article.memory-card,.continuous-events,.auto-organize){--im-soft:#e4dfd3;--im-paper:#f7f4ee;--im-button-hover:#ddd7ca;--im-button-active:#d3ccbc;--im-selected:#e0dbcf;--im-muted:#5f5a51;--im-ink:#151515;color:#151515}
/* light theme: muted text on the --im-soft fill (#e4dfd3) was 4.16:1 */
#panel :is(.organize-progress,.quote-review-panel,.repair-summary,.conflict-pair>div,.kchip,.overview-tabs){--im-muted:#5f5a51}
#panel .quote-review-panel :is(.hint,small){color:#5f5a51!important}
:host([data-theme=dark]) #panel :is(.paper,.metric,.file-index,.chapter-chip) :is(.overview-tabs,.quote-review-panel,.repair-summary) button{color:#151515}
/* a record row inside a dark card is now a light row: its arrow follows the card's ink */
:host([data-theme=dark]) #panel :is(.paper,.metric,.file-index,.chapter-chip) a.record-row .chip-arrow{color:#151515!important}
/* the orange "not known / warning" text: #b0623f is 3.4:1 on the soft chip and 3.7:1 on the paper (light theme too); the light #ffb08a is only for the dark table */
#panel :is(.warn,.routine-row .warn,.kchip.is-unknown){color:#8f4524!important}
:host([data-theme=dark]) #panel :is(.warn,.routine-row .warn,.kchip.is-unknown){color:#ffb08a!important}
:host([data-theme=dark]) #panel :is(.paper,.metric,.file-index,.chapter-chip) :is(.warn,.routine-row .warn,.kchip.is-unknown){color:#8f4524!important}
/* switches: the 38x22 / 34x20 drawn input is the visible part; its hit area grows to >= 44px (the whole label row is clickable too) */
#panel input[type=checkbox]{position:relative}
#panel input[type=checkbox]:after{content:"";position:absolute;inset:-13px -8px}
#panel :is(.setting-switch,.room-switch,.check-row,label.check){min-width:44px;box-sizing:border-box}
/* the room switch label wraps instead of being cut (it was a 112px column next to the 34px switch, and sat below the fold) */
#panel .room-switch{align-items:center!important;gap:12px!important;padding:10px 0!important;line-height:1.35}
#panel .room-switch span{flex:1 1 auto;min-width:0;white-space:normal!important;overflow:visible!important;text-overflow:clip!important;overflow-wrap:anywhere}
/* decorative "›" after a record link was opacity .55 = 3.8-3.9:1 */
#panel .chip-arrow{opacity:1!important}
#roomSelect{max-width:100%!important}
#panel .record-link.chip{min-height:44px!important;display:inline-flex!important;align-items:center}
#panel .record-link .chip-id{color:#37354a!important;opacity:1!important}
/* fix3: chip IDs paint their own fill; pair it with the ink independently of inherited theme variables. */
:host([data-theme=dark]) #panel .chip-id{color:#ece8df!important;background:#1b1a18!important}
/* narrow screens: the 8 tabs wrap onto two rows instead of a sideways-scrolling strip (no nested scroll box) */
@media(max-width:720px){
  #panel{padding-top:env(safe-area-inset-top,0px)!important;height:100dvh!important}
  /* the shell's floating close button (src/overlay-guard.js) replaces the in-panel one, which can sit under a status bar / notch */
  #panel #close{visibility:hidden!important}
  #panel .sidebar{overflow:visible!important}
  #panel .sidebar nav{flex-wrap:wrap!important;overflow:visible!important;gap:4px!important}
  #panel .sidebar nav button{flex:1 1 calc(25% - 4px)!important;min-width:0!important;justify-content:center!important;white-space:normal!important;text-align:center;line-height:1.25;padding:6px 4px!important}
  #panel .sidebar nav .icon{display:none!important}
  #panel .topbar{flex-wrap:wrap}
  #panel .crumb{max-width:100%!important}
  #panel .file-shelf:not(.chapter-grid){flex-wrap:wrap!important;overflow:visible!important;gap:10px!important}
  #panel .file-index{flex:1 1 130px!important;max-width:none!important}
}
/* desktop: the left rail (tabs + room switch + refresh at the bottom) is taller than a short window; it must scroll on its own.
   (the original gives .sidebar no overflow, so everything below the panel edge was unreachable) */
@media(min-width:721px){
  #panel .sidebar{min-height:0!important;max-height:100%!important;overflow-x:hidden!important;overflow-y:auto!important;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;scrollbar-width:thin;scrollbar-color:#ece8df55 transparent}
  #panel .sidebar:after{right:0!important}
  /* the rail (9 tabs) is taller than an 800px window: the room switch stays pinned to the bottom of the visible rail, never below the fold */
  #panel .sidebar .side-bottom{display:contents!important}
  #panel .sidebar .side-bottom>:not(.room-switch){margin-top:10px!important}
  #panel .sidebar nav{margin-bottom:16px}
  #panel .sidebar .room-switch{position:sticky;bottom:0;z-index:2;margin-top:auto!important;background:#151515;border-top:1px solid #ece8df33}
  :host([data-theme=dark]) #panel .sidebar .room-switch{background:#1d1c1a}
}
/* fix1: the desktop scene shelf had non-shrinking cards in a horizontal strip.
   Wrap at every width so all scene cards (and their children) remain in the workspace. */
#panel .file-shelf:not(.chapter-grid){flex-wrap:wrap!important;overflow:visible!important;gap:14px!important}
#panel .file-index{flex:1 1 150px!important;min-width:0!important;max-width:210px!important;box-sizing:border-box}
#panel .file-index.is-selected{transform:translateY(-6px)!important}
#panel :is(.file-foot,.reason-row,.conflict-head){flex-wrap:wrap;overflow-wrap:anywhere}
#panel :is(.paper,.world-field,input,select){min-width:0;max-width:100%;box-sizing:border-box}
#panel input[type=file],#panel input[type=file]::file-selector-button{min-height:44px!important}
/* An explicit foreground/background pair keeps the icon visible in either header theme. */
#panel #themeToggle{color:#151515!important;background:#ece8df!important;border:1px solid #151515!important;opacity:1!important}
/* Full scene times and enlarged message-range labels must wrap within the card. */
#panel .file-index :is(.file-range,.file-foot>span){white-space:normal!important;overflow-wrap:anywhere;min-width:0;max-width:100%}
/* fix3: the link is transparent, but its ID is not. Cream-card IDs need their own light fill too. */
:host([data-theme=dark]) #panel :is(.paper,.metric,.file-index,.chapter-chip) .chip-id{color:#37354a!important;background:#f7f4ee!important}
/* Beat the original dark :hover/:active rules as well as its normal primary-button rule. */
:host([data-theme=dark]) #panel .paper button.primary{color:#ece8df!important;background:#151515!important;border-color:#151515!important}
:host([data-theme=dark]) #panel .paper button.primary:is(:hover,:active){color:#ece8df!important;background:#292724!important;border-color:#151515!important}
/* Ledger hover on touch screens uses the soft fill; both the number and title need darker ink. */
#panel .event-row>summary{--im-muted:#5f5a51;--im-soft:#e4dfd3}
#panel .event-row>summary .event-main b{color:#151515!important}
/* Notices are primary text. The original overlay's metadata rule above includes #status. */
#panel #status,#panel #status *:not(svg):not(svg *){font-size:15px!important}
#panel #restoreFile[hidden]{display:none!important}
#panel button[data-act=restoreChoose]{min-height:44px!important;min-width:44px!important;font-size:15px!important}
/* 1.5.0-lv.1: the pick boxes of 알게 된 사실 / 끝나지 않은 일 (0.31+) are 22px; the port's rule is a 44px tap area */
#panel :is(input.pick-fact,.pick-row>input[type=checkbox]){width:44px!important;height:44px!important;min-width:44px!important;margin:0!important;accent-color:var(--t-ink,currentColor)}
`;

// src/style.js
var STYLE = `
.am-tab{box-sizing:border-box;padding:4px 2px 24px;color:var(--lumiverse-text,#222);font:15px/1.55 system-ui,-apple-system,"Noto Sans KR","Noto Sans CJK KR",sans-serif;display:flex;flex-direction:column;gap:12px}
.am-tab *{box-sizing:border-box}
.am-card{border:1px solid var(--lumiverse-border,rgba(128,128,128,.3));border-radius:12px;padding:14px;background:var(--lumiverse-bg-elevated,transparent);display:flex;flex-direction:column;gap:10px}
.am-card h2{margin:0;font-size:17px;line-height:1.35;font-weight:650}
.am-card p{margin:0;font-size:15px}
.am-hint{font-size:13px;line-height:1.5;color:var(--lumiverse-text-muted,#666)}
.am-ok{color:var(--lumiverse-text,#222)}
.am-warn{font-size:13px;line-height:1.5;color:var(--lumiverse-text,#222);border:1px solid var(--lumiverse-danger,#c0392b);border-radius:8px;padding:8px 10px}
.am-btn{min-height:44px;min-width:44px;padding:0 16px;border-radius:10px;border:1px solid var(--lumiverse-border,rgba(128,128,128,.5));background:var(--lumiverse-bg-deep,transparent);color:var(--lumiverse-text,#222);border-color:var(--lumiverse-primary,#6c4bd1);border-width:2px;font:inherit;font-weight:600;cursor:pointer}
.am-btn.am-quiet{background:transparent;color:var(--lumiverse-text,#222)}
.am-btn:disabled{opacity:.55;cursor:default}
.am-row{display:flex;align-items:center;gap:10px;min-height:44px}
.am-row label{display:flex;align-items:center;gap:10px;min-height:44px;flex:1;font-size:15px;cursor:pointer}
.am-row input[type=checkbox]{width:22px;height:22px;flex:none}
.am-field{display:flex;flex-direction:column;gap:4px;font-size:15px}
.am-field select,.am-field input{min-height:44px;font:inherit;padding:0 10px;border-radius:8px;border:1px solid var(--lumiverse-border,rgba(128,128,128,.5));background:var(--lumiverse-bg-deep,transparent);color:var(--lumiverse-text,#222);max-width:100%}
.am-stat{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:13px;color:var(--lumiverse-text-muted,#666)}
.am-stat b{color:var(--lumiverse-text,#222);font-weight:600}
`;

// src/adapter/entries.js
var ENTRY_LABEL = "기억 서재";
var TAB_TITLE = "기억";
var ICON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11M9 8h6"/></svg>';
function addEntries({ ctx, open, isOpen = () => false, doc = globalThis.document, mountTab }) {
  const handles = [], offs = [];
  let alive = true;
  const press = () => {
    try {
      if (alive && !isOpen())
        open();
    } catch {}
  };
  try {
    if (typeof ctx?.ui?.registerDrawerTab === "function") {
      const tab = ctx.ui.registerDrawerTab({
        id: "memory-library",
        title: ENTRY_LABEL,
        shortName: TAB_TITLE,
        headerTitle: ENTRY_LABEL,
        description: "장면·사실·미해결 장부를 보고 고치기 · Memory library: scenes, facts and ledger",
        keywords: ["기억", "서재", "장면", "사실", "장부", "memory", "library", "scenes", "facts", "ledger"],
        iconSvg: ICON
      });
      handles.push(tab);
      if (mountTab) {
        offs.push(mountTab(tab, press));
      } else {
        const card = doc.createElement("div");
        card.style.cssText = "padding:12px;display:flex;flex-direction:column;gap:10px";
        const note = doc.createElement("p");
        note.textContent = "롤플레이를 읽어 정리한 기억 서재를 엽니다.";
        note.style.cssText = "margin:0;font-size:13px;opacity:.8";
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.textContent = `${ENTRY_LABEL} 열기`;
        btn.style.cssText = "padding:8px 12px;border-radius:8px;cursor:pointer";
        btn.addEventListener("click", press);
        offs.push(() => btn.removeEventListener("click", press));
        card.append(note, btn);
        tab.root.replaceChildren(card);
      }
    }
  } catch {}
  try {
    if (typeof ctx?.ui?.registerInputBarAction === "function") {
      const action = ctx.ui.registerInputBarAction({ id: "memory-open", label: ENTRY_LABEL, iconSvg: ICON });
      handles.push(action);
      offs.push(action.onClick(press));
    }
  } catch {}
  return () => {
    if (!alive)
      return;
    alive = false;
    for (const off of offs) {
      try {
        if (typeof off === "function")
          off();
      } catch {}
    }
    for (const handle of handles) {
      try {
        handle?.destroy?.();
      } catch {}
    }
  };
}

// src/shell.js
var TITLE_MEMORY = ENTRY_LABEL;
var NEED = { generation: "생성(generation)", chats: "채팅(chats)", chat_mutation: "메시지(chat_mutation)", characters: "캐릭터(characters)", interceptor: "기억 주입(interceptor)" };
function createShell(ctx, { link, getChatId, openMemory, isOpen, setFloatingButtonVisible = () => {}, doc = globalThis.document }) {
  let alive = true;
  const disposers = [];
  let info = null;
  let ext = null;
  let settingsRevision = 0, pendingSaves = 0;
  let settingsWrite = Promise.resolve();
  let chatInfo = null;
  let memRoot = null;
  let openEntry = openMemory;
  const el = (tag, attrs = {}, ...kids) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false)
        continue;
      if (k === "class")
        n.className = v;
      else if (k === "text")
        n.textContent = v;
      else if (k.startsWith("on"))
        n.addEventListener(k.slice(2), v);
      else
        n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat(Infinity))
      if (c !== null && c !== undefined && c !== false)
        n.append(typeof c === "object" && "nodeType" in c ? c : doc.createTextNode(String(c)));
    return n;
  };
  const toast = (m) => {
    try {
      ctx.ui?.showToast?.(m);
    } catch {}
  };
  const safe = async (fn, fallback = null) => {
    try {
      return await fn();
    } catch (e) {
      return fallback;
    }
  };
  const note = (e) => toast(String(e?.message || e || "요청을 처리하지 못했습니다."));
  async function refresh() {
    if (!alive)
      return;
    const revision = settingsRevision;
    info = await safe(() => link.call("GET", "ext/info"), info);
    const loaded = await safe(() => link.call("GET", "ext/settings"), ext);
    if (revision === settingsRevision && !pendingSaves)
      ext = loaded;
    const chatId = getChatId();
    chatInfo = chatId ? await safe(() => link.call("GET", `memory-module/chats/${encodeURIComponent(chatId)}`), null) : null;
    paint();
  }
  async function saveExt(patch) {
    const revision = ++settingsRevision;
    pendingSaves++;
    ext = { ...ext || {}, ...patch };
    paint();
    const write = settingsWrite = settingsWrite.catch(() => {}).then(() => link.call("POST", "ext/settings", patch));
    try {
      const r = await write;
      if (revision === settingsRevision)
        ext = { ...ext, ...r.settings };
    } catch (e) {
      note(e);
    } finally {
      pendingSaves--;
    }
    if (revision === settingsRevision)
      await refresh();
  }
  const missing = () => Object.entries(NEED).filter(([k]) => info && info.permissions && info.permissions[k] === false).map(([, l]) => l);
  const switchRow = (label, checked, onChange, hint) => el("div", { class: "am-card-row" }, el("div", { class: "am-row" }, el("label", {}, (() => {
    const c = el("input", { type: "checkbox" });
    c.checked = checked;
    c.addEventListener("change", () => onChange(c.checked));
    return c;
  })(), el("span", { text: label }))), hint ? el("div", { class: "am-hint", text: hint }) : null);
  const warn = () => missing().length ? el("p", { class: "am-warn", text: `허용되지 않은 권한: ${missing().join(", ")} — 루미버스의 확장 설정에서 허용해 주세요.` }) : null;
  function memoryCard() {
    const chatId = getChatId();
    const c = chatInfo;
    const stat = c ? el("div", { class: "am-stat" }, el("span", {}, "장면 ", el("b", { text: String(c.scenes?.count ?? 0) })), el("span", {}, "사실 ", el("b", { text: String(c.scenes?.facts ?? 0) })), el("span", {}, "열린 항목 ", el("b", { text: String(Object.values(c.summary?.open || {}).reduce((a, b) => a + b, 0)) })), el("span", {}, "정리 ", el("b", { text: c.job?.state === "running" || c.sceneJob?.state === "running" ? "진행 중" : c.job?.state === "error" ? "오류" : "쉬는 중" }))) : null;
    const budgetOptions = [4, 6, 8, 10].map((s) => el("option", { value: String(s * 1000), text: `${s}초`, ...Number(ext?.interceptorBudgetMs || 6000) === s * 1000 ? { selected: true } : {} }));
    const budget = el("select", { "aria-label": "기억 주입 시간 한도" }, budgetOptions);
    budget.addEventListener("change", () => saveExt({ interceptorBudgetMs: Number(budget.value) }));
    return el("div", { class: "am-tab" }, el("div", { class: "am-card" }, el("h2", { text: TITLE_MEMORY }), el("p", { text: "긴 RP를 장면·사실·미해결 장부로 정리해 두었다가 답변 직전에 프롬프트에 넣어 줘요." }), chatId ? c ? el("p", { class: "am-ok", text: c.enabled ? "이 방은 기억이 켜져 있어요." : "이 방은 기억이 꺼져 있어요." }) : el("p", { class: "am-hint", text: "이 방의 기억 상태를 읽지 못했어요. 권한을 확인해 주세요." }) : el("p", { class: "am-hint", text: "채팅을 열어 두면 그 방의 기억을 보여 줘요." }), stat, el("button", { class: "am-btn", type: "button", text: "기억 서재 열기", onclick: () => openEntry() }), chatId && c ? el("div", { class: "am-row" }, el("button", { class: "am-btn am-quiet", type: "button", text: c.enabled ? "이 방 끄기" : "이 방 켜기", onclick: () => toggleRoom() }), el("button", { class: "am-btn am-quiet", type: "button", text: "이어서 정리", onclick: () => continueRoom() })) : null), warn(), el("div", { class: "am-card" }, el("h2", { text: "설정" }), el("p", { class: "am-hint", text: ext?.windowInfo?.label || "창 크기 확인 중" }), switchRow("떠다니는 버튼 표시", ext?.floatingButton !== false, (v) => saveExt({ floatingButton: v }), "꺼도 입력창 메뉴의 기억 서재와 서랍의 기억 탭에서 열 수 있어요."), switchRow("프리셋에 자동으로 넣기", ext?.presetAutoInsert !== false, (v) => saveExt({ presetAutoInsert: v }), "내 Loom 프리셋에 \uD83D\uDCDA Memory 블록을 넣어요. 확장을 지우거나 끄기 전에 이 설정을 먼저 끄세요."), ext?.presetAutoInsertNote ? el("p", { class: "am-hint", text: ext.presetAutoInsertNote }) : null, switchRow("기억 서재 사용", ext ? ext.moduleMemory !== false : true, (v) => saveExt({ moduleMemory: v }), "끄면 어느 방에서도 기억을 넣지도, 갱신하지도 않아요."), switchRow("프롬프트에 자동으로 넣기", ext ? ext.autoInject !== false : true, (v) => saveExt({ autoInject: v }), `프리셋에 {{memory_ledger}} 매크로를 넣어 쓰면 이 칸을 꺼도 돼요. 매크로를 넣어 두면 그 자리의 내용이 최신으로 바뀌어요.`), el("label", { class: "am-field" }, "기억 주입에 쓸 수 있는 시간", budget), el("div", { class: "am-hint", text: "루미버스는 인터셉터를 기본 10초까지 기다려요. 회상은 이 시간을 넘기면 빠른 방식으로 대신해요." }), el("div", { class: "am-hint", text: "같은 {{memory_ledger}} 매크로를 쓰는 다른 기억 확장(예: LV-AnonMemory의 기억 서재)과 함께 켜지 마세요. 하나만 쓰거나 한쪽의 기억을 꺼 주세요." })));
  }
  function paint() {
    if (!alive)
      return;
    setFloatingButtonVisible(ext?.floatingButton !== false);
    if (memRoot)
      memRoot.replaceChildren(el("style", { text: STYLE }), memoryCard());
  }
  async function toggleRoom() {
    const chatId = getChatId();
    if (!chatId)
      return toast("먼저 채팅을 열어 주세요.");
    try {
      const on = !chatInfo?.enabled;
      await link.call("POST", `memory-module/chats/${encodeURIComponent(chatId)}/${on ? "enable" : "disable"}`, {});
      toast(on ? "이 방에서 기억을 켰어요. 처음이면 ‘이어서 정리’를 눌러 주세요." : "이 방의 기억을 껐어요.");
    } catch (e) {
      note(e);
    }
    await refresh();
  }
  async function continueRoom() {
    const chatId = getChatId();
    if (!chatId)
      return toast("먼저 채팅을 열어 주세요.");
    try {
      await link.call("POST", `memory-module/chats/${encodeURIComponent(chatId)}/start`, {});
      toast("기억 정리를 시작했어요.");
    } catch (e) {
      note(e);
    }
    await refresh();
  }
  disposers.push(addEntries({
    ctx,
    open: openMemory,
    isOpen,
    doc,
    mountTab(tab, press) {
      openEntry = press;
      memRoot = el("div", { class: "am-drawer" });
      tab.root.replaceChildren(memRoot);
      if (typeof tab.onActivate === "function")
        return tab.onActivate(async () => {
          await safe(() => link.call("POST", "ext/presets/sync"));
          await refresh();
        });
    }
  }));
  paint();
  refresh();
  disposers.push(link.onEvent((msg) => {
    if (msg.event !== "command")
      return;
    const chatId = getChatId();
    if (msg.chatId && chatId && msg.chatId !== chatId)
      return;
    if (msg.id === "open-memory")
      openMemory();
    else if (msg.id === "memory-continue")
      continueRoom();
    else if (msg.id === "memory-toggle")
      toggleRoom();
  }));
  return {
    refresh,
    paint,
    get info() {
      return info;
    },
    get chatInfo() {
      return chatInfo;
    },
    dispose() {
      alive = false;
      for (const d of disposers) {
        try {
          d();
        } catch {}
      }
    }
  };
}

// src/adapter/launcher.js
function setLauncherVisible(launcher, visible = true) {
  if (!launcher)
    return;
  launcher.hidden = !visible;
  if (visible)
    launcher.style.removeProperty("display");
  else
    launcher.style.setProperty("display", "none", "important");
}

// src/overlay-guard.js
var GUARD_CSS = `
:host{all:initial;position:fixed;top:0;right:0;z-index:2147483647;pointer-events:none;display:block}
button{pointer-events:auto;position:fixed;top:calc(env(safe-area-inset-top,0px) + 2px);right:calc(env(safe-area-inset-right,0px) + 6px);width:44px;height:44px;min-width:44px;min-height:44px;padding:0;margin:0;border-radius:50%;display:flex;align-items:center;justify-content:center;
  background:#1c1b29;color:#fff;border:2px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.55),0 4px 14px rgba(0,0,0,.45);cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation}
button:active{background:#000}
button:focus-visible{outline:3px solid #ffd54a;outline-offset:2px}
svg{width:22px;height:22px;display:block}
/* desktop with a mouse: the screens' own close button and Escape are enough */
@media (min-width:721px) and (hover:hover){button{display:none}}
`;
var ICON2 = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
function createOverlayGuard({ doc = globalThis.document, win = globalThis.window } = {}) {
  const stack = [];
  let host = null, btn = null, ignoreAt = 0, seq = 0;
  const mark = "__amOverlay";
  const ensureButton = () => {
    if (host)
      return;
    host = doc.createElement("div");
    host.id = "am-overlay-guard";
    const root = host.attachShadow({ mode: "open" });
    const st = doc.createElement("style");
    st.textContent = GUARD_CSS;
    btn = doc.createElement("button");
    btn.type = "button";
    btn.innerHTML = ICON2;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeTop();
    });
    root.append(st, btn);
  };
  const paint = () => {
    if (!stack.length) {
      if (host)
        host.remove();
      return;
    }
    ensureButton();
    const top = stack[stack.length - 1];
    btn.setAttribute("aria-label", top.label);
    btn.title = top.label;
    doc.documentElement.append(host);
  };
  function closeTop() {
    const top = stack[stack.length - 1];
    if (top) {
      try {
        top.close();
      } catch {}
    }
  }
  const onPop = () => {
    if (ignoreAt && Date.now() - ignoreAt < 700) {
      ignoreAt = 0;
      return;
    }
    ignoreAt = 0;
    const top = stack[stack.length - 1];
    if (!top)
      return;
    top.pushed = false;
    try {
      top.close();
    } catch {}
  };
  const onKey = (e) => {
    if (e.key !== "Escape" || e.defaultPrevented)
      return;
    const top = stack[stack.length - 1];
    if (top && top.escape) {
      try {
        top.close();
      } catch {}
    }
  };
  win.addEventListener("popstate", onPop);
  win.addEventListener("keydown", onKey);
  return {
    register({ label, close, escape = false }) {
      const entry = { id: ++seq, label, close, escape, pushed: false };
      return {
        sync(open) {
          const at = stack.indexOf(entry);
          if (open && at < 0) {
            stack.push(entry);
            try {
              win.history.pushState({ [mark]: entry.id }, "");
              entry.pushed = true;
            } catch {}
          } else if (open && at >= 0 && at !== stack.length - 1) {
            stack.push(...stack.splice(at, 1));
          } else if (!open && at >= 0) {
            stack.splice(at, 1);
            if (entry.pushed) {
              entry.pushed = false;
              try {
                if (win.history.state && win.history.state[mark] === entry.id) {
                  ignoreAt = Date.now();
                  win.history.back();
                }
              } catch {}
            }
          }
          paint();
        }
      };
    },
    isOpen: () => stack.length > 0,
    dispose() {
      win.removeEventListener("popstate", onPop);
      win.removeEventListener("keydown", onKey);
      stack.length = 0;
      if (host)
        host.remove();
    }
  };
}

// src/common/host-settings.js
var SETTINGS_URL = "/api/v1/settings";
function attachSummarizationFrontend(ctx, { fetch: fetchSetting = globalThis.fetch, timeoutMs = 750 } = {}) {
  const controllers = new Set;
  let alive = true;
  const off = ctx.onBackendMessage(async (msg) => {
    if (msg?.event !== "memory-read-summarization" || typeof msg.id !== "string")
      return;
    const controller = new AbortController;
    controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let value = null;
    try {
      const response = await fetchSetting(SETTINGS_URL, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal
      });
      if (response.ok) {
        const list = await response.json();
        if (Array.isArray(list)) {
          const setting = list.find((row) => row?.key === "summarization")?.value ?? {};
          if (setting && typeof setting === "object")
            value = {
              messageLimitEnabled: setting.messageLimitEnabled,
              messageLimitCount: setting.messageLimitCount
            };
        }
      }
    } catch {} finally {
      clearTimeout(timer);
      controllers.delete(controller);
    }
    if (alive) {
      try {
        ctx.sendToBackend({ type: "memory-summarization-result", id: msg.id, ok: value !== null, value });
      } catch {}
    }
  });
  return () => {
    alive = false;
    off?.();
    for (const c of controllers)
      c.abort();
    controllers.clear();
  };
}

// src/common/preset-status.js
var PRESET_STATUS_REQUEST = "memory-preset-status";
function attachPresetStatusFrontend(ctx, { fetch: read = globalThis.fetch, timeoutMs = 1000 } = {}) {
  let alive = true;
  const controllers = new Set;
  const off = ctx.onBackendMessage(async (msg) => {
    if (msg?.event === "memory-preset-connect") {
      try {
        ctx.sendToBackend({ type: "memory-preset-ready" });
      } catch {}
      return;
    }
    if (msg?.event !== PRESET_STATUS_REQUEST || typeof msg.id !== "string")
      return;
    const controller = new AbortController;
    controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let status = null;
    try {
      const get = async (url) => {
        const r = await read(url, { method: "GET", credentials: "same-origin", cache: "no-store", signal: controller.signal });
        if (!r.ok)
          throw Error("status unavailable");
        return r.json();
      };
      const [extensions, catalog] = await Promise.all([get("/api/v1/spindle"), get("/api/v1/macros")]);
      if (!Array.isArray(extensions.extensions) || !Array.isArray(catalog.categories))
        throw Error("invalid status");
      status = {
        enabled: extensions.extensions.some((e) => e.identifier === "anon_memory_lv" && e.enabled === true),
        otherEnabled: extensions.extensions.some((e) => e.identifier === "memory_autoinject_lv" && e.enabled === true),
        macroRegistered: catalog.categories.some((c) => c.category === "extension:anon_memory_lv" && c.macros?.some((m) => m.name === "memory_ledger"))
      };
    } catch {} finally {
      clearTimeout(timer);
      controllers.delete(controller);
    }
    if (alive) {
      try {
        ctx.sendToBackend({ type: PRESET_STATUS_REQUEST, id: msg.id, status });
      } catch {}
    }
  });
  ctx.sendToBackend({ type: "memory-preset-ready" });
  return () => {
    alive = false;
    off?.();
    for (const c of controllers)
      c.abort();
  };
}

// src/memory/ui/runtime.generated.js
function mountMemory(marinara, LV) {
  const VERSION = "1.6.0-lv.5-v2";
  const UI_CSS = `:host{all:initial;color:#34374b;font:14px/1.65 "Pretendard","Noto Sans KR",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;--im-accent:#7777c8;--im-ink:#34374b;--im-muted:#8e91a6;--im-line:#e9e9f2;--im-paper:#fff;--im-canvas:#f5f5fb;--im-soft:#eeeefa}
*{box-sizing:border-box}button,input,select,textarea{font:inherit}button{cursor:pointer;color:inherit;border:1px solid var(--im-line);background:var(--im-paper);padding:9px 14px;border-radius:11px;transition:background .15s,transform .15s,box-shadow .15s}button:hover{background:var(--im-soft)}button:disabled{opacity:.45;cursor:default}button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #aaa7e5;outline-offset:3px}.icon{width:19px;height:19px;flex:none;display:inline-block;vertical-align:middle}#launch{position:fixed;right:20px;bottom:126px;z-index:2147483600;display:flex;align-items:center;gap:8px;color:#fff;background:#7777c8;border:0;border-radius:24px;padding:11px 19px;box-shadow:0 7px 20px #7777c84d}#backdrop{position:fixed;inset:0;background:#20233654;z-index:2147483601}#panel{position:fixed;z-index:2147483602;left:50%;top:50%;transform:translate(-50%,-50%);width:min(1320px,96vw);height:min(900px,91vh);display:grid;grid-template-columns:192px minmax(0,1fr) 224px;background:var(--im-paper);border-radius:26px;box-shadow:0 25px 100px #25254435;overflow:hidden}#panel[hidden],[hidden]{display:none!important}
.sidebar{display:flex;flex-direction:column;padding:30px 18px 20px;border-right:1px solid var(--im-line);min-width:0}.brand{display:flex;align-items:center;gap:10px;padding:0 12px 30px;color:var(--im-accent);font-size:18px;font-weight:750;letter-spacing:-.8px}.brand .icon{width:27px;height:27px}.brand small{display:block;white-space:nowrap;font:7px/1.8 ui-monospace,monospace;letter-spacing:1.3px;color:#a8a6bd}.nav-label{font-size:9px;letter-spacing:1.8px;color:#b2b1c2;padding:13px 14px 9px}nav{display:flex;flex-direction:column;gap:6px}nav button{display:flex;gap:11px;align-items:center;border:0;background:transparent;text-align:left;font-size:12px;padding:11px 13px;border-radius:10px;color:#9291aa}nav button.selected{background:#eeeeFA;color:#6d69b4;font-weight:700}nav button .icon{width:17px;height:17px}.side-bottom{margin-top:auto;padding-top:26px;display:grid;gap:10px}.side-bottom button{font-size:11px;border:0;display:flex;align-items:center;gap:8px;background:#f7f7fb}.side-bottom small{font-size:9px;color:#b0aec0;padding-left:10px}
.workspace{min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--im-canvas)}.topbar{min-height:84px;display:flex;gap:14px;align-items:center;padding:20px 30px}.crumb{font-size:11px;color:#a2a0b6;flex:1}.crumb b{color:#636178;font-weight:500}.global-search{display:flex;align-items:center;gap:7px;border:1px solid #e8e7f2;background:#fff9;padding:6px 7px 6px 12px;border-radius:30px;width:min(225px,44%)}.global-search input{border:0!important;background:transparent!important;outline:0;width:100%;min-width:0;font-size:10px!important;padding:0!important}.global-search button{padding:5px;border-radius:50%;border:0;background:#7a77c9;color:#fff;line-height:0}.global-search .icon{width:14px;height:14px}.close{border:0;background:transparent;padding:7px;line-height:0;color:#a5a1b5}.close:hover{background:#eae9f4}#status{font-size:10px;color:#a09cb4;padding:0 30px 5px;min-height:20px}#error{margin:0 28px 12px;padding:12px 14px;border-radius:12px;background:#fff0e7;color:#995c42;font-size:12px;white-space:pre-wrap}#content{padding:8px 30px 32px;overflow:auto;overscroll-behavior:contain;flex:1;min-height:0;scrollbar-width:thin;scrollbar-color:#dad7e9 transparent}.eyebrow{font:9px ui-monospace,monospace;letter-spacing:2.2px;color:#a9a5bc;text-transform:uppercase;margin:4px 0 8px}h1{font-size:25px;line-height:1.4;letter-spacing:-1.1px;margin:0 0 10px;font-weight:740}h2,h3{font-size:14px;letter-spacing:-.35px;margin:20px 0 12px;font-weight:700}h4{margin:0;font-size:13px}p{margin:8px 0 14px;overflow-wrap:anywhere}.intro{font-size:11px;color:#9995ac;line-height:1.85;margin-bottom:25px}.section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:24px 0 15px}.section-head h2,.section-head h3{margin:0}.section-head>small{font-size:10px;color:var(--im-muted)}small{color:var(--im-muted);font-size:10px;overflow-wrap:anywhere}.buttons{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}.primary{background:var(--im-accent)!important;border-color:var(--im-accent)!important;color:#fff!important;box-shadow:0 4px 10px #7777c824}.ghost{border:0;background:transparent;padding:6px 9px;font-size:10px;color:#9390aa}.recall-marks{display:inline-flex;gap:4px;margin-left:auto}.mark-button.is-on{background:var(--im-soft);color:var(--im-accent);font-weight:700}.reason-list{display:grid;gap:6px}.reason-row{display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--im-line);border-radius:10px}.reason-row .row-main{display:grid;gap:3px;min-width:0;flex:1}.reason-chips{display:flex;gap:4px;flex-wrap:wrap}.pill{display:inline-flex;gap:4px;align-items:center;background:var(--im-soft);color:#7e76b4;border-radius:30px;padding:3px 9px;font-size:9px;white-space:nowrap}.pill.green{background:#eaf4ef;color:#68957a}.pill.neutral{background:#efeff4;color:#9693a6}
.folder-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:17px;margin:36px 0 26px}.folder-card{position:relative;border:0;text-align:left;min-height:155px;padding:23px 18px 17px;border-radius:0 16px 16px 16px;box-shadow:0 8px 25px #30305b08;background:#fff;display:flex;flex-direction:column;align-items:flex-start;isolation:isolate}.folder-card:before{content:"";position:absolute;top:-12px;left:0;width:52%;height:26px;background:inherit;border-radius:11px 12px 0 0;z-index:-1}.folder-card.purple{background:#7a78c7;color:#fff}.folder-card.cream{background:#eee8db}.folder-card:hover{transform:translateY(-3px);background:#f0eff9}.folder-card.purple:hover{background:#706dc0}.folder-card.cream:hover{background:#e8e0ce}.folder-card .icon{width:23px;height:23px;opacity:.7;margin-bottom:16px}.folder-card small{font-size:8px;letter-spacing:1.3px;color:inherit;opacity:.55}.folder-card strong{font-size:13px;line-height:1.6;margin:5px 0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.folder-card span:last-child{margin-top:auto;font-size:9px;opacity:.7}.welcome-strip{display:flex;align-items:center;justify-content:space-between;gap:18px;background:#fff;padding:15px 18px;border-radius:13px;margin:20px 0;font-size:11px;color:#8e88a6}.welcome-strip b{display:block;color:#625d7c;font-size:12px;margin-bottom:4px}
.file-shelf{display:flex;gap:0;overflow-x:auto;overflow-y:hidden;padding:12px 6px 18px 0;min-height:225px;scrollbar-width:thin}.file-index{flex:1 0 115px;position:relative;min-width:115px;max-width:210px;min-height:215px;margin-left:-13px;padding:28px 15px 20px 29px;text-align:left;border:0;border-radius:0 11px 7px 0;box-shadow:-4px 0 10px #2c2a321c;background:linear-gradient(96deg,#ffffff18,transparent 30%),repeating-linear-gradient(0deg,#ffffff08 0,#ffffff08 1px,#00000003 1px,#00000003 3px),#e5e0d0;isolation:isolate;color:#4e5044;transition:transform .18s;overflow:visible}.file-index:first-child{margin-left:0}.file-index:before{content:"";position:absolute;top:-10px;left:0;width:82%;height:24px;z-index:-1;background:inherit;border-radius:6px 11px 0 0}.file-index:nth-child(4n+2){background-color:#bfc4ca;color:#3f4653}.file-index:nth-child(4n+3){background-color:#c6b49b;color:#55432e}.file-index:nth-child(4n+4){background-color:#aeb8aa;color:#344b40}.file-index.is-current{background-color:#8481b5;color:#fff}.file-index:hover,.file-index.is-selected{transform:translateY(-7px);z-index:4}.file-index.is-selected{box-shadow:-4px 0 12px #35305422,inset 0 0 0 1px #6f6a9a55}.file-code{font:8px ui-monospace,monospace;letter-spacing:1.1px;opacity:.68}.file-index h3{font-size:16px;line-height:1.55;font-weight:650;margin:20px 0 12px;word-break:keep-all;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}.file-index .file-spine{position:absolute;left:8px;top:40px;writing-mode:vertical-rl;font:8px ui-monospace,monospace;letter-spacing:1.8px;opacity:.48}.file-index .file-foot{position:absolute;bottom:18px;left:29px;right:12px;font-size:9px;border-top:1px solid #0000001a;padding-top:10px;display:flex;justify-content:space-between}.file-index .barcode{height:14px;width:43px;margin-top:15px;opacity:.35;background:repeating-linear-gradient(90deg,currentColor 0,currentColor 1px,transparent 1px,transparent 3px,currentColor 3px,currentColor 5px,transparent 5px,transparent 7px)}
.paper{background:var(--im-paper);border:1px solid #eeeef5;border-radius:15px;padding:20px;margin:16px 0}.paper h3:first-child{margin-top:0}.paper .hint{font-size:11px;color:#9993ac;line-height:1.8}.paper-toolbar{display:flex;align-items:center;justify-content:space-between;gap:14px}.paper-toolbar h2{margin:0}.editor-grid{display:grid;grid-template-columns:1fr 1fr;gap:15px}.editor-grid .paper{margin:0}.note{background:#eeeefa;border:1px solid #e4e2f2;border-radius:12px;padding:14px 16px;font-size:11px;color:#827a9c;line-height:1.85}.event-row{border-bottom:1px solid #efedf5;background:transparent}.event-row:last-child{border-bottom:0}.event-row>summary{list-style:none;cursor:pointer;padding:16px 0;display:flex;align-items:center;gap:12px}.event-row>summary::-webkit-details-marker{display:none}.event-no{font:10px ui-monospace,monospace;color:#a6a0bc;min-width:24px}.event-main{min-width:0;flex:1}.event-main b{font-size:12px;font-weight:600;display:block}.event-main small{font-size:9px;display:block;margin-top:3px}.event-body{padding:0 0 16px 36px;font-size:12px}.fact-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px 24px}.fact-grid .wide{grid-column:1/-1}.fact-grid label{padding:0;color:#aba4bd;font-size:9px}.fact-grid p{color:#615b73;font-size:12px;margin:5px 0 0;white-space:pre-wrap}.quote-card{border-left:2px solid #c3bde2;margin:15px 0;padding:2px 14px}.quote-card blockquote{margin:6px 0;font-size:13px;color:#665a83;white-space:pre-wrap}.quote-card small{font-size:9px}.empty{padding:35px 20px;text-align:center;color:#aaa3b8;font-size:12px}.empty .icon{display:block;margin:0 auto 10px;width:30px;height:30px;opacity:.5}
label{display:block;font-size:11px;color:#777187;margin:12px 0 6px}input:not([type=checkbox]),textarea,select{width:100%;background:#fafafe;color:#575167;border:1px solid #e5e1ef;border-radius:9px;padding:10px 11px;outline:none;font-size:12px}input[type=checkbox]{accent-color:var(--im-accent);vertical-align:middle;width:15px;height:15px;margin-right:7px}textarea{min-height:180px;resize:vertical;line-height:1.85}textarea.event-field{min-height:88px}#eventEditor textarea[data-q]{min-height:90px}#eventEditor article{background:#faf9fd;padding:17px;border:1px solid #ebe6f2;border-radius:12px;margin:15px 0}.form-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 15px}.form-grid .full{grid-column:1/-1}.setting-switch{display:flex;align-items:center;justify-content:space-between;padding:12px 0;border-bottom:1px solid #f0eef5;margin:0}.setting-switch span{font-size:12px}.setting-switch small{display:block;margin-top:3px;font-size:10px}.setting-switch input{order:2;margin:0}.check-row{display:flex;gap:8px;border-top:1px solid #f0eef5;padding:13px 0;margin:0}.check-row span{min-width:0}.check-row b{font-size:12px;color:#6d657e}.check-row small{display:block;font-size:10px;margin-top:4px;line-height:1.75}.check-row input{flex:none;margin-top:3px}.range-preview{border:1px solid #e7e3f1;border-radius:10px;margin:15px 0;padding:13px}.range-preview p{font-size:11px;margin:6px 0}.range-preview .snippet{color:#aaa0b4;font-size:10px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.import-preview{max-height:350px;overflow:auto}.metric-row{display:flex;gap:12px}.metric{flex:1;padding:16px;background:#fff;border-radius:12px}.metric strong{display:block;font-size:22px;font-weight:500;color:#7870b5}.metric small{font-size:10px}pre{font:10px/1.8 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;background:#f8f6fc;border-radius:10px;padding:15px;color:#82778d}details>summary{cursor:pointer;color:#8e83a0;font-size:11px;padding:10px 0}#records>article{padding:16px 0;border-bottom:1px solid #ece8f2}#records>article>b{font-size:12px}#records>article>p{font-size:12px;color:#82768d}#records>article>small{display:block}#records blockquote{border-left:2px solid #cbc0e2;margin:12px 0;padding:5px 13px;font-size:12px}
.inspector{padding:30px 22px;border-left:1px solid var(--im-line);overflow:auto}.rail-title{font-size:12px;font-weight:650;margin:7px 0 20px}.rail-stat{display:flex;align-items:center;gap:12px;background:#f5f4fa;border-radius:14px;padding:15px 12px;margin:11px 0}.rail-stat b{width:46px;height:46px;display:grid;place-items:center;border:1px solid #c9c4e9;border-radius:50%;color:#8178ba;font-size:16px;font-weight:500;flex:none}.rail-stat small{font-size:10px;line-height:1.8;color:#9c92ac}.rail-divider{height:1px;background:#efebf4;margin:24px 0}.rail-note h3{font-size:12px;line-height:1.8;margin:0 0 8px}.rail-note p{font-size:10px;color:#a296af;line-height:1.9}.rail-note .icon{color:#9c91c8;width:28px;height:28px;margin-bottom:10px}.rail-folder{height:90px;background:linear-gradient(135deg,#eeeafa,#e7e3f4);border-radius:10px;position:relative;margin:24px 4px;color:#a59ac6;display:grid;place-items:center}.rail-folder:before{content:"";position:absolute;top:-10px;left:0;width:55%;height:20px;background:#eeeafa;border-radius:8px}.rail-folder .icon{width:42px;height:42px}.room-label{font-size:11px;color:#82778e;margin:12px 0;overflow-wrap:anywhere}.rail-footer{font-size:9px;color:#b9aec1;line-height:1.9;margin-top:28px}
@media(max-width:1120px){#panel{grid-template-columns:174px minmax(0,1fr)}.inspector{display:none}.sidebar{padding-left:12px;padding-right:12px}}@media(max-width:720px){#panel{inset:0;left:0;top:0;transform:none;width:100%;height:100dvh;border-radius:0;grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr)}.sidebar{padding:14px 14px 0;border:0;display:block;overflow:clip}.brand{padding:0 4px 10px;font-size:16px}.brand small,.nav-label,.side-bottom{display:none}.sidebar nav{flex-direction:row;overflow-x:auto;gap:3px;padding-bottom:10px;scrollbar-width:none}.sidebar nav button{flex:none;font-size:10px;padding:8px 9px;gap:6px}.sidebar nav .icon{width:14px;height:14px}.topbar{min-height:60px;padding:12px 18px;gap:9px}.crumb{font-size:10px}.global-search{width:42%;padding-left:9px}.global-search input{font-size:16px!important}#content{padding:6px 18px 25px}#status{padding:0 18px 6px}#error{margin:0 16px 10px}.editor-grid{grid-template-columns:1fr}.folder-grid{gap:10px;margin-top:28px}.folder-card{padding:17px 11px 12px;min-height:143px}.folder-card strong{font-size:11px}.folder-card .icon{width:20px;height:20px;margin-bottom:12px}.folder-card small{font-size:7px}.file-index{min-width:115px;max-width:170px;flex:0 0 134px}.welcome-strip{padding:13px;gap:9px;font-size:10px}.welcome-strip button{flex:none;font-size:10px}.form-grid{grid-template-columns:1fr}.form-grid .full{grid-column:auto}input:not([type=checkbox]),select,textarea{font-size:16px!important}.paper{padding:16px}.fact-grid{grid-template-columns:1fr}.fact-grid .wide{grid-column:auto}.event-body{padding-left:0}.event-row>summary{gap:8px}.paper-toolbar{align-items:flex-start}.paper-toolbar .buttons{justify-content:flex-end}.metric-row{gap:7px}.metric{padding:12px}.metric strong{font-size:19px}h1{font-size:23px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
/* v0.5 — calm controls, readable editors, complete light/dark surfaces */
:host{--im-ink:#37354a;--im-muted:#757086;--im-line:#e4e1ed;--im-paper:#fff;--im-canvas:#f5f4fa;--im-soft:#efedf8;--im-accent:#7770b8;--im-accent-hover:#665da6;--im-accent-active:#554c92;--im-field:#faf9fd;--im-field-border:#ded9e9;--im-subtle:#f4f2f9;--im-selected:#eae6f7;color:var(--im-ink);color-scheme:light}
:host([data-theme=dark]){--im-ink:#e8e5f2;--im-muted:#afa8c1;--im-line:#3b354b;--im-paper:#252130;--im-canvas:#1c1925;--im-soft:#393246;--im-accent:#aaa0e3;--im-accent-hover:#bcb2f1;--im-accent-active:#c9c0f8;--im-field:#211d2a;--im-field-border:#4a425d;--im-subtle:#2d273a;--im-selected:#3e3456;color-scheme:dark}
button{font-weight:550;transition:background-color .16s,border-color .16s,color .16s,box-shadow .16s; -webkit-tap-highlight-color:transparent;touch-action:manipulation}
button:not(:disabled):hover{background-color:var(--im-selected);border-color:#b8aed5;color:var(--im-ink);box-shadow:0 2px 7px #5a487512}
button:not(:disabled):active{background-color:var(--im-soft);border-color:var(--im-accent);box-shadow:inset 0 1px 3px #30233d25;color:var(--im-accent-active)}
button:disabled{opacity:.48;box-shadow:none}
.primary:not(:disabled):hover{background:var(--im-accent-hover)!important;border-color:var(--im-accent-hover)!important;color:#fff!important;box-shadow:0 4px 12px #5d4e9c30}
.primary:not(:disabled):active{background:var(--im-accent-active)!important;border-color:var(--im-accent-active)!important;box-shadow:inset 0 2px 5px #28194336}
:host([data-theme=dark]) .primary{color:#20192f!important}
:host([data-theme=dark]) .primary:not(:disabled):hover{color:#20192f!important}
button:focus-visible,input:focus-visible,textarea:focus-visible,select:focus-visible,summary:focus-visible{outline:2px solid var(--im-accent);outline-offset:3px}
nav button{color:var(--im-muted)}nav button.selected{background:var(--im-selected);color:var(--im-accent)}nav button:not(:disabled):active{background:var(--im-soft)}
.side-bottom button{background:var(--im-subtle)}.side-bottom small,.brand small,.nav-label,.eyebrow,.crumb,#status{color:var(--im-muted)}.crumb b{color:var(--im-ink)}
.topbar{gap:10px}.global-search{background:var(--im-paper);border-color:var(--im-line)}.global-search button:not(:disabled):hover{background:var(--im-accent-hover);color:#fff}.close{color:var(--im-muted)}
.theme-toggle{border:1px solid var(--im-line);background:var(--im-paper);color:var(--im-accent);width:34px;height:34px;flex:none;padding:0;display:grid;place-items:center;font:22px/1 system-ui;border-radius:11px}
#launch:hover{background:var(--im-accent-hover);color:#fff}#launch:active{background:var(--im-accent-active);color:#fff}
.intro,.paper .hint,.ghost,.empty,details>summary,.room-label{color:var(--im-muted)}.intro{font-size:12px}.paper{border-color:var(--im-line)}
.note{background:var(--im-soft);border-color:var(--im-line);color:var(--im-muted)}
label{color:var(--im-muted)}input:not([type=checkbox]),textarea,select{background:var(--im-field);border-color:var(--im-field-border);color:var(--im-ink)}input::placeholder,textarea::placeholder{color:var(--im-muted);opacity:.85}
input[type=checkbox]{appearance:none;-webkit-appearance:none;display:inline-block;width:38px;height:22px;min-width:38px;flex:none;border:1px solid #bdb6cb;border-radius:30px;background:#d4cfdf;position:relative;vertical-align:middle;cursor:pointer;margin:0;transition:background-color .18s,border-color .18s;outline-offset:4px}
input[type=checkbox]:before{content:"";position:absolute;width:16px;height:16px;top:2px;left:2px;border-radius:50%;background:#fff;box-shadow:0 1px 3px #30293d30;transition:transform .18s}
input[type=checkbox]:checked{background:var(--im-accent);border-color:var(--im-accent)}input[type=checkbox]:checked:before{transform:translateX(16px)}input[type=checkbox]:hover{border-color:var(--im-accent);box-shadow:0 0 0 3px #9486bd1c}input[type=checkbox]:active:before{width:18px}input[type=checkbox]:checked:active:before{transform:translateX(14px)}
:host([data-theme=dark]) input[type=checkbox]{background:#4a435a;border-color:#6c627d}:host([data-theme=dark]) input[type=checkbox]:checked{background:var(--im-accent);border-color:var(--im-accent)}
.setting-switch,.check-row{border-color:var(--im-line)}.setting-switch{gap:20px}.setting-switch input{align-self:center}.check-row{align-items:flex-start;gap:13px}.check-row input{margin-top:3px}.check-row b{color:var(--im-ink)}
.room-switch{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;font-size:10px;margin:0}.room-switch input{width:34px;min-width:34px;height:20px}.room-switch input:before{width:14px;height:14px}.room-switch input:checked:before{transform:translateX(14px)}
.folder-card{background:var(--im-paper)}.folder-card:not(:disabled):hover{transform:none;background:var(--im-soft)}.folder-card.purple:not(:disabled):hover{background:#6c64b3;color:#fff}.folder-card.cream:not(:disabled):hover{background:#e5dccb;color:#554a37}.folder-card:not(:disabled):active{box-shadow:inset 0 2px 6px #30233d20}.folder-card.purple:active{background:#5c549f!important}
.file-index:not(:disabled):hover{background-color:#d8d1be;color:#4e5044;border-color:transparent;box-shadow:-4px 0 13px #28202b2e}.file-index.is-current:not(:disabled):hover{background-color:#726aab;color:#fff}.file-index:not(:disabled):active{filter:brightness(.92);color:inherit}
.welcome-strip{background:var(--im-paper);color:var(--im-muted)}.welcome-strip b{color:var(--im-ink)}.metric{background:var(--im-paper)}.metric strong{color:var(--im-accent)}
.event-row,#records>article{border-color:var(--im-line)}.event-no,.fact-grid label,.rail-footer{color:var(--im-muted)}.fact-grid p,.quote-card blockquote,#records>article>p{color:var(--im-ink)}.event-row>summary:hover{background:var(--im-soft);border-radius:9px}.event-row>summary{transition:background .15s}
#eventEditor article,pre{background:var(--im-field);border-color:var(--im-line);color:var(--im-ink)}.range-preview{border-color:var(--im-line)}.range-preview .snippet{color:var(--im-muted)}
.rail-stat{background:var(--im-subtle)}.rail-stat b{border-color:var(--im-field-border);color:var(--im-accent)}.rail-stat small,.rail-note p{color:var(--im-muted)}.rail-divider{background:var(--im-line)}
.editor-grid{grid-template-columns:1fr;gap:22px}.memory-editor{padding:0;overflow:hidden;border:1px solid var(--im-line);border-radius:18px;box-shadow:0 4px 18px #42325606}.editor-heading{display:flex;align-items:center;gap:13px;padding:23px 24px 18px}.editor-number{display:grid;place-items:center;width:37px;height:37px;flex:none;border-radius:12px;background:var(--im-soft);color:var(--im-accent);font:12px ui-monospace,monospace}.editor-heading>div{min-width:0;flex:1}.editor-heading h2{font-size:16px;margin:0 0 4px;color:var(--im-ink)}.editor-heading .hint{margin:0;font-size:12px;line-height:1.7}.editor-heading .pill{font-size:9px;background:var(--im-soft);color:var(--im-accent)}.editor-surface{margin:0 24px;border:1px solid var(--im-field-border);border-radius:12px;background:var(--im-field);overflow:hidden}.editor-surface:focus-within{border-color:var(--im-accent);box-shadow:0 0 0 3px #9686c017}.editor-surface textarea{display:block;min-height:320px;max-height:70vh;border:0!important;border-radius:0;background:transparent;padding:20px 22px;color:var(--im-ink);font-size:14px;line-height:2;letter-spacing:.02em;word-break:normal;overflow-wrap:anywhere;tab-size:2;resize:vertical}.editor-surface textarea:focus-visible{outline:0}.editor-meta{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:12px 25px 18px;font-size:10px;color:var(--im-muted)}.editor-actions{align-items:center;margin:23px 0 15px}.editor-actions small{flex-basis:100%}
:host([data-theme=dark]) #backdrop{background:#0c0913a8}:host([data-theme=dark]) #panel{box-shadow:0 24px 100px #0008}:host([data-theme=dark]) #error{background:#49302e;color:#ffc4ad}
:host([data-theme=dark]) .folder-card.cream{background:#453e33;color:#e4d6bc}:host([data-theme=dark]) .folder-card.cream:hover{background:#514734;color:#f3e4c8}:host([data-theme=dark]) .folder-card.purple{background:#62568f}
:host([data-theme=dark]) .pill.neutral{background:#393342;color:#bcb3cc}:host([data-theme=dark]) .pill.green{background:#293d37;color:#aed5bd}:host([data-theme=dark]) .pill{background:var(--im-soft);color:var(--im-accent)}
:host([data-theme=dark]) .file-index{background-color:#6a6252;color:#f0e7d6}:host([data-theme=dark]) .file-index:nth-child(4n+2){background-color:#515b6b;color:#e3e9f1}:host([data-theme=dark]) .file-index:nth-child(4n+3){background-color:#725d49;color:#f1e3d2}:host([data-theme=dark]) .file-index:nth-child(4n+4){background-color:#4f6457;color:#e2ede5}:host([data-theme=dark]) .file-index.is-current{background-color:#6f6099;color:#fff}:host([data-theme=dark]) .file-index:hover{filter:brightness(1.12)}
:host([data-theme=dark]) .rail-folder{background:linear-gradient(135deg,#393149,#30293e);color:#a99ac6}:host([data-theme=dark]) .rail-folder:before{background:#393149}
@media(max-width:720px){.topbar{gap:7px}.crumb{max-width:34%;line-height:1.7}.global-search{flex:1;width:auto;min-width:0}.theme-toggle{width:30px;height:30px;font-size:20px;border-radius:9px}.close{padding:4px}.editor-heading{padding:18px 16px 14px;gap:10px;flex-wrap:wrap}.editor-heading h2{font-size:15px}.editor-heading .hint{font-size:11px}.editor-heading .pill{margin-left:47px}.editor-surface{margin:0 14px}.editor-surface textarea{padding:16px;min-height:300px;line-height:1.95}.editor-meta{padding:12px 16px 16px;display:grid;gap:4px}.memory-editor{padding:0}.editor-grid{gap:16px}.room-switch{display:none}}

/* v0.5.1 — namespaced colors isolate the host theme; filled hover states. */
:host{--im-ink:#302c40;--im-muted:#655e75;--im-line:#d8d2e4;--im-accent:#6b5aa8;--im-accent-hover:#584591;--im-accent-active:#483578;--im-field-border:#c9bfdc;--im-button-hover:#ddd4f1;--im-button-active:#c9bce7}
:host([data-theme=dark]){--im-ink:#f0ebfa;--im-muted:#c4bcd5;--im-line:#51465f;--im-accent:#b8a7ed;--im-accent-hover:#cebcff;--im-accent-active:#dfd0ff;--im-field-border:#6b5b80;--im-button-hover:#594774;--im-button-active:#70558d}
#panel{color:var(--im-ink)}
button{color:var(--im-ink)}
button:not(:disabled):hover{background:var(--im-button-hover);border-color:var(--im-accent);color:var(--im-ink);box-shadow:0 2px 8px #3b255218}
button:not(:disabled):active{background:var(--im-button-active);border-color:var(--im-accent);color:var(--im-ink);box-shadow:inset 0 2px 4px #25153525}
.primary:not(:disabled):hover{background:var(--im-accent-hover)!important;color:#fff!important}.primary:not(:disabled):active{background:var(--im-accent-active)!important;color:#fff!important}
:host([data-theme=dark]) .primary,:host([data-theme=dark]) .primary:not(:disabled):hover,:host([data-theme=dark]) .primary:not(:disabled):active{color:#21172f!important}
nav button.selected{color:var(--im-accent);background:var(--im-selected)}nav button:not(:disabled):hover,nav button.selected:not(:disabled):hover{background:var(--im-button-hover);color:var(--im-ink)}nav button:not(:disabled):active{background:var(--im-button-active);color:var(--im-ink)}
.side-bottom button:not(:disabled):hover,.ghost:not(:disabled):hover,.close:not(:disabled):hover,.theme-toggle:not(:disabled):hover{background:var(--im-button-hover);color:var(--im-ink)}
.file-index:not(:disabled):hover,.folder-card:not(:disabled):hover,.folder-card.cream:not(:disabled):hover{background:var(--im-button-hover);color:var(--im-ink)}.file-index.is-current:not(:disabled):hover,.folder-card.purple:not(:disabled):hover{background:var(--im-accent-hover);color:#fff}
.file-index:not(:disabled):active,.folder-card:not(:disabled):active{background:var(--im-button-active)!important;color:var(--im-ink);filter:none}
:host([data-theme=dark]) .file-index:not(:disabled):hover,:host([data-theme=dark]) .folder-card.cream:not(:disabled):hover{background:var(--im-button-hover);color:var(--im-ink);filter:none}
:host([data-theme=dark]) .file-index.is-current:not(:disabled):hover{background:#8570b3;color:#fff}
.brand{color:var(--im-accent)}.pill{color:var(--im-accent)}.pill.neutral{color:var(--im-muted)}.rail-stat small,.rail-footer,.rail-note p{color:var(--im-muted)}.folder-card small{opacity:.85}.folder-card span:last-child{opacity:.9}.file-code{opacity:.9}.file-index .file-spine{opacity:.75}
input::placeholder,textarea::placeholder{color:var(--im-muted);opacity:1}.global-search input::placeholder{color:var(--im-muted)}
.overview-tabs{display:flex;gap:6px;padding:5px;margin:0 0 16px;background:var(--im-soft);border:1px solid var(--im-line);border-radius:13px;flex:none}
.overview-tabs button{flex:1;background:transparent;border:1px solid transparent;border-radius:9px;padding:10px 14px;color:var(--im-muted);font-size:12px;white-space:nowrap}
.overview-tabs button[aria-selected=true]{background:var(--im-paper);border-color:var(--im-field-border);color:var(--im-ink);box-shadow:0 2px 5px #2515350d;font-weight:700}
.overview-tabs button:not(:disabled):hover{background:var(--im-button-hover);color:var(--im-ink)}.overview-tabs button:not(:disabled):active{background:var(--im-button-active)}
#content.overview-page{display:flex;flex-direction:column;overflow:hidden}.overview-page .eyebrow{margin-top:0}.overview-page h1{flex:none}.overview-page>.intro{margin:0 0 14px;flex:none}.overview-page .editor-grid{display:flex;flex-direction:column;flex:1;min-height:0;gap:0}.overview-page .memory-editor{display:flex;flex-direction:column;flex:1;min-height:0;margin:0}.overview-page .editor-heading{padding:16px 20px 12px;flex:none}.overview-page .editor-surface{flex:1;min-height:60px;margin:0 20px}.overview-page .editor-surface textarea{min-height:0;max-height:none;height:100%;resize:none}.overview-page .editor-meta{flex:none;padding:10px 21px 12px}.overview-page .editor-actions{flex:none;margin:13px 0 8px;gap:8px}.overview-page>.note{font-size:10px;padding:9px 12px;flex:none}.overview-page .editor-actions small{font-size:10px}
@media(max-width:720px){.overview-tabs{gap:4px;padding:4px;margin-bottom:12px}.overview-tabs button{font-size:11px;padding:9px 5px}.overview-page .editor-heading{padding:13px 14px 9px;flex-wrap:nowrap;gap:9px}.overview-page .editor-heading h2{font-size:13px}.overview-page .editor-heading .hint{font-size:10px}.overview-page .editor-heading .pill{display:none}.overview-page .editor-surface{margin:0 12px}.overview-page .editor-surface textarea{padding:13px}.overview-page .editor-meta{padding:8px 14px 10px;font-size:9px;display:flex;gap:4px}.overview-page .editor-actions button{font-size:11px;padding:9px 10px}.overview-page .editor-actions small{font-size:9px}.overview-page>.note{font-size:9px;padding:8px 10px}.overview-page>.intro{font-size:11px}.overview-page h1{font-size:22px;margin-bottom:7px}.overview-page .eyebrow{font-size:8px;margin-bottom:5px}}
@media(max-height:650px){#content.overview-page{overflow:auto}.overview-page .editor-grid{min-height:240px}}
/* v0.6 — room identity, scoped library picker, icon-only launcher */
#launch{width:50px;height:50px;padding:0;display:grid;place-items:center;border-radius:17px;background:#6b5aa8;color:#fff;border:1px solid #ffffff36;box-shadow:0 5px 16px #3f30552b;right:22px;bottom:124px}
#launch .icon{width:26px;height:26px;stroke-width:1.55}#launch:not(:disabled):hover{background:#55418f;color:#fff;border-color:#ffffff65;box-shadow:0 7px 20px #40305d40}#launch:not(:disabled):active{background:#463575;color:#fff}
:host([data-theme=dark]) #launch{background:#a68ed9;color:#211630;border-color:#cfc0ec55}:host([data-theme=dark]) #launch:hover{background:#bda4ee;color:#211630}
.topbar{align-items:center;min-height:100px}.crumb{min-width:0;flex:1}.room-picker{position:relative;min-width:0}#roomButton{display:flex;align-items:center;gap:6px;max-width:100%;padding:5px 7px;margin-left:-7px;border:1px solid transparent;background:transparent;color:var(--im-ink);font-size:13px;font-weight:700;text-align:left;line-height:1.5}#roomButton #room{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}#roomButton .icon{width:14px;height:14px;color:var(--im-muted)}#roomButton:not(:disabled):hover{background:var(--im-button-hover);border-color:var(--im-field-border)}.room-stats{display:block;font-size:10px;color:var(--im-muted);padding-top:2px}.room-page{display:flex;align-items:center;gap:9px;margin-top:5px;font-size:10px}.room-page #roomContext{font-size:9px;color:var(--im-accent)}.room-menu{position:absolute;left:-7px;top:calc(100% + 12px);width:360px;max-width:calc(100vw - 50px);max-height:65vh;overflow:auto;background:var(--im-paper);border:1px solid var(--im-field-border);box-shadow:0 12px 35px #160d2933;border-radius:15px;padding:13px;z-index:20}.room-search-label{margin:0 0 9px;font-size:10px}.room-search-label input{font-size:12px!important;margin-top:5px}#roomOptions{display:grid;gap:3px}.room-option,.room-current{display:flex;align-items:center;justify-content:space-between;gap:9px;width:100%;text-align:left;padding:10px;border:0;border-radius:9px;background:transparent}.room-option>span:first-child{display:flex;gap:10px;align-items:center;min-width:0}.room-option b{display:block;font-size:12px;font-weight:600;white-space:normal;overflow-wrap:anywhere}.room-option small{display:block;font-size:9px;margin-top:3px}.room-option .icon{width:17px;height:17px;color:var(--im-accent)}.room-option.selected{background:var(--im-selected)}.room-check{color:var(--im-accent)}.room-current{justify-content:flex-start;font-size:11px;background:var(--im-subtle)}.room-menu-label{font-size:9px;color:var(--im-muted);padding:10px 6px 5px}.room-menu-help{font-size:9px;color:var(--im-muted);margin:10px 5px 0;padding-top:10px;border-top:1px solid var(--im-line)}
@media(max-width:720px){.topbar{flex-wrap:wrap;gap:7px;padding-top:9px;padding-bottom:8px}.crumb{max-width:none;flex-basis:100%;display:flex;align-items:center;justify-content:space-between;gap:9px}.room-picker{flex:1;min-width:0}.room-page{flex:none;max-width:35%;display:block;text-align:right;margin:0}.room-page b{font-size:9px}.room-page #roomContext{display:block;font-size:8px}#roomButton{font-size:12px}.room-stats{font-size:9px}.global-search{max-width:none;width:auto}.room-menu{width:340px;max-width:calc(100vw - 36px);left:0;max-height:60vh}.room-search-label input{font-size:16px!important}#launch{width:46px;height:46px;border-radius:15px;right:17px;bottom:115px}#launch .icon{width:24px;height:24px}}
.auto-organize{border-color:var(--im-field-border);background:var(--im-paper)}.auto-organize .paper-toolbar h3{margin:8px 0}.auto-organize .paper-toolbar>.icon{width:28px;height:28px;color:var(--im-accent)}.organize-progress{padding:14px;background:var(--im-soft);border-radius:12px;margin:12px 0}.organize-progress>div{display:flex;justify-content:space-between;gap:10px;font-size:11px;color:var(--im-ink)}.organize-progress progress{display:block;width:100%;height:8px;margin:13px 0 16px;accent-color:var(--im-accent);border:0;border-radius:20px;overflow:hidden;background:var(--im-line)}.organize-progress progress::-webkit-progress-bar{background:var(--im-line)}.organize-progress progress::-webkit-progress-value{background:var(--im-accent);border-radius:20px}.organize-progress button{font-size:11px}.manual-range>summary{font-size:12px;font-weight:650;color:var(--im-ink)}
.quote-review-panel{border:1px solid var(--im-field-border);background:var(--im-soft);padding:16px;border-radius:13px;margin-bottom:20px}.quote-review-panel h3{margin-top:0}.quote-review-panel .hint{font-size:11px;color:var(--im-muted)}.quote-review{border-top:1px solid var(--im-line);padding:6px 0}.quote-review summary{color:var(--im-ink);overflow-wrap:anywhere}.quote-review blockquote{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}.review-source pre{max-height:230px;overflow:auto;font-size:11px}.review-notice{width:100%;text-align:left;font-size:10px;margin-bottom:10px;background:var(--im-soft)}
.review-source pre{font-family:inherit;line-height:1.85}
.repair-summary{font-size:10px;line-height:1.8;color:var(--im-muted);background:var(--im-soft);padding:10px;border-radius:10px;margin:0 0 15px}
/* Independent overlay surface: the host itself never blocks the app. */
:host{position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block;visibility:visible;opacity:1}
#launch,#panel,#backdrop{pointer-events:auto}#launch{display:grid!important;visibility:visible!important;opacity:1!important;touch-action:manipulation;user-select:none;-webkit-user-select:none}
.person-chips{display:flex;gap:7px;flex-wrap:wrap;max-height:180px;overflow:auto;padding:5px 0;margin:16px 0}.person-chips button{display:flex;align-items:center;gap:6px;font-size:12px;padding:8px 12px}.person-chips button.selected{background:var(--im-selected);border-color:var(--im-accent);color:var(--im-accent)}.person-chips .icon{width:16px;height:16px}.person-profile .paper-toolbar h2{margin:8px 0 0;font-size:20px}.person-fact{border-bottom:1px solid var(--im-line);padding:10px 0}.person-fact p{font-size:12px;white-space:pre-wrap}.people-hint{font-size:11px;color:var(--im-muted)}
.file-time{display:block;font-size:9px;line-height:1.5;margin:5px 0;max-height:27px;overflow:hidden;opacity:.9}.file-index{min-height:244px}.file-index h3{margin-top:15px;margin-bottom:8px}.file-index .barcode{margin-top:9px}.timeline-card{display:grid;grid-template-columns:165px minmax(0,1fr);gap:18px;margin:15px 0;border:1px solid var(--im-line);border-radius:14px;background:var(--im-paper);padding:18px}.timeline-stamp{color:var(--im-accent);font-size:12px;line-height:1.8}.timeline-stamp .icon{width:15px;height:15px;display:block;margin-bottom:8px}.timeline-stamp small{display:block}.timeline-content{min-width:0}.timeline-content h3{margin:9px 0;font-size:13px}.timeline-content blockquote{margin:10px 0;padding:6px 13px;border-left:2px solid var(--im-accent);font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere}.timeline-content .hint{font-size:10px;color:var(--im-muted)}
@media(max-width:720px){.timeline-card{grid-template-columns:1fr;gap:9px;padding:15px}.timeline-stamp{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.timeline-stamp .icon{margin:0;display:inline-block}.timeline-stamp small{font-size:9px}.file-index{min-height:245px}}

/* v0.7.5: mobile header controls and movable launcher */
#themeToggle{font:inherit}#themeToggle .icon{width:20px;height:20px}
#close{width:44px;height:44px;display:grid;place-items:center;flex:none;padding:0;border-radius:12px}
#launch{touch-action:none;cursor:grab;-webkit-touch-callout:none;transition:background .15s,box-shadow .15s}
#launch.dragging{cursor:grabbing;box-shadow:0 9px 28px #30204766;transition:none}
@media(max-width:720px){
 .sidebar{padding-top:calc(8px + env(safe-area-inset-top,0px))}
 .brand{min-height:44px;padding-right:110px;padding-bottom:8px}
 #close,#themeToggle{position:absolute;top:calc(8px + env(safe-area-inset-top,0px));z-index:30;width:44px;height:44px;border:1px solid var(--im-line);background:var(--im-paper);border-radius:12px}
 #close{right:14px}#themeToggle{right:66px}
 #close:hover,#themeToggle:hover{background:var(--im-button-hover)}
 .topbar .global-search{width:100%;max-width:none;flex-basis:100%}
 #content{padding-bottom:calc(25px + env(safe-area-inset-bottom,0px))}
}

.profile-field{padding:14px 16px;margin:12px 0;border:1px solid var(--im-line);border-radius:14px;background:var(--im-field);}
.profile-field h4{margin:0 0 8px;color:var(--im-accent);font-size:14px;}
.profile-field p{margin:6px 0;line-height:1.75;white-space:pre-wrap;overflow-wrap:anywhere;}
.identity-editor{margin:20px 0;padding:16px;border:1px solid var(--im-line);border-radius:14px;}
.selection-toolbar{padding-bottom:18px;margin-bottom:18px;border-bottom:1px solid var(--im-line);}
.memory-select{margin:0 0 14px;}

/* v0.9.13: complete chapter index and readable saved-memory cards. */
.file-shelf.chapter-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,210px),1fr));gap:28px 20px;overflow:visible;padding:18px 4px 25px;min-height:0}
.chapter-grid .file-index{display:flex;flex-direction:column;width:100%;min-width:0;max-width:none;margin:0;flex:none;min-height:250px;padding:22px 16px 20px 30px}
.chapter-grid .file-index h3{display:block;-webkit-line-clamp:unset;overflow:visible;font-size:15px;line-height:1.65;margin:16px 0 10px}
.chapter-grid .file-time{max-height:none;overflow:visible;overflow-wrap:anywhere;margin:6px 0 16px}
.chapter-grid .file-index .file-foot{position:static;margin-top:auto;gap:8px;flex-wrap:wrap;width:100%;line-height:1.6}
.chapter-grid .barcode{margin-bottom:16px}.chapter-navigation{scroll-margin-top:16px}#chapterDetail{scroll-margin-top:16px}
#records>article.memory-card{padding:18px;margin:14px 0;border:1px solid var(--im-line);border-radius:15px;background:var(--im-paper)}
.memory-card-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.memory-card .memory-select{margin-left:auto;padding:0;border:0;gap:10px}.memory-card .memory-select span{font-size:10px;color:var(--im-muted)}
.memory-details>summary{list-style:none;border-radius:10px;padding:15px 0 0;color:var(--im-ink)}.memory-details>summary::-webkit-details-marker{display:none}.memory-details>summary:hover{background:var(--im-soft)}
.memory-details h3{font-size:14px;line-height:1.8;font-weight:600;margin:0 0 8px;overflow-wrap:anywhere}.memory-details summary small{display:block;color:var(--im-muted);font-size:11px;line-height:1.7}.memory-expand{display:flex;align-items:center;gap:6px;font-size:10px;color:var(--im-accent);margin-top:12px}.memory-expand .icon{width:13px;height:13px}.memory-details[open]>summary .memory-expand .icon{transform:rotate(180deg)}
.memory-full{border-top:1px solid var(--im-line);margin-top:14px;padding-top:8px}.memory-full>p{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.9;font-size:13px;color:var(--im-ink)}.memory-full small{font-size:10px;color:var(--im-muted)}.memory-options{margin-top:15px;border-top:1px solid var(--im-line)}.memory-options summary{font-size:11px}.memory-options .hint{overflow-wrap:anywhere}
@media(max-width:720px){.file-shelf.chapter-grid{grid-template-columns:repeat(auto-fill,minmax(min(100%,150px),1fr));gap:26px 12px}.chapter-grid .file-index{min-height:250px;padding:20px 12px 16px 25px}.chapter-grid .file-index h3{font-size:14px}.chapter-grid .file-code{font-size:8px;letter-spacing:.7px}#records>article.memory-card{padding:14px}.memory-card .memory-select span{font-size:9px}.memory-card-top{gap:6px}.memory-details h3{font-size:14px}}

.paper-toolbar>button{flex-shrink:0;white-space:nowrap}.event-narrative{border-bottom:1px solid var(--im-line);padding:0 0 16px;margin:0 0 16px}.event-narrative h4{font-size:11px;color:var(--im-accent);margin:10px 0}.event-narrative p{font-size:13px;line-height:1.9;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--im-ink)}

.chapter-page-toolbar{flex-wrap:wrap}.chapter-page-toolbar>.buttons{max-width:100%;justify-content:flex-start}

#diagnosticCopyText{min-height:260px;max-height:55vh;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.6;white-space:pre;overflow:auto;resize:vertical;}

.memory-link-section{margin:18px 0;padding:14px 0;border-top:1px solid var(--im-line)}.memory-link-section h4{font-size:12px;color:var(--im-accent)}.memory-link-section p{display:grid;gap:5px;line-height:1.7}.memory-link{color:var(--im-accent);text-decoration:underline;text-underline-offset:3px;overflow-wrap:anywhere}.memory-link:hover{color:var(--im-ink)}.memory-link-section small,.memory-link-section span{font-size:12px}

.continuous-events{border:1px solid var(--im-line);border-radius:18px;padding:18px;margin:18px 0;background:var(--im-paper)}
.continuous-events>summary{display:flex;flex-wrap:wrap;gap:12px;align-items:center;cursor:pointer;padding:12px}
.continuous-events>summary span,.memory-link-badge{color:var(--im-accent);font-size:.85rem}
.continuous-events .memory-card{margin:12px 0}
.timeline-content .event-narrative{margin:16px 0;line-height:1.85;white-space:normal}
@media(max-width:640px){.continuous-events{padding:10px}.timeline-content .quote-card{padding:12px}}

/* Chapter continuity facts share the existing theme and button behavior. */
.chapter-details{margin:1.25rem 0;padding:1rem;border:1px solid var(--im-line);border-radius:14px}
.chapter-fact{padding:.75rem 0;border-bottom:1px solid var(--im-line)}
.chapter-fact:last-of-type{border-bottom:0}
.chapter-fact p{line-height:1.75;overflow-wrap:anywhere;white-space:pre-wrap}
.chapter-details nav{margin-top:1rem;gap:.75rem;flex-wrap:wrap}

/* Local and model diagnostics stay reachable above the scrolling tab content. */
.error-diagnostics{margin:0 28px 12px;max-height:35vh;overflow:auto;flex-shrink:0;min-width:0}.error-diagnostics .buttons{margin:0;flex-wrap:wrap}.error-diagnostics textarea{width:100%;box-sizing:border-box;min-height:100px;max-height:22vh;white-space:pre-wrap;overflow:auto}@media(max-width:720px){.error-diagnostics{margin-left:18px;margin-right:18px}}

/* Links between records: soft chips and rows instead of underlined text. */
a.record-link{text-decoration:none;color:inherit;cursor:pointer;transition:background .15s,border-color .15s,transform .15s}
.record-links{display:flex;flex-wrap:wrap;gap:8px 14px;margin:6px 0 12px}
.chip-wrap{display:inline-flex;align-items:center;gap:6px;max-width:100%;min-width:0}
.chip-title{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.record-links+.hint,.world-card .record-links{margin-top:4px}
@media(max-width:720px){.record-links{flex-direction:column;align-items:stretch}.record-links .chip-wrap{display:flex;width:100%}.record-links a.chip{flex:1 1 auto;min-width:0}.record-links .chip-wrap small{flex:none}}
.chip-wrap small{font-size:10px;color:var(--im-muted)}
a.chip{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:4px 8px 4px 5px;border-radius:999px;background:var(--im-soft);color:var(--im-accent);font-size:11px;font-weight:600;border:1px solid transparent}
a.chip:hover{background:var(--im-button-hover);border-color:var(--im-field-border)}
.chip-id{font:9px ui-monospace,monospace;padding:2px 6px;border-radius:999px;background:var(--im-paper);color:var(--im-muted);font-weight:400}
.chip-arrow{font-size:14px;line-height:1;opacity:.55}
.record-list{display:flex;flex-direction:column;gap:6px;margin:4px 0 18px}
a.record-row{display:flex;align-items:center;gap:12px;padding:11px 14px;border:1px solid var(--im-line);border-radius:12px;background:var(--im-paper)}
a.record-row:hover{background:var(--im-soft);border-color:var(--im-field-border);transform:translateX(2px)}
a.record-row .pill{flex:none;min-width:38px;justify-content:center}
.row-main{min-width:0;flex:1}
.row-main b{display:block;font-size:12px;font-weight:600;line-height:1.6;color:var(--im-ink);overflow-wrap:anywhere}
.row-main small{display:block;margin-top:2px;font-size:10px}
a.record-row .chip-arrow{color:var(--im-accent)}
.is-focus{border-radius:12px;box-shadow:0 0 0 2px var(--im-accent);animation:focus-fade 2.4s ease-out forwards}
@keyframes focus-fade{0%{box-shadow:0 0 0 2px var(--im-accent),0 0 0 8px var(--im-soft)}70%{box-shadow:0 0 0 2px var(--im-accent)}100%{box-shadow:0 0 0 0 transparent}}

/* Chapters: a scrolling row of chips above the scene shelf. */
.chapter-bar{display:flex;gap:8px;overflow-x:auto;padding:4px 2px 12px;margin:0 0 6px;scrollbar-width:thin}
.chapter-chip{flex:none;display:inline-flex;align-items:center;gap:7px;max-width:240px;padding:6px 12px 6px 6px;border-radius:999px;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:var(--im-paper)}
.chapter-chip.is-selected{background:var(--im-accent);border-color:var(--im-accent);color:#fff}
.chapter-chip.is-selected .chip-id{background:#ffffff33;color:#fff}
.chapter-paper{margin-top:4px}
:host([data-theme=dark]) .chapter-chip.is-selected{color:#211a30}:host([data-theme=dark]) .chapter-chip.is-selected .chip-id{color:#211a30;background:#ffffff55}

/* Daily life rows: what · when · what exactly · flags · buttons, wrapping on a phone. */
/* 인물·장소 cards. */
.world-card{border-top:1px solid var(--im-line);padding:12px 0}
.world-card h3{margin:0 0 6px}
.world-field{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:4px 0}
.world-field>span{flex:0 0 64px;font-size:11px}
.world-field input{flex:1 1 200px;width:auto}
.world-field button{padding:7px 12px;font-size:11px}
.routine-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 0;border-bottom:1px solid var(--im-line)}
.routine-row:last-child{border-bottom:0}
.routine-row select{width:auto;flex:0 0 92px}
.routine-row input[type=datetime-local]{width:auto;flex:0 0 200px}
.routine-row input[data-f=text]{flex:1 1 200px;width:auto}
.routine-row.routine-new{border-bottom:0;padding-bottom:0}
.routine-row.routine-new input[data-f=who]{flex:0 0 160px;width:auto}
.routine-row .mini{display:inline-flex;align-items:center;margin:0;font-size:11px;white-space:nowrap}
.routine-row button{padding:7px 12px;font-size:11px}
details.paper>summary{font-size:13px;font-weight:600;color:var(--im-ink)}
.routine-row .warn{flex-basis:100%;color:#b0623f}:host([data-theme=dark]) .routine-row .warn{color:#ffb08a}


.counts{border-collapse:collapse;margin:8px 0;font-size:12px}.counts th{text-align:left;font-weight:500;padding:3px 16px 3px 0;color:var(--im-ink)}.counts td{padding:3px 0}
.warn{color:#b0623f}:host([data-theme=dark]) .warn{color:#ffb08a}
/* 아는 사람·모르는 사람, 기록 충돌, 소중한 물건. */
.know-chips{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:4px 0 8px;font-size:11px}
.know-label{font-size:10px;color:var(--im-muted)}
.kchip{padding:2px 9px;border-radius:999px;background:var(--im-soft);border:1px solid var(--im-line);font-size:11px}
.kchip.is-unknown{color:#b0623f}:host([data-theme=dark]) .kchip.is-unknown{color:#ffb08a}
.conflict-row{border-top:1px solid var(--im-line);padding:12px 0}
.conflict-head{margin:0 0 6px;font-size:12px;font-weight:600}
.conflict-pair{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.conflict-pair>div{background:var(--im-soft);border-radius:10px;padding:8px 10px}
.conflict-pair small{display:block;font-size:10px;color:var(--im-muted)}
.conflict-pair p{margin:4px 0 0;font-size:12px;white-space:pre-wrap}
.world-field select{flex:0 1 160px;width:auto}
@media(max-width:720px){.conflict-pair{grid-template-columns:1fr}}

/* 패널은 보이는 화면 안에서만 자라고, 스크롤은 #content 하나만 합니다 (끝까지 내려도 잘리지 않게). */
.workspace{overflow:hidden}.inspector{min-height:0}
.resize-edge,.resize-grip{display:none}
@media(min-width:721px){
  #panel{grid-template-rows:minmax(0,1fr);max-width:100vw;max-height:calc(100vh - 16px);max-height:calc(100dvh - 16px)}
  .sidebar{min-height:0;overflow:auto}
  .topbar{cursor:move;user-select:none;-webkit-user-select:none;touch-action:none}
  .topbar :is(button,select,input,label,a,.room-menu){cursor:auto;user-select:auto;-webkit-user-select:auto}
  .topbar button{cursor:pointer}
  .resize-edge,.resize-grip{display:block;position:absolute;z-index:30;touch-action:none}
  .resize-r{top:26px;right:0;bottom:26px;width:6px;cursor:ew-resize}
  .resize-b{left:26px;right:26px;bottom:0;height:6px;cursor:ns-resize}
  .resize-grip{right:0;bottom:0;width:22px;height:22px;cursor:nwse-resize;background:linear-gradient(135deg,transparent 0 55%,var(--im-muted) 55% 60%,transparent 60% 72%,var(--im-muted) 72% 77%,transparent 77% 88%,var(--im-muted) 88% 93%,transparent 93%);opacity:.55}
  .resize-grip:hover{opacity:1}
  #panel[data-compact=true]{grid-template-columns:174px minmax(0,1fr)}
  #panel[data-compact=true] .inspector{display:none}
}
.feature-row{border-top:1px solid var(--im-line);padding:8px 0}.feature-row>summary{cursor:pointer;display:flex;align-items:center;gap:6px;list-style-position:inside}.feature-row>summary .feature-name{font-weight:600;color:var(--im-ink)}.feature-row[open]>summary{margin-bottom:6px}
.tr-edit>span{color:var(--im-muted);font-size:10px}.tr-edit textarea{min-height:60px}
.tr-inline{display:block;color:var(--im-muted);font-size:10px;margin-top:2px}h3 .tr-inline{display:inline}
.promise-row{display:flex;flex-direction:column;gap:4px;margin-bottom:6px}.promise-row>.pill{align-self:flex-start}
.notebook-note{border-top:1px solid var(--im-line);padding:8px 0}.notebook-head{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px}
.event-main small.thread-now-line{font-size:10.5px;color:#6f63a6;margin-top:4px;white-space:normal}.thread-now{border-left:2px solid #c3bde2;padding:2px 12px;margin:0 0 14px}.thread-now small{font-size:9px;color:#9993ac}.thread-now b{font-weight:600;color:#4f4868}
.tl-cal{border:1px solid var(--im-line);border-radius:14px;padding:12px 14px;margin:0 0 18px;max-width:420px;background:var(--im-paper)}.tl-cal-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px}.tl-cal-head b{font-size:13px}.tl-cal-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;text-align:center}.tl-cal-grid span,.tl-cal-grid button{font-size:11px;padding:6px 0;border-radius:9px;line-height:1.2}.tl-week{color:var(--im-muted);font-size:9px!important}.tl-off{color:#c9c6d6}.tl-cal-grid button{background:var(--im-soft);color:var(--im-accent);border:1px solid transparent;font-weight:650;display:flex;flex-direction:column;align-items:center}.tl-cal-grid button small{font-size:8px;font-weight:400}.tl-cal button.is-on{background:var(--im-accent);color:#fff}.tl-cal button.is-on small{color:#fff}.tl-cal-extra{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.tl-steps{justify-content:space-between}
.tl-parts{display:flex;flex-wrap:wrap;gap:6px;margin:-6px 0 16px}.tl-parts button{font-size:10px;padding:4px 10px;border-radius:30px}.tl-parts button.is-on{background:var(--im-accent);color:#fff;border-color:var(--im-accent)}.tl-parts button.is-on small{color:#fff}.ko-line{display:flex;gap:6px;align-items:center;margin-top:4px}.ko-line input{flex:1;min-width:0;font-size:11px}
.group-picks{display:flex;flex-wrap:wrap;gap:4px 14px;margin:8px 0}.group-picks .mini{margin:0}.person-names{margin:6px 0}.person-names>summary{cursor:pointer;padding:4px 0}.same-row small{opacity:.8}
`;
  const THEME_CSS = `/* 기억 서재 — 종이 티켓과 LP 테마 (ui.css 위에 덮어씀) */
:host{--vinyl:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20100%20100%22%3E%3Cg%20transform%3D%22translate(9%200)%22%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2239%22%20fill%3D%22%23111%22%20stroke%3D%22%23f2efe8%22%20stroke-width%3D%222%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2214%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2217%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2220%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2223%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2226%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2229%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2232%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2235%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Cpolygon%20points%3D%2268.07%2C16.57%2069.91%2C17.63%2065.91%2C22.45%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2270.95%2C18.30%2073.11%2C19.83%2067.38%2C25.59%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2273.66%2C20.26%2076.07%2C22.35%2068.25%2C28.94%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2276.19%2C22.46%2078.75%2C25.15%2067.71%2C33.11%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2278.51%2C24.88%2081.13%2C28.21%2066.40%2C37.10%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2280.61%2C27.49%2083.19%2C31.50%2065.90%2C39.78%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2282.62%2C30.50%2084.80%2C34.74%2062.65%2C43.48%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2284.43%2C33.93%2086.01%2C37.87%2068.63%2C42.54%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2285.89%2C37.53%2086.94%2C41.09%2071.35%2C43.73%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2286.98%2C41.25%2087.58%2C44.38%2074.46%2C45.29%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2287.68%2C45.07%2087.93%2C47.71%2080.65%2C47.07%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2287.99%2C48.94%2087.99%2C51.06%2082.92%2C50.00%22%20fill%3D%22%23f2efe8%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2210%22%20fill%3D%22%23f2efe8%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%221.8%22%20fill%3D%22%23111%22%2F%3E%3C%2Fg%3E%0A%20%20%20%20%20%20%3Crect%20x%3D%224%22%20y%3D%2210%22%20width%3D%2258%22%20height%3D%2280%22%20rx%3D%222%22%20fill%3D%22%23f2efe8%22%20stroke%3D%22%23111%22%20stroke-width%3D%222.4%22%2F%3E%0A%20%20%20%20%20%20%3Cpath%20d%3D%22M12%2024h28M12%2030h18%22%20stroke%3D%22%23111%22%20stroke-width%3D%221.6%22%2F%3E%0A%20%20%20%20%20%20%3Ctext%20x%3D%2233%22%20y%3D%2278%22%20text-anchor%3D%22middle%22%20font-family%3D%22Georgia%2Cserif%22%20font-size%3D%229%22%20font-weight%3D%22700%22%20fill%3D%22%23111%22%3EMEMORY%3C%2Ftext%3E%3C%2Fsvg%3E");--vinyl-label:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20100%20100%22%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2249%22%20fill%3D%22%23111%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2225.0%22%20fill%3D%22none%22%20stroke%3D%22%232c2c2c%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2227.4%22%20fill%3D%22none%22%20stroke%3D%22%232c2c2c%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2229.8%22%20fill%3D%22none%22%20stroke%3D%22%232c2c2c%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2232.2%22%20fill%3D%22none%22%20stroke%3D%22%232c2c2c%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2234.6%22%20fill%3D%22none%22%20stroke%3D%22%232c2c2c%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2237.0%22%20fill%3D%22none%22%20stroke%3D%22%232c2c2c%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2239.4%22%20fill%3D%22none%22%20stroke%3D%22%232c2c2c%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2241.8%22%20fill%3D%22none%22%20stroke%3D%22%232c2c2c%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2244.2%22%20fill%3D%22none%22%20stroke%3D%22%232c2c2c%22%20stroke-width%3D%22.7%22%2F%3E%3Cpath%20d%3D%22M50%204.5A45.5%2045.5%200%200%201%2092.5%2034%22%20fill%3D%22none%22%20stroke%3D%22%23f2efe8%22%20stroke-width%3D%222.4%22%20stroke-linecap%3D%22round%22%20opacity%3D%22.85%22%2F%3E%3Cpath%20d%3D%22M50%2012A38%2038%200%200%201%2084%2032%22%20fill%3D%22none%22%20stroke%3D%22%23f2efe8%22%20stroke-width%3D%221.3%22%20stroke-linecap%3D%22round%22%20opacity%3D%22.55%22%2F%3E%3Cpath%20d%3D%22M50%2095.5A45.5%2045.5%200%200%201%207.5%2066%22%20fill%3D%22none%22%20stroke%3D%22%23f2efe8%22%20stroke-width%3D%222.4%22%20stroke-linecap%3D%22round%22%20opacity%3D%22.85%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2222%22%20fill%3D%22%23f2efe8%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2219.5%22%20fill%3D%22none%22%20stroke%3D%22%23111%22%20stroke-width%3D%22.5%22%20opacity%3D%22.35%22%2F%3E%3C%2Fsvg%3E")}
/* ===== 티켓·LP 테마 시안 ===== */
:host{
  --t-ink:#151515; --t-paper:#f4f1ea; --t-paper2:#ebe7dd; --t-muted:#6d685f; --t-line:#15151526; --t-hair:#15151514;
  --serif:var(--font-y2k,"Nanum Myeongjo","Noto Serif KR",Georgia,serif); --mono:ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace;
  --im-canvas:var(--t-paper2); --im-paper:var(--t-paper); --im-field:#faf8f3; --im-field-border:#1515153a; --im-ink:var(--t-ink); --im-muted:var(--t-muted);
  --im-line:var(--t-line); --im-soft:#e4dfd3; --im-subtle:#ece8df; --im-selected:#e0dbcf; --im-accent:var(--t-ink); --im-accent-hover:#000; --im-accent-active:#000;
  --im-button-hover:#e4dfd3; --im-button-active:#d6d0c2;
  --grain:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .09 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
}
:host([data-theme=dark]){
  --t-ink:#ece8df; --t-paper:#1b1a18; --t-paper2:#131312; --t-muted:#a39d92; --t-line:#ece8df2b; --t-hair:#ece8df14;
  --im-canvas:var(--t-paper2); --im-paper:var(--t-paper); --im-field:#222120; --im-field-border:#ece8df40; --im-ink:var(--t-ink); --im-muted:var(--t-muted);
  --im-line:var(--t-line); --im-soft:#2a2826; --im-subtle:#201f1d; --im-selected:#2e2c29; --im-accent:var(--t-ink); --im-accent-hover:#fff; --im-accent-active:#fff;
  --im-button-hover:#2a2826; --im-button-active:#33312e;
}
#backdrop{background:#0a0a0a8c;backdrop-filter:grayscale(1)}
#panel{background:var(--grain),var(--t-paper);color:var(--t-ink);border-radius:6px;border:1.5px solid var(--t-ink);box-shadow:0 30px 90px #0007;font-family:var(--font-y2k,"Pretendard","Noto Sans KR",system-ui,sans-serif)}
.workspace,.topbar,#content{background:transparent!important}
h1{font-family:var(--serif)!important;font-weight:800!important;letter-spacing:-.5px;color:var(--t-ink)!important}
h2,h3{font-family:var(--serif);font-weight:700;color:var(--t-ink)}
.eyebrow{font-family:var(--mono)!important;letter-spacing:3px!important;color:var(--t-ink)!important;opacity:.75;display:flex;align-items:center;gap:10px}
.eyebrow:after{content:"";flex:1;max-width:220px;border-top:1px dashed currentColor;opacity:.6}
.intro,.hint{color:var(--t-muted)!important}

/* sidebar = ticket stub (dark) with perforation */
.sidebar{background:var(--grain),#151515!important;color:#ece8df!important;border:0!important;position:relative;box-shadow:none!important}
:host([data-theme=dark]) .sidebar{background:var(--grain),#0c0c0b!important}
.sidebar:after{content:"";position:absolute;top:10px;bottom:10px;right:-1px;border-right:2px dashed #ece8df55}
.brand{color:#ece8df!important;font-family:var(--serif)!important;align-items:center}
.brand>svg.icon{display:none}
.brand:before{content:"";flex:none;width:46px;height:46px;border-radius:50%;margin-right:4px;
  background:radial-gradient(circle,#ece8df 0 2px,#151515 2.5px 5px,#e9e4d8 5.5px 11px,#151515 11.5px),
  repeating-radial-gradient(circle,#1d1d1d 0 1px,#2b2b2b 1.4px 2.2px);
  box-shadow:0 0 0 1.5px #ece8df44,inset 0 0 0 1px #000;
  -webkit-mask:radial-gradient(circle,#000 70%,#000);animation:spin 6s linear infinite paused}
#panel.is-running .brand:before{animation-play-state:running}
@keyframes spin{to{transform:rotate(360deg)}}
.brand small{font-family:var(--mono);letter-spacing:2.5px;color:#ece8df99!important}
.nav-label{font-family:var(--mono);color:#ece8df80!important;letter-spacing:3px}
.sidebar nav button{color:#ece8dfcc!important;background:transparent!important;border:1px solid transparent!important;border-radius:3px!important;font-weight:500}
.sidebar nav button:hover{background:#ece8df14!important;color:#fff!important}
.sidebar nav button.selected{background:#ece8df!important;color:#151515!important;border-color:#ece8df!important;font-weight:700;
  -webkit-mask:radial-gradient(circle at 0 50%,#0000 6px,#000 6.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% 50%,#0000 6px,#000 6.5px) right/51% 100% no-repeat}
.side-bottom,.side-bottom small,.room-switch{color:#ece8dfaa!important}
.side-bottom button{background:transparent!important;color:#ece8df!important;border:1px solid #ece8df55!important;border-radius:3px!important}
.room-switch input{accent-color:#ece8df}

/* inspector = record shelf */
.inspector{background:transparent!important;border-left:1.5px solid var(--t-ink)!important}
.rail-title{font-family:var(--mono);letter-spacing:2px;text-transform:uppercase;color:var(--t-ink)!important}
.rail-stat{background:transparent!important;border:0!important;box-shadow:none!important;padding:8px 0!important;display:flex!important;align-items:center;gap:14px}
.rail-stat b{flex:none;width:64px!important;height:64px!important;border-radius:50%!important;display:grid!important;place-items:center;font:700 15px var(--serif)!important;color:#151515!important;border:0!important;
  background:radial-gradient(circle,#151515 0 1.6px,#f4f1ea 2.2px 14px,#151515 14.5px 15.5px,#0000 16px),repeating-radial-gradient(circle,#151515 0 1.1px,#2a2a2a 1.5px 2.4px)!important;
  box-shadow:0 3px 8px #0004;transition:transform .6s}
.rail-stat:hover b{transform:rotate(200deg)}
.rail-stat small{font-size:12px;color:var(--t-ink)!important}
.rail-divider{height:0!important;background:none!important;border:0!important;border-top:1.5px dashed var(--t-line)!important}
.inspector .icon,.rail-note svg{color:var(--t-ink)!important}

/* topbar */
.topbar{border-bottom:1.5px solid var(--t-ink)!important}
#roomSelect,select,input:not([type=checkbox]),textarea{border-radius:3px!important;background:var(--im-field)!important;border:1px solid var(--im-field-border)!important;color:var(--t-ink)!important}
#themeToggle,#close{border-radius:50%!important;border:1px solid var(--t-ink)!important;background:transparent!important;color:var(--t-ink)!important}
/* On mobile these controls overlap a dark sidebar, even in light mode. */
@media(max-width:720px){
  #close{z-index:100!important;background:#f3efe7!important;color:#151515!important;border:1.5px solid #151515!important}
  :host([data-theme=dark]) #close{background:#262522!important;color:#f3efe7!important;border-color:#f3efe7!important}
}

/* metrics = admission stubs */
.metric-row{gap:12px!important}
.metric{position:relative;background:var(--grain),var(--t-paper)!important;border:0!important;border-radius:0!important;box-shadow:none!important;padding:18px 16px 26px!important;
  outline:1.5px solid var(--t-ink);outline-offset:-6px;
  -webkit-mask:radial-gradient(circle at 0 50%,#0000 7px,#000 7.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% 50%,#0000 7px,#000 7.5px) right/51% 100% no-repeat;
  mask:radial-gradient(circle at 0 50%,#0000 7px,#000 7.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% 50%,#0000 7px,#000 7.5px) right/51% 100% no-repeat}
.metric:after{content:"";position:absolute;left:14px;right:14px;bottom:10px;height:7px;opacity:.35;background:repeating-linear-gradient(90deg,currentColor 0 1px,#0000 1px 3px,currentColor 3px 5px,#0000 5px 7px)}
:host .metric{filter:drop-shadow(0 2px 3px #0002)}
.metric strong{font:800 26px var(--serif)!important;color:var(--t-ink)!important}
.metric small{font-size:11px!important;color:var(--t-muted)!important}

/* paper sections = tickets */
.paper{background:var(--grain),var(--t-paper)!important;border:1.5px solid var(--t-ink)!important;border-radius:4px!important;box-shadow:4px 4px 0 var(--t-ink)!important;position:relative}
.paper-toolbar h2,.paper>h2{font-family:var(--serif)}
.pill{font-family:var(--mono)!important;font-size:10px!important;letter-spacing:1.5px;text-transform:uppercase;border:1px solid var(--t-ink)!important;border-radius:2px!important;background:transparent!important;color:var(--t-ink)!important;transform:rotate(-2deg)}
button.primary,.primary{background:var(--t-ink)!important;color:var(--t-paper)!important;border:1.5px solid var(--t-ink)!important;border-radius:3px!important;font-weight:700;letter-spacing:.3px}
button.primary:hover{filter:none;background:#000!important}
:host([data-theme=dark]) button.primary:hover{background:#fff!important}
button:not(.primary):not(.file-index):not(.chapter-chip):not(#launch){border-radius:3px}
.paper button:not(.primary):not(.file-index):not(.chapter-chip){background:transparent;border:1.5px solid var(--t-ink);color:var(--t-ink)}
.paper button:not(.primary):not(.file-index):not(.chapter-chip):hover{background:var(--im-button-hover)}

/* chapter chips = small tickets */
.chapter-chip{border-radius:2px!important;border:1.5px solid var(--t-ink)!important;background:var(--t-paper)!important;color:var(--t-ink)!important;font-family:var(--serif);font-weight:700;
  -webkit-mask:radial-gradient(circle at 0 50%,#0000 5px,#000 5.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% 50%,#0000 5px,#000 5.5px) right/51% 100% no-repeat;padding-left:16px!important;padding-right:16px!important}
.chapter-chip .chip-id{font-family:var(--mono);background:transparent!important;color:inherit!important;border-right:1px dashed currentColor;padding-right:8px;margin-right:6px;border-radius:0!important}
.chapter-chip.is-selected{background:var(--t-ink)!important;color:var(--t-paper)!important}

/* scene cards = admission tickets */
.file-shelf{gap:14px!important;padding-top:16px!important}
.file-index{margin-left:0!important;border-radius:3px!important;background:var(--grain),var(--t-paper)!important;color:var(--t-ink)!important;border:1.5px solid var(--t-ink)!important;box-shadow:3px 3px 0 var(--t-ink)!important;
  -webkit-mask:radial-gradient(circle at 0 72%,#0000 7px,#000 7.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% 72%,#0000 7px,#000 7.5px) right/51% 100% no-repeat;
  padding:22px 14px 18px 26px!important}
.file-index:before{display:none!important}
.file-index:after{content:"";position:absolute;left:9px;right:9px;top:72%;border-top:1.5px dashed var(--t-ink);opacity:.55}
.file-index:nth-child(n){background-color:var(--t-paper)!important}
.file-index.is-current{background:var(--grain),var(--t-ink)!important;color:var(--t-paper)!important}
.file-index.is-current:after{border-color:var(--t-paper)}
.file-index.is-selected{transform:translateY(-6px) rotate(-1.2deg)!important;box-shadow:5px 6px 0 var(--t-ink)!important}
.file-index:not(:disabled):hover{background:var(--grain),var(--im-button-hover)!important;color:var(--t-ink)!important}
.file-index.is-current:not(:disabled):hover{background:var(--grain),#000!important;color:var(--t-paper)!important}
.file-index h3{font-family:var(--serif)!important;font-weight:800!important;font-size:17px!important}
.file-code,.file-spine{font-family:var(--mono)!important;opacity:.8!important}
.file-index .barcode{opacity:.8!important;width:56px!important;height:16px!important}
.file-foot{border-top:0!important;font-family:var(--mono);font-size:9.5px!important;top:auto}

/* record rows, links, chips */
.record-row,.event-row,.fact-row,.routine-row{border-color:var(--t-line)!important}
a.record-link,.record-link{color:var(--t-ink)!important;background:transparent!important;border:1px solid var(--t-ink)!important;border-radius:2px!important;font-family:var(--mono);font-size:11px!important;text-decoration:none!important}
.chip,.chip-wrap .chip{border-radius:2px!important;border:1px solid var(--t-ink)!important;background:transparent!important;color:var(--t-ink)!important}
.quote-card{border-left:3px solid var(--t-ink)!important;background:var(--im-subtle)!important;padding:12px 16px!important}
.quote-card blockquote{border:0!important;background:none!important;margin:6px 0 0!important;padding:0!important}
.note{background:var(--im-subtle)!important;border:1px dashed var(--t-ink)!important;border-radius:3px!important;color:var(--t-ink)!important}
#status{font-family:var(--mono);font-size:11px;letter-spacing:.3px}
details>summary{font-family:var(--serif);font-weight:700}
.empty{border:1.5px dashed var(--t-line)!important;border-radius:3px!important;background:transparent!important}

@media(max-width:720px){
  .sidebar:after{top:auto;left:10px;right:10px;bottom:0;border-right:0;border-bottom:2px dashed #ece8df55}
  .brand:before{width:34px;height:34px}
  #panel{border:0;border-radius:0}
}


/* ---- ticket stocks: neighbours never share a colour ---- */
.file-index:nth-child(4n+1){--stock:#f4f1ea}
.file-index:nth-child(4n+2){--stock:#dcdad4}
.file-index:nth-child(4n+3){--stock:#e6d8bf}
.file-index:nth-child(4n+4){--stock:#cfd6d2}
.file-index,.file-index:nth-child(n){background:var(--grain),var(--stock,#f4f1ea)!important;color:#151515!important}
.file-index:not(:disabled):hover{background:var(--grain),var(--stock,#f4f1ea)!important;filter:brightness(.96)}
.file-index.is-current,.file-index.is-current:not(:disabled):hover{background:var(--grain),var(--stock,#f4f1ea)!important;color:#151515!important}
.file-index.is-current:after{border-color:#151515}
.file-index.is-current:before{content:"ON AIR"!important;display:grid!important;place-items:center;position:absolute!important;top:12px!important;right:12px!important;left:auto!important;width:44px!important;height:44px!important;z-index:2!important;background:none!important;border:1.5px solid #151515;border-radius:50%!important;font:700 8px var(--mono);letter-spacing:1px;color:#151515;transform:rotate(-14deg);opacity:.75}
.file-index.is-selected{outline:2.5px solid #151515!important;outline-offset:-6px}
.chapter-chip:nth-child(3n+1){--stock:#f4f1ea}.chapter-chip:nth-child(3n+2){--stock:#e6d8bf}.chapter-chip:nth-child(3n+3){--stock:#dcdad4}
.chapter-chip:last-child{--stock:#cfd6d2}
.chapter-chip{background:var(--grain),var(--stock,#f4f1ea)!important;color:#151515!important}
.chapter-chip.is-selected{background:var(--grain),#151515!important;color:#f4f1ea!important;transform:translateY(-2px)}

/* ---- dark: the same paper tickets laid on a black table ---- */
:host([data-theme=dark]){--t-ink:#ece8df;--t-paper:#121212;--t-paper2:#0b0b0b;--t-muted:#9d978c}
:host([data-theme=dark]) #panel{background:var(--grain),#121212;border-color:#ece8df55}
:host([data-theme=dark]) .sidebar{background:var(--grain),#1d1c1a!important}
:host([data-theme=dark]) .topbar{border-bottom-color:#ece8df33!important}
:host([data-theme=dark]) .inspector{border-left-color:#ece8df33!important}
:host([data-theme=dark]) :is(.paper,.metric,.empty,.file-index,.chapter-chip){
  --t-ink:#151515;--t-paper:#ece8df;--t-muted:#5f5a51;--t-line:#15151526;--im-field:#f7f4ee;--im-field-border:#1515153a;--im-ink:#151515;--im-muted:#5f5a51;
  --im-line:#15151526;--im-subtle:#e2ddd2;--im-button-hover:#ddd7ca;color:#151515}
:host([data-theme=dark]) .paper{box-shadow:0 10px 28px #000c!important;border-color:#ece8df!important}
:host([data-theme=dark]) .metric{filter:drop-shadow(0 6px 12px #000c)}
:host([data-theme=dark]) .file-index{box-shadow:0 8px 20px #000c!important;border-color:#ece8df!important}
:host([data-theme=dark]) .paper button.primary{background:#151515!important;color:#ece8df!important;border-color:#151515!important}
:host([data-theme=dark]) .chapter-chip{border-color:#ece8df!important}
:host([data-theme=dark]) .chapter-chip.is-selected{background:var(--grain),#ece8df!important;color:#151515!important;outline:2px solid #151515;outline-offset:-5px}
:host([data-theme=dark]) .rail-stat b{box-shadow:0 0 0 1px #ece8df30,0 6px 14px #000c!important;
  background:radial-gradient(circle,#151515 0 1.6px,#ece8df 2.2px 14px,#0000 14.5px),repeating-radial-gradient(circle,#191919 0 1.1px,#2c2b29 1.5px 2.4px)!important}
:host([data-theme=dark]) .brand:before{box-shadow:0 0 0 1.5px #ece8df44}
:host([data-theme=dark]) #roomSelect{background:#1d1c1a!important;color:#ece8df!important;border-color:#ece8df44!important}

/* ---- printed records with light reflections ---- */
.brand:before,:host([data-theme=dark]) .brand:before{background:var(--vinyl) center/contain no-repeat!important;box-shadow:none!important;width:48px;height:48px}
:host([data-theme=dark]) .brand:before{outline:0}
.rail-stat b,:host([data-theme=dark]) .rail-stat b{background:var(--vinyl-label) center/contain no-repeat!important;color:#151515!important;width:70px!important;height:70px!important;font-size:16px!important;box-shadow:0 4px 10px #0003!important}
:host([data-theme=dark]) .rail-stat b{box-shadow:0 0 0 1.5px #ece8df40,0 6px 14px #000c!important}

.brand:before{border-radius:0!important;width:52px!important;height:52px!important;animation:none!important}

/* ---- logo: a record in its sleeve; it slides out and turns while memories are being sorted ---- */
:host{--logo-disc:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20100%20100%22%3E%3Cg%20transform%3D%22translate(9%200)%22%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2239%22%20fill%3D%22%23111%22%20stroke%3D%22%23f2efe8%22%20stroke-width%3D%222%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2214%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2217%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2220%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2223%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2226%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2229%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2232%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2235%22%20fill%3D%22none%22%20stroke%3D%22%233a3a3a%22%20stroke-width%3D%22.7%22%2F%3E%3Cpolygon%20points%3D%2268.07%2C16.57%2069.91%2C17.63%2065.91%2C22.45%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2270.95%2C18.30%2073.11%2C19.83%2067.38%2C25.59%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2273.66%2C20.26%2076.07%2C22.35%2068.25%2C28.94%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2276.19%2C22.46%2078.75%2C25.15%2067.71%2C33.11%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2278.51%2C24.88%2081.13%2C28.21%2066.40%2C37.10%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2280.61%2C27.49%2083.19%2C31.50%2065.90%2C39.78%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2282.62%2C30.50%2084.80%2C34.74%2062.65%2C43.48%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2284.43%2C33.93%2086.01%2C37.87%2068.63%2C42.54%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2285.89%2C37.53%2086.94%2C41.09%2071.35%2C43.73%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2286.98%2C41.25%2087.58%2C44.38%2074.46%2C45.29%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2287.68%2C45.07%2087.93%2C47.71%2080.65%2C47.07%22%20fill%3D%22%23f2efe8%22%2F%3E%3Cpolygon%20points%3D%2287.99%2C48.94%2087.99%2C51.06%2082.92%2C50.00%22%20fill%3D%22%23f2efe8%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%2210%22%20fill%3D%22%23f2efe8%22%2F%3E%3Ccircle%20cx%3D%2250%22%20cy%3D%2250%22%20r%3D%221.8%22%20fill%3D%22%23111%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E");--logo-sleeve:url("data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20100%20100%22%3E%0A%20%20%20%20%20%20%3Crect%20x%3D%224%22%20y%3D%2210%22%20width%3D%2258%22%20height%3D%2280%22%20rx%3D%222%22%20fill%3D%22%23f2efe8%22%20stroke%3D%22%23111%22%20stroke-width%3D%222.4%22%2F%3E%0A%20%20%20%20%20%20%3Cpath%20d%3D%22M12%2024h28M12%2030h18%22%20stroke%3D%22%23111%22%20stroke-width%3D%221.6%22%2F%3E%0A%20%20%20%20%20%20%3Ctext%20x%3D%2233%22%20y%3D%2278%22%20text-anchor%3D%22middle%22%20font-family%3D%22Georgia%2Cserif%22%20font-size%3D%229%22%20font-weight%3D%22700%22%20fill%3D%22%23111%22%3EMEMORY%3C%2Ftext%3E%3C%2Fsvg%3E")}
.brand:before{display:none!important}
.brand .logo{position:relative;flex:none;width:56px;height:56px;margin-right:2px}
.brand .logo i{position:absolute;inset:0;background:center/contain no-repeat}
.brand .logo .disc{background-image:var(--logo-disc);transform-origin:59% 50%;transition:transform .5s}
.brand .logo .sleeve{background-image:var(--logo-sleeve)}
/* While memory is being sorted the record slides out of its sleeve and plays, then goes back in. */
#panel.is-running .brand .logo .disc{animation:mm-play 4s linear infinite}
@keyframes mm-play{0%{transform:translateX(0) rotate(0)}12%{transform:translateX(18%) rotate(40deg)}88%{transform:translateX(18%) rotate(680deg)}100%{transform:translateX(0) rotate(720deg)}}
@media (prefers-reduced-motion:reduce){#panel.is-running .brand .logo .disc{animation:mm-play 12s linear infinite}}
@media(max-width:720px){.brand .logo{width:40px;height:40px}}

/* ---- font: Marinara's own font unless the reader picked the library's ---- */
:host([data-font=own]){--serif:"Nanum Myeongjo","Noto Serif KR","AppleMyungjo","Batang",Georgia,serif}
:host([data-font=own]) #panel{font-family:"Pretendard","Noto Sans KR","Apple SD Gothic Neo",system-ui,sans-serif}

/* ---- one font everywhere: Marinara's (or the library's own); typewriter only for short Latin labels ---- */
:host{--body-font:var(--font-y2k,"Pretendard","Noto Sans KR",system-ui,sans-serif)}
:host([data-font=own]){--body-font:"Pretendard","Noto Sans KR","Apple SD Gothic Neo",system-ui,sans-serif}
#panel,#panel *:not(svg):not(svg *){font-family:var(--body-font)!important}
#panel :is(h1,h2,h3,.paper-toolbar h2,details>summary,.file-index h3,.metric strong,.rail-stat b,.chapter-chip,.quote-card blockquote,.brand>div){font-family:var(--serif)!important}
#panel :is(.eyebrow,.nav-label,.brand small,.file-code,.file-spine,.chip-id,.event-no,.editor-number,code){font-family:var(--mono)!important}
.rail-title{letter-spacing:1px!important;text-transform:none!important}
.pill{letter-spacing:.5px!important}
a.record-link,.record-link{font-size:13px!important}
#status{letter-spacing:0}
pre{font-size:12.5px!important;line-height:1.85!important}

/* ---- scene tickets: code on one line, title above the tear line, date below ---- */
.file-index{display:flex!important;flex-direction:column;min-height:240px!important;padding:18px 14px 0 30px!important}
.file-index .file-code{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:9px!important;letter-spacing:.6px!important}
.file-index h3{font-size:16px!important;line-height:1.45!important;margin:14px 0 0!important;-webkit-line-clamp:4!important;max-height:calc(1.45em * 4);word-break:keep-all;overflow-wrap:anywhere}
.file-index .barcode{display:none!important}
.file-index:after{top:auto!important;bottom:52px!important}
.file-index .file-foot{position:absolute!important;left:30px!important;right:12px!important;bottom:18px!important;top:auto!important;padding:0!important}
.file-index.is-current:before{top:8px!important;right:8px!important;width:40px!important;height:40px!important}
.chapter-chip{max-width:300px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none}
.file-index{-webkit-mask:radial-gradient(circle at 0 calc(100% - 52px),#0000 7px,#000 7.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% calc(100% - 52px),#0000 7px,#000 7.5px) right/51% 100% no-repeat!important;
  mask:radial-gradient(circle at 0 calc(100% - 52px),#0000 7px,#000 7.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% calc(100% - 52px),#0000 7px,#000 7.5px) right/51% 100% no-repeat!important}
.file-index .file-code{letter-spacing:0!important;font-size:8.5px!important}
.file-index .file-code{white-space:normal!important;overflow:visible!important;line-height:1.5}.file-index .file-range{display:block;opacity:.75;font-family:var(--body-font)!important;font-size:10px}.file-index .file-range{white-space:nowrap}

/* Lines kept on a scene without a clear event */
.quote-card.loose { border-style: dashed !important; opacity: .85; }

/* Korean beside memory written in another language */
.tr-note{margin:-4px 0 6px!important;padding:6px 10px!important;font-size:13px!important;line-height:1.55!important;color:var(--im-muted)!important;border-left:2px solid var(--im-muted)!important;background:transparent!important}
.tr-note span{display:inline-block;margin-right:8px;font-family:var(--mono)!important;font-size:9px!important;letter-spacing:1.5px;text-transform:uppercase;opacity:.75}
.quote-card .tr-note{margin:8px 0 0!important}


/* v0.11.65: phone / narrow layout (<=720px). Tabs wrap onto rows instead of scrolling sideways, and the header is compact so #content gets the height. */
@media(max-width:720px){
  .sidebar{padding:calc(6px + env(safe-area-inset-top,0px)) 10px 0}
  .brand{min-height:36px;padding:0 84px 0 2px;margin-bottom:8px;gap:8px;font-size:15px;letter-spacing:-.5px;line-height:1.2}
  .brand .logo{width:28px;height:28px;margin-right:0}
  #close,#themeToggle{top:calc(6px + env(safe-area-inset-top,0px));width:36px;height:36px;font-size:18px}
  #close{right:10px}#themeToggle{right:52px}
  #close .icon{width:18px;height:18px}
  .sidebar nav{flex-direction:row;flex-wrap:wrap;overflow:visible;overflow-x:visible;gap:4px 6px;justify-content:flex-start;align-content:flex-start;padding-bottom:6px}
  .sidebar nav button{flex:0 0 auto;min-height:36px;padding:6px 9px;font-size:12px;gap:5px;justify-content:flex-start;white-space:nowrap}
  .sidebar nav .icon{width:14px;height:14px}
  .topbar{min-height:0;padding:6px 12px;gap:6px}
  #status{padding:0 12px 4px}
}

/* ===== 0.31 개편: 하위 탭 · 시간순 · 인물별 · 여러 개 고르기 · 한눈에 카드 ===== */
.subtabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 16px}
.subtab{border:1px solid var(--im-line);background:var(--im-paper);color:var(--im-ink);border-radius:999px;padding:5px 12px;font-size:11px}
.subtab.selected{background:var(--im-ink);color:var(--im-paper);border-color:var(--im-ink)}
.subtabs select{border-radius:999px;font-size:11px;padding:4px 10px}
.tl-day{display:grid;grid-template-columns:110px minmax(0,1fr);gap:14px;margin:0 0 18px}
.tl-stamp{font-family:var(--mono);align-self:start;position:sticky;top:0}.tl-stamp b{display:block;font-size:13px}
.tl-list{display:grid;gap:8px;border-left:2px solid var(--im-line);padding-left:14px;min-width:0}
.tl-scene{border:1px solid var(--im-line);border-radius:10px;padding:10px 12px;background:var(--im-paper);min-width:0}
.tl-scene p{margin:6px 0}.tl-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.tl-after{font-size:12px;border-left:3px solid var(--im-line);padding:2px 10px}.tl-after small{font-weight:700;color:var(--im-ink)}
.tl-chapter{font-size:12px;margin:6px 0 2px;color:var(--im-muted)}.tl-lines .pill{margin-right:4px}
.person-chips{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 14px}
.person-chips button{border:1px solid var(--im-line);border-radius:999px;padding:5px 12px;background:var(--im-paper);font-size:12px}
.person-chips button.selected{background:var(--im-ink);color:var(--im-paper);border-color:var(--im-ink)}
.person-now{display:grid;grid-template-columns:80px minmax(0,1fr);gap:4px 12px;font-size:12px;margin:6px 0}.person-now dt{color:var(--im-muted)}.person-now dd{margin:0}
.person-sec>summary{cursor:pointer}.person-row{font-size:12px;margin:6px 0}
.ledger-tools{margin:0 0 12px}.pick-all{display:flex;gap:6px;align-items:center;font-size:11px;margin:6px 0}
.pick-row{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;align-items:start}.pick-row>input{margin-top:14px}
.fact-row{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:8px}.fact-row>.pick-fact{margin-top:3px}.fact-row>*:not(.pick-fact){grid-column:2}
.bulk-bar{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;background:var(--im-ink);color:var(--im-paper);border-radius:10px;padding:8px 12px;margin:8px 0}
.bulk-bar .buttons{margin:0}.bulk-bar button{color:var(--im-paper);border-color:var(--im-paper)}
.next-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:10px;align-items:center;padding:8px 0;border-top:1px dashed var(--im-line)}.next-row:first-of-type{border-top:0}
.next-row small{display:block}.sev{width:7px;height:28px;border-radius:4px;background:#b8862f}.sev.bad{background:#a8443d}.sev.ok{background:#3f7d5c}
.tracker-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}
.tracker-tile{border:1px solid var(--im-line);border-radius:10px;padding:8px 10px;display:grid;gap:2px}.tracker-tile b{font-family:var(--mono);font-size:16px}
.recent-row,.cost-row{display:grid;grid-template-columns:52px minmax(0,1fr) auto;gap:10px;align-items:center;padding:6px 0;border-top:1px dashed var(--im-line);font-size:12px}
.cost-row{grid-template-columns:70px auto minmax(0,1fr)}
.bar-row{display:grid;grid-template-columns:140px minmax(0,1fr) 40px;gap:8px;align-items:center;font-size:11px;margin:4px 0}
.bar{height:9px;border-radius:5px;background:var(--im-line);overflow:hidden}.bar>span{display:block;height:100%;background:var(--im-ink)}
.search-filters select{font-size:11px}
@media (max-width:720px){.tl-day{grid-template-columns:minmax(0,1fr)}.tl-stamp{position:static}.bar-row{grid-template-columns:90px minmax(0,1fr) 36px}}
/* 페르소나 말 표시: one row per mark (start message, mark, language) */
.speech-row{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin:6px 0}.speech-row label{flex:1 1 110px;min-width:0}.speech-row input,.speech-row select{width:100%}.speech-row button{flex:none}
.speech-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}
/* 0.38.0 인물별 카드 (시안 B): 두 구역 — 설정집에서 · 이 방의 기억 */
.person-card h3{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.person-card .person-more{margin-left:auto;font-size:11px}
.person-zone{font-size:10px!important;letter-spacing:2px!important;margin:12px 0 4px!important}.person-zone:after{max-width:220px}
.person-card .world-field>span{flex:0 0 76px}.person-card .world-field input[readonly]{cursor:default}
.wf-caps{display:flex;gap:6px;flex-wrap:wrap;flex:1}.wf-cap{display:inline-block;padding:3px 10px;border:1px solid var(--im-ink);border-radius:999px;font-size:11px;white-space:nowrap}
.person-detail{margin:12px 0 4px}
/* 0.38.0 세계관 칸의 오른쪽 칸(설정집 패널 railHtml): 「인물」 아래 줄에 「동물 2 포함」 */
.rail-stat>span{font-size:13px;line-height:1.5;color:var(--t-ink)}.rail-stat>span small{display:block;font-size:11px!important;color:var(--t-muted)!important}
`;
  const host = typeof marinara === "object" ? marinara : globalThis.marinara || {};
  const BASE = "/api/memory-module";
  const NAV = [
    ["home", "한눈에", "archive"],
    ["scenes", "장면", "folder"],
    ["search", "검색", "search"],
    ["facts", "알게 된 사실", "person"],
    ["ledger", "아직 끝나지 않은 일", "note"],
    ["promises", "약속", "clock"],
    ["life", "최근 생활", "clock"],
    ["world", "인물·장소", "folder"],
    ["notebook", "수첩", "note"],
    ["names", "이름 정리", "person"],
    ["inject", "주입 확인", "search"],
    ["settings", "설정", "settings"]
  ];
  const GROUPS = [
    ["home", "한눈에", "archive", ["home"]],
    ["story", "이야기", "folder", ["timeline", "lines", "scenes", "setup"]],
    ["people", "인물", "person", ["person", "facts", "notebook", "world", "names"]],
    ["todo", "할 일", "note", ["ledger", "promises", "life"]],
    ["search", "검색", "search", ["search"]],
    ["inject", "주입 확인", "search", ["inject"]],
    ["worldarchive", "세계관", "globe", ["worldarchive"]],
    ["settings", "설정", "settings", ["settings"]]
  ];
  const SUBTAB = { timeline: "시간순", lines: "줄기", scenes: "장면·챕터", setup: "배경 설정", person: "인물별", facts: "알게 된 사실", notebook: "수첩", world: "상태·장소·물건", names: "이름 정리", ledger: "끝나지 않은 일", promises: "약속", life: "최근 생활" };
  const groupOf = (t) => GROUPS.find((g) => g[3].includes(t)) || GROUPS[0];
  const lastIn = {};
  const KIND = { emotion: "감정", state: "상태", promise: "약속", secret: "비밀", pending: "미해결" };
  const KIND_ORDER = ["promise", "emotion", "state", "secret", "pending"];
  const REMEMBERS = { full: "온전히 기억", partial: "흐릿하게만 기억", none: "기억 못 함" };
  const IMPORTANCE = { critical: "★ 결정적", major: "중요", minor: "작음" };
  const STATE = { idle: "쉬는 중", running: "정리 중", done: "완료", error: "오류" };
  let root = null;
  let open = false;
  let tab = "home";
  let room = "";
  let rooms = [];
  let info = null;
  let store = null;
  let storeRoom = "";
  let roomLoadSequence = 0;
  const needsScenes = () => ["scenes", "search", "facts", "ledger", "promises", "timeline", "lines", "person", "home"].includes(tab);
  const needsThreads = () => ["scenes", "search", "ledger", "promises", "timeline", "person", "home"].includes(tab);
  let threadsData = null;
  let threadsRoom = "";
  let threadsKey = "";
  const threadsFresh = () => !needsThreads() || Array.isArray(info?.threads) || threadsRoom === room && threadsKey === info?.threadsStamp;
  const threadList = () => Array.isArray(info?.threads) ? info.threads : threadsRoom === room && threadsData ? threadsData : [];
  const threadStats = () => {
    if (info?.threadStats)
      return info.threadStats;
    const open = (info?.threads || []).filter((t) => t.status === "open");
    return { open: open.length, emotion: open.filter((t) => t.kind === "emotion").length, promise: open.filter((t) => t.kind === "promise").length };
  };
  async function loadThreads(id) {
    if (Array.isArray(info?.threads) || threadsRoom === id && threadsKey === info?.threadsStamp)
      return;
    const key = info?.threadsStamp;
    const t = await api("GET", `/chats/${encodeURIComponent(id)}/threads`);
    if (room !== id || disposed)
      return;
    threadsData = t.threads || [];
    threadsRoom = id;
    threadsKey = key;
  }
  let scenesLoading = false;
  let selectedScene = "";
  let selectedGroup = null;
  let selectedArc = "";
  let searchDraft = "";
  let attributionFilter = "";
  let names = null;
  let namesRoom = "";
  let world = null;
  let worldRoom = "";
  let oocList = null;
  let oocRoom = "";
  let worldError = "";
  let worldForm = { person: "", place: "", keep: "", keepOwner: "" };
  let trackerDraft = null;
  let scenePicker = null;
  let conflicts = null;
  let conflictsRoom = "";
  let namesError = "";
  let nameForm = { source: "", target: "", display: "", text: true };
  let addressForm = { id: "", from: "", to: "", term: "", note: "" };
  let namePreview = null;
  let groupForm = { target: "", picked: [], text: false };
  let searchQuery = "";
  let searchKind = "all";
  const pickedFacts = new Set;
  let searchWho = "all";
  const openLists = new Set;
  let connections = [];
  let serverEmbedding = null;
  let serverSettings = null;
  let orphans = null;
  let trMap = {};
  let trRoom = "";
  let trPending = 0;
  let trError = "";
  let trWorking = false;
  let trAuto = true;
  let trStamp = null;
  let notice = "";
  let lastError = "";
  let busy = false;
  let pollTimer = null;
  let armed = "";
  let restorePreview = null;
  let backupVectors = false;
  let disposed = false;
  let theme = "light";
  let font = "marinara";
  let focus = null;
  const group = () => (info?.cast || store?.cast || []).filter((n) => !(store?.personas || info?.personas || []).includes(n)).length >= 2;
  try {
    const saved = localStorage.getItem("memory-module-theme");
    theme = ["light", "dark"].includes(saved) ? saved : window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    font = localStorage.getItem("memory-module-font") === "own" ? "own" : "marinara";
  } catch {}
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const activeChatId = () => {
    try {
      return LV.activeChatId() || "";
    } catch {
      return "";
    }
  };
  function icon(name) {
    const paths = {
      sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
      moon: '<path d="M20.5 13A8.5 8.5 0 0 1 11 3.5 8.5 8.5 0 1 0 20.5 13Z"/>',
      clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
      person: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
      library: '<path d="M6 3h12a2 2 0 0 1 2 2v16H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z"/><path d="M6 3v15h14M10 3v8l3-2 3 2V3"/>',
      archive: '<path d="M3 7h18v14H3zM2 3h20v4H2zM9 11h6"/>',
      folder: '<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11H3z"/>',
      book: '<path d="M4 4h6a3 3 0 0 1 2 1 3 3 0 0 1 2-1h6v16h-6a3 3 0 0 0-2 1 3 3 0 0 0-2-1H4zM12 5v16"/>',
      note: '<path d="M5 3h10l4 4v14H5zM15 3v5h4M8 12h8M8 16h6"/>',
      search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>',
      settings: '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>',
      close: '<path d="m6 6 12 12M6 18 18 6"/>',
      refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 6a8 8 0 0 1 14 6M4 12a8 8 0 0 0 14 6"/>',
      spark: '<path d="m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4z"/>',
      globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'
    };
    return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.note}</svg>`;
  }
  async function api(method, path, body) {
    const init = { method, credentials: "same-origin", cache: "no-store", headers: { "x-marinara-csrf": "1" } };
    if (method !== "GET") {
      init.headers["content-type"] = "application/json";
      init.body = JSON.stringify(body ?? {});
    }
    let response;
    try {
      response = await LV.fetch(path.startsWith("/api/") ? path : BASE + path, init);
    } catch {
      throw Error("루미버스 서버에 연결하지 못했습니다. 잠시 뒤에 다시 시도해 주세요.");
    }
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: text.slice(0, 200) };
    }
    if (response.status === 404 && !data?.error)
      throw Error("확장의 기억 서재 쪽이 응답하지 않습니다. 확장이 켜져 있는지, 권한이 허용돼 있는지 확인해 주세요.");
    if (response.status === 401)
      throw Error("마리나라 로그인이 끝났습니다. 페이지를 새로 고쳐 다시 로그인한 뒤 기억 서재를 열어 주세요.");
    if (!response.ok)
      throw Error(data?.error || `서버 오류 (${response.status})`);
    return data;
  }
  let recallReportData = null;
  let recallReportRoom = "";
  let recallReportError = "";
  let recallReportLoading = false;
  async function ensureRecallReport() {
    if (tab !== "inject" || !room || recallReportLoading || recallReportRoom === room && (recallReportData || recallReportError))
      return;
    const id = room;
    recallReportLoading = true;
    render();
    try {
      const report = await api("GET", `/chats/${encodeURIComponent(id)}/recall-report`);
      if (room === id && !disposed) {
        recallReportData = report;
        recallReportRoom = id;
        recallReportError = "";
      }
    } catch (error) {
      if (room === id) {
        recallReportData = null;
        recallReportRoom = id;
        recallReportError = error?.message || String(error);
      }
    } finally {
      recallReportLoading = false;
      if (!disposed)
        render();
    }
    if (room !== id)
      ensureRecallReport();
  }
  const lazy = {};
  const lazyPart = (name) => lazy[name] ||= { room: "", key: "", data: null, error: "", loading: false };
  const lazyData = (name) => {
    const p = lazyPart(name);
    return p.room === room ? p.data : null;
  };
  const lazyError = (name) => {
    const p = lazyPart(name);
    return p.room === room ? p.error : "";
  };
  async function ensureLazy(name, route, key) {
    const p = lazyPart(name);
    const id = room;
    if (!id || p.loading || p.room === id && p.key === key && (p.data || p.error))
      return;
    p.loading = true;
    try {
      const data = await api("GET", `/chats/${encodeURIComponent(id)}/${route}`);
      if (room === id && !disposed) {
        p.data = data;
        p.room = id;
        p.key = key;
        p.error = "";
      }
    } catch (error) {
      if (room === id) {
        p.data = null;
        p.room = id;
        p.key = key;
        p.error = error?.message || String(error);
      }
    } finally {
      p.loading = false;
      if (!disposed)
        render();
    }
  }
  function ensureLazyParts() {
    if (!info || tab !== "home")
      return;
    if (info.selectedCount > 0)
      ensureLazy("selected", "selected-memories", info.selectedStamp);
    if (info.attributionRuns > 0 && (attributionFilter || openLists.has("attrlog")))
      ensureLazy("attribution", "attribution-log", info.attributionStamp);
  }
  async function loadRoom(id) {
    noteRecentRoom(id);
    const sequence = ++roomLoadSequence;
    if (trRoom !== id) {
      trMap = {};
      trPending = 0;
      trError = "";
      trWorking = false;
      trRoom = id;
    }
    if (!id) {
      info = null;
      store = null;
      storeRoom = "";
      return;
    }
    const i = await api("GET", `/chats/${encodeURIComponent(id)}`);
    if (sequence !== roomLoadSequence || room !== id || disposed)
      return;
    info = i;
    recallReportData = null;
    recallReportRoom = "";
    recallReportError = "";
    if (tab === "inject")
      ensureRecallReport();
    await syncGlossary(id);
    if (sequence !== roomLoadSequence || room !== id || disposed)
      return;
    await loadTranslations(id);
    if (sequence !== roomLoadSequence || room !== id || disposed)
      return;
    if (needsNames())
      await loadNames(id);
    if (sequence !== roomLoadSequence || room !== id || disposed)
      return;
    if (needsWorld())
      await loadWorld(id);
    if (sequence !== roomLoadSequence || room !== id || disposed)
      return;
    if (needsConflicts())
      await loadConflicts(id);
    if (sequence !== roomLoadSequence || room !== id || disposed)
      return;
    if (needsThreads())
      await loadThreads(id);
    if (sequence !== roomLoadSequence || room !== id || disposed)
      return;
    if (!needsScenes())
      return;
    if (storeRoom !== id || !store) {
      const scenes = await api("GET", `/chats/${encodeURIComponent(id)}/scenes`);
      if (sequence !== roomLoadSequence || room !== id || disposed)
        return;
      store = scenes;
      storeRoom = id;
    }
    if (selectedScene && !store.scenes.some((x) => x.id === selectedScene))
      selectedScene = "";
    if (!selectedScene && selectedGroup === null)
      selectedScene = store.scenes.at(-1)?.id || "";
  }
  const needsNames = () => ["names", "life", "person", "search"].includes(tab);
  const needsWorld = () => ["world", "notebook", "person", "home"].includes(tab);
  async function loadWorld(id) {
    try {
      const w = await api("GET", `/chats/${encodeURIComponent(id)}/world`);
      if (room !== id || disposed)
        return;
      world = w;
      worldRoom = id;
      worldError = "";
    } catch (error) {
      if (room !== id)
        return;
      world = null;
      worldError = error?.message || String(error);
    }
  }
  async function ensureWorld() {
    if (!needsWorld() || !room || world && worldRoom === room)
      return;
    await loadWorld(room);
    render();
  }
  const needsConflicts = () => tab === "facts";
  async function loadConflicts(id) {
    let next = null;
    try {
      next = await api("GET", `/chats/${encodeURIComponent(id)}/conflicts`);
    } catch {}
    if (room !== id || disposed)
      return false;
    const changed = conflictsRoom !== id || JSON.stringify(conflicts) !== JSON.stringify(next);
    conflicts = next;
    conflictsRoom = id;
    return changed;
  }
  async function ensureConflicts() {
    if (!needsConflicts() || !room)
      return;
    const id = room;
    const changed = await loadConflicts(id);
    if (!disposed && room === id && needsConflicts() && changed)
      render();
  }
  async function loadNames(id) {
    try {
      const n = await api("GET", `/chats/${encodeURIComponent(id)}/names`);
      if (room !== id || disposed)
        return;
      names = n;
      namesRoom = id;
      namesError = "";
    } catch (error) {
      if (room !== id)
        return;
      names = null;
      namesError = error?.message || String(error);
    }
  }
  async function ensureNames() {
    if (!needsNames() || !room || names && namesRoom === room)
      return;
    await loadNames(room);
    render();
  }
  async function loadTranslations(id) {
    const sequence = roomLoadSequence;
    try {
      const t = await api("GET", `/chats/${encodeURIComponent(id)}/translations`);
      if (room !== id || disposed || sequence !== roomLoadSequence)
        return;
      trMap = t.items || {};
      trPending = t.missing || 0;
      trError = t.error || "";
      trWorking = Boolean(t.working);
      trAuto = t.auto !== false;
      if (info?.translationStamp != null)
        trStamp = info.translationStamp;
    } catch (error) {
      if (room === id && !disposed && sequence === roomLoadSequence)
        trError = error?.message || String(error);
    }
  }
  async function syncGlossary(id) {
    try {
      await LV.syncGlossary(id);
    } catch {}
  }
  function ko(text) {
    const t = trMap[String(text ?? "").trim()];
    return t && t !== text ? t : null;
  }
  const trLine = (value) => {
    const list = Array.isArray(value) ? value : [value];
    const korean = list.map((x) => ko(x) || x);
    return korean.some((x, i) => x !== list[i]) ? `<label class="tr-inline ko-line">한국어<input class="ko-edit" data-ko-src="${esc(list.join(" · "))}" data-ko-old="${esc(korean.join(" · "))}" value="${esc(korean.join(" · "))}"></label>` : "";
  };
  const withKo = (text) => ko(text) ? `${esc(text)} <small class="tr-inline">(${esc(ko(text))})</small>` : esc(text);
  const nameShown = (field) => String(field ?? "").split(/(\s*[·,、]\s*)/).map((part, i) => i % 2 ? part : trMap[part] || part).join("");
  const josa = (word, withFinal, without) => {
    const ch = String(word || "").trim().slice(-1);
    if (/[가-힣]/.test(ch))
      return (ch.charCodeAt(0) - 44032) % 28 ? withFinal : without;
    return /[aeiouy]$/i.test(ch) ? without : /[a-z]$/i.test(ch) ? withFinal : `${withFinal}(${without})`;
  };
  const trNote = (text) => ko(text) ? `<p class="tr-note full"><span>한국어</span>${esc(ko(text))}</p>` : "";
  const shown = (text) => ko(text) || text || "";
  const trEdit = (text) => {
    const k = ko(text);
    if (!k)
      return "";
    return `<label class="tr-edit full"><span>한국어 · 고치면 저장할 때 원래 언어(영어·중국어) 기억도 고쳐집니다</span><textarea class="event-field" data-tr-src="${esc(String(text).trim())}" data-tr-ko="${esc(k)}">${esc(k)}</textarea></label>`;
  };
  const englishFieldOf = (box) => {
    const prev = box.closest(".tr-edit")?.previousElementSibling;
    if (!prev)
      return null;
    return prev.matches("input, textarea") ? prev : prev.querySelector("input, textarea");
  };
  function koreanEditsIn(scope) {
    const pending = [];
    for (const box of scope?.querySelectorAll("textarea[data-tr-src]") || []) {
      const after = box.value.trim();
      if (!after || after === box.dataset.trKo.trim())
        continue;
      const field = englishFieldOf(box);
      if (!field || field.value.trim() !== box.dataset.trSrc)
        continue;
      pending.push({ en: box.dataset.trSrc, ko: after });
    }
    return pending;
  }
  async function applyKoreanEdits(pending, body) {
    if (!pending.length)
      return body;
    const result = await api("POST", `/chats/${encodeURIComponent(room)}/translations/back`, { items: pending.map(({ en, ko }) => ({ en, ko })) });
    const next = new Map;
    (result?.items || []).forEach((x, i) => {
      if (pending[i] && x?.en)
        next.set(pending[i].en, x.en);
    });
    const swap = (v, key) => {
      if (key === "quotes" || key === "loose")
        return v;
      if (typeof v === "string")
        return next.get(v.trim()) ?? v;
      if (Array.isArray(v))
        return v.map((x) => swap(x));
      if (v && typeof v === "object")
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x, k)]));
      return v;
    };
    return swap(body);
  }
  async function ensureScenes() {
    if (!needsScenes() || !room || store && storeRoom === room && threadsFresh() || scenesLoading)
      return;
    const id = room;
    scenesLoading = true;
    render();
    try {
      if (needsThreads())
        await loadThreads(id);
      if (room !== id || disposed)
        return;
      if (!store || storeRoom !== id) {
        const scenes = await api("GET", `/chats/${encodeURIComponent(id)}/scenes`);
        if (room !== id || disposed)
          return;
        store = scenes;
        storeRoom = id;
      }
      if (selectedScene && !store.scenes.some((x) => x.id === selectedScene))
        selectedScene = "";
      if (!selectedScene && selectedGroup === null)
        selectedScene = store.scenes.at(-1)?.id || "";
    } catch (error) {
      lastError = error?.message || String(error);
    } finally {
      scenesLoading = false;
      if (!disposed)
        render();
    }
  }
  async function refresh() {
    lastError = "";
    if (!rooms.length)
      rooms = await api("GET", "/chats") || [];
    store = null;
    storeRoom = "";
    if (!room)
      room = activeChatId() || rooms[0]?.id || "";
    await loadRoom(room);
    schedulePoll();
  }
  const RECENT_ROOMS = 5;
  function recentRooms() {
    try {
      return JSON.parse(localStorage.getItem("memory-module-recent-rooms") || "[]").filter((x) => typeof x === "string");
    } catch {
      return [];
    }
  }
  function noteRecentRoom(id) {
    if (!id)
      return;
    try {
      localStorage.setItem("memory-module-recent-rooms", JSON.stringify([id, ...recentRooms().filter((x) => x !== id)].slice(0, RECENT_ROOMS)));
    } catch {}
  }
  function roomTab(id) {
    try {
      const t = JSON.parse(localStorage.getItem("memory-module-room-tabs") || "{}")[id];
      return VIEWS[t] ? t : "";
    } catch {
      return "";
    }
  }
  function rememberRoomTab(id, t) {
    if (!id || !t)
      return;
    try {
      const all = JSON.parse(localStorage.getItem("memory-module-room-tabs") || "{}");
      all[id] = t;
      localStorage.setItem("memory-module-room-tabs", JSON.stringify(all));
    } catch {}
  }
  function sceneOf(number) {
    return number == null ? null : (store?.scenes || []).find((x) => x.start <= number && number <= x.end) || null;
  }
  function sceneLink(scene, label = "") {
    return scene ? `<span class="chip-wrap"><a href="#" class="record-link chip" data-goto-scene="${esc(scene.id)}"><span class="chip-id">${esc(scene.id)}</span><span class="chip-title">${esc(shown(scene.title))}</span><span class="chip-arrow">›</span></a>${label ? `<small>${esc(label)}</small>` : ""}</span>` : "";
  }
  function sceneRef(id, label = "", titles = {}) {
    if (!id)
      return "";
    return sceneLink({ id, title: titles?.[id] || (store?.scenes || []).find((x) => x.id === id)?.title || "" }, label);
  }
  const sceneRefs = (...refs) => {
    const html = refs.filter(Boolean).join("");
    return html ? `<div class="record-links">${html}</div>` : "";
  };
  function threadsIn(scene) {
    const inside = (n) => n != null && scene.start <= n && n <= scene.end;
    const out = [];
    for (const t of threadList()) {
      const how = inside(t.openedAt?.number) ? "시작" : (t.closed?.evidence || []).some((p) => inside(p.number)) ? "끝남" : [...t.evidence || [], ...t.clues || []].some((p) => inside(p.number)) || inside(t.latest?.number) ? "바뀜" : "";
      if (how)
        out.push({ t, how });
    }
    return out;
  }
  const notebookJobKey = (i) => {
    const j = i?.notebookJob;
    return j ? `${j.state}:${j.done}:${j.kept}:${j.stage || ""}` : "";
  };
  function running() {
    return info && (info.job?.state === "running" || info.sceneJob?.state === "running");
  }
  function schedulePoll() {
    clearTimeout(pollTimer);
    if (!open || disposed || !room)
      return;
    const was = running();
    pollTimer = setTimeout(async () => {
      try {
        if (!busy) {
          if (was) {
            storeRoom = "";
            await loadRoom(room);
          } else {
            const wasPreparing = info?.translationPrep?.working;
            const polledRoom = room;
            const polledInfo = await api("GET", `/chats/${encodeURIComponent(polledRoom)}`);
            if (polledRoom !== room || disposed) {
              schedulePoll();
              return;
            }
            const nbBefore = notebookJobKey(info);
            info = polledInfo;
            if (notebookJobKey(info) !== nbBefore) {
              if (needsWorld())
                await loadWorld(room);
              if (tab === "notebook" && !editing())
                render();
            }
            if ((wasPreparing || info?.translationPrep?.working) && tab === "settings" && !editing())
              render();
            const stampChanged = polledInfo.translationStamp != null && polledInfo.translationStamp !== trStamp;
            if (trPending || stampChanged) {
              const before = `${trPending}:${trError}:${trWorking}:${trStamp}`;
              await loadTranslations(room);
              trStamp = polledInfo.translationStamp ?? trStamp;
              if (`${trPending}:${trError}:${trWorking}:${trStamp}` !== before && !editing())
                render();
            }
          }
          if (was && !running())
            notice = [info?.job?.state, info?.sceneJob?.state].includes("error") ? "정리가 멈췄습니다. 아래 오류를 확인해 주세요." : "정리가 끝났습니다.";
          if (was || running())
            editing() ? renderStatus() : render();
        }
      } catch {}
      schedulePoll();
    }, was || info?.translationPrep?.working || info?.displayTranslating || info?.notebookJob?.state === "running" ? 3000 : 1e4);
  }
  let foldTab = "";
  function foldKeys(content) {
    const seen = new Map;
    if (typeof content?.querySelectorAll !== "function")
      return [];
    return [...content.querySelectorAll("details") || []].map((d) => {
      const summary = d.querySelector(":scope > summary");
      const own = Object.entries(d.dataset).find(([k, v]) => v && k !== "act")?.join(":");
      const words = (own || summary?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120);
      const n = (seen.get(words) || 0) + 1;
      seen.set(words, n);
      return [d, `${words}#${n}`];
    });
  }
  function foldState(content) {
    if (foldTab !== tab) {
      foldTab = tab;
      return null;
    }
    return new Map(foldKeys(content).map(([d, key]) => [key, d.open]));
  }
  function restoreFolds(content, folds) {
    if (!folds?.size)
      return;
    for (const [d, key] of foldKeys(content))
      if (folds.has(key) && d.open !== folds.get(key))
        d.open = folds.get(key);
  }
  function editing() {
    const el = root?.activeElement;
    return Boolean(el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  }
  function renderStatus() {
    if (!root)
      return;
    root.querySelector("#panel").classList.toggle("is-running", Boolean(busy || info && running()));
    root.querySelector("#status").textContent = running() ? "정리 중입니다… 3초마다 새로 확인합니다." : notice;
  }
  async function act(fn, done, options = {}) {
    if (busy)
      return;
    busy = true;
    lastError = "";
    notice = "";
    render();
    try {
      await fn();
      if (done)
        notice = done;
      if (options.reload !== false) {
        storeRoom = "";
        await loadRoom(room);
      }
    } catch (error) {
      lastError = error?.message || String(error);
    } finally {
      busy = false;
      render();
      schedulePoll();
    }
  }
  const roomName = () => {
    const r = rooms.find((x) => x.id === room);
    return r ? roomLabel(r) : "채팅방을 선택해 주세요";
  };
  function roomLabel(r) {
    const same = rooms.filter((x) => x.name === r.name).length > 1;
    const own = r.branch?.name && !/^new branch$/i.test(r.branch.name.trim()) ? `: ${r.branch.name}` : "";
    const when = (iso) => {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? "" : `${d.getMonth() + 1}.${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    const time = same ? when(r.lastMessageAt || r.updatedAt) : "";
    return `${r.name}${r.branch ? ` ↳ 분기${own}` : ""}${time ? ` · ${time}` : ""}`;
  }
  const tokens = (text) => Math.round(String(text || "").length / 1.5).toLocaleString();
  const day = (iso) => iso ? String(iso).slice(2, 10) : "";
  function quoteLine(q) {
    let text = String(q.text || "").replace(/<speaker="[^"]*">/g, "").replace(/<\/speaker>/g, "");
    const prefix = text.match(/^\s*([^|"“(]{1,20}?)\s*\|\s*/);
    const by = q.by || (prefix ? prefix[1].trim() : "");
    if (prefix)
      text = text.slice(prefix[0].length);
    if (typeof q.translation === "string" && q.translation.trim())
      text = `${text.trim()} (${q.translation.trim()})`;
    const lang = SPEECH_LANGS[q.lang] ? ` · ${SPEECH_LANGS[q.lang]}로` : "";
    const who = by ? `${by}${q.to ? ` → ${q.to}${q.toGuess ? "(추정)" : ""}` : ""}` : q.to ? `화자 미확정 → ${q.to}${q.toGuess ? "(추정)" : ""}` : /^\s*["“'‘「『]/.test(text) ? "대사" : "서술";
    return { who: who + lang, text: text.trim() };
  }
  const SPEECH_LANGS = { en: "영어", it: "이탈리아어", el: "그리스어", fr: "프랑스어", de: "독일어", es: "스페인어", pt: "포르투갈어", ru: "러시아어", la: "라틴어", ja: "일본어", zh: "중국어", ko: "한국어", grc: "고대 그리스어" };
  const SPEECH_MARKS = [['"', '"…"'], ["[", "[…]"], ["{", "{…}"], ["<", "<…>"], ["「", "「…」"], ["『", "『…』"], ["«", "«…»"]];
  let speechRows = null;
  let speechRowsRoom = null;
  function speechRowsFrom(rules) {
    return (rules || []).flatMap((r) => Object.entries(r.marks || {}).map(([mark, lang]) => ({ from: r.from, mark, lang })));
  }
  function speechMarksPaper() {
    if (!room || !info)
      return "";
    if (speechRowsRoom !== room || !speechRows) {
      speechRows = speechRowsFrom(info.speechMarks);
      speechRowsRoom = room;
    }
    const opt = (list, v) => list.map(([value, label]) => `<option value="${esc(value)}" ${value === v ? "selected" : ""}>${esc(label)}</option>`).join("");
    const langs = Object.entries(SPEECH_LANGS);
    const rows = speechRows.map((r, i) => `<div class="speech-row" data-speech-row="${i}">
        <label>시작 메시지<input type="number" min="1" data-speech-from value="${esc(String(r.from || 1))}"></label>
        <label>표시<select data-speech-mark>${opt(SPEECH_MARKS, r.mark)}</select></label>
        <label>언어<select data-speech-lang>${opt(langs, r.lang)}</select></label>
        <button data-act="speechRowRemove" data-i="${i}" title="이 줄 빼기">빼기</button></div>`).join("");
    const saved = speechRowsFrom(info.speechMarks);
    const dirty = JSON.stringify(saved) !== JSON.stringify(speechRows);
    return `<details class="paper" data-list="speechMarks" ${openLists.has("speechMarks") ? "open" : ""}><summary>페르소나 말 표시 · ${saved.length ? `${saved.length}개` : "없음"}</summary>
      <p class="hint">내 캐릭터가 표시마다 다른 언어로 말할 때 씁니다. 예를 들어 <b>"…"는 영어, […]는 이탈리아어</b>로 정해 두면 […] 줄도 대사로 저장되고, 기억에는 "(이탈리아어로)"처럼 무슨 언어로 한 말인지 함께 들어갑니다. 대사를 한국어로 적어도 됩니다.</p>
      <p class="hint">나중에 표시의 뜻을 바꿀 때는 지우지 말고 <b>시작 메시지</b>를 그때 번호로 한 새 줄을 더하세요. 그 메시지부터 새 규칙을 쓰고, 그 전 대사는 그때 규칙대로 남습니다. 내 메시지에만 적용되고, 저장하면 이미 저장된 대사도 다음 정리 때 다시 읽어 언어를 붙입니다(모델 호출 없음).</p>
      ${rows || '<p class="hint">아직 없습니다.</p>'}
      <div class="speech-actions"><button data-act="speechRowAdd">줄 더하기</button><button data-act="speechSave" ${dirty ? "" : "disabled"}>저장</button>${dirty ? '<small class="hint">저장하지 않은 변경이 있습니다.</small>' : ""}</div>
    </details>`;
  }
  let setupDraft = null;
  let setupDraftRoom = null;
  function viewSetup() {
    if (!room || !info)
      return emptyRoom();
    const saved = { lore: info.setup?.lore || "", rules: info.setup?.rules || "" };
    if (setupDraftRoom !== room || !setupDraft) {
      setupDraft = { ...saved };
      setupDraftRoom = room;
    }
    const count = (t) => t ? `${t.length.toLocaleString()}자` : "비어 있음";
    return `<div class="eyebrow">ROOM SETUP</div><h1>배경 설정 · 진행 규칙</h1>
      <p class="intro">이 방에서 처음부터 정해 둔 것을 적어 두는 곳입니다. 작가 노트에 있던 내용을 옮겨 와도 됩니다. 적은 그대로 들어가고 번역하지 않습니다. 기억 갱신을 꺼 둔 방에도 들어가고, <b>{{user}}</b> 같은 매크로는 바뀌지 않습니다. 칸마다 12,000자까지 쓸 수 있습니다.</p>
      <div class="paper"><h2>배경 설정 <small class="hint">사실 · ${count(saved.lore)}</small></h2>
        <p class="hint">인물, 관계, 과거, 비밀처럼 <b>이야기 속 사실</b>을 적어 주세요. 답글마다 기억 맨 앞에 들어가고, 기억을 정리하는 모델도 이 내용을 참고해 인물과 비밀을 헷갈리지 않습니다. 정리할 때는 앞부분 6,000자까지만 읽습니다.</p>
        <label class="full"><textarea class="event-field" data-setup="lore" style="min-height:260px" maxlength="12000" placeholder="예: 두 사람은 오래전부터 아는 사이다. 마을 사람들에게는 정체를 숨긴다.">${esc(setupDraft.lore)}</textarea></label>
      </div>
      <div class="paper"><h2>진행 규칙 <small class="hint">지시 · ${count(saved.rules)}</small></h2>
        <p class="hint">대사 형식, 문체, 금지 표현, 내 메시지의 표시를 어떻게 읽을지 같은 <b>지시</b>를 적어 주세요. 롤플레이 답글을 쓸 때 프롬프트 끝 쪽(출력 형식 자리)에 들어가 잘 지켜집니다. Marinara의 프롬프트 미리보기에서 확인할 수 있습니다.</p>
        <label class="full"><textarea class="event-field" data-setup="rules" style="min-height:260px" maxlength="12000" placeholder="예: 대사와 대사 사이에는 빈 줄. 내 메시지의 <…>는 고대 그리스어로 한 말.">${esc(setupDraft.rules)}</textarea></label>
      </div>
      <div class="buttons"><button class="primary" data-act="setupSave">저장</button></div>
      <p class="hint">내 메시지의 표시(""·[]·&lt;&gt; 등)를 기억에 언어로 남기는 설정은 <b>설정 → 기억 언어 → 페르소나 말 표시</b>에 있습니다.</p>`;
  }
  function prepNote() {
    const p = info?.translationPrep;
    if (!p || !p.total)
      return "";
    const name = p.target === "en" ? "영어" : "한국어";
    if (p.working)
      return `<p class="hint"><b>이 방 기억을 ${name}로 옮기는 중입니다</b> — ${p.total - p.left} / ${p.total}줄. 창을 닫아도 서버에서 계속합니다.</p>`;
    if (p.error)
      return `<p class="hint"><b>번역하지 못했습니다.</b> 남은 ${p.left}줄은 원래 언어로 들어가고, 잠시 뒤 다시 시도합니다. (${esc(p.error)})</p>`;
    if (p.left)
      return `<p class="hint">이 방 기억 ${p.total}줄 중 ${p.left}줄이 아직 번역되지 않았습니다. 잠시 뒤 다시 시도합니다.</p>`;
    return `<p class="hint"><b>이 방 기억은 ${name}로 넣을 준비가 끝났습니다</b> (${p.total}줄).</p>`;
  }
  function healthNote() {
    const h = info?.health;
    if (!h)
      return "";
    const NAMES = { macro: "{{memory_ledger}} 자리 채우기", app: "답변 뒤 자동 정리와 이 화면", speakers: "말풍선 태그 되살리기", speakerNamesPrompt: "대사 이름 표시 지침", speakerPrompt: "화자 태그 생성 지침", speakerPreview: "화자 태그 미리보기 지침", speakerDryRun: "화자 태그 미리 생성 지침", namesPreview: "진행 규칙·대사 이름 미리보기", namesDryRun: "진행 규칙·대사 이름 미리 생성" };
    const notes = [];
    for (const b of h.broken || [])
      notes.push(b.reason === "version" ? `기억 파일 ${b.file}은(는) 이 버전의 기억 모듈이 모르는 형식입니다(${b.error}). 더 새 버전에서 만든 파일일 수 있습니다. 덮어쓰지 않도록 이 파일의 저장과 정리를 멈췄습니다. 기억 모듈을 그 파일을 만든 버전 이상으로 업데이트해 주세요.${b.backup ? ` 원본 복사본: ${b.backup}` : ""}` : `기억 파일 ${b.file}이(가) 손상되어 읽지 못했습니다. 덮어쓰지 않도록 이 파일의 저장과 정리를 멈췄습니다.${b.backup ? ` 원본 복사본: ${b.backup}` : ""} 파일을 고치거나 지운 뒤 마리나라를 다시 켜 주세요.`);
    if (h.failed?.length)
      notes.push(`이 마리나라 버전에서는 ${h.failed.map((k) => NAMES[k] || k).join(", ")} 기능이 꺼져 있습니다. 마리나라는 그대로 정상 작동합니다. 기억 모듈 업데이트가 나오면 설치해 주세요.`);
    const tested = Array.isArray(h.testedList) && h.testedList.length ? h.testedList : h.tested ? [h.tested] : [];
    if (h.marinara && tested.length && !tested.includes(h.marinara))
      notes.push(`마리나라 ${h.marinara} 버전입니다. 기억 모듈은 ${tested.join(", ")}에서 확인했습니다.${h.failed?.length ? "" : " 지금은 모든 기능이 정상으로 붙었습니다."}`);
    return notes.length ? `<div class="note">${notes.map(esc).join("<br>")}</div>` : "";
  }
  function selectedSummaryHtml(x) {
    const normalize = (text) => String(text || "").replace(/\s+/g, " ").trim();
    const summary = normalize(x.summary);
    const parts = x.parts || [];
    if (!summary || parts.some((p) => normalize(p.text) === summary) || normalize(parts.map((p) => p.text).join(" ")) === summary)
      return "";
    return "<p>" + esc(x.summary) + "</p>";
  }
  function selectedMemoriesHtml() {
    const loaded = Array.isArray(info?.selectedMemories) ? info.selectedMemories : lazyData("selected")?.items || null;
    const count = loaded ? loaded.length : info?.selectedCount || 0;
    if (!count)
      return "";
    const list = loaded || [];
    const wait = loaded ? "" : lazyError("selected") ? `<div class="note">${esc(lazyError("selected"))}</div>` : '<p class="hint">불러오는 중…</p>';
    return `<div class="paper"><h2>직접 선택한 기억 · ${count}개</h2><p class="hint">채팅에서 선택해 정리한 기억입니다. 관련된 내용이 나오면 원문과 함께 참고합니다.</p>${wait}${list.map((x) => `<details><summary>${esc(x.title)}${x.stale ? " · 원문 변경됨" : ""}</summary>${selectedSummaryHtml(x)}${x.parts.map((p) => `<blockquote>${esc(p.text)}</blockquote>`).join("")}<button data-act="deleteSelectedMemory" data-selected-id="${esc(x.id)}">삭제</button></details>`).join("")}</div>`;
  }
  function viewHome() {
    if (!info)
      return emptyRoom();
    loadServerStatus();
    const openCount = threadStats().open;
    const job = info.job || {};
    const sj = info.sceneJob || {};
    const rc = info.recall || {};
    const lt = info.summary?.lastTidy;
    return `
      <div class="eyebrow">MEMORY MODULE · v${esc(info.version || "?")}</div>
      <h1>${esc(roomName())}</h1>
      <p class="intro">지나간 대화를 장면·사실·장부로 정리해, 답변할 때마다 필요한 기억을 넣어 주는 기억 서재입니다. 이 방에서 기억을 켜 두면 답변마다 자동으로 정리되며, 여기서 고친 내용은 다음 답변부터 반영됩니다.</p>
      ${healthNote()}
      ${versionNote()}
      ${selectedMemoriesHtml()}
      ${info.summary?.needsRebuild ? `<div class="note">예전 메시지가 수정·삭제되어 장부(아직 끝나지 않은 일·최근 생활)를 처음부터 다시 정리해야 합니다. ${info.summary.rebuildFrom ? `다시 정리하기 전까지는 ${esc(info.summary.rebuildFrom)}번 메시지 전에 정리된 내용만 기억 칸에 넣습니다.` : "다시 정리하기 전까지는 장부 내용을 기억 칸에 넣지 않습니다."} 아래 '처음부터 다시 정리'를 눌러 주세요(장면 기억은 영향이 없습니다).</div>` : ""}
      <div class="metric-row">
        <div class="metric"><strong>${info.scenes?.count ?? 0}</strong><small>장면 · 메시지 ${info.scenes?.coveredThrough ?? "-"}번까지</small></div>
        ${info.scenes?.chapters ? `<div class="metric"><strong>${info.scenes.chapters}</strong><small>챕터</small></div>` : ""}
        <div class="metric"><strong>${info.scenes?.facts ?? 0}</strong><small>알게 된 사실</small></div>
        <div class="metric"><strong>${openCount}</strong><small>아직 끝나지 않은 일</small></div>
        <div class="metric"><strong>${tokens(info.rendered)}</strong><small>넣는 기억 (대략 토큰)</small></div>
      </div>
      <div class="paper">
        <div class="paper-toolbar"><h2>정리 작업</h2><span class="pill ${running() ? "" : "neutral"}">${running() ? "진행 중" : "대기"}</span></div>
        <p class="hint">장부: ${esc(STATE[job.state] || job.state || "쉬는 중")}${job.stage ? ` · ${esc(job.stage)}` : ""}${job.total ? ` (${job.done}/${job.total})` : ""}<br>
        장면: ${esc(STATE[sj.state] || sj.state || "쉬는 중")}${sj.stage ? ` · ${esc(sj.stage)}` : ""}${lt ? `<br>마지막 장부 점검: 닫음 ${lt.closed}${lt.feelingsResolved != null ? ` (풀린 감정 ${lt.feelingsResolved})` : ""} · 합침 ${lt.merged}${lt.updated ? ` · 지금 상황 고침 ${lt.updated}` : ""}` : ""}</p>
        ${job.error ? `<div class="note">${esc(job.error)}</div>` : ""}${sj.error ? `<div class="note">${esc(sj.error)}</div>` : ""}
        ${attributionLogHtml(info, sj)}
        <div class="buttons">
          <button class="primary" data-act="start" ${running() ? "disabled" : ""}>${icon("refresh")} 이어서 정리</button>
          <button data-act="tidy" ${running() ? "disabled" : ""}>장부 점검</button>
          <button data-act="fresh" ${running() ? "disabled" : ""}>${armed === "fresh" ? "한 번 더 누르면 처음부터 다시 정리" : "처음부터 다시 정리"}</button>
          ${info.scenes?.chapters ? `<button data-act="rebuildChapters" ${running() ? "disabled" : ""}>${armed === "chapters" ? "한 번 더 누르면 챕터를 다시 묶습니다" : "챕터만 다시 묶기"}</button>` : ""}
          ${running() ? '<button data-act="stop">멈추기</button>' : ""}
        </div>
        ${armed === "fresh" ? '<div class="note" role="status">처음부터 다시 정리하면 직접 고친 장면·사실도 사라집니다. <button data-act="backupDownload">먼저 백업 내려받기</button> 를 누르면 지금 상태가 파일로 저장되고, 이 확인 상태는 그대로 유지됩니다. 꼭 받으셔야 하는 것은 아닙니다.</div>' : ""}
        <small>‘이어서 정리’는 밀린 정리를 바로 처리합니다. ‘챕터만 다시 묶기’는 장면·사실·장부를 유지하고 챕터와 큰 흐름만 새로 만듭니다. 직접 고친 챕터·큰 흐름은 바뀌며, 정리 모델 사용량이 발생합니다. 처음부터 다시 정리하면 직접 고친 장면도 사라집니다.</small>
      </div>
      ${suggestionsCard()}
      ${trackersCard()}
      ${recentCard()}
      ${deadlinePaper()}
      ${costCard()}
      <div class="paper">
        <h2>최근 회상</h2>
        ${rc.at ? `<p class="hint">${rc.used === "model" ? "기억 모델이 골랐습니다" : "빠른 방식으로 골랐습니다"} · ${(rc.ms / 1000).toFixed(1)}초</p>
             ${rc.picks?.length ? rc.picks.map((p) => `<p><span class="pill">${esc(p.id)}</span> ${esc(shown(p.title || ""))}${p.why ? `<br><small>${esc(p.why)}</small>` : ""}</p>`).join("") : '<p class="hint">고른 장면이 없습니다.</p>'}
             ${rc.raw?.length ? `<small>원문에서 찾은 대목: ${rc.raw.map((x) => `${x.number}번`).join(", ")}</small>` : ""}
             ${rc.error ? `<div class="note">${esc(rc.error)}</div>` : ""}` : '<p class="hint">다음 답변부터 표시됩니다.</p>'}
      </div>`;
  }
  function deadlinePaper() {
    const list = info?.deadlines || [];
    if (!list.length)
      return "";
    const label = (d) => d.state === "shelved" ? `${-d.days}일 지남 · 보관 중` : d.state === "overdue" ? `${-d.days}일 지남` : d.state === "today" ? "오늘" : d.state === "ahead" ? `D-${d.days}` : "작중 날짜 모름";
    return `<div class="paper">
        <div class="paper-toolbar"><h2>기한</h2>${info.storyDate ? `<span class="pill neutral">작중 오늘 ${esc(info.storyDate)}</span>` : ""}</div>
        ${list.map((d) => `<p class="deadline ${esc(d.state)}"><span class="pill ${d.state === "ahead" || d.state === "unknown" ? "neutral" : ""}">${esc(label(d))}</span> <b title="${esc(d.title)}">${esc(shown(d.title))}</b><br><small>${esc(d.id)} · ${esc(d.date)}${d.time ? ` ${esc(d.time)}` : ""}${d.who ? ` · ${esc(d.who)}` : ""}</small></p>`).join("")}
        <small>기한이 가까운 것부터 답변마다 들어갑니다. 기한이 지나고 50개 메시지 동안 언급이 없으면 '보관 중'이 되어, 관련 이야기가 나올 때만 들어갑니다. 날짜는 장부 탭에서 고칠 수 있습니다.</small>
      </div>`;
  }
  function emptyRoom() {
    if (room && (scenesLoading || busy))
      return `<div class="empty">${icon("refresh")}불러오는 중입니다…</div>`;
    return `<div class="empty">${icon("library")}채팅방을 선택해 주세요. 루미버스에서 채팅방을 열면 그 방이 먼저 표시됩니다.</div>`;
  }
  function viewScenes() {
    if (!store)
      return emptyRoom();
    if (!store.scenes.length)
      return `<h1>장면</h1><div class="empty">${icon("folder")}아직 장면이 없습니다. 컨텍스트 밖으로 밀려난 메시지가 생기면 정리됩니다.</div>`;
    const firstInside = info?.scenes?.firstInside;
    const chapters = store.chapters || [];
    const chapterOf = (id) => chapters.find((c) => c.scenes.includes(id)) || null;
    if (selectedGroup === null || selectedGroup && !chapters.some((c) => c.id === selectedGroup))
      selectedGroup = chapterOf(selectedScene)?.id || "";
    const chapter = chapters.find((c) => c.id === selectedGroup) || null;
    const inGroup = chapter ? store.scenes.filter((x) => chapter.scenes.includes(x.id)) : store.scenes.filter((x) => !chapterOf(x.id));
    const bar = chapters.length ? `<div class="chapter-bar">${chapters.map((c) => `<button class="chapter-chip ${c.id === selectedGroup ? "is-selected" : ""}" data-group="${esc(c.id)}"><span class="chip-id">${esc(c.id)}</span>${esc(shown(c.title))}</button>`).join("")}<button class="chapter-chip ${selectedGroup === "" ? "is-selected" : ""}" data-group=""><span class="chip-id">NOW</span>최근 장면</button></div>` : "";
    const shelf = inGroup.map((s) => {
      const i = store.scenes.indexOf(s);
      const outside = firstInside == null || s.start < firstInside;
      return `<button class="file-index ${s.id === selectedScene ? "is-selected" : ""} ${outside ? "" : "is-current"}" data-scene="${esc(s.id)}">
          <span class="file-code">${esc(s.id)}<span class="file-range">메시지 ${s.start}~${s.end}</span></span><span class="file-spine">SCENE ${String(i + 1).padStart(3, "0")}</span>
          <h3 title="${esc(s.title)}">${esc(shown(s.title))}</h3><span class="barcode"></span>
          <span class="file-foot"><span>${esc(s.time || "")}</span><span>${s.edited ? "고침" : ""}</span></span></button>`;
    }).join("");
    const s = inGroup.find((x) => x.id === selectedScene);
    const arcs = store.arcs || [];
    const arc = arcs.find((a) => a.id === selectedArc) || null;
    const arcBar = arcs.length ? `<p class="hint">큰 흐름 — 오래된 챕터 여러 개를 한 번 더 묶은 것입니다. 기억 칸의 '지난 이야기 흐름' 맨 앞에 늘 들어갑니다.</p><div class="chapter-bar arc-bar">${arcs.map((a) => `<button class="chapter-chip ${a.id === selectedArc ? "is-selected" : ""}" data-arc="${esc(a.id)}"><span class="chip-id">${esc(a.id)} · ${esc(a.chapters[0])}~${esc(a.chapters.at(-1))}</span>${esc(a.title)}</button>`).join("")}</div>${arc ? arcEditor(arc) : ""}` : "";
    return `<div class="eyebrow">SCENES · ${store.scenes.length}${chapters.length ? ` · CHAPTERS · ${chapters.length}` : ""}</div><h1>장면</h1>
      <p class="intro">ON AIR 도장이 찍힌 카드는 아직 모델이 원문으로 직접 보고 있는 장면입니다(기억 칸에는 들어가지 않습니다). 카드를 누르면 아래에서 고치실 수 있습니다.${chapters.length ? " 오래된 장면은 챕터로 묶여, 기억 칸에는 챕터 요약으로 들어갑니다." : ""}</p>
      ${arcBar}${bar}${chapters.length ? `<div class="buttons"><button data-act="rebuildChapters" ${running() ? "disabled" : ""}>${armed === "chapters" ? "한 번 더 누르면 챕터를 다시 묶습니다" : "챕터만 다시 묶기"}</button><small>장면·사실·장부는 그대로 두고 챕터와 큰 흐름만 새로 묶습니다. 챕터·큰 흐름을 직접 고친 내용은 사라집니다.</small></div>` : ""}${chapter ? chapterEditor(chapter) : ""}
      <div class="file-shelf" id="shelf">${shelf || '<p class="hint">이 묶음에는 장면이 없습니다.</p>'}</div>${s ? sceneEditor(s) : ""}`;
  }
  const SEARCH_TEXT = new Set(["title", "summary", "text", "why", "time", "place", "weather", "what", "kept", "detail", "cause", "need", "about", "who", "toward", "by", "to", "how", "turns", "keep", "present"]);
  const SEARCH_NESTED = new Set(["events", "quotes", "loose", "recollections", "later", "learned", "latest", "closed", "evidence", "clues"]);
  const withKoText = (text) => {
    const k = ko(text);
    return k ? `${text} ${k}` : text;
  };
  function searchableText(value) {
    if (value == null)
      return "";
    if (Array.isArray(value))
      return value.map(searchableText).filter(Boolean).join(" ");
    if (typeof value !== "object")
      return withKoText(String(value));
    const parts = [];
    for (const [k, v] of Object.entries(value)) {
      if (v == null)
        continue;
      if (SEARCH_TEXT.has(k))
        parts.push(Array.isArray(v) ? v.filter((x) => typeof x === "string").map(withKoText).join(" ") : typeof v === "string" ? withKoText(v) : "");
      else if (SEARCH_NESTED.has(k))
        parts.push(searchableText(v));
    }
    return parts.filter(Boolean).join(" ").replace(/\s+/g, " ");
  }
  function searchVariants(raw) {
    const low = (x) => String(x ?? "").trim().toLocaleLowerCase();
    const q = low(raw);
    const out = q ? [q] : [];
    if (!q)
      return out;
    const add = (x) => {
      const v = low(x);
      if (v && !out.includes(v))
        out.push(v);
    };
    const groups = [];
    if (names && namesRoom === room) {
      for (const [canon, p] of Object.entries(names.people || {}))
        groups.push([canon, p?.display, ...p?.aliases || []]);
      const entries = names.address?.entries || [];
      for (const e of entries) {
        const t = entries.find((x) => x.id === e.pairWith);
        if (t)
          groups.push([e.term, t.term]);
      }
    }
    for (const g of groups) {
      const list = g.filter((x) => typeof x === "string" && x.trim());
      if (!list.some((x) => low(x) === q || low(x).split(/\s+/).includes(q)))
        continue;
      for (const x of list) {
        add(x);
        const first = low(x).split(/\s+/)[0];
        if (first.length >= 2)
          add(first);
      }
    }
    for (const [k, v] of Object.entries(trMap))
      if (k.length <= 40 && (low(k) === q || low(v) === q)) {
        add(k);
        add(v);
      }
    return out;
  }
  function quoteRecords() {
    const out = [];
    for (const sc of store?.scenes || [])
      for (const e of sc.events || [])
        for (const q of e.quotes || []) {
          const l = quoteLine(q);
          const korean = q.translation ? null : ko(q.text);
          out.push({ id: sc.id, title: `${sc.id} · ${l.who}`, text: korean ? `${l.text} (${korean})` : l.text, people: [q.by, q.to].filter(Boolean) });
        }
    return out;
  }
  function mentions(record, who) {
    const fields = [record.who, record.toward, record.about, ...record.present || [], ...record.people || []].filter(Boolean).map(String);
    return fields.some((f) => f.includes(who)) || searchableText(record).includes(who);
  }
  function viewSearch() {
    if (!store)
      return emptyRoom();
    const query = searchQuery.toLocaleLowerCase();
    const groups = [
      ["장면", "scene", store.scenes || []],
      ["대사", "quote", quoteRecords()],
      ["챕터", "chapter", store.chapters || []],
      ["큰 흐름", "arc", store.arcs || []],
      ["사실", "fact", store.facts || []],
      ["미해결·닫힌 기록", "thread", threadList()]
    ].filter(([, kind]) => searchKind === "all" || kind === searchKind);
    const results = [];
    const variants = searchVariants(searchQuery);
    const find = (text) => {
      const lower = text.toLocaleLowerCase();
      let best = null;
      for (const v of variants) {
        const i = lower.indexOf(v);
        if (i >= 0 && (!best || i < best.at))
          best = { at: i, length: v.length };
      }
      return best;
    };
    if (query)
      for (const [label, kind, records] of groups)
        for (const record of records) {
          if (searchWho !== "all" && !mentions(record, searchWho))
            continue;
          const text = kind === "quote" ? record.text : searchableText(record);
          const hit = find(text);
          if (!hit)
            continue;
          const start = Math.max(0, hit.at - 45);
          const end = hit.at + hit.length + 110;
          const excerpt = `${start ? "…" : ""}${text.slice(start, end)}${text.length > end ? "…" : ""}`;
          results.push(`<a href="#" class="record-link record-row" data-goto-${kind === "quote" ? "scene" : kind}="${esc(record.id)}"><span class="pill neutral">${label}</span><span class="row-main"><b>${esc(record.title || record.about || record.id)}</b><small>${esc(excerpt)}</small></span><span class="chip-arrow">›</span></a>`);
        }
    return `<h1>기억 검색</h1><p class="intro">이 방의 장면·대사·챕터·큰 흐름·사실·미해결 기록과 닫힌 기록에서 입력한 글자를 찾습니다. 영어·중국어 기억은 한국어 번역으로도 찾습니다(번역이 아직 없는 기억은 원문으로만). 종류와 인물로 거를 수 있습니다. 결과를 누르면 해당 기록으로 이동합니다.</p>
      <form id="memorySearch" class="memory-search"><label for="memorySearchInput">검색어</label><div class="buttons"><input id="memorySearchInput" type="search" value="${esc(searchDraft)}" placeholder="이름, 대사, 장소 등" autocomplete="off"><button class="primary" type="submit">${icon("search")}검색</button><button type="button" data-act="clearSearch">초기화</button></div>
        <div class="buttons search-filters"><select id="searchKind" aria-label="종류로 거르기"><option value="all">모든 종류</option>${[["scene", "장면"], ["quote", "대사"], ["chapter", "챕터"], ["arc", "큰 흐름"], ["fact", "사실"], ["thread", "미해결·닫힌 기록"]].map(([k, l]) => `<option value="${k}" ${searchKind === k ? "selected" : ""}>${l}</option>`).join("")}</select>
        <select id="searchWho" aria-label="인물로 거르기"><option value="all">모든 인물</option>${personNames().map((n) => `<option value="${esc(n)}" ${searchWho === n ? "selected" : ""}>${esc(nameShown(n))}</option>`).join("")}</select></div></form>
      <div role="status">${query ? `${results.length}개 검색 결과` : "검색어를 입력하고 검색 버튼이나 Enter를 눌러 주세요."}</div>
      <div class="record-list">${results.join("") || (query ? '<p class="hint">일치하는 기억이 없습니다.</p>' : "")}</div>`;
  }
  function arcEditor(a) {
    return `<div class="paper chapter-paper" id="arcEditor" data-id="${esc(a.id)}">
      <div class="paper-toolbar"><h2>${esc(a.id)} · ${esc(a.chapters[0])}~${esc(a.chapters.at(-1))}${a.time ? ` · ${esc(a.time)}` : ""}</h2>${a.edited ? '<span class="pill">직접 고침</span>' : ""}</div>
      <div class="form-grid">
        <label class="full">큰 흐름 제목<input id="aTitle" value="${esc(a.title)}"></label>${trEdit(a.title)}
        <label class="full">요약<textarea id="aSummary" class="event-field" style="min-height:110px">${esc(a.summary)}</textarea></label>${trEdit(a.summary)}
        <label class="full">그 시기를 바꾼 일 (한 줄에 하나)<textarea id="aTurns" class="event-field">${esc((a.turns || []).join(`
`))}</textarea></label>
        <label class="full">지금까지 영향을 주는 세부 사항 (한 줄에 하나)<textarea id="aKeep" class="event-field">${esc((a.keep || []).join(`
`))}</textarea></label>
      </div>
      <div class="buttons editor-actions"><button class="primary" data-act="saveArc">이 큰 흐름 저장</button></div>
    </div>`;
  }
  function chapterEditor(c) {
    return `<div class="paper chapter-paper" id="chapterEditor" data-id="${esc(c.id)}">
      <div class="paper-toolbar"><h2>${esc(c.id)} · ${esc(c.scenes[0])}~${esc(c.scenes.at(-1))}${c.time ? ` · ${esc(c.time)}` : ""}</h2>${c.edited ? '<span class="pill">직접 고침</span>' : ""}${markButtons(c.id, info?.recallPrefs)}</div>
      <div class="form-grid">
        <label class="full">챕터 제목<input id="cTitle" value="${esc(c.title)}"></label>${trEdit(c.title)}
        <label class="full">챕터 요약 (기억 칸의 '지난 이야기 흐름'에 들어갑니다)<textarea id="cSummary" class="event-field" style="min-height:120px">${esc(c.summary)}</textarea></label>${trEdit(c.summary)}
        <label class="full">전환점 (한 줄에 하나)<textarea id="cTurns" class="event-field">${esc((c.turns || []).join(`
`))}</textarea></label>
        <label class="full">꼭 기억할 세부 사항 (날짜·기한·조건 등, 한 줄에 하나)<textarea id="cKeep" class="event-field">${esc((c.keep || []).join(`
`))}</textarea></label>
      </div>
      <div class="buttons editor-actions"><button class="primary" data-act="saveChapter">이 챕터 저장</button></div>
    </div>`;
  }
  function sceneEditor(s) {
    const personas = info?.personas || [];
    const events = s.events.map((e, i) => `<article data-event="${i}">
        <div class="form-grid">
          <label class="full">사건 (누가 누구에게 무엇을 어떻게)<textarea class="event-field" data-f="text">${esc(e.text)}</textarea></label>${trEdit(e.text)}
          <label>작중 시각<input data-f="time" value="${esc(e.time || "")}" placeholder="예: 02:22"></label>
          <label>중요도<select data-f="importance">${Object.entries(IMPORTANCE).map(([k, v]) => `<option value="${k}" ${(e.importance || "major") === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
          <label class="full">계기 (원문에 있을 때만)<input data-f="why" value="${esc(e.why || "")}"></label>${trEdit(e.why)}
        </div>
        ${e.quotes.map((q, qi) => [q, qi]).sort(([a], [b]) => (a.number ?? 0) - (b.number ?? 0) || (a.sentence ?? 0) - (b.sentence ?? 0)).map(([q, qi]) => {
      const l = quoteLine(q);
      return `<div class="quote-card" data-quote="${qi}"><small>${esc(l.who)} · #${q.number}.${q.sentence}</small><blockquote>${esc(l.text)}</blockquote>${q.translation ? "" : trNote(q.text)}<label>말한 사람<input data-quote-by value="${esc(q.by || "")}" placeholder="모르면 비워 두기"></label><label>들은 사람${q.toGuess ? " (추정 · 고치면 확정)" : ""}<input data-quote-to value="${esc(q.to || "")}" placeholder="모르면 비워 두기"></label></div>`;
    }).join("")}
      </article>`).join("");
    const loose = [...s.loose || []].sort((a, b) => (a.number ?? 0) - (b.number ?? 0) || (a.sentence ?? 0) - (b.sentence ?? 0)).map((q) => {
      const l = quoteLine(q);
      return `<div class="quote-card loose"><small>${esc(l.who)} · #${q.number}.${q.sentence} · 연결 미확정</small><blockquote>${esc(l.text)}</blockquote>${q.translation ? "" : trNote(q.text)}</div>`;
    }).join("");
    const recs = s.recollections.map((r, i) => {
      const persona = personas.includes(r.who);
      return `<article data-rec="${i}">
          <div class="form-grid">
            <label>인물<input data-f="who" value="${esc(r.who)}"></label>
            <label>기억 정도<select data-f="remembers">${Object.entries(REMEMBERS).map(([k, v]) => `<option value="${k}" ${r.remembers === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
            <label class="full">이유 (잠, 열, 술 등)<input data-f="why" value="${esc(r.why || "")}"></label>
            ${persona ? '<p class="full hint">사용자 캐릭터는 속마음을 적지 않습니다. 한 말과 행동은 사건에 기록되어 있습니다.</p>' : `<label class="full">그때 (그 인물이 실제로 한 말·행동·느낌)<textarea class="event-field" data-f="text">${esc(r.text || "")}</textarea></label>${trEdit(r.text)}`}
            <label class="full">남은 기억 (흐릿하게만 기억할 때)<input data-f="kept" value="${esc(r.kept || "")}"></label>
          </div></article>`;
    }).join("");
    return `<div class="paper" id="sceneEditor" data-id="${esc(s.id)}">
      <div class="paper-toolbar"><h2>${esc(s.id)} · 메시지 ${s.start}~${s.end}번</h2>${s.edited ? '<span class="pill">직접 고침</span>' : ""}${markButtons(s.id, info?.recallPrefs)}${scenePickerBox(s)}</div>
      <div class="form-grid">
        <label class="full">제목<input id="sTitle" value="${esc(s.title)}"></label>${trEdit(s.title)}
        <label>작중 시간<input id="sTime" value="${esc(s.time || "")}"></label>
        <label>장소<input id="sPlace" value="${esc(s.place || "")}"></label>
        <label>날씨<input id="sWeather" value="${esc(s.weather || "")}" placeholder="예: 비, 첫눈 / 모르면 비워 두세요"></label>
        <label class="full">요약<textarea id="sSummary" style="min-height:110px">${esc(s.summary)}</textarea></label>${trEdit(s.summary)}
        ${group() ? `<label class="full">그 자리에 있던 사람 (쉼표로 구분 · 없던 인물은 이 장면 일을 모르는 것으로 기억합니다)<input id="sPresent" value="${esc((s.present || []).join(", "))}" placeholder="예: 서아, 도윤"></label>
        ${(s.heardLater || []).length ? `<p class="full hint">나중에 들은 사람: ${s.heardLater.map((h) => `${esc(h.who)}${h.from ? `(${esc(h.from)}에게)` : ""}`).join(", ")}</p>` : ""}` : ""}
        ${(s.extras || []).length ? `<p class="full hint">주변 인물: ${s.extras.map(esc).join(", ")}</p>` : ""}
      </div>
      ${(s.later || []).length ? `<h3>나중에 밝혀진 것</h3>${s.later.map((x) => `<p>${x.when ? `<small>${esc(x.when)}</small><br>` : ""}${esc(shown(x.what))}${x.by ? ` <small>(${esc(x.by)})</small>` : ""}</p>`).join("")}` : ""}
      ${(() => {
      const facts = store.facts.filter((f) => f.sceneId === s.id);
      const threads = threadsIn(s);
      if (!facts.length && !threads.length)
        return "";
      return `<h3>이 장면과 이어진 기록</h3>
          <div class="record-list">
          ${threads.map(({ t, how }) => `<a href="#" class="record-link record-row" data-goto-thread="${esc(t.id)}"><span class="pill ${t.status !== "open" ? "neutral" : ""}">${KIND[t.kind] || t.kind}</span><span class="row-main"><b title="${esc(t.title)}">${esc(shown(t.title))}</b><small>${esc(t.id)} · 이 장면에서 ${how}${how === "끝남" && t.closed?.how ? `: ${esc(shown(t.closed.how))}` : how === "바뀜" && t.latest?.text && sceneOf(t.latest.number) === s ? `: ${esc(shown(t.latest.text))}` : ""}${how !== "끝남" && t.status !== "open" ? " · 지금은 닫힘" : ""}</small></span><span class="chip-arrow">›</span></a>`).join("")}
          ${facts.map((f) => `<a href="#" class="record-link record-row" data-goto-fact="${esc(f.id)}"><span class="pill neutral">사실</span><span class="row-main"><b title="${esc(f.text)}">${f.about ? `${esc(nameShown(f.about))}: ` : ""}${esc(shown(f.text))}</b><small>${esc(f.id)}${f.state ? ` · ${esc(f.sceneId || s.id)} 기준` : ""}</small></span><span class="chip-arrow">›</span></a>`).join("")}
          </div>`;
    })()}
      <h3>사건</h3><div id="eventEditor">${events || '<p class="hint">사건이 없습니다.</p>'}</div>${loose ? `<h3>연결 미확정 대사</h3><p class="hint">이 장면의 대사지만 어느 사건에 붙을지 확실하지 않아 따로 보관했습니다. 사건을 고쳐 저장하면 다시 맞춰 봅니다.</p>${loose}` : ""}
      <h3>회상</h3><div id="recEditor">${recs || '<p class="hint">회상이 없습니다.</p>'}</div>
      <div class="buttons editor-actions"><button class="primary" data-act="saveScene">이 장면 저장</button><small>저장하면 ‘직접 고침’으로 표시되고 다시 정리해도 유지됩니다. 단, 처음부터 다시 정리하거나 그 장면의 메시지가 바뀌면 사라집니다.</small></div>
    </div>`;
  }
  function readScene() {
    const ed = root.querySelector("#sceneEditor");
    const s = store.scenes.find((x) => x.id === ed.dataset.id);
    const val = (el, f) => el.querySelector(`[data-f="${f}"]`)?.value ?? null;
    const events = [...ed.querySelectorAll("[data-event]")].map((el) => {
      const old = s.events[Number(el.dataset.event)];
      const quotes = old.quotes.map((q, i) => {
        const input = el.querySelector(`[data-quote="${i}"] [data-quote-to]`);
        const speaker = el.querySelector(`[data-quote="${i}"] [data-quote-by]`);
        if (!input)
          return q;
        const by = speaker?.value.trim() || null, to = input.value.trim() || null;
        if (to !== (q.to || null)) {
          const { toGuess, ...sure } = q;
          return { ...sure, by, to, manual: true };
        }
        return by !== (q.by || null) ? { ...q, by, to, manual: true } : { ...q, by, to };
      });
      return { ...old, quotes, text: val(el, "text"), time: val(el, "time"), why: val(el, "why"), importance: val(el, "importance") };
    });
    const recollections = [...ed.querySelectorAll("[data-rec]")].map((el) => {
      const old = s.recollections[Number(el.dataset.rec)];
      const text = el.querySelector('[data-f="text"]') ? val(el, "text") : old.text;
      return { who: val(el, "who"), remembers: val(el, "remembers"), why: val(el, "why"), text, kept: val(el, "kept") };
    });
    return {
      id: s.id,
      body: { title: root.querySelector("#sTitle").value, time: root.querySelector("#sTime").value, place: root.querySelector("#sPlace").value, weather: root.querySelector("#sWeather")?.value ?? "", summary: root.querySelector("#sSummary").value, events, recollections, ...root.querySelector("#sPresent") ? { present: root.querySelector("#sPresent").value } : {} }
    };
  }
  function viewFacts() {
    if (!store)
      return emptyRoom();
    const ids = new Set(store.facts.map((f) => f.id));
    const groups = new Map;
    for (const f of store.facts) {
      const key = f.about || "기타";
      if (!groups.has(key))
        groups.set(key, []);
      groups.get(key).push(f);
    }
    if (!groups.size)
      return `<h1>알게 된 사실</h1><div class="empty">${icon("person")}아직 없습니다.</div>`;
    const superseded = new Set;
    for (const c of conflicts?.conflicts || []) {
      if (c.status === "keepA")
        superseded.add(c.b);
      else if (c.status === "keepB")
        superseded.add(c.a);
    }
    return `<div class="eyebrow">FACTS · ${store.facts.length}</div><h1>알게 된 사실</h1>
      <p class="intro">인물마다 앞으로도 계속 유효한 설정·성격·과거·관계입니다. 인물마다 최신 것부터 고르게 기억 칸에 들어가고, 많이 쌓이면 같은 주제끼리 합쳐집니다.</p>
      ${omissionNotice({ conflicts: conflicts?.omittedAuto })}${conflictsPaper(conflicts, store)}
      ${pickedFacts.size ? `<div class="bulk-bar" role="region" aria-label="고른 사실"><span>${pickedFacts.size}개 고름</span><span class="buttons"><button class="ghost" data-act="factPickClear">고르기 풀기</button><button data-act="factBulkExclude">답변에서 빼기</button><button class="primary" data-act="factBulkDelete">${armed === "factBulkDelete" ? "한 번 더 누르면 지웁니다" : "지우기"}</button></span></div>` : '<p class="hint">사실 앞의 네모를 누르면 여러 개를 골라 한 번에 답변에서 빼거나 지울 수 있습니다.</p>'}
      ${[...groups].map(([who, list]) => `<div class="paper"><h2>${esc(who)}</h2>${list.map((f) => {
      const replaced = f.replacedBy && ids.has(f.replacedBy);
      return `<div class="fact-row" data-fact="${esc(f.id)}"><input type="checkbox" class="pick-fact" data-pick-fact="${esc(f.id)}" ${pickedFacts.has(f.id) ? "checked" : ""} aria-label="${esc(f.id)} 고르기"><label>${esc(f.id)}${f.unaware?.length ? ` · 모름: ${esc(f.unaware.join("·"))}` : ""}${f.guess?.length ? ` · 짐작만: ${esc(f.guess.join("·"))}` : ""}${f.edited || f.knowSet?.length || f.knownLock ? " · 직접 고침" : ""}${replaced ? ` · ${esc(f.replacedBy)}로 합쳐짐(기억 칸에서 제외 · 고치려면 ${esc(f.replacedBy)}를 고치세요)` : ""}${superseded.has(f.id) ? " · 기록 충돌에서 뒤로 물림(기억 칸에서 제외)" : ""}</label>
            ${f.sceneId ? `<p class="record-links">${sceneLink(store.scenes.find((x) => x.id === f.sceneId), "에서 알게 됨")}</p>` : ""}
            ${knowChips(f)}
            <textarea class="event-field">${esc(f.text)}</textarea>${trEdit(f.text)}
            ${group() ? `<div class="form-grid"><label>아는 사람 (쉼표로 구분)<input data-f="knownBy" value="${esc((f.knownBy || []).join(", "))}" placeholder="비워 두면 따로 정하지 않음"></label><label>아직 모르는 인물 (쉼표로 구분)<input data-f="unaware" value="${esc((f.unaware || []).join(", "))}" placeholder="모두 알면 비워 두세요"></label><label>짐작만 하는 인물<input data-f="guess" value="${esc((f.guess || []).join(", "))}" placeholder="없으면 비워 두세요"></label></div>` : ""}
            <div class="buttons"><button data-act="saveFact" data-id="${esc(f.id)}">저장</button><button class="ghost" data-act="deleteFact" data-id="${esc(f.id)}">${armed === `fact:${f.id}` ? "한 번 더 누르면 삭제됩니다" : "삭제"}</button>${replaced ? "" : markButtons(f.id, info?.recallPrefs)}</div></div>`;
    }).join("")}</div>`).join("")}`;
  }
  function knowChips(f) {
    const known = Array.isArray(f.knownBy) ? f.knownBy : [];
    const unknown = Array.isArray(f.unaware) ? f.unaware : [];
    if (!known.length && !unknown.length)
      return "";
    const chips = (list, cls) => list.map((n) => `<span class="kchip ${cls}">${esc(n)}</span>`).join("");
    return `<p class="know-chips">${known.length ? `<span class="know-label">아는 사람</span>${chips(known, "is-known")}` : ""}${unknown.length ? `<span class="know-label">모르는 사람</span>${chips(unknown, "is-unknown")}` : ""}</p>`;
  }
  function conflictsPaper(c, st) {
    if (!c || !Array.isArray(c.conflicts) || !c.conflicts.length)
      return "";
    const ANSWER = { keepA: "앞의 것을 남김", keepB: "뒤의 것을 남김", both: "둘 다 맞음", dismissed: "무시함" };
    const titles = Object.fromEntries((st?.scenes || []).map((x) => [x.id, x.title]));
    const side = (label, fid, text, sid) => `<div><small>${label} · ${esc(fid)}</small><p>${esc(text)}</p>${sceneRefs(sceneRef(sid, "", titles))}</div>`;
    const row = (x) => `<div class="conflict-row" data-cid="${esc(x.id)}"><p class="conflict-head">${esc(x.about)} · ${esc(x.reason)}</p>
      <div class="conflict-pair">${side("앞", x.a, x.aText, x.aScene)}${side("뒤", x.b, x.bText, x.bScene)}</div>
      ${x.status === "open" ? `<div class="buttons"><button data-act="conflictAnswer" data-id="${esc(x.id)}" data-answer="keepA">앞의 것 유지</button><button data-act="conflictAnswer" data-id="${esc(x.id)}" data-answer="keepB">뒤의 것 유지</button><button data-act="conflictAnswer" data-id="${esc(x.id)}" data-answer="both">둘 다 맞음</button><button class="ghost" data-act="conflictAnswer" data-id="${esc(x.id)}" data-answer="dismiss">무시</button></div>` : `<p class="hint">내 답: ${esc(ANSWER[x.status] || x.status)} <button class="ghost" data-act="conflictAnswer" data-id="${esc(x.id)}" data-answer="reopen">다시 열기</button></p>`}</div>`;
    return `<div class="paper conflict-paper"><h2>${c.open ? `서로 다른 기록 ${esc(c.open)}건` : "서로 다른 기록 · 모두 답함"}</h2>
      <p class="hint">같은 인물·대상에 대한 기록 가운데 서로 어긋나 보이는 것입니다. 모델을 부르지 않고 글을 비교한 것이라 틀릴 수 있습니다. 저절로 지우거나 바꾸지 않습니다. ‘앞의 것 유지’·‘뒤의 것 유지’는 남기지 않은 쪽을 기억 칸에서만 빼고(지우지 않습니다), ‘둘 다 맞음’·‘무시’는 아무것도 바꾸지 않습니다. 답할 때까지는 둘 다 그대로 들어갑니다.</p>
      ${c.conflicts.map(row).join("")}</div>`;
  }
  function oocPaper() {
    const list = oocRoom === room ? oocList : null;
    const ROLE = { user: "사용자", assistant: "AI", narrator: "나레이터" };
    const row = (m) => `<div class="ooc-row"><p><b>#${esc(m.number)}</b> ${esc(ROLE[m.role] || m.role)} · ${m.ooc ? "OOC로 봄" : "이야기로 봄"}${m.set != null ? " (직접 정함)" : ""}</p><p class="hint">${esc(m.preview)}</p>
      <div class="buttons">${m.ooc ? `<button class="ghost" data-act="oocSet" data-id="${esc(m.id)}" data-ooc="false">이야기로 보기</button>` : `<button class="ghost" data-act="oocSet" data-id="${esc(m.id)}" data-ooc="true">OOC로 보기</button>`}${m.set != null ? `<button class="ghost" data-act="oocSet" data-id="${esc(m.id)}" data-ooc="null">자동으로 되돌리기</button>` : ""}</div></div>`;
    return `<details class="paper" data-list="ooc" ${openLists.has("ooc") ? "open" : ""}><summary>OOC로 본 메시지${list ? ` · ${list.items.filter((m) => m.ooc).length}개` : ""}</summary>
      <p class="hint">"OOC", "(OOC", "((" 로 시작하는 사용자 메시지와, 거기에 이야기 밖으로 답한 AI 메시지(이어지는 상의 포함)는 장면·사실·수첩에 넣지 않습니다. 거기서 정한 앞으로의 전개만 <b>작가 계획</b>으로 남깁니다. 잘못 본 메시지는 여기서 바로잡을 수 있습니다(새로 정리되는 기억부터 적용).</p>
      ${list ? list.items.length ? list.items.map(row).join("") : '<p class="hint">OOC로 본 메시지가 없습니다.</p>' : '<div class="buttons"><button data-act="oocLoad">불러오기</button></div>'}
      <div class="buttons"><input id="oocNumber" type="number" min="1" placeholder="메시지 번호" style="max-width:9rem"><button class="ghost" data-act="oocMark">이 번호를 OOC로</button></div></details>`;
  }
  function threadRow(t) {
    const who = [t.who, t.toward].filter(Boolean).map(nameShown).join(" → ");
    const when = t.due ? `약속한 때 ${[t.due.date, t.due.time].filter(Boolean).join(" ")}` : t.period ? `기간 ${day(t.period.from)}~${day(t.period.to)}` : "";
    const closed = t.status !== "open";
    return `<details class="event-row" data-tid="${esc(t.id)}"><summary><span class="event-no">${esc(t.id)}</span><span class="event-main"><b title="${esc(t.title)}">${esc(shown(t.title))}</b>${t.latest && !closed ? `<small class="thread-now-line">지금: ${esc(shown(t.latest.text))}</small>` : ""}<small>${esc(who)}${when ? ` · ${esc(when)}` : ""}${t.unaware?.length ? ` · 모름: ${esc(t.unaware.map(nameShown).join("·"))}` : ""}${t.guess?.length ? ` · 짐작만: ${esc(t.guess.map(nameShown).join("·"))}` : ""}${closed ? ` · 닫힘: ${esc(shown(t.closed?.how))}` : ""}</small></span><span class="pill ${closed ? "neutral" : ""}">${t.plan ? "작가 계획" : KIND[t.kind] || t.kind}</span></summary>
      <div class="event-body">
        ${t.latest ? `<p class="thread-now"><small>지금${t.latest.at ? ` · ${esc(t.latest.at)}` : ""}</small><br><b>${esc(shown(t.latest.text))}</b></p>` : ""}
        <div class="form-grid" data-thread="${esc(t.id)}">
          <label class="full">제목<input data-f="title" value="${esc(t.title)}"></label>${trEdit(t.title)}
          ${t.plan ? "" : `<label>누구의 일 (여럿이면 쉼표)<input data-f="who" value="${esc(String(t.who || "").split("·").join(", "))}"></label><label>누구에게 (여럿이면 쉼표)<input data-f="toward" value="${esc(String(t.toward || "").split("·").join(", "))}" placeholder="없으면 비워 두세요"></label>`}
          <label class="full">설명<textarea class="event-field" data-f="detail">${esc(t.detail || "")}</textarea></label>${trEdit(t.detail)}
          ${t.plan ? "" : `<label class="full">지금 상태 (비우면 그대로)<input data-f="latest" value="${esc(t.latest?.text || "")}"></label>${t.latest?.text ? trEdit(t.latest.text) : ""}`}
          ${t.plan ? `<label class="full">감추는 것 (답 없이 · 답변에 기본으로 들어가는 줄)<input data-f="mystery" value="${esc(t.mystery || "")}" placeholder="다음 장부 정리 때 저절로 적힙니다"></label>` : ""}
          ${t.kind === "emotion" ? `<label class="full">풀리려면<input data-f="need" value="${esc(t.need || "")}"></label>${trEdit(t.need)}` : ""}
          ${["promise", "pending"].includes(t.kind) ? `<label>기한 날짜 (작중)<input data-f="dueDate" value="${esc(t.due?.date || "")}" placeholder="예: 24-10-20 / 비우면 기한 없음"></label><label>기한 시각<input data-f="dueTime" value="${esc(t.due?.time || "")}" placeholder="예: 17:00"></label>` : ""}
          ${group() ? `<label>아직 모르는 인물 (쉼표로 구분)<input data-f="unaware" value="${esc((t.unaware || []).join(", "))}" placeholder="모두 알면 비워 두세요"></label><label>짐작만 하는 인물<input data-f="guess" value="${esc((t.guess || []).join(", "))}" placeholder="없으면 비워 두세요"></label>` : ""}
        </div>
        ${(() => {
      const start = sceneOf(t.openedAt?.number);
      const latest = sceneOf(t.latest?.number);
      const end = sceneOf(t.closed?.evidence?.[0]?.number);
      const links = [start && sceneLink(start, "에서 시작"), latest && latest !== start && sceneLink(latest, "에서 바뀜"), end && sceneLink(end, "에서 끝남")].filter(Boolean);
      return links.length ? `<p class="record-links">${links.join("")}</p>` : "";
    })()}
        ${t.cause ? `<p><small>원인</small><br>${esc(shown(t.cause))}</p>` : ""}

        ${t.evidence?.[0] ? `<div class="quote-card"><small>처음 원문 · #${t.evidence[0].number}</small><blockquote>${esc(quoteLine(t.evidence[0]).text)}</blockquote></div>` : ""}
        <div class="buttons"><button data-act="editThread" data-id="${esc(t.id)}">고친 내용 저장</button>${closed ? `<button data-act="reopen" data-id="${esc(t.id)}">다시 열기</button>` : `<button data-act="closeThread" data-id="${esc(t.id)}">${armed === `close:${t.id}` ? "한 번 더 누르면 닫힙니다" : "끝난 일로 닫기"}</button>`}${closed ? "" : markButtons(t.id, info?.recallPrefs)}</div>
      </div></details>`;
  }
  function viewLedger() {
    if (!info)
      return emptyRoom();
    const threads = threadList();
    const open = threads.filter((t) => t.status === "open");
    const closed = threads.filter((t) => t.status !== "open");
    const dueOf = (t) => t.due?.date || t.period?.to || "";
    const byDue = (a, b) => (dueOf(a) ? 0 : 1) - (dueOf(b) ? 0 : 1) || dueOf(a).localeCompare(dueOf(b));
    const plans = open.filter((t) => t.plan);
    const groups = KIND_ORDER.map((k) => [k, open.filter((t) => t.kind === k && !t.plan && ledgerMatch(t)).sort(k === "promise" ? byDue : () => 0)]).filter(([, l]) => l.length);
    return `<div class="eyebrow">LEDGER · ${open.length} OPEN</div><h1>아직 끝나지 않은 일</h1>
      <p class="intro">약속·감정·상태·비밀·미해결 일입니다. 항목을 누르면 제목과 설명을 고치실 수 있고, 잘못 닫힌 항목은 다시 열고 끝난 일은 닫으실 수 있습니다. 직접 고친 내용은 리롤해도 유지됩니다.</p>
      ${plans.length ? `<div class="paper"><h2>작가 계획 · ${plans.length}</h2><p class="hint">OOC(이야기 밖 대화)에서 정한 앞으로의 전개입니다. 답변에는 기본으로 <b>감추는 것</b>(답 없는 한 줄, 예: "손목 흉터가 생긴 진짜 이유")만 "아직 밝히지 말 것"으로 들어갑니다. 롤플 모델이 답을 모르면 인물이 미리 알아채는 일이 없습니다. 이야기에서 다 드러나면 닫힙니다.</p><div class="buttons"><button class="ghost ${info.planAnswers ? "mark-button is-on" : ""}" data-act="planAnswers">${info.planAnswers ? "답까지 넣는 중 · 끄기" : "답은 넣지 않는 중 · 답까지 넣기"}</button></div>${info.planAnswers ? '<p class="hint">답까지 넣으면 복선을 맞춰 깔기는 쉬워지지만, 롤플 모델이 인물 생각이나 서술에 답을 흘릴 수 있습니다.</p>' : ""}${plans.map(threadRow).join("")}</div>` : ""}
      ${ledgerTools(open)}${roomLog()[0]?.a.undo ? `<div class="note" role="status">${esc(roomLog()[0].a.text)} <button data-act="undoAction" data-id="${roomLog()[0].i}">되돌리기</button></div>` : ""}
      ${groups.length ? groups.map(([k, l]) => `<div class="paper"><h2>${KIND[k]} · ${l.length}</h2>${l.map(pickRow).join("")}</div>`).join("") : plans.length ? "" : '<div class="empty">열린 항목이 없습니다.</div>'}
      ${closed.length ? `<details class="paper"><summary>닫힌 항목 ${closed.length}개</summary>${closed.map(threadRow).join("")}</details>` : ""}
      ${oocPaper()}`;
  }
  function viewPromises() {
    if (!info)
      return emptyRoom();
    const promises = threadList().filter((t) => t.kind === "promise" && !t.mergedInto);
    const state = new Map((info.deadlines || []).map((d) => [d.id, d]));
    const dueOf = (t) => t.due?.date || t.period?.to || "";
    const open = promises.filter((t) => t.status === "open");
    const overdue = open.filter((t) => state.get(t.id)?.state === "overdue").sort((a, b) => dueOf(a).localeCompare(dueOf(b)));
    const ahead = open.filter((t) => !overdue.includes(t)).sort((a, b) => (dueOf(a) ? 0 : 1) - (dueOf(b) ? 0 : 1) || dueOf(a).localeCompare(dueOf(b)) || (b.latest?.number ?? b.openedAt?.number ?? 0) - (a.latest?.number ?? a.openedAt?.number ?? 0));
    const ended = promises.filter((t) => t.status !== "open").sort((a, b) => (b.closed?.at?.number ?? 0) - (a.closed?.at?.number ?? 0));
    const pinned = new Set(info.recallPrefs?.pinned || []);
    const badge = (t) => {
      const d = state.get(t.id);
      if (!d)
        return "";
      const text = d.state === "overdue" ? `${Math.abs(d.days)}일 지남` : d.state === "today" ? "오늘" : d.state === "ahead" ? `D-${d.days}` : d.state === "shelved" ? "기한 지나고 한동안 말 없음" : "";
      return text ? `<span class="pill ${d.state === "overdue" ? "" : "neutral"}">${esc(text)}</span>` : "";
    };
    const row = (t) => `<div class="promise-row">${badge(t)}${pinned.has(t.id) ? '<span class="pill">중요</span>' : ""}${threadRow(t)}</div>`;
    const section = (title, list, hint = "") => list.length ? `<div class="paper"><h2>${title} · ${list.length}</h2>${hint ? `<p class="hint">${hint}</p>` : ""}${list.map(row).join("")}</div>` : "";
    return `<div class="eyebrow">PROMISES · ${open.length} OPEN</div><h1>약속</h1>
      <p class="intro">이 방의 약속만 모아 봅니다. 지켜야 할 약속은 기한이 가까운 것부터, 끝난 약속은 어떻게 끝났는지와 함께 남습니다. 항목을 누르면 고치거나 닫고 다시 열 수 있고, <b>중요</b>를 눌러 두면 기억 칸이 모자라도 늘 먼저 들어갑니다. 답변에 넣는 기억 칸에서도 약속은 감정·상태보다 먼저 들어갑니다.</p>
      ${open.length || ended.length ? "" : '<div class="empty">아직 약속이 없습니다. 정리가 끝나면 이야기 속 약속이 여기에 모입니다.</div>'}
      ${section("기한 지난 약속", overdue, "작중 날짜로 기한이 지났지만 아직 지켰다는 말이 없는 약속입니다. 지켰거나 깨졌으면 닫아 주세요.")}
      ${section("지켜야 할 약속", ahead)}
      ${ended.length ? `<details class="paper" data-list="promises-ended" ${openLists.has("promises-ended") ? "open" : ""}><summary>끝난 약속 ${ended.length}개 (지킨 것·깨진 것·취소된 것)</summary>${ended.map(row).join("")}</details>` : ""}`;
  }
  function viewLife() {
    if (!info)
      return emptyRoom();
    return `<div class="eyebrow">DAILY LIFE</div><h1>최근 생활</h1>
      <p class="intro">인물마다 마지막 식사·씻기·꾸밈·잠·약을 보여 드립니다. 몇 끼째인지, 몇 시간 잤는지는 지문의 작중 시각으로 프로그램이 계산합니다.</p>
      ${routineNote()}
      ${routinePeoplePicker()}
      ${namesNote()}
      ${info.routine ? `<pre>${esc(info.routine)}</pre>` : '<div class="empty">아직 기록이 없습니다.</div>'}
      ${routineEditor()}`;
  }
  function routinePeoplePicker() {
    const people = [...new Set([...(info?.personas || []).map((p) => p?.name ?? p), ...info?.cast || []].filter((n) => n && n !== "User"))];
    if (people.length < 2)
      return "";
    const chosen = new Set(info?.routinePeople || []);
    return `<details class="paper" data-list="routinePeople" ${openLists.has("routinePeople") ? "open" : ""}><summary>기록할 인물 · ${chosen.size ? esc([...chosen].map(nameShown).join("·")) : "모두"}</summary>
      <p class="hint">고른 사람만 이 화면과 답변 기억에 나옵니다. 고른 사람이 아직 먹거나 씻거나 잔 적이 없으면 '기록 없음'으로 보입니다. 아무도 고르지 않으면 기록이 있는 모든 사람이 나옵니다.</p>
      <div class="routine-people">${people.map((n) => `<label class="mini"><input type="checkbox" data-routine-person="${esc(n)}" ${chosen.has(n) ? "checked" : ""}>${esc(nameShown(n))}</label>`).join("")}</div>
      <div class="buttons"><button data-act="routinePeopleSave">저장</button></div></details>`;
  }
  function routineNote() {
    const r = info?.routineSetting;
    if (r && !r.enabled) {
      const why = r.room === "off" ? "이 방 설정에서 꺼 두었습니다" : "모든 방 기본값이 꺼짐이고, 이 방은 기본값을 따릅니다";
      return `<div class="note" role="status"><b>이 방에서는 최근 생활 기록이 꺼져 있습니다</b> (${why}). 새 메시지에서 생활을 읽지 않고 기억 칸에도 넣지 않습니다(기억 모델 호출 없음). 이미 있는 기록은 지우지 않고 그대로 둡니다.
        <div class="buttons"><button class="primary" data-act="routineOnHere">이 방에서 켜기</button><button data-tab="settings">설정에서 보기</button></div></div>`;
    }
    const gaps = info?.routineGaps || [];
    if (!gaps.length)
      return "";
    return `<p class="hint">메시지 ${gaps.map((g) => g.from === g.to ? `${esc(g.from)}번` : `${esc(g.from)}~${esc(g.to)}번`).join(", ")}은(는) 최근 생활 기록이 꺼져 있던 동안 정리해서 생활 기록이 없습니다. 다시 켠 뒤에는 새 메시지부터 기록합니다. 그 구간도 채우려면 한눈에 → <b>처음부터 다시 정리</b>를 눌러 주세요(전체를 다시 읽어 비용이 듭니다).</p>`;
  }
  const ROUTINE_LABEL = { meal: "식사", wash: "씻기", groom: "꾸밈", sleep: "잠듦", wake: "깸", medicine: "약" };
  function routineRow(r, key) {
    const opts = Object.entries(ROUTINE_LABEL).map(([k, v]) => `<option value="${k}" ${(r.displayWhat || r.what) === k ? "selected" : ""}>${v}</option>`).join("");
    return `<div class="routine-row" data-rkey="${esc(key)}">
      <select data-f="what" aria-label="무엇">${opts}</select>
      <input data-f="at" type="datetime-local" value="${esc(r.at || "")}" aria-label="작중 시각">
      <input data-f="text" value="${esc(r.text || "")}" placeholder="무엇을 (예: 외출 준비)" aria-label="내용">${key !== "new" && ko(r.text) ? `<input data-f="textKo" data-ko-src="${esc(r.text)}" data-ko-old="${esc(ko(r.text))}" value="${esc(ko(r.text))}" aria-label="내용 (한국어)">` : ""}
      ${key !== "new" && info.storyNow && r.at && r.at > info.storyNow ? `<small class="warn">작중 지금(${esc(info.storyNow.replace("T", " "))})보다 뒤 시각입니다</small>` : ""}
      <label class="mini"><input data-f="substitute" type="checkbox" ${r.substitute ? "checked" : ""}>때움</label>
      <label class="mini"><input data-f="claimed" type="checkbox" ${r.claimed ? "checked" : ""}>본인 주장</label>
      ${key === "new" ? '<button class="primary" data-act="addRoutine">추가</button>' : `<button data-act="saveRoutine">저장</button><button class="ghost" data-act="deleteRoutine">${armed === `routine:${key}` ? "한 번 더 누르면 지웁니다" : "지우기"}</button>`}
    </div>`;
  }
  function routineEditor() {
    const items = info.routineItems || [];
    const people = [...new Set([...items.map((r) => r.who), ...info.cast || [], ...info.personas || []])].filter(Boolean);
    const blocks = people.map((who) => {
      const list = items.filter((r) => r.who === who).slice().reverse();
      if (!list.length)
        return "";
      const minutes = (a, b) => (Date.parse(`${a}:00Z`) - Date.parse(`${b}:00Z`)) / 60000;
      const sitting = (r, i) => {
        const older = list.slice(i + 1).find((x) => x.what === "meal" && !x.substitute);
        return r.what === "meal" && !r.substitute && older?.at && r.at && minutes(r.at, older.at) >= 0 && minutes(r.at, older.at) < 120;
      };
      const meals = list.filter((r) => r.what === "meal" && !r.substitute).length;
      const sittings = meals - list.filter((r, i) => sitting(r, i)).length;
      return `<details class="paper" data-list="life:${esc(who)}" ${openLists.has(`life:${who}`) ? "open" : ""}><summary>${esc(nameShown(who))} · 기록 ${list.length}개${meals > sittings ? ` · 식사 ${meals}개는 ${sittings}끼로 셈` : ""}</summary>${list.map((r, i) => `${sitting(r, i) ? '<small class="hint sitting">↳ 아래 식사와 같은 끼니 (한 끼로 셈)</small>' : ""}${routineRow(r, r.key)}`).join("")}</details>`;
    }).join("");
    const lastAt = info.storyNow || items.map((r) => r.at).filter(Boolean).sort().at(-1) || "";
    return `<div class="paper"><h2>기록 고치기</h2>
      <p class="hint">빠진 기록은 추가하고, 틀린 기록은 고치거나 지우실 수 있습니다. 직접 고친 기록은 리롤해도 유지됩니다. 시각은 작중 시각입니다${info.storyNow ? ` (작중 지금: ${esc(info.storyNow.replace("T", " "))})` : ""}.</p>
      <div class="routine-row routine-new" data-rkey="new">
        <input data-f="who" list="routinePeople" placeholder="누가" aria-label="누가">
        <datalist id="routinePeople">${people.map((p) => `<option value="${esc(p)}">`).join("")}</datalist>
      </div>
      ${routineRow({ what: "wash", at: lastAt }, "new")}
    </div>${blocks}`;
  }
  function readGroupForm() {
    const target = root.querySelector("#groupTarget")?.value.trim() || "";
    const picked = [...root.querySelectorAll("[data-group-pick]")].filter((x) => x.checked).map((x) => x.dataset.groupPick);
    groupForm = { target, picked, text: !!root.querySelector("#groupText")?.checked };
  }
  function readNameForm() {
    const v = (id) => root.querySelector(id);
    nameForm = { source: v("#nameSource")?.value.trim() || "", target: v("#nameTarget")?.value.trim() || "", display: v("#nameDisplay")?.value.trim() || "", text: v("#nameText")?.checked !== false };
  }
  function readRoutineRow(row) {
    const val = (f) => row.querySelector(`[data-f="${f}"]`);
    return { what: val("what").value, at: val("at").value, text: val("text").value, substitute: val("substitute").checked, claimed: val("claimed").checked };
  }
  function namesNote() {
    const d = names?.duplicates?.length || 0, s = names?.suggestions?.length || 0;
    if (!d && !s)
      return "";
    return `<div class="note" role="status">같은 사람이 다른 이름 표기로 따로 저장되었을 수 있습니다${d ? ` · 이미 같은 사람으로 알려진 중복 ${d}명` : ""}${s ? ` · 같은 사람일 수 있음 ${s}건` : ""}. <button data-tab="names">이름 정리에서 확인</button></div>`;
  }
  const AREA_ORDER = ["quoteBy", "quoteTo", "events", "facts", "threads", "routine", "chapters"];
  function previewBox() {
    if (!namePreview || namePreview.room !== room)
      return "";
    const p = namePreview.data;
    const group = namePreview.kind === "group";
    const merge = namePreview.kind === "merge" || group;
    const alias = namePreview.kind === "alias";
    const rows = AREA_ORDER.map((k) => `<tr><th>${esc(p.areas?.[k] || k)}</th><td>${p.counts?.[k] || 0}곳</td></tr>`).join("");
    const samples = (p.samples || []).map((x) => `<div class="quote-card"><small>${esc(x.areaName)} · ${esc(x.label)}</small><p><s>${esc(x.before)}</s></p><p>→ ${esc(x.after)}</p></div>`).join("");
    const what = alias ? `<p>글 속 <b>${esc(p.source)}</b> → <b>${esc(p.display)}</b> (요약·사건·사실·챕터·할 일·생활 기록의 글만)</p><p class="hint">이름 칸과 원문 대사(번역 포함), 직접 고친 항목은 바꾸지 않습니다. 이름 표는 그대로입니다.</p>` : merge ? `<p>${(p.items || []).map((i) => `<b>${esc(i.source)}</b> → <b>${esc(i.target)}</b>`).join(", ")}</p><p class="hint">${p.text ? "이름 칸과 글 속 이름을 함께 바꿉니다." : "이름 칸(말한 사람·들은 사람·인물·누구)만 합칩니다. 글 속 표현은 그대로 둡니다."}</p>` : `<p><b>${esc(p.source)}</b> → <b>${esc(p.target)}</b>${p.text ? ` · 글 속에는 <b>${esc(p.display)}</b>(으)로 씁니다` : " · 이름 칸만 바꿉니다"}</p>`;
    const armedKey = alias ? "aliasApply" : group ? "groupApply" : merge ? "mergeApply" : "nameApply";
    return `<div class="paper"><h2>미리 보기 · 모두 ${p.total || 0}곳</h2>${what}
      <table class="counts">${rows}</table>
      ${samples ? `<h3>바뀌는 예</h3>${samples}` : ""}
      <p class="hint">바뀐 기록은 직접 고친 것으로 표시되어 자동 정리·대사 확인이 되돌리지 않습니다. 원문 대사의 글자는 바꾸지 않습니다. 적용한 뒤 '마지막 바꾸기 되돌리기'로 되돌릴 수 있습니다.</p>
      ${names?.busy ? '<p class="warn">지금 이 방을 정리하는 중이라 적용할 수 없습니다. 정리가 끝난 뒤 다시 미리 보기를 해 주세요.</p>' : ""}
      <div class="buttons">${p.total ? `<button class="primary" data-act="${armedKey}">${armed === armedKey ? "한 번 더 누르면 적용합니다" : merge ? "합치기" : "적용"}</button>` : '<span class="hint">바뀌는 곳이 없습니다.</span>'}<button class="ghost" data-act="nameCancel">닫기</button></div></div>`;
  }
  function omissionNotice(counts) {
    const labels = { state: "인물 상태", places: "장소", keepsakes: "소중한 물건", conflicts: "열린 충돌" };
    const parts = Object.entries(counts || {}).filter(([, n]) => n > 0).map(([k, n]) => labels[k] + " " + n + "개");
    return parts.length ? '<p class="note cap-notice" role="status">자동 항목 ' + esc(parts.join(" · ")) + "는 표시 한도로 생략했습니다. 직접 고친 기록과 판단은 보존합니다.</p>" : "";
  }
  function viewWorld() {
    if (!info)
      return emptyRoom();
    if (!world || worldRoom !== room)
      return worldError ? `<div class="note" role="alert">인물·장소를 불러오지 못했습니다. ${esc(worldError)} 서버의 기억 모듈도 함께 업데이트했는지 확인해 주세요.</div>` : `<div class="empty">${icon("refresh")}불러오는 중입니다…</div>`;
    const off = !world.characterState && !world.places && !world.keepsakes && !world.trackers;
    return `<div class="eyebrow">STORY NOW</div><h1>인물·장소</h1>
      <p class="intro">장면을 정리할 때 같은 모델 호출에서 함께 읽어 둔 인물의 현재 상태, 장소의 모습, 소중한 물건입니다. 켠 뒤에 새로 정리하는 장면부터 채워지고, 원문에 보인 것만 적습니다. 고친 칸은 잠겨서 자동 기록이 덮어쓰지 않습니다.</p>
      ${off ? '<div class="note" role="status">이 방에서는 <b>인물 현재 상태</b>·<b>장소 기억</b>·<b>소중한 물건</b>·<b>날짜·주기 트래커</b>가 모두 꺼져 있습니다. <button data-tab="settings">설정 → 추가 기능에서 켜기</button></div>' : ""}
      ${omissionNotice(world.omittedAuto)}${statePaper(world, worldForm, armed)}
      ${placesPaper(world, worldForm, armed)}
      ${keepsakesPaper(world, worldForm, armed)}
      ${trackersPaper(world, armed)}`;
  }
  function statePaper(w, form, armedNow) {
    if (!w || !w.characterState)
      return "";
    const cards = w.cards || [];
    const titles = w.sceneTitles || {};
    const fields = [["location", "있는 곳", "text"], ["outfit", "옷차림", "text"], ["injuries", "다친 곳", "list"], ["carrying", "가진 것", "list"], ["mood", "기분", "text"], ["other", "그 밖", "text"]];
    const field = (c, [key, label, kind]) => {
      const raw = c[key];
      const value = kind === "list" ? (raw || []).join(" · ") : raw || "";
      const locked = c.sources?.[key] === "user";
      return `<div class="world-field"><span>${label}</span><input data-state-name="${esc(c.name)}" data-state-field="${key}" value="${esc(value)}" placeholder="${kind === "list" ? "· 로 나눠 적기" : "없음"}" aria-label="${esc(c.name)} ${label}">${locked ? `<button class="ghost lock" data-act="stateUnlock" data-name="${esc(c.name)}" data-field="${key}">자동으로 되돌리기</button><small>직접 고침</small>` : ""}${trLine(kind === "list" ? raw || [] : raw || "")}</div>`;
    };
    const card = (c) => {
      const marks = (c.evidence || []).map((e) => `#${esc(e.number)}.${esc(e.sentence)}`).join(" ");
      const scene = c.asOf?.scene;
      return `<div class="world-card" data-card="${esc(c.name)}"><h3>${esc(nameShown(c.name))}</h3>
        ${fields.map((f) => field(c, f)).join("")}
        ${sceneRefs(sceneRef(scene, "기준 장면", titles))}<p class="hint">${scene ? `${esc(c.asOf?.number ?? "")}번 메시지까지` : "자동 기록 없음(직접 적은 카드)"}${marks ? ` · 근거 ${marks}` : ""}</p>
        <div class="buttons"><button class="ghost" data-act="stateReset" data-name="${esc(c.name)}">${armedNow === `stateReset:${c.name}` ? "한 번 더 누르면 지웁니다" : "카드의 직접 고침 모두 지우기"}</button></div></div>`;
    };
    return `<div class="paper"><h2>인물 현재 상태 · ${cards.length}명</h2>
      <p class="hint">장면에서 상태가 바뀐 인물만 이어서 기록합니다(나은 곳·내려놓은 물건은 빠집니다). 답변에는 지금 장면에 있는 사람의 상태만 한 줄로 들어갑니다.</p>
      ${cards.length ? cards.map(card).join("") : '<p class="hint">아직 없습니다. 켠 뒤에 정리되는 장면부터 채워집니다.</p>'}
      <h3>인물 카드 직접 추가</h3>
      <div class="routine-row"><input id="stateNewName" value="${esc(form?.person || "")}" placeholder="인물 이름" aria-label="인물 이름"><button class="primary" data-act="stateAdd">추가</button></div></div>`;
  }
  function placesPaper(w, form, armedNow) {
    if (!w || !w.places)
      return "";
    const list = w.placeList || [];
    const titles = w.sceneTitles || {};
    const place = (p) => {
      const locked = (k) => p.sources?.[k] === "user";
      const input = (key, label, value, hint, raw = value) => `<div class="world-field"><span>${label}</span><input data-place-id="${esc(p.id)}" data-place-field="${key}" value="${esc(value)}" placeholder="${hint}" aria-label="${esc(p.name)} ${label}">${key !== "aliases" && locked(key) ? `<button class="ghost lock" data-act="placeUnlock" data-id="${esc(p.id)}" data-field="${key}">자동으로 되돌리기</button><small>직접 고침</small>` : ""}${key === "aliases" ? "" : trLine(raw)}</div>`;
      const others = list.filter((x) => x.id !== p.id);
      return `<div class="world-card" data-place="${esc(p.id)}"><h3>${withKo(p.name)}</h3>
        ${input("description", "모습", p.description || "", "한 구절")}
        ${input("layout", "배치", p.layout || "", "한 구절")}
        ${input("features", "특징", (p.features || []).join(" · "), "· 로 나눠 적기 (자동으로는 최근 12개까지)", p.features || [])}
        ${input("aliases", "다른 이름", (p.aliases || []).join(" · "), "같은 곳의 다른 이름, · 로 나눠 적기")}
        <p class="hint">${(p.scenes || []).length ? `${esc(p.scenes.length)}개 장면` : "장면에 연결되지 않은 장소"}</p>${(p.scenes || []).length ? sceneRefs(sceneRef(p.firstSeen?.scene, "처음", titles), sceneRef(p.lastSeen?.scene, "마지막", titles)) : ""}
        <div class="routine-row">${others.length ? `<select data-place-merge="${esc(p.id)}" aria-label="합칠 장소"><option value="">다른 장소에 합치기…</option>${others.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join("")}</select>` : ""}<button class="ghost" data-act="placeDelete" data-id="${esc(p.id)}">${armedNow === `placeDelete:${p.id}` ? "한 번 더 누르면 지웁니다" : "이 장소 지우기"}</button></div></div>`;
    };
    return `<div class="paper"><h2>장소 · ${list.length}곳</h2>
      <p class="hint">'아델의 집무실'과 '집무실'처럼 같은 곳의 다른 이름은 자동으로 합치지 않습니다. 한 장소의 ‘다른 이름’에 적거나 ‘합치기’를 쓰세요. 답변에는 지금 장면의 장소만 한 줄로 들어갑니다.</p>
      ${list.length ? list.map(place).join("") : '<p class="hint">아직 없습니다. 켠 뒤에 정리되는 장면부터 채워집니다.</p>'}
      <h3>장소 직접 추가</h3>
      <div class="routine-row"><input id="placeNewName" value="${esc(form?.place || "")}" placeholder="장소 이름" aria-label="장소 이름"><button class="primary" data-act="placeAdd">추가</button></div></div>`;
  }
  function viewNotebook() {
    if (!info)
      return emptyRoom();
    if (!world || worldRoom !== room)
      return worldError ? `<div class="note" role="alert">수첩을 불러오지 못했습니다. ${esc(worldError)} 서버의 기억 모듈도 함께 업데이트했는지 확인해 주세요.</div>` : `<div class="empty">${icon("refresh")}불러오는 중입니다…</div>`;
    const count = Object.values(world.notes || {}).reduce((n, l) => n + l.length, 0);
    return `<div class="eyebrow">NOTEBOOK · ${count} NOTES</div><h1>인물의 수첩</h1>
      ${world.notebook ? notebookPaper(world, armed) : '<div class="note" role="status">이 방에서는 <b>인물의 수첩</b>이 꺼져 있습니다. <button data-tab="settings">설정 → 추가 기능에서 켜기</button></div>'}`;
  }
  function notebookRebuildPaper(armedNow) {
    const job = info?.notebookJob || { state: "idle" };
    const stats = job.stats || {};
    const dropped = ["repeat", "copied", "noEvidence", "notAllowed", "tooMany"].reduce((n, k) => n + (stats[k] || 0), 0);
    let status = "";
    if (job.state === "running")
      status = `<p class="note" role="status">${icon("refresh")} 수첩을 받는 중입니다${job.stage ? ` · ${esc(job.stage)}` : ""}. 채팅은 그대로 계속하셔도 됩니다.</p>`;
    else if (job.state === "done")
      status = `<p class="hint">지난번: 장면 ${job.done}개를 읽고 메모 ${job.kept}개를 적었습니다${dropped ? ` (겹치거나 근거가 없는 ${dropped}개는 뺐습니다)` : ""}.${job.total === 0 ? " 다시 받을 장면이 없었습니다." : ""}</p>`;
    else if (job.state === "stopped")
      status = `<p class="hint">멈췄습니다. 장면 ${job.done}/${job.total}개까지 읽고 메모 ${job.kept}개를 적었습니다. 나머지 장면의 메모는 그대로입니다.</p>`;
    else if (job.state === "error")
      status = `<p class="note" role="alert">수첩 받기가 멈췄습니다. ${esc(job.error || "")}${job.done ? ` (장면 ${job.done}/${job.total}개까지 저장했습니다)` : ""}</p>`;
    const buttons = job.state === "running" ? '<button class="ghost" data-act="noteRebuildStop">멈추기</button>' : `<button data-act="noteRebuild">빈 장면·상황 없는 메모만 받기</button><button class="ghost" data-act="noteRebuildAll">${armedNow === "noteRebuildAll" ? "한 번 더 누르면 모든 장면을 다시 받습니다" : "모든 장면 다시 받기"}</button>`;
    return `<div class="paper"><h2>수첩만 다시 받기</h2>
      <p class="hint">이미 정리된 장면의 원문을 다시 읽고 인물의 수첩만 적습니다. 장면 기억은 그대로이고, 몇 장면씩 묶어 세 묶음씩 동시에 뒤에서 처리하니 그동안 채팅을 계속할 수 있습니다. <b>빈 장면·상황 없는 메모만 받기</b>는 메모가 없는 장면과, 상황 줄이 생기기 전에 적힌 메모가 있는 장면만 읽습니다. <b>모든 장면 다시 받기</b>는 지금 메모를 장면에서 새로 적은 것으로 바꿉니다(★ 표시·직접 고친 메모·지운 메모는 그대로 지켜집니다).</p>
      ${status}<div class="buttons">${buttons}</div></div>`;
  }
  function notebookLanguagePaper(w) {
    const NAME = { ko: "한국어", en: "영어", zh: "중국어" };
    const now = NAME[w.notebookWriteLanguage] || "";
    const set = w.notebookLanguage || "write";
    const options = [["write", `기억 정리 언어 따라감 (지금: ${now})`], ["character", "인물이 말하는 언어 (병기하는 인물은 한국어)"], ["ko", "한국어"], ["en", "영어"], ["zh", "중국어 (간체)"]];
    return `<div class="paper"><h2>수첩 언어</h2><label>새 메모를 적을 언어<select id="setNoteLang">${options.map(([v, t]) => `<option value="${v}" ${set === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
      <p class="hint">메모는 말투 없는 메모체라 어느 언어로 적어도 됩니다. 기억을 영어로 정리하는 방은 영어로 두면 답변에 넣을 때 번역이 필요 없고, 서재에는 한국어 번역이 함께 보입니다. 바꾸면 <b>새로 적는 메모부터</b> 그 언어로 적습니다. 지금 메모까지 바꾸려면 아래 <b>모든 장면 다시 받기</b>를 눌러 주세요.</p></div>`;
  }
  function notebookPaper(w, armedNow) {
    if (!w || !w.notebook)
      return "";
    const people = Object.entries(w.notes || {});
    const titles = w.sceneTitles || {};
    const KIND = { about: "대하는 법", heart: "속마음·다짐" };
    const note = (n) => `<div class="notebook-note" data-note="${esc(n.id)}">
        <div class="notebook-head"><span class="pill ${n.kind === "heart" ? "" : "neutral"}">${KIND[n.kind] || n.kind}</span>${n.about ? `<small>${esc(nameShown(n.about))}에 대해</small>` : ""}${n.edited ? "<small>직접 고침</small>" : ""}${sceneRefs(sceneRef(n.sceneId, "", titles))}</div>
        <label class="world-field"><span>상황</span><input data-note-when="${esc(n.id)}" value="${esc(n.when || "")}" placeholder="그때 무슨 일이 있었는지 (비어 있으면 다시 받기로 채워짐)" aria-label="${esc(n.who)}의 메모 상황"></label>${n.when ? trEdit(n.when) : ""}
        <textarea class="event-field" data-note-text="${esc(n.id)}" aria-label="${esc(n.who)}의 메모">${esc(n.text)}</textarea>${trEdit(n.text)}
        <div class="buttons"><button data-act="noteSave" data-id="${esc(n.id)}">고친 내용 저장</button><button class="ghost ${n.star ? "mark-button is-on" : ""}" data-act="${n.star ? "noteUnstar" : "noteStar"}" data-id="${esc(n.id)}">${n.star ? "★ 중요" : "☆ 중요로 표시"}</button><button class="ghost" data-act="noteDelete" data-id="${esc(n.id)}">${armedNow === `noteDelete:${n.id}` ? "한 번 더 누르면 지웁니다" : "지우기"}</button></div>
      </div>`;
    const person = ([who, list]) => `<details class="world-card" data-list="notebook:${esc(who)}" ${openLists.has(`notebook:${who}`) ? "open" : ""}><summary><b>${esc(nameShown(who))}의 수첩</b> · ${list.length}개${list.some((n) => n.star) ? ` · ★ ${list.filter((n) => n.star).length}` : ""}</summary>${list.map(note).join("")}</details>`;
    return `${notebookLanguagePaper(w)}${notebookRebuildPaper(armedNow)}<div class="paper"><h2>인물의 수첩 · ${people.length}명</h2>
      <p class="hint">인물마다 마음에 담아 둔 것을 그 인물 시점의 짧은 메모로 적어 둡니다(말투는 흉내 내지 않고, 답변을 쓰는 모델이 캐릭터 말투로 풀어냄). 메모마다 <b>상황</b>(그때 무슨 일이 있었는지)이 함께 적혀 답변에도 같이 들어가서, 메모만 읽어도 무슨 일인지 알 수 있습니다(한국어 병기 대사를 하는 인물은 한국어로, 영어로만 말하는 인물은 영어로 적고 아래에 한국어 번역을 보여 줍니다). <b>대하는 법</b>은 그 인물이 상대를 어떻게 보고 어떻게 대하기로 했는지, <b>속마음·다짐</b>은 마음에 걸리는 것과 하기로 정한 것입니다. 상대가 어떤 사람인지 같은 사실은 <b>알게 된 사실</b>이 맡고, 수첩에는 같은 내용을 다시 적지 않습니다. 답변에는 지금 장면에 있는 인물의 것만 들어갑니다. 인물마다 핵심 3개(★ 먼저, 그다음 최근 것)는 늘, 지금 대화와 뜻이 가까운 것 3개까지는 더 들어갑니다(임베딩이 없으면 낱말로 찾음). 다른 인물은 이 수첩을 모르는 것으로 다룹니다. 사용자 캐릭터의 수첩은 만들지 않습니다.</p>
      ${people.length ? people.map(person).join("") : '<p class="hint">아직 없습니다. 켠 뒤에 정리되는 장면부터 채워집니다.</p>'}</div>`;
  }
  function keepsakesPaper(w, form, armedNow) {
    if (!w || !w.keepsakes)
      return "";
    const list = w.keepList || [];
    const titles = w.sceneTitles || {};
    const STATUS = [["kept", "간직함"], ["given", "남에게 줌"], ["lost", "잃어버림"], ["broken", "망가짐"], ["unknown", "모름"]];
    const item = (it) => {
      const locked = (k) => it.sources?.[k] === "user";
      const unlock = (k) => locked(k) ? `<button class="ghost lock" data-act="keepUnlock" data-id="${esc(it.id)}" data-field="${k}">자동으로 되돌리기</button><small>직접 고침</small>` : "";
      const input = (key, label, value, hint) => `<div class="world-field"><span>${label}</span><input data-keep-id="${esc(it.id)}" data-keep-field="${key}" value="${esc(value)}" placeholder="${hint}" aria-label="${esc(it.name)} ${label}">${key === "aliases" ? "" : unlock(key)}${key === "aliases" ? "" : key === "owner" ? nameShown(value) !== value ? `<small class="tr-inline">한국어: ${esc(nameShown(value))}</small>` : "" : trLine(value)}</div>`;
      const others = list.filter((x) => x.id !== it.id);
      const history = (it.history || []).map((h) => `<li>${esc(shown(h.event))}${sceneRefs(sceneRef(h.scene, "", titles))}</li>`).join("");
      return `<div class="world-card" data-keep="${esc(it.id)}"><h3>${withKo(it.name)}</h3>
        ${input("owner", "가진 사람", it.owner || "", "지금 가진 사람")}
        ${input("from", "준 사람·유래", it.from || "", "준 사람이나 유래")}
        ${input("meaning", "담긴 뜻", it.meaning || "", "한 구절")}
        <div class="world-field"><span>상태</span><select data-keep-id="${esc(it.id)}" data-keep-field="status" aria-label="${esc(it.name)} 상태">${STATUS.map(([v, t]) => `<option value="${v}" ${(it.status || "unknown") === v ? "selected" : ""}>${t}</option>`).join("")}</select>${unlock("status")}</div>
        ${input("aliases", "다른 이름", (it.aliases || []).join(" · "), "같은 물건의 다른 이름, · 로 나눠 적기")}
        ${it.gotAt?.scene ? sceneRefs(sceneRef(it.gotAt.scene, "처음", titles)) : ""}<p class="hint">${it.gotAt?.scene ? it.gotAt.date ? `처음 얻은 날 ${esc(it.gotAt.date)}` : "" : "장면에 연결되지 않은 물건"}</p>
        ${history ? `<ul class="hint">${history}</ul>` : ""}
        <div class="routine-row">${others.length ? `<select data-keep-merge="${esc(it.id)}" aria-label="합칠 물건"><option value="">다른 물건에 합치기…</option>${others.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join("")}</select>` : ""}<button class="ghost" data-act="keepDelete" data-id="${esc(it.id)}">${armedNow === `keepDelete:${it.id}` ? "한 번 더 누르면 지웁니다" : "이 물건 지우기"}</button></div></div>`;
    };
    return `<div class="paper"><h2>소중한 물건 · ${list.length}개</h2>
      <p class="hint">선물·기념품·유품처럼 이야기에서 뜻이 있는 물건입니다. 평범한 소품이나 지금 들고 있는 물건은 ‘인물 현재 상태’의 가진 것에 있습니다. 같은 물건의 다른 이름은 자동으로 합치지 않으니 ‘다른 이름’이나 ‘합치기’를 쓰세요. 답변에는 지금 장면에 있는 사람의 물건만 한 줄로 들어갑니다.</p>
      ${list.length ? list.map(item).join("") : '<p class="hint">아직 없습니다. 켠 뒤에 정리되는 장면부터 채워집니다.</p>'}
      <h3>물건 직접 추가</h3>
      <div class="routine-row"><input id="keepNewName" value="${esc(form?.keep || "")}" placeholder="물건 이름" aria-label="물건 이름"><input id="keepNewOwner" value="${esc(form?.keepOwner || "")}" placeholder="가진 사람(선택)" aria-label="가진 사람"><button class="primary" data-act="keepAdd">추가</button></div></div>`;
  }
  const TK_TYPES = { count: "며칠째 (시작일부터 센다)", until: "D-day (목표일까지 센다)", cycle: "주기 (반복되는 일)" };
  const TK_INJECT = { present: "관련된 사람이 지금 장면에 있을 때", always: "항상", never: "넣지 않음" };
  const TK_CLOCK = { story: "이야기 속 날짜", real: "실제 오늘 날짜" };
  const tkBlank = () => ({ id: "", type: "count", label: "", scope: "room", p1: "", p2: "", clock: "story", inject: "present", start: "", firstDay: "1", target: "", every: "28", unit: "day", length: "5", predict: "fixed", starts: "" });
  const tkFromItem = (it) => ({
    id: it.id,
    type: it.type,
    label: it.label,
    scope: it.scope,
    p1: it.people?.[0] || "",
    p2: it.people?.[1] || "",
    clock: it.clock,
    inject: it.inject,
    start: it.count?.start || "",
    firstDay: String(it.count?.firstDay ?? 1),
    target: it.until?.target || "",
    every: String(it.cycle?.every ?? 28),
    unit: it.cycle?.unit || "day",
    length: String(it.cycle?.length ?? 5),
    predict: it.cycle?.predict || "fixed",
    starts: (it.cycle?.starts || []).join(", ")
  });
  function tkBody(d) {
    const people = [d.p1, d.p2].map((s) => String(s || "").trim()).filter(Boolean);
    const item = { type: d.type, label: d.label, scope: d.scope, people: d.scope === "room" ? [] : d.scope === "person" ? people.slice(0, 1) : people.slice(0, 2), clock: d.clock, inject: d.inject };
    if (d.type === "count")
      item.count = { start: d.start, firstDay: Number(d.firstDay) === 0 ? 0 : 1 };
    else if (d.type === "until")
      item.until = { target: d.target };
    else
      item.cycle = { every: Number(d.every), unit: d.unit, length: Number(d.length), predict: d.predict, starts: String(d.starts || "").split(/[,\s]+/).filter(Boolean) };
    return item;
  }
  function readTrackerForm() {
    if (!trackerDraft)
      return;
    for (const el of root.querySelectorAll("[data-tk]"))
      trackerDraft[el.dataset.tk] = el.value;
  }
  function readScenePicker() {
    if (!scenePicker)
      return;
    for (const el of root.querySelectorAll("[data-sp]"))
      scenePicker[el.dataset.sp] = el.value;
  }
  function trackerForm(t) {
    const d = trackerDraft;
    if (!d)
      return '<div class="buttons"><button class="primary" data-act="trackerNew">트래커 추가</button></div>';
    const sel = (key, options, label) => `<label class="world-field"><span>${label}</span><select data-tk="${key}" aria-label="${label}">${Object.entries(options).map(([v, text]) => `<option value="${esc(v)}" ${String(d[key]) === v ? "selected" : ""}>${esc(text)}</option>`).join("")}</select></label>`;
    const txt = (key, label, hint) => `<label class="world-field"><span>${label}</span><input data-tk="${key}" ${key === "p1" || key === "p2" ? 'list="trackerPeople" ' : ""}value="${esc(d[key])}" placeholder="${esc(hint || "")}" aria-label="${label}"></label>`;
    const people = d.scope === "person" ? txt("p1", "사람", "이름") : d.scope === "pair" ? txt("p1", "첫째 사람", "이름") + txt("p2", "둘째 사람", "이름") : "";
    const fields = d.type === "count" ? txt("start", "시작일", "예: 24-07-16") + sel("firstDay", { 1: "시작한 날을 1일째로", 0: "시작한 날을 0일째로" }, "세는 법") : d.type === "until" ? txt("target", "목표일", "예: 24-08-01") : txt("every", "주기", "예: 28") + sel("unit", { day: "일마다", month: "개월마다" }, "단위") + txt("length", "기간(일)", "예: 5") + sel("predict", { fixed: "늘 같은 주기로", average: "지난 간격의 평균으로" }, "다음 날짜") + txt("starts", "지난 시작일", "쉼표로 나눠 적기 (선택)");
    return `<h3>${d.id ? "트래커 고치기" : "트래커 추가"}</h3>
      ${d.id ? "" : sel("type", TK_TYPES, "종류")}
      ${txt("label", "이름", d.type === "cycle" ? "예: 발정기" : d.type === "until" ? "예: 시험" : "예: 만난 지")}
      ${sel("scope", { room: "방 전체", person: "한 사람", pair: "두 사람" }, "대상")}${people}
      ${fields}
      ${sel("clock", TK_CLOCK, "날짜 기준")}${sel("inject", TK_INJECT, "기억 칸에 넣기")}
      <div class="buttons"><button class="primary" data-act="trackerSave">${d.id ? "저장" : "추가"}</button><button class="ghost" data-act="trackerCancel">닫기</button></div>`;
  }
  function trackersPaper(w, armedNow) {
    const t = w?.trackers;
    if (!t)
      return "";
    const card = (it) => {
      const meta = [TK_TYPES[it.type], it.scope === "room" ? "방 전체" : (it.people || []).join("·"), TK_CLOCK[it.clock], `기억 칸: ${TK_INJECT[it.inject]}`].join(" · ");
      const cycle = it.type === "cycle" ? `<div class="world-field"><span>시작일</span>${(it.cycle.starts || []).length ? it.cycle.starts.map((s) => `<input data-tk-start="${esc(it.id)}" data-from="${esc(s)}" value="${esc(s)}" aria-label="${esc(it.label)} 시작일 ${esc(s)}"><button class="ghost" data-act="trackerDropStart" data-id="${esc(it.id)}" data-date="${esc(s)}">${armedNow === `trackerDropStart:${it.id}:${s}` ? "한 번 더 누르면 지웁니다" : "지우기"}</button>`).join("") : "<small>아직 기록이 없습니다</small>"}</div>
          <div class="routine-row"><input data-tk-new="${esc(it.id)}" placeholder="시작일 직접 추가 (예: 24-07-16)" aria-label="${esc(it.label)} 시작일 추가"><button data-act="trackerAddStart" data-id="${esc(it.id)}">시작일 추가</button><button class="primary" data-act="trackerStart" data-id="${esc(it.id)}">오늘 시작</button></div>` : "";
      return `<div class="world-card" data-tracker="${esc(it.id)}"><h3>${withKo(it.label)} <span class="pill ${it.status.ok ? "" : "neutral"}">${esc(it.status.text)}</span></h3>
        <p class="hint">${esc(meta)}${it.status.today ? ` · 기준일 ${esc(it.status.today)}` : ""}</p>${cycle}
        <div class="buttons"><button class="ghost" data-act="trackerEdit" data-id="${esc(it.id)}">고치기</button><button class="ghost" data-act="trackerDelete" data-id="${esc(it.id)}">${armedNow === `trackerDelete:${it.id}` ? "한 번 더 누르면 지웁니다" : "지우기"}</button></div></div>`;
    };
    const suggestions = (t.suggestions || []).length ? `<div class="note" role="status"><b>이야기에서 찾은 시작일</b>${t.suggestions.map((s) => `<div>${esc(s.text)}${sceneRefs(sceneRef(s.sceneId, "에서 찾음", w.sceneTitles))} <button class="primary" data-act="trackerAnswer" data-sid="${esc(s.id)}" data-answer="accept">기록</button> <button class="ghost" data-act="trackerAnswer" data-sid="${esc(s.id)}" data-answer="ignore">무시</button></div>`).join("")}</div>` : "";
    const applied = (t.applied || []).length ? `<div class="note" role="status"><b>자동으로 적용함</b>${t.applied.map((x) => `<div>자동으로 적용함: ${esc(x.text)}${sceneRefs(sceneRef(x.sceneId, "에서 받음", w.sceneTitles))} <button class="ghost" data-act="trackerUndoApplied" data-aid="${esc(x.id)}">${armedNow === `trackerUndoApplied:${x.id}` ? "한 번 더 누르면 되돌립니다. 그 뒤로 고치거나 더한 시작일도 함께 사라집니다" : "되돌리기"}</button></div>`).join("")}</div>` : "";
    return `<div class="paper"><h2>날짜·주기 트래커 · ${t.items.length}개</h2>
      <p class="hint">직접 만든 날짜 기록입니다(모델 호출 없음). 오늘은 ${t.storyDate ? `이야기 속 ${esc(t.storyDate)}` : "이야기 날짜를 아직 모름"} · 실제 ${esc(t.realDate)}. 답변에는 \`[기록] …\` 한 줄(200자 이내)만 들어가고, 주기의 시작이 이야기에 나오면 ‘제안 자동 적용’(설정 → 추가 기능)이 켜져 있을 때는 바로 기록하고 ‘자동으로 적용함’에서 되돌릴 수 있으며, 꺼져 있으면 제안만 합니다.</p>
      ${applied}${suggestions}
      ${t.items.length ? t.items.map(card).join("") : '<p class="hint">아직 없습니다.</p>'}
      <datalist id="trackerPeople">${(t.people || []).map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
      ${trackerForm(t)}</div>`;
  }
  function scenePickerBox(s) {
    const pick = info?.trackerPick;
    if (!pick)
      return "";
    const date = pick.sceneDates?.[s.id];
    if (!date)
      return '<button class="ghost" disabled title="이 장면에는 작중 날짜가 없어 시작일로 쓸 수 없습니다">이 장면부터</button>';
    const open = scenePicker?.scene === s.id;
    const button = `<button class="ghost" data-act="scenePickOpen" data-id="${esc(s.id)}" title="이 장면의 날짜(${esc(date)})를 시작일로 하는 트래커">${open ? "이 장면부터 닫기" : "이 장면부터"}</button>`;
    if (!open)
      return button;
    const p = scenePicker;
    const input = (key, label, hint) => `<label class="world-field"><span>${label}</span><input data-sp="${key}" list="scenePeople" value="${esc(p[key])}" placeholder="${hint}" aria-label="${label}"></label>`;
    return `${button}<div class="note"><b>${esc(date)}</b>부터 세기
      <label class="world-field"><span>트래커</span><select data-sp="trackerId" aria-label="트래커"><option value="">새 ‘며칠째’ 트래커 만들기</option>${pick.items.map((t) => `<option value="${esc(t.id)}" ${p.trackerId === t.id ? "selected" : ""}>${esc((t.people || []).join("·") + " " + t.label)} (${t.type === "cycle" ? "주기: 시작일로 기록" : "시작일 바꾸기"})</option>`).join("")}</select></label>
      ${p.trackerId ? "" : input("label", "이름", "예: 만난 지") + input("p1", "첫째 사람", "비우면 방 전체") + input("p2", "둘째 사람", "둘이면 함께 적기")}
      <datalist id="scenePeople">${(pick.people || []).map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
      <div class="buttons"><button class="primary" data-act="scenePickApply" data-id="${esc(s.id)}">적용</button></div></div>`;
  }
  function viewNames() {
    if (!info)
      return emptyRoom();
    if (!names || namesRoom !== room)
      return namesError ? `<div class="note" role="alert">이름 정보를 불러오지 못했습니다. ${esc(namesError)} 서버의 기억 모듈도 함께 업데이트했는지 확인해 주세요.</div>` : `<div class="empty">${icon("refresh")}불러오는 중입니다…</div>`;
    const used = names.used || [];
    const known = names.known || [];
    const all = [...new Set([...known, ...used.map((u) => u.name)])];
    const formsOf = (t) => {
      const p = names.people?.[t];
      const parts = String(t || "").split(/\s+/).filter((x) => x.length >= 2);
      return [...new Set([t, ...parts.length > 1 ? parts : [], ...p?.aliases || []].filter(Boolean))];
    };
    const f = nameForm;
    const form = `<div class="paper"><h2>이름 바꾸기·합치기</h2>
      <p class="hint">처음에 다른 이름(애칭·오타·영어 표기)으로 저장된 사람을 한 이름으로 바꿉니다. 이름 칸은 이름이 정확히 같을 때만, 글 속에서는 이름 단위로만 바꾸고 조사(이/가, 은/는 …)를 새 이름에 맞춥니다. 바꾼 이름은 별칭으로 남아 다음 정리부터 같은 사람으로 봅니다.</p>
      <label>지금 기억에 쓰인 이름<select id="nameSource"><option value="">고르기</option>${used.map((u) => `<option value="${esc(u.name)}" ${u.name === f.source ? "selected" : ""}>${esc(u.name)} · ${u.count}곳</option>`).join("")}</select></label>
      <label>바꿀 이름(기준 이름)<input id="nameTarget" list="nameKnown" value="${esc(f.target)}" placeholder="예: 카드에 적힌 전체 이름"></label>
      <datalist id="nameKnown">${all.map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
      <label>글 속에 쓸 이름<input id="nameDisplay" list="nameForms" value="${esc(f.display)}" placeholder="비워 두면 기준 이름"></label>
      <datalist id="nameForms">${formsOf(f.target).map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
      <p class="hint">전체 이름이 문장에서 어색하면 짧은 이름(이름만, 성만)을 고르세요. 이름 칸에는 기준 이름이 들어갑니다.</p>
      <label class="mini"><input id="nameText" type="checkbox" ${f.text ? "checked" : ""}>글 속 이름도 바꾸기 (요약·사건·사실·할 일·생활 기록·챕터)</label>
      <div class="buttons"><button class="primary" data-act="namePreview">미리 보기</button></div></div>`;
    const sug = (names.suggestions || []).map((x) => `<div class="routine-row"><span><b>${esc(x.source)}</b> (${x.sourceCount}곳) → <b>${esc(x.target)}</b> (${x.targetCount}곳) · ${esc(x.label)}</span>
      <button data-act="nameSuggest" data-source="${esc(x.source)}" data-target="${esc(x.target)}">같은 사람 · 미리 보기</button><button class="ghost" data-act="nameDismiss" data-source="${esc(x.source)}" data-target="${esc(x.target)}">다른 사람</button></div>`).join("");
    const dup = (names.duplicates || []).map((g) => `<li><b>${esc(g.target)}</b> ← ${g.variants.map((v) => `${esc(v.name)} (${v.count}곳)`).join(", ")}</li>`).join("");
    let aliasN = 0;
    const shortOf = (name) => String(name).split(/\s+/).filter(Boolean)[0] || name;
    const aliasRow = (canon, a) => {
      const id = `aliasShow${aliasN++}`;
      return `<div class="routine-row alias-row"><span>${esc(a)}</span><input id="${id}" value="${esc(shortOf(canon))}" aria-label="${esc(a)} 대신 글에 쓸 표기">
        <button data-act="aliasPreview" data-alias="${esc(a)}" data-input="${id}">글 속 표기 바꾸기</button></div>`;
    };
    const count = new Map(used.map((u) => [u.name, u.count]));
    const g = groupForm;
    const pickable = used.filter((u) => u.count && u.name !== g.target);
    const groupPaper = `<div class="paper"><h2>여러 이름 한꺼번에 묶기</h2>
      <p class="hint">한 사람이 여러 이름(애칭·별명·멸칭·오타·표기)으로 따로 저장돼 있으면 기준 이름을 고르고 묶을 이름을 모두 체크하세요. 한 번에 합쳐지고, 한 번에 되돌릴 수 있습니다. 묶은 이름은 다른 이름으로 남아 다음 정리부터 같은 사람으로 봅니다.</p>
      <label>기준 이름<input id="groupTarget" list="nameKnown" value="${esc(g.target)}" placeholder="예: 카드에 적힌 이름"></label>
      <div class="group-picks">${pickable.length ? pickable.map((u) => `<label class="mini"><input type="checkbox" data-group-pick="${esc(u.name)}" ${g.picked.includes(u.name) ? "checked" : ""}>${esc(u.name)} <small>${u.count}곳</small></label>`).join("") : '<p class="hint">묶을 이름이 없습니다.</p>'}</div>
      <label class="mini"><input id="groupText" type="checkbox" ${g.text ? "checked" : ""}>글 속 이름도 기준 이름으로 바꾸기 <small>(끄면 요약 속 "꼬맹이라고 놀렸다" 같은 표현은 그대로 두고 인물 칸만 묶습니다)</small></label>
      <div class="buttons"><button class="primary" data-act="groupPreview">묶기 미리 보기</button>${g.picked.length ? `<button class="ghost" data-act="groupClear">체크 모두 풀기</button>` : ""}</div></div>`;
    const ms = names.modelSame || {};
    const sameRow = (x) => `<div class="routine-row same-row"><span><b>${esc(x.name)}</b> (${count.get(x.name) || 0}곳) → <b>${esc(x.person)}</b> · ${x.sure === "high" ? "거의 확실" : "아마도"}${x.why ? `<br><small>${esc(x.why)}</small>` : ""}</span>
      <button data-act="sameToGroup" data-source="${esc(x.name)}" data-target="${esc(x.person)}">묶기에 담기</button><button class="ghost" data-act="nameSuggest" data-source="${esc(x.name)}" data-target="${esc(x.person)}">미리 보기</button><button class="ghost" data-act="nameDismiss" data-source="${esc(x.name)}" data-target="${esc(x.person)}">다른 사람</button></div>`;
    const samePaper = `<div class="paper"><h2>같은 사람 찾기 (모델)${ms.items?.length ? ` · ${ms.items.length}건` : ""}</h2>
      <p class="hint">애칭·별명·멸칭·직함은 글자만으로는 누구인지 알 수 없어서, 기억 정리 모델이 그 이름이 나온 장면을 읽고 같은 사람을 찾아 근거와 함께 알려 줍니다. 자동으로 합치지는 않습니다. 맞으면 '묶기에 담기'로 위 칸에 모아 한 번에 묶고, 아니면 '다른 사람'을 누르세요. 모델을 한 번 부릅니다(연결에 따라 비용이 들 수 있음).</p>
      <div class="buttons"><button class="primary" data-act="sameFind">${ms.at ? "다시 찾기" : "모델에게 찾아 달라기"}</button>${ms.at ? `<small>${esc(day(ms.at))}에 찾음</small>` : ""}</div>
      ${ms.items?.length ? ms.items.map(sameRow).join("") : ms.at ? '<p class="hint">남은 후보가 없습니다.</p>' : ""}</div>`;
    let addN = 0;
    const personBox = (k) => {
      const v = names.people?.[k] || { aliases: [] };
      const total = [k, ...v.aliases || []].reduce((n, x) => n + (count.get(x) || 0), 0);
      const inputId = `aliasAdd${addN++}`;
      const rows = (v.aliases || []).map((a) => `${aliasRow(k, a)}<div class="routine-row"><span><small>${count.get(a) ? `${count.get(a)}곳에 따로 쓰임` : ""}</small></span><button class="ghost" data-act="aliasRemove" data-person="${esc(k)}" data-alias="${esc(a)}">${armed === `aliasRemove:${k}|${a}` ? "한 번 더 누르면 뗍니다" : `‘${esc(a)}’ 떼기`}</button></div>`).join("");
      return `<details class="person-names" data-person="${esc(k)}"><summary><b>${esc(k)}</b>${v.seeded ? " <small>카드</small>" : ""} · 다른 이름 ${(v.aliases || []).length}개 · ${total}곳</summary>
        ${v.display ? `<p class="hint">글에는 ${esc(v.display)}(으)로 씁니다.</p>` : ""}${rows || '<p class="hint">다른 이름이 없습니다.</p>'}
        <div class="routine-row"><input id="${inputId}" placeholder="다른 이름 더하기 (예: 꼬맹이)" aria-label="${esc(k)}의 다른 이름 더하기"><button data-act="aliasAdd" data-person="${esc(k)}" data-input="${inputId}">더하기</button></div></details>`;
    };
    const peoplePaper = `<div class="paper"><h2>인물별 이름 · ${known.length}명</h2>
      <p class="hint">인물마다 같은 사람으로 보는 다른 이름입니다. 잘못 묶인 이름은 떼면 다시 따로 보고, 다시 자동으로 묶지 않습니다(이미 바뀐 기록은 그대로). 아직 기억에 안 나온 별명은 미리 더해 두면 처음부터 같은 사람으로 봅니다.</p>
      ${known.length ? known.map(personBox).join("") : '<p class="hint">아직 인물이 없습니다.</p>'}</div>`;
    const WHY = { jamo: "자모만 있음", group: "무리", described: "묘사", article: "the · a로 시작", role: "역할 낱말만", empty: "빈 이름" };
    const forgetBtn = (n) => `<button class="ghost" data-act="nameForget" data-name="${esc(n)}">${armed === `nameForget:${n}` ? "한 번 더 누르면 뺍니다" : "목록에서 빼기"}</button>`;
    const unused = names.unused || [], suspects = names.suspects || [], forgotten = names.forgotten || [];
    const cleanupPaper = `<div class="paper"><h2>목록 정리 · 쓰인 곳 없음 ${unused.length} · 인물이 아닐 수 있음 ${suspects.length}</h2>
      <p class="hint">인물 목록에서만 빼고, 기억(장면·대사·사실·할 일)에 쓰인 기록은 그대로 둡니다. 뺀 이름은 다시 자동으로 들어오지 않고, 아래 「뺀 이름」에서 되돌릴 수 있습니다. 카드·사용자 캐릭터·내레이터는 뺄 수 없습니다.</p>
      <h3>쓰인 곳 없는 이름 · ${unused.length}</h3>
      ${unused.length ? unused.map((x) => `<div class="routine-row"><span><b>${esc(x.name)}</b> <small>기억에 쓰인 곳 0</small></span>${forgetBtn(x.name)}</div>`).join("") + (unused.length > 1 ? `<div class="buttons"><button class="ghost" data-act="nameForgetAll">${armed === "nameForgetAll" ? `한 번 더 누르면 ${unused.length}개를 뺍니다` : `${unused.length}개 모두 빼기`}</button></div>` : "") : '<p class="hint">없습니다.</p>'}
      <h3>인물이 아닐 수 있음 · ${suspects.length}</h3>
      ${suspects.length ? suspects.map((x) => `<div class="routine-row"><span><b>${esc(x.name)}</b> <small>${esc(WHY[x.why] || x.why)} · 기억에 쓰인 곳 ${x.uses}</small></span>${forgetBtn(x.name)}</div>`).join("") : '<p class="hint">없습니다.</p>'}
      ${forgotten.length ? `<h3>뺀 이름 · ${forgotten.length}</h3>${forgotten.map((x) => `<div class="routine-row"><span><b>${esc(x.name)}</b> <small>${esc(day(x.at))}</small></span><button class="ghost" data-act="nameForgetUndo" data-name="${esc(x.name)}">되돌리기</button></div>`).join("")}` : ""}</div>`;
    const auto = (names.autoMerged || []).map((r) => {
      const key = `nameAutoUndo:${r.id}`;
      return `<div class="routine-row"><span>${esc(day(r.at))} · <b>${esc(r.source)}</b> → <b>${esc(r.target)}</b> (${r.changes}곳)${r.why ? `<br><small>단어장: ${esc(r.why)}</small>` : ""}</span>
        <button class="ghost" data-act="nameAutoUndo" data-id="${esc(r.id)}">${armed === key ? "한 번 더 누르면 되돌립니다" : "되돌리기"}</button></div>`;
    }).join("");
    const last = (names.history || []).at(-1);
    const history = (names.history || []).slice().reverse().map((h) => `<li>${esc(day(h.at))} · ${h.kind === "merge" ? "중복 합치기" : h.kind === "alias-text" ? "글 속 표기 바꾸기" : "이름 바꾸기"}: ${esc(h.source)} → ${esc(h.target)} (${h.changes}곳)</li>`).join("");
    return `<div class="eyebrow">NAMES</div><h1>이름 정리</h1>
      <p class="intro">같은 사람이 여러 이름(한국어·영어 표기, 애칭, 오타)으로 따로 저장된 것을 한 사람으로 모읍니다. 카드와 사용자 캐릭터 이름은 자동으로 기준 이름이 됩니다.</p>
      ${names.busy ? '<div class="note" role="status">지금 이 방의 기억을 정리하는 중입니다. 미리 보기는 되지만 적용은 정리가 끝난 뒤에 할 수 있습니다.</div>' : ""}
      ${previewBox()}
      ${addressPaper(names.address, addressForm, armed, names.known || [])}
      ${form}
      ${groupPaper}
      ${samePaper}
      <div class="paper"><h2>자동으로 합친 이름 · ${names.autoMerged?.length || 0}건</h2><p class="hint">번역 단어장에 짝지어 둔 이름(예: Daniel = 다니엘)이 기억에 따로 저장돼 있으면 한 사람으로 자동으로 합칩니다. 남기는 이름은 기억을 정리하는 언어를 따릅니다(한국어로 정리하면 한국어 이름, 영어로 정리하면 영어 이름). 되돌리면 그 합침으로 바뀐 곳이 원래대로 돌아가고(그 뒤에 다시 고친 곳은 그대로), 그 짝은 다시 자동으로 합치지 않습니다.</p>${auto ? auto : '<p class="hint">없습니다.</p>'}</div>
      <div class="paper"><h2>같은 사람일 수 있음 · ${names.suggestions?.length || 0}건</h2><p class="hint">철자나 소리가 비슷할 뿐 확실하지 않아 자동으로 합치지 않습니다. 같은 사람이면 미리 보기 뒤 합치고, 다른 사람이면 '다른 사람'을 눌러 다시 묻지 않게 하세요.</p>${sug || '<p class="hint">없습니다.</p>'}</div>
      <div class="paper"><h2>이미 저장된 중복 · ${names.duplicates?.length || 0}명</h2><p class="hint">별칭이나 이름만 부른 형태(조사 포함)처럼 규칙으로 같은 사람인 이름이 따로 저장된 경우입니다. 합치면 기록은 하나도 버리지 않고 이야기 순서대로 모읍니다(같은 기록이 두 번 저장된 것만 하나로).</p>${dup ? `<ul>${dup}</ul><div class="buttons"><button data-act="mergePreview">중복 합치기 미리 보기</button></div>` : '<p class="hint">없습니다.</p>'}</div>
      ${cleanupPaper}
      ${peoplePaper}
      <div class="paper"><h2>최근 이름 바꾸기</h2>${history ? `<ul>${history}</ul>` : '<p class="hint">없습니다.</p>'}${last ? `<div class="buttons"><button class="ghost" data-act="nameUndo">${armed === "nameUndo" ? "한 번 더 누르면 되돌립니다" : `마지막 바꾸기 되돌리기 (${esc(last.source)} → ${esc(last.target)})`}</button></div>` : ""}</div>`;
  }
  function addressPaper(a, form, armedNow, known) {
    if (!a || !a.addressBook && !a.learnFromEdits)
      return "";
    const f = form || {};
    const all = a.entries || [];
    const half = (e) => all.find((x) => x.id === e.pairWith);
    const entries = all.filter((e) => !(e.pairOf && all.some((x) => x.id === e.pairOf)));
    const suggestions = a.suggestions || [];
    const row = (e) => {
      const t = half(e);
      const label = t ? `${e.term}(${t.term})` : e.term;
      const count = t ? e.pairCount || e.count : e.count;
      const on = e.useForCheck !== false || t && t.useForCheck !== false;
      return `<div class="routine-row address-row" data-aid="${esc(e.id)}"><span><b>${esc(e.from)}</b> → <b>${esc(e.to)}</b>: <b>${esc(label)}</b> ×${esc(count)} <small>${e.source === "user" ? "직접 추가" : e.source === "auto-learned" ? "자동 적용" : "자동"}${e.note ? ` · ${esc(e.note)}` : ""}</small></span>
      <label class="mini"><input type="checkbox" data-address-use="${esc(e.id)}" ${on ? "checked" : ""}>대사 확인에 쓰기</label>
      <button data-act="addressEdit" data-id="${esc(e.id)}">고치기</button>${t ? `<button class="ghost" data-act="addressSplit" data-id="${esc(e.id)}">따로 보기</button>` : ""}<button class="ghost" data-act="addressDelete" data-id="${esc(e.id)}">${armedNow === `addressDelete:${e.id}` ? "한 번 더 누르면 지웁니다" : t ? "둘 다 지우기" : "지우기"}</button></div>`;
    };
    const people = (known || []).map((n) => `<option value="${esc(n)}">`).join("");
    const book = a.addressBook ? `<div class="paper"><h2>호칭 사전 · ${entries.length}개</h2>
      <p class="hint">누가 누구를 어떻게 부르는지입니다. 저장된 대사에서 같은 부르는 말을 두 번 이상 쓴 것만 자동으로 올라오고(모델을 부르지 않습니다), 직접 추가한 것은 횟수와 상관없이 남습니다. ‘대사 확인에 쓰기’를 켜 둔 말은 대사의 화자·상대를 확인할 때 쓰입니다(그 말로 불린 사람은 상대이고 화자가 아님). 자동으로 올라온 항목은 다음 정리 때 대사에 맞게 다시 계산되고, 고치면 직접 추가한 것이 됩니다.</p>
      ${entries.length ? entries.map(row).join("") : '<p class="hint">아직 없습니다.</p>'}
      ${(a.blocked || []).length ? `<details class="address-blocked" data-list="address-blocked"><summary>지운 호칭 · ${a.blocked.length}개 (다시 자동으로 만들지 않음)</summary><p class="hint">지운 호칭은 저장된 대사에 다시 나와도 자동으로 올리지 않습니다. 되살리면 다음 정리 때 대사에 있으면 다시 올라옵니다(직접 추가해도 됩니다).</p>${a.blocked.map((b) => `<div class="routine-row"><span><b>${esc(b.from)}</b> → <b>${esc(b.to)}</b>: ${esc(b.term)}</span><button class="ghost" data-act="addressUnblock" data-key="${esc(b.key)}">되살리기</button></div>`).join("")}</details>` : ""}
      <h3>${f.id ? "호칭 고치기" : "호칭 직접 추가"}</h3>
      <div class="routine-row address-form"><input id="addrFrom" list="addrPeople" value="${esc(f.from)}" placeholder="부르는 사람" aria-label="부르는 사람"><input id="addrTo" list="addrPeople" value="${esc(f.to)}" placeholder="불리는 사람" aria-label="불리는 사람"><input id="addrTerm" value="${esc(f.term)}" placeholder="부르는 말 (예: 보스)" aria-label="부르는 말"><input id="addrNote" value="${esc(f.note)}" placeholder="메모(선택)" aria-label="메모">
        <datalist id="addrPeople">${people}</datalist>
        <button class="primary" data-act="addressSave">${f.id ? "저장" : "추가"}</button>${f.id ? '<button class="ghost" data-act="addressCancel">취소</button>' : ""}</div></div>` : "";
    const suggest = (x) => {
      const text = x.kind === "alias" ? `제안: ‘${esc(x.source)}’은(는) ${esc(x.target)}의 다른 이름일까요? (${esc(x.count)}곳에서 쓰임)` : `제안: ‘${esc(x.term)}’은(는) ${esc(x.to)}을(를) 부르는 말일까요? (${esc(x.from)}이(가) 한 말)`;
      return `<div class="routine-row" data-sid="${esc(x.id)}"><span>${text}</span><button class="primary" data-act="suggestAccept" data-id="${esc(x.id)}">${x.kind === "alias" ? "같은 사람으로 추가" : "추가"}</button><button class="ghost" data-act="suggestIgnore" data-id="${esc(x.id)}">무시</button></div>`;
    };
    const appliedRow = (x) => `<div class="routine-row" data-applied="${esc(x.id)}"><span>자동으로 적용함: ${esc(x.text)} <small>${x.kind === "alias" ? "다른 이름" : "호칭"}</small></span><button class="ghost" data-act="suggestUndo" data-id="${esc(x.id)}">되돌리기</button></div>`;
    const learn = a.learnFromEdits ? `<div class="paper"><h2>직접 고친 것에서 배운 제안 · ${suggestions.length}건</h2>
      <p class="hint">장면 편집에서 대사의 말한 사람·들은 사람을 직접 고쳤을 때 만들어집니다. ‘제안 자동 적용’(설정 → 추가 기능)이 켜져 있으면 바로 적용하고 아래 ‘자동으로 적용함’에서 되돌릴 수 있으며, 꺼져 있으면 누르기 전까지 아무것도 바뀌지 않습니다. ‘무시’하거나 되돌린 제안은 다시 묻지 않습니다.</p>
      ${(a.applied || []).map(appliedRow).join("")}
      ${suggestions.length ? suggestions.map(suggest).join("") : '<p class="hint">제안이 없습니다.</p>'}</div>` : "";
    return book + learn;
  }
  function readAddressForm() {
    const v = (id) => root.querySelector(id)?.value.trim() || "";
    addressForm = { id: addressForm.id, from: v("#addrFrom"), to: v("#addrTo"), term: v("#addrTerm"), note: v("#addrNote") };
  }
  function viewInject() {
    if (!info)
      return emptyRoom();
    loadServerStatus();
    loadMeter();
    return `<div class="eyebrow">INJECTION · 약 ${tokens(info.rendered)} 토큰</div><h1>주입 확인</h1>
      <p class="intro">지금 프리셋의 {{memory_ledger}} 자리에 들어가는 내용 그대로입니다. 회상한 장면은 답변마다 바뀝니다.</p>
      ${injectBars()}${meterCard()}${costCard()}${recallCard()}${recallTestCard()}${recallReasonsPaper(recallReportRoom === room ? recallReportData : null, info.recallPrefs, recallReportRoom !== room || !recallReportData && !recallReportError ? "loading" : recallReportError)}
      ${info.rendered ? `<pre>${esc(info.rendered)}</pre>` : `<div class="empty">${info.enabled ? "아직 들어가는 기억이 없습니다." : "이 방에서 기억 사용이 꺼져 있어 {{memory_ledger}} 자리에 아무것도 들어가지 않습니다. 저장된 기억은 그대로 남아 있습니다."}</div>`}`;
  }
  function markButtons(id, prefs) {
    const pinned = (prefs?.pinned || []).includes(id);
    const left = (prefs?.excluded || []).includes(id);
    const button = (mark, on, onText, offText, hint) => `<button class="ghost mark-button ${on ? "is-on" : ""}" data-act="recallMark" data-id="${esc(id)}" data-mark="${mark}" aria-pressed="${on ? "true" : "false"}" title="${esc(hint)}">${on ? onText : offText}</button>`;
    return `<span class="recall-marks">${button("pin", pinned, "중요 해제", "중요", "기억 칸에 먼저 넣습니다(정해진 크기 안에서). 한 번 더 누르면 풀립니다.")}${button("exclude", left, "다시 넣기", "빼기", "자동으로는 기억 칸에 넣지 않습니다. 기록은 그대로 남습니다. 한 번 더 누르면 되돌립니다.")}</span>`;
  }
  function recallReasonsPaper(report, prefs, status) {
    if (status === "loading")
      return '<div class="paper"><h2>왜 이 기억이 들어갔나</h2><p class="hint">불러오는 중…</p></div>';
    if (status)
      return `<div class="paper"><h2>왜 이 기억이 들어갔나</h2><div class="note" role="alert">불러오지 못했습니다. ${esc(status)}</div></div>`;
    if (!report)
      return "";
    const TITLES = { chapters: "지난 이야기 흐름", overview: "지난 장면들 (한 줄 요약)", recalled: "지금 떠오르는 지난 장면", near: "뜻이 가까운 지난 사건", raw: "원문에서 떠오른 대목", facts: "알게 된 사실", threads: "아직 끝나지 않은 일", selected: "직접 선택한 기억" };
    const chips = (list) => (list || []).map((r) => `<span class="pill ${r.kind === "pinned" ? "green" : "neutral"}" title="${esc(r.why || "")}">${esc(r.label)}</span>`).join("");
    const row = (it) => `<div class="reason-row"><span class="row-main"><b>${esc(it.title)}</b>${it.id ? `<small>${esc(it.id)}</small>` : ""}<span class="reason-chips">${chips(it.reasons)}</span></span>${it.id ? markButtons(it.id, prefs) : ""}</div>`;
    const sections = (report.sections || []).map((s) => `<h3>${esc(TITLES[s.section] || s.section)} · ${s.items.length}</h3><div class="reason-list">${s.items.map(row).join("")}</div>`).join("");
    const shown = (id) => (report.sections || []).some((s) => s.items.some((it) => it.id === id));
    const marks = (report.marks || []).filter((m) => m.state === "excluded" || !shown(m.id));
    const left = marks.length ? `<h3>중요·뺀 항목 중 지금 들어가지 않는 것 · ${marks.length}</h3><div class="reason-list">${marks.map((m) => `<div class="reason-row"><span class="row-main"><b>${esc(m.title)}</b><small>${esc(m.id)}</small><span class="reason-chips"><span class="pill neutral">${m.state === "pinned" ? "중요" : "뺌"}</span></span></span>${markButtons(m.id, prefs)}</div>`).join("")}</div>` : "";
    if (!sections && !left)
      return "";
    return `<div class="paper"><h2>왜 이 기억이 들어갔나</h2><p class="hint">아래 이유는 보여 주기만 하며, 기억 칸의 글에는 들어가지 않습니다. <b>중요</b>는 정해진 크기 안에서 먼저 넣고, <b>빼기</b>는 자동으로 넣지 않습니다(기록은 지워지지 않고 서재에 그대로 있습니다).</p>${sections}${left}</div>`;
  }
  function recallCard() {
    const rc = info.recall || {};
    if (!rc.picks?.length && !rc.semantic?.length && !rc.semanticError)
      return "";
    const scene = (id) => store?.scenes.find((x) => x.id === id);
    const picks = (rc.picks || []).map((p) => `<a href="#" class="record-link record-row" data-goto-scene="${esc(p.id)}"><span class="pill">떠오름</span><span class="row-main"><b>${esc(shown(p.title || scene(p.id)?.title || p.id))}</b><small>${esc(p.id)}${p.why ? ` · ${esc(p.why)}` : ""}</small></span><span class="chip-arrow">›</span></a>`).join("");
    const near = (rc.semantic || []).map((x) => sceneLink({ id: x.id, title: x.title || x.id }, `${x.score}${x.strong ? " · 뚜렷함" : ""}`)).join("");
    return `<div class="paper"><h2>이번 답변에 떠오른 장면</h2>
      ${picks ? `<div class="record-list">${picks}</div>` : '<p class="hint">고른 장면이 없습니다.</p>'}
      ${near ? `<h3>뜻이 가까운 장면 (임베딩)</h3><p class="record-links">${near}</p><small>숫자는 비슷한 정도입니다. 다른 장면보다 눈에 띄게 가까운 장면(뚜렷함)은 모델이 놓쳐도 함께 떠올립니다.</small>` : ""}
      ${rc.semanticError ? `<div class="note">뜻 찾기 오류: ${esc(rc.semanticError)}</div>` : ""}</div>`;
  }
  let recallTest = null;
  let recallTestText = "";
  function recallTestCard() {
    const r = recallTest;
    const row = (id, title, tag, note) => `<a href="#" class="record-link record-row" data-goto-scene="${esc(id)}"><span class="pill">${tag}</span><span class="row-main"><b>${esc(title || id)}</b><small>${esc(id)}${note ? ` · ${esc(note)}` : ""}</small></span><span class="chip-arrow">›</span></a>`;
    const result = r ? `<h3>떠오를 장면 (장면 통째로 · 설정의 회상 양만큼 들어갑니다)</h3>${r.picks.length ? `<div class="record-list">${r.picks.map((p) => row(p.id, p.title, "떠오름", p.why)).join("")}</div>` : '<p class="hint">떠오를 장면이 없습니다.</p>'}
        <p class="hint">방식: ${r.used === "model" ? "기억 모델이 고름" : "빠른 방식"} · ${(r.ms / 1000).toFixed(1)}초 · 회상 후보 ${r.candidates}개${r.alreadyShown ? ` · ${esc(r.alreadyShown)}는 원문이나 전체 장면으로 이미 들어가 있어 회상 대상이 아닙니다` : ""}</p>
        ${r.error ? `<div class="note">${esc(r.error)}</div>` : ""}
        <h3>뜻이 가까운 장면 (임베딩 · 위에 없는 것은 그 사건만 들어갑니다)</h3>${r.vectors ? r.semantic.length ? `<div class="record-list">${r.semantic.map((x) => row(x.id, x.title, String(x.score), `${x.strong ? "뚜렷함 · " : ""}${x.event ? `가까운 사건: ${x.event}` : "장면 개요"}`)).join("")}</div>` : `<p class="hint">찾지 못했습니다${r.semanticError ? `: ${esc(r.semanticError)}` : ""}.</p>` : '<p class="hint">꺼져 있습니다. 설정에서 임베딩 모델을 정하면 켜집니다.</p>'}
        <h3>드문 낱말로 찾은 장면</h3>${r.direct ? `<div class="record-list">${row(r.direct.id, r.direct.title, "낱말", r.direct.hits.join(", "))}</div>` : '<p class="hint">없습니다.</p>'}
        <h3>원문에서 찾은 대목</h3>${r.raw.length ? r.raw.map((x) => `<div class="quote-card"><small>#${x.number}</small><blockquote>${esc(x.text)}</blockquote></div>`).join("") : '<p class="hint">없습니다.</p>'}` : "";
    return `<div class="paper"><h2>회상 시험</h2>
      <p class="hint">보낼 메시지를 적으면, 답변은 만들지 않고 어떤 지난 장면이 떠오를지만 보여 드립니다. 기억 모델을 한 번 부릅니다.</p>
      <textarea id="recallTestText" class="event-field" placeholder="예: 그때 바다에서 했던 약속 기억나?">${esc(recallTestText)}</textarea>
      <div class="buttons"><button class="primary" data-act="recallTest">시험하기</button></div>${result}</div>`;
  }
  const ATTRIBUTION_MODES = [
    ["off", "끄기", "모델 호출 없음, 정리 모델이 적은 값 그대로"],
    ["rules", "규칙만", "모델 호출 없음, 이름 부름·앞 대사·호칭 규칙으로 고침"],
    ["default", "기본", "장면마다 1~2번, 애매한 대사만 물어봄, 추천"],
    ["thorough", "꼼꼼히", "장면마다 2~4번, 한 번 더 확인"]
  ];
  const attributionModeLabel = (mode) => (ATTRIBUTION_MODES.find((m) => m[0] === mode) || ATTRIBUTION_MODES[2])[1];
  const attributionModeOptions = (selected) => ATTRIBUTION_MODES.map(([value, label, hint]) => `<option value="${value}" ${selected === value ? "selected" : ""}>${esc(label)} (${esc(hint)})</option>`).join("");
  const ATTRIBUTION_MODE_HINT = "대사를 누가 누구에게 말했는지 저장된 값을 확인하는 방식입니다. 바꿔도 이미 저장된 값은 지우지 않고, 나중에 더 꼼꼼한 방식으로 바꾸면 아직 모델이 확인하지 않은 대사만 새로 확인합니다.";
  function roomWriteLanguagePicker() {
    if (!room || !info)
      return "";
    const LABEL = { chat: "채팅 언어로", ko: "한국어로 (중국어·영어 방도 한국어로만)", en: "영어로", zh: "중국어로 (간체)" };
    const all = ["ko", "en", "zh"].includes(serverSettings?.writeLanguage) ? LABEL[serverSettings.writeLanguage] : LABEL.chat;
    const own = info.roomWriteLanguage || "follow";
    const options = [["follow", `모든 방 설정 따름 (지금: ${all})`], ["chat", LABEL.chat], ["ko", LABEL.ko], ["en", LABEL.en], ["zh", LABEL.zh]];
    return `<label>이 방의 기억 정리 언어<select id="setRoomWriteLang">${options.map(([v, t]) => `<option value="${v}" ${own === v ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
        <p class="hint">이 방만 따로 정합니다. 영어 방은 영어로, 중국어 방은 중국어로 두고 나머지는 채팅 언어로 두는 식입니다. 바꾸면 바로 저장되고, <b>새로 정리되는 기억부터</b> 그 언어로 저장합니다. 이미 정리된 기억은 그대로이고 넣을 때 번역합니다.</p>`;
  }
  function featuresPaper(list) {
    if (!Array.isArray(list) || !list.length)
      return "";
    const modes = [["default", "기본값 따름"], ["on", "켜기"], ["off", "끄기"]];
    const onHere = (f) => f.room === "on" ? true : f.room === "off" ? false : f.global;
    const onCount = list.filter(onHere).length;
    return `<details class="paper" data-list="features" ${openLists.has("features") ? "open" : ""}><summary>추가 기능 · 이 방에서 ${onCount}/${list.length}개 켜짐</summary>
      <p class="hint">기능마다 모든 방 기본값을 정하고, 방마다 따로 켜고 끌 수 있습니다. 항목을 누르면 펼쳐집니다. 바꾸면 바로 저장됩니다.</p>
      ${list.map((f) => `<details class="feature-row" data-feature="${esc(f.key)}" data-list="feature:${esc(f.key)}" ${openLists.has(`feature:${f.key}`) ? "open" : ""}>
        <summary><span class="feature-name">${esc(f.label)}</span> <span class="pill ${onHere(f) ? "" : "neutral"}">${onHere(f) ? "켜짐" : "꺼짐"}</span>${f.room === "default" ? " <small>(기본값 따름)</small>" : ""}</summary>
        <label class="setting-switch"><span>${esc(f.label)} (모든 방 기본값)<small>${esc(f.description)}</small></span><input type="checkbox" data-feature-global="${esc(f.key)}" ${f.global ? "checked" : ""}></label>
        <label>이 방의 ${esc(f.label)}<select data-feature-room="${esc(f.key)}">${modes.map(([value, text]) => `<option value="${value}" ${f.room === value ? "selected" : ""}>${value === "default" ? `${text} (지금 모든 방 기본값: ${f.global ? "켜기" : "끄기"})` : text}</option>`).join("")}</select></label>
        ${f.tags ? `<label>추가로 뺄 태그 (쉼표로 구분, 예: ad-stat, stat)<input type="text" data-hide-tags="extra" value="${esc((f.tags.extra || []).join(", "))}" placeholder="wi-exclude 없이 쓰는 상태창 태그"></label>
        <label>남길 태그 (wi-exclude가 있어도 읽음)<input type="text" data-hide-tags="keep" value="${esc((f.tags.keep || []).join(", "))}" placeholder="meanwhile, diary, diaries"></label>
        <p class="hint">이 두 칸은 이 방에만 적용되며 다음 정리부터 반영됩니다. style 태그는 항상 뺍니다.</p>` : ""}
      </details>`).join("")}
    </details>`;
  }
  function backupPaper(st) {
    const { armed: arm, preview, withVectors, running: busyJob, undo } = st;
    const date = (iso) => {
      try {
        return new Date(iso).toLocaleString("ko-KR");
      } catch {
        return String(iso || "");
      }
    };
    const LINES = [["scenes", "장면"], ["chapters", "챕터"], ["facts", "알게 된 사실"], ["threads", "아직 끝나지 않은 일"], ["routine", "최근 생활 기록"], ["people", "이름 표의 사람"], ["selected", "직접 고른 기억"], ["vectors", "검색 색인"]];
    let previewHtml = "";
    if (preview) {
      const d = preview.data;
      const s = d.source;
      previewHtml = `<div class="note" role="status">
        <p class="restore-removes">지울 파일: ${esc(d.removes?.join(", ") || "없음")}</p><b>불러올 백업</b>: ${esc(s.chatName || "(이름 없음)")} · 방 ID ${esc(s.chatId)} · ${esc(date(s.createdAt))} · 모듈 ${esc(s.moduleVersion || "?")}
        <ul>${LINES.map(([k, label]) => `<li>${label}: 백업 ${esc(d.backup[k])} · 지금 ${esc(d.current[k])}</li>`).join("")}</ul>
        <p class="hint">불러오면 이 방의 기억 파일이 백업의 내용으로 <b>통째로 바뀝니다</b>(백업에 없는 파일은 지워집니다). 바꾸기 전에 지금 상태를 안전 사본으로 한 번 남기며, 아래 '불러오기 되돌리기'로 돌릴 수 있습니다. 이 방의 '기억 사용' 켜짐 여부는 지금 그대로 둡니다.${d.vectors.inBackup ? "" : " 백업에 검색 색인이 없어 <b>지금의 검색 색인은 지우고</b> 다음 정리 때 다시 만듭니다."}${s.jobRunning ? " 이 백업은 정리 작업이 돌아가는 중에 받은 것이라 파일끼리 시점이 조금 다를 수 있습니다." : ""}</p>
        ${d.crossRoomRequired ? `<div class="note"><label class="check-row"><input type="checkbox" id="restoreCross" ${preview.cross ? "checked" : ""}><span><b>다른 방의 백업을 이 방에 적용</b><small>이 백업은 다른 방(${esc(s.chatId)})에서 받은 것입니다. 메시지 번호와 ID는 그대로 두므로 이 방의 메시지와 맞지 않을 수 있습니다. 확인하시면 체크해 주세요.</small></span></label></div>` : ""}
        <div class="buttons"><button class="primary" data-act="restoreApply" ${busyJob || d.crossRoomRequired && !preview.cross ? "disabled" : ""}>${arm === "restoreApply" ? "한 번 더 누르면 백업을 불러옵니다" : "이 백업 불러오기"}</button><button class="ghost" data-act="restoreCancel">취소</button></div>
      </div>`;
    }
    return `<div class="paper"><h2>백업</h2>
      <p class="hint">이 방의 장면·사실·장부·이름 표·번역 등 기억 서재가 가진 모든 기록(과 이 방의 설정)을 파일 하나로 내 컴퓨터에 내려받습니다. 마리나라의 채팅 메시지는 들어 있지 않습니다.</p>
      <label class="check-row"><input type="checkbox" id="setBackupVectors" ${withVectors ? "checked" : ""}><span><b>검색 색인 포함 (크기 큼)</b><small>뜻으로 찾기용 색인입니다. 빼도 불러온 뒤 다시 만들 수 있습니다.</small></span></label>
      <div class="buttons"><button data-act="backupDownload">백업 내려받기</button></div>
      <p class="hint">백업에서 불러오기: 파일을 고르면 먼저 내용을 미리 보여 드리고, 확인하셔야 바뀝니다. 정리 작업 중에는 불러올 수 없습니다.</p>
      <div class="buttons"><button type="button" data-act="restoreChoose" aria-controls="restoreFile" ${busyJob ? "disabled" : ""}>백업 파일 고르기</button><input type="file" id="restoreFile" accept=".json,application/json" ${busyJob ? "disabled" : ""} hidden aria-label="백업 파일"></div>
      ${previewHtml}
      ${undo ? `<div class="buttons"><button class="ghost" data-act="restoreUndo" ${busyJob ? "disabled" : ""}>${arm === "restoreUndo" ? "한 번 더 누르면 불러오기를 되돌립니다" : `불러오기 되돌리기 (${esc(date(undo.at))} 이전 상태)`}</button></div>` : ""}
    </div>`;
  }
  function saveFile(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1e4);
  }
  function datesPaper(d) {
    if (!d)
      return "";
    const list = (d.fixes || []).map((f) => `<div class="routine-row"><span>메시지 ${esc(f.number)}번부터 <b>${esc(f.date)}${f.time ? ` ${esc(f.time)}` : ""}</b></span><button class="ghost" data-act="dateFixRemove" data-id="${esc(f.id)}">지우기</button></div>`).join("");
    return `<div class="paper"><h2>작중 날짜</h2>
      <p class="hint">지금 기억 서재가 읽은 이 방의 작중 날짜: <b>${d.today ? esc(d.today) : "모름"}</b>. 트래커나 메시지 글에서 날짜를 자동으로 읽는데, 잘못 읽었으면 여기서 바로잡을 수 있습니다. 정한 날짜는 그 메시지부터 다음 날짜가 나올 때까지 이어지고, 그 때문에 날짜가 바뀐 장면은 모델을 부르지 않고 바로 고쳐집니다.</p>
      <label>메시지 번호<input id="dateFixNumber" type="number" min="1" inputmode="numeric" placeholder="비우면 마지막 메시지"></label>
      <label>날짜 (연도-월-일)<input id="dateFixDate" type="text" inputmode="numeric" placeholder="예: 2024-03-01, 1766-08-19"></label>
      <label>시각 (없어도 됨)<input id="dateFixTime" type="text" inputmode="numeric" placeholder="예: 14:30"></label>
      <div class="buttons"><button class="primary" data-act="dateFixAdd">이 메시지부터 이 날짜로</button></div>
      ${list ? `<h3>직접 정한 날짜</h3>${list}` : ""}
      <label class="setting-switch"><span>메시지 글에서도 날짜 읽기<small>끄면 메시지 글(상태창 등)에 적힌 날짜는 읽지 않고, 트래커와 여기서 정한 날짜만 씁니다. 상태창의 숫자(예: 3/10)를 날짜로 잘못 읽을 때 끄세요.</small></span><input type="checkbox" id="setDatesFromText" ${d.fromText !== false ? "checked" : ""}></label>
    </div>`;
  }
  function viewSettings() {
    if (!info)
      return emptyRoom();
    const current = serverSettings?.connection || "";
    const recall = serverSettings?.recall || "model";
    return `<div class="eyebrow">SETTINGS</div><h1>설정</h1>
      <div class="paper"><h2>화면</h2>
        <label>글꼴<select id="setFont">
          <option value="marinara" ${font === "marinara" ? "selected" : ""}>루미버스 글꼴 따라가기</option>
          <option value="own" ${font === "own" ? "selected" : ""}>기억 서재 기본 글꼴 (제목 명조 · 본문 고딕)</option></select></label>
        <p class="hint">이 기기에서만 바뀝니다. 밝기는 오른쪽 위 해·달 버튼으로 바꿉니다.</p>
        <p class="hint">창은 화면 크기에 맞춰 표시됩니다. 휴대폰에서는 위쪽 닫기 버튼이나 뒤로가기로 닫을 수 있습니다.</p>
      </div>
      <div class="paper"><h2>이 방</h2>
        <label class="setting-switch"><span>기억 사용<small>켜면 답변마다 장부와 장면을 자동으로 갱신합니다.</small></span><input type="checkbox" id="setEnabled" ${info.enabled ? "checked" : ""}></label>
        <label>기억 관리 모드<select id="setRoomMode"><option value="character" ${info.mode !== "simulator" ? "selected" : ""}>캐릭터 RP</option><option value="simulator" ${info.mode === "simulator" ? "selected" : ""}>세계 시뮬레이터</option></select></label>${info.worldLink?.linked ? `<label class="setting-switch"><span>설정집 연동<small>이 방은 세계관 설정집에 연결돼 있습니다. 켜 두면 기억을 정리할 때 그 묶음에 나온 사람끼리의 설정집 관계(가족·친구·연인 등)를 「처음부터 아는 사이」로 알려 주고(정리 한 번에 100~170토큰쯤), 설정집의 영어·한국어 이름 쌍으로 같은 사람을 합칩니다. 끄면 둘 다 멈추고 지시문은 연동이 없을 때와 같아집니다(이미 합친 이름은 그대로, 이름 정리에서 되돌리기).</small></span><input type="checkbox" id="setWorldLink" ${info.worldLink.on ? "checked" : ""}></label>` : ""}<p class="hint">세계 시뮬레이터는 봇 카드를 이야기를 진행하는 내레이터로 보고, 카드가 연기하는 NPC들을 한 명씩 인물로 기억합니다(수첩·아는 사람·관계). 카드 이름으로는 인물·수첩을 만들지 않고, 대사 앞 이름도 카드 이름으로 붙이지 않습니다. 세계관 설정집이 이 방에 연결돼 있으면 그 인물 목록을 읽어 씁니다. 바꿔도 지우는 기억은 없고, 다음 정리부터 적용됩니다.</p>
        <label>장면의 디테일<select id="setDetailLevel"><option value="standard" ${!info.organize?.detailLevel || info.organize.detailLevel === "standard" ? "selected" : ""}>보통</option><option value="detailed" ${info.organize?.detailLevel === "detailed" ? "selected" : ""}>자세히</option><option value="very_detailed" ${info.organize?.detailLevel === "very_detailed" ? "selected" : ""}>아주 자세히</option></select></label><p class="hint">자세할수록 행동과 반응, 사건의 앞뒤를 더 세밀하게 기록하도록 요청합니다. 정리와 회상에 쓰이는 토큰이 늘어날 수 있습니다.</p>
        <label>주변 인물 정리<select id="setNpcCoverage"><option value="standard" ${info.organize?.npcCoverage !== "expanded" ? "selected" : ""}>기본</option><option value="expanded" ${info.organize?.npcCoverage === "expanded" ? "selected" : ""}>NPC·모브 자세히</option></select></label>
        <p class="hint">기본은 기존 방식으로 정리합니다. NPC·모브 자세히를 선택하면 1:1 채팅에서도 주변 인물의 역할·행동·대화와 사건에 미친 영향을 더 자세히 정리하도록 요청합니다.</p>
        <label>원문 인용 방식<select id="setQuoteMode"><option value="dialogue" ${!info.organize?.quoteMode || info.organize.quoteMode === "dialogue" ? "selected" : ""}>대사 위주</option><option value="narration" ${info.organize?.quoteMode === "narration" ? "selected" : ""}>서술 위주</option><option value="both" ${info.organize?.quoteMode === "both" ? "selected" : ""}>대사 + 서술 둘 다 · 토큰량 높음</option></select></label><p class="hint">대사 위주는 중요한 대사를 중심으로, 서술 위주는 장면의 행동·상황을 보여 주는 서술을 중심으로 인용합니다. 서술 위주에서도 중요한 대사는 함께 보존하도록 요청합니다. 둘 다를 선택하면 대사와 서술을 더 넉넉히 인용하므로 정리와 회상에 쓰이는 토큰이 늘어날 수 있습니다.</p><p class="hint">이 방에만 적용됩니다. 저장 후 새로 정리하는 장면부터 적용되며, 이미 정리한 장면을 바꾸려면 원문부터 다시 정리해야 합니다. 실제 정리 결과는 사용하는 모델에 따라 달라질 수 있습니다.</p><div class="buttons"><button data-act="saveOrganizePreferences">이 방의 정리 방식 저장</button></div>
        <label>이 방의 대사 확인 방식<select id="setAttributionRoom" data-attribution-room="1"><option value="follow" ${(info.attributionCheck?.room || "follow") === "follow" ? "selected" : ""}>기본값 따름 (지금 모든 방 기본값: ${esc(attributionModeLabel(info.attributionCheck?.global))})</option>${attributionModeOptions(info.attributionCheck?.room)}</select></label><p class="hint">${ATTRIBUTION_MODE_HINT} 바꾸면 바로 저장되고, 다음 정리부터 적용됩니다.</p>
      </div>
      ${datesPaper(info.dates)}
      ${featuresPaper(info.features)}
      ${backupPaper({ armed, preview: restorePreview && restorePreview.room === room ? restorePreview : null, withVectors: backupVectors, running: running(), undo: info.restoreUndo })}
      <div class="paper"><h2>모든 방 공통</h2>
        <p class="hint" id="windowSource">${esc(serverSettings?.windowInfo?.label || "창 크기 확인 중")}</p>
        <label>기억 서재 창 크기 (루미버스 메시지 제한이 꺼져 있을 때만 적용)<input id="setWindow" type="number" min="1" step="1" value="${esc(serverSettings?.window || 30)}"></label>
        <p class="hint">루미버스 요약 → 메시지 제한 → 컨텍스트 내 메시지 제한이 우선합니다. 설정을 읽지 못하면 서재 값, 없으면 기본값 30을 사용합니다.</p>
        <label>기억 정리에 쓸 연결<select id="setConnection"><option value="" ${current ? "" : "selected"} disabled>— 연결을 고르세요 —</option>${connections.map((c) => `<option value="${esc(c.id)}" ${c.id === current ? "selected" : ""}>${esc(c.name)}${c.model ? ` · ${esc(c.model)}` : ""}</option>`).join("")}</select></label>
        <label>회상 방식<select id="setRecall">
          <option value="model" ${recall === "model" ? "selected" : ""}>기억 모델이 목차를 보고 고르기 (답변마다 호출 1번)</option>
          <option value="fast" ${recall === "fast" ? "selected" : ""}>빠른 방식 (낱말과 장부, 호출 없음)</option>
          <option value="off" ${recall === "off" ? "selected" : ""}>회상 안 함</option></select></label>
        <label>회상 양<select id="setRecallAmount">
          <option value="less" ${serverSettings?.recallAmount === "less" ? "selected" : ""}>적게 — 장면 2개, 원문 1곳 (기억을 늘어놓는 느낌이 들 때)</option>
          <option value="normal" ${!serverSettings?.recallAmount || serverSettings?.recallAmount === "normal" ? "selected" : ""}>보통 — 장면 4개, 가까운 사건 3개, 원문 2곳</option>
          <option value="more" ${serverSettings?.recallAmount === "more" ? "selected" : ""}>많이 — 장면 6개, 가까운 사건 6개, 원문 2곳</option></select></label>
        <label>지난 이야기 흐름 길이 (챕터와 '꼭 기억할 세부 사항')<select id="setChapterLength">
          <option value="short" ${serverSettings?.chapterLength === "short" ? "selected" : ""}>짧게 — 2,000자 (약 1,000토큰)</option>
          <option value="normal" ${!serverSettings?.chapterLength || serverSettings?.chapterLength === "normal" ? "selected" : ""}>보통 — 4,000자 (약 2,000토큰, 기본)</option>
          <option value="long" ${serverSettings?.chapterLength === "long" ? "selected" : ""}>길게 — 8,000자 (약 4,000토큰)</option>
          <option value="full" ${serverSettings?.chapterLength === "full" ? "selected" : ""}>아주 길게 — 16,000자 (약 8,000토큰)</option></select></label>
        <p class="hint">길수록 오래된 챕터의 요약과 세부 사항이 더 많이 들어가지만, 답변마다 그만큼 입력이 늘어납니다. 기억 전체 한도(40,000자) 안에서 나눠 씁니다.</p>
        <label>캐릭터가 지난 일을 먼저 꺼내는 정도<select id="setRecallStyle">
          <option value="quiet" ${serverSettings?.recallStyle === "quiet" ? "selected" : ""}>은은하게 — 꼭 필요할 때만 살짝 (기억을 받아 적는 느낌이 들 때)</option>
          <option value="natural" ${!serverSettings?.recallStyle || serverSettings?.recallStyle === "natural" ? "selected" : ""}>자연스럽게 — 상황에 맞으면 묻지 않아도 먼저 꺼냄</option>
          <option value="active" ${serverSettings?.recallStyle === "active" ? "selected" : ""}>적극적으로 — 지난 약속·했던 말을 자주 끌어옴</option></select></label>
        <p class="hint">어느 쪽이든 지난 일을 줄줄이 설명하지는 않게 합니다.</p>
        <label>대사 확인 방식 (모든 방 기본값)<select id="setAttributionCheck">${attributionModeOptions(serverSettings?.attributionCheck || "default")}</select></label>
        <p class="hint">${ATTRIBUTION_MODE_HINT} 방마다 따로 정할 수도 있습니다(설정 → 이 방).</p>
        <div class="buttons"><button class="primary" data-act="saveSettings">저장</button></div>
      </div>
      <div class="paper"><h2>기억 언어</h2>
        <p class="hint">언어는 두 가지를 따로 고릅니다. <b>정리할 언어</b>는 기억 서재에 저장되는 언어이고, <b>넣을 언어</b>는 답변을 만들 때 프롬프트에 넣는 언어입니다. 넣을 언어만 바꾸면 저장된 기억은 그대로 두고 넣을 때만 번역하므로 <b>다시 정리할 필요가 없습니다</b>.</p>
        ${info?.chatLang ? `<p class="hint">이 방은 <b>${{ en: "영어", zh: "중국어" }[info.chatLang] || "한국어"}</b>로 진행되는 것으로 보입니다(최근 메시지 기준, 자동).</p>` : ""}
        ${prepNote()}
        <label>기억을 정리할 언어 (모든 방 기본값)<select id="setWriteLang">
          <option value="auto" ${!["ko", "en", "zh"].includes(serverSettings?.writeLanguage) ? "selected" : ""}>채팅 언어로 (기본)</option>
          <option value="ko" ${serverSettings?.writeLanguage === "ko" ? "selected" : ""}>한국어로 (중국어·영어 방도 한국어로만 정리)</option>
          <option value="en" ${serverSettings?.writeLanguage === "en" ? "selected" : ""}>영어로 (한국어 방도 영어로 정리)</option>
          <option value="zh" ${serverSettings?.writeLanguage === "zh" ? "selected" : ""}>중국어로 (간체 · 한국어 방도 중국어로 정리)</option></select></label>
        <p class="hint">기억 서재에 <b>저장되는</b> 언어입니다. 영어나 중국어로 바꾸면 <b>새로 정리되는 기억부터</b> 그 언어로 저장하고, 이 화면에서는 한국어 번역이 함께 보입니다. 이미 정리된 기억은 그대로 두고 넣을 때 번역하므로 바로 써도 됩니다. 전부 그 언어로 저장하고 싶으시면 한눈에 → <b>처음부터 다시 정리</b>를 눌러 주세요. 대사 인용과 이름은 늘 원문 그대로입니다. 한국어 방에서 영어나 중국어로 정리해도 낱말로 찾기는 이 화면의 한국어 번역과 원래 낱말을 함께 봅니다(번역이 아직 없는 기억은 원래 낱말로만 찾습니다).</p>
        ${roomWriteLanguagePicker()}
        ${speechMarksPaper()}
        <label>기억을 넣을 언어<select id="setMemLang">
          <option value="auto" ${!serverSettings?.memoryLanguage || serverSettings?.memoryLanguage === "auto" ? "selected" : ""}>정리한 언어 그대로 (기본 · 번역 없음)</option>
          <option value="ko" ${serverSettings?.memoryLanguage === "ko" ? "selected" : ""}>한국어</option>
          <option value="en" ${serverSettings?.memoryLanguage === "en" ? "selected" : ""}>영어 (한국어 채팅이면 영어로 번역해서 넣음)</option>
          <option value="zh" ${serverSettings?.memoryLanguage === "zh" ? "selected" : ""}>중국어 (간체로 번역해서 넣음)</option></select></label>
        <label>번역에 쓸 연결<select id="setTrConn">
          <option value="" ${!serverSettings?.translateConnection ? "selected" : ""}>기억 정리 연결 그대로</option>
          ${connections.map((c) => `<option value="${esc(c.id)}" ${c.id === serverSettings?.translateConnection ? "selected" : ""}>${esc(c.name)}${c.model ? ` · ${esc(c.model)}` : ""}</option>`).join("")}</select></label>
        <label class="setting-switch"><span>영어·중국어 기억을 자동으로 한국어로 번역<small>영어로 정리된 기억을 이 화면에서 볼 때 한국어 번역을 알아서 만듭니다. 끄면 번역이 없는 항목은 영어로 보이고, 위에 뜨는 [지금 번역]을 누를 때만 번역합니다(번역 호출을 아낄 때). 답변에 넣는 기억의 번역(넣을 언어)은 이 설정과 상관없이 그대로입니다.</small></span><input type="checkbox" id="setAutoTr" ${serverSettings?.autoTranslate !== false ? "checked" : ""}></label>
        <label class="setting-switch"><span>영어 대사도 한국어로 보기<small>이 화면에서 영어로 된 대사 아래에 한국어 번역을 함께 보여 줍니다. 번역 호출이 조금 더 듭니다. 기억 칸에 들어가는 대사는 늘 원문 그대로입니다.</small></span><input type="checkbox" id="setTrQuotes" ${serverSettings?.translateQuotes ? "checked" : ""}></label>
        <p class="hint">넣을 언어를 바꾸면 이 방의 기억을 바로 뒤에서 번역해 둡니다. 번역이 끝나기 전에 답변을 만들면, 아직 번역되지 않은 줄만 원래 언어로 들어갑니다(기억이 빠지지는 않습니다). 새로 정리되는 기억도 정리가 끝날 때마다 이어서 번역합니다. 대사 인용과 이름은 늘 원문 그대로 넣습니다. 영어로 정리된 기억은 이 화면에서 한국어 번역이 함께 보입니다.</p>
        <div class="buttons"><button class="primary" data-act="saveLanguage">저장</button></div>
      </div>
      <div class="paper"><h2>뜻으로 찾기 (임베딩)</h2>
        <p class="hint">말을 바꿔 물어도 비슷한 내용의 지난 장면을 찾습니다. 한국어라면 Qwen3-Embedding이나 bge-m3 같은 다국어 임베딩 모델을 추천합니다.</p>
        <label>임베딩 모델을 어디서 가져올까요<select id="setEmbedMode">
          <option value="connection" ${embedMode() === "connection" ? "selected" : ""}>루미버스의 기본 임베딩 연결 쓰기 (추천)</option>
          <option value="manual" ${embedMode() === "manual" ? "selected" : ""}>임베딩 연결을 이름·모델로 골라 쓰기</option>
          <option value="off" ${embedMode() === "off" ? "selected" : ""}>끄기</option></select></label>
        <p class="hint">‘기본 임베딩 연결’은 루미버스 설정 &gt; 임베딩의 <b>대표(primary) 임베딩 연결</b>입니다. 임베딩(embeddings) 권한이 필요합니다. ‘직접 입력’은 모델명만 바꾸되, 설정된 임베딩 전용 연결이 있으면 그 주소와 키로 호출합니다.</p>
        <label>쓸 임베딩 연결(이름이나 모델)<input id="setEmbedding" list="embeddingModels" value="${esc(serverSettings?.embedding?.model || "")}" placeholder="예: Qwen/Qwen3-Embedding-8B"></label>
        <datalist id="embeddingModels"><option value="Qwen/Qwen3-Embedding-8B"><option value="BAAI/bge-m3"><option value="Qwen/Qwen3-Embedding-0.6B"></datalist>
        <p class="hint">지금: ${serverEmbedding?.model ? `<b>${esc(serverEmbedding.model)}</b> · ${esc(serverEmbedding.label || "")}` : serverEmbedding?.error ? esc(serverEmbedding.error) : embedMode() === "off" ? "꺼져 있습니다." : "임베딩 연결을 찾지 못했습니다. 루미버스 설정 > 임베딩에 연결을 추가하거나 이름을 적어 주세요."}</p>
        ${info.vectors ? `<p class="hint">이 방: 장면 ${info.vectors.total}개 중 ${info.vectors.indexed}개 색인됨${info.vectors.indexed < info.vectors.total ? " (다음 정리 때 이어서 만듭니다)" : ""}</p>${info.vectors.error ? `<p class="hint" style="color:var(--danger, #c85b5b)">최근 색인 실패: ${esc(info.vectors.error)}</p>` : ""}` : ""}
        <div class="buttons"><button data-act="saveEmbedding">임베딩 저장·연결 확인</button></div>
      </div>
      ${orphanSection()}
      <p class="hint">이 화면은 루미버스 확장 “기억 서재”의 일부입니다. 업데이트는 루미버스 확장 관리에서 합니다.</p>`;
  }
  function orphanSection() {
    if (orphans === null)
      return "";
    const size = (bytes) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;
    const rows = orphans.map((o) => `<div class="orphan-row"><p class="hint"><b>${esc(o.name || o.hint || o.id)}</b>${o.name || o.hint ? ` · ${esc(o.id)}` : ""}<br>${o.settingsOnly ? "방 설정만 남아 있음" : `장면 ${o.scenes}개 · 파일 ${o.files}개 · ${size(o.bytes)}`}${o.updatedAt ? ` · 마지막 변경 ${esc(day(o.updatedAt))}` : ""}</p>
        <div class="buttons"><button data-act="orphanDelete" data-orphan-id="${esc(o.id)}">삭제</button></div></div>`).join("");
    return `<div class="paper"><h2>삭제된 방의 기억</h2>
      <p class="hint">방을 지우면 그 방의 기억도 함께 영구 삭제됩니다. 이 기능이 생기기 전에 지운 방의 기억은 자동으로 지우지 않고 여기에 남겨 두었습니다. 삭제하면 되돌릴 수 없습니다.</p>
      ${orphans.length ? `${rows}<div class="buttons"><button data-act="orphanDeleteAll"><span class="warn">모두 삭제 (${orphans.length}개)</span></button></div>` : '<p class="hint">삭제된 방의 기억이 없습니다.</p>'}</div>`;
  }
  function inspector() {
    if (tab === "worldarchive" && worldTab.linked === true && worldTab.instance?.railHtml) {
      const html = worldTab.instance.railHtml();
      if (html)
        return `${html}<div class="rail-footer">기억 서재 · 기억 모듈판 v${VERSION}</div>`;
    }
    if (!info)
      return "";
    const stats = threadStats();
    return `<div class="rail-title">이 방의 기억</div>
      <div class="rail-stat"><b>${info.scenes?.count ?? 0}</b><small>장면<br>메시지 ${info.scenes?.coveredThrough ?? "-"}번까지</small></div>
      <div class="rail-stat"><b>${stats.emotion}</b><small>풀리지 않은 감정</small></div>
      <div class="rail-stat"><b>${stats.promise}</b><small>지켜야 할 약속</small></div>
      <div class="rail-divider"></div>
      <div class="rail-note">${icon("spark")}<h3>기억은 확장 저장소에 있습니다</h3><p>여기서 고친 내용은 확장의 저장소에 바로 저장되고, 다음 답변부터 반영됩니다.</p></div>
      <div class="rail-footer">기억 서재 · 기억 모듈판 v${VERSION}</div>`;
  }
  const ATTRIBUTION_WORDS = {
    agree: "두 판단 일치",
    "one-proven": "한 판단만 근거 확인",
    "single-answer": "한 판단만 받음",
    disagree: "두 판단이 다름",
    reask: "다시 물어 확인",
    "no-proven-speaker": "근거 있는 화자 없음",
    vocative: "대사 안에서 불린 사람을 화자로 답함",
    kept: "기존 값 유지",
    "kept-disagree": "판단이 달라 기존 값 유지",
    "cleared-vocative": "불린 사람이 화자로 저장되어 지움",
    "cleared-narration": "옆 서술과 맞지 않아 지움",
    narration: "옆 서술이 가리킨 화자",
    sender: "메시지 작성자",
    manual: "직접 고친 대사라 건너뜀",
    "changed-during-check": "확인 중 바뀌어 건너뜀",
    malformed: "응답 형식 오류",
    unanswered: "응답 없음",
    "message-missing": "원문 메시지 없음",
    "message-changed": "원문 메시지가 바뀜",
    "pointer-mismatch": "원문 위치가 맞지 않음",
    "vocative-speaker": "불린 사람이 화자",
    "narration-speaker": "옆 서술과 다른 화자",
    "narration-fill": "옆 서술로 화자 채움",
    "relay-listener": "전해 달라는 제3자를 상대에서 뺌",
    "self-listener": "화자가 상대에 포함",
    "vocative-listener": "불린 사람을 상대로",
    reply: "앞 대사에 대한 대답",
    "narration-conflict": "옆 서술과 다른 화자",
    "role-name": "옆 서술의 역할을 장면에서 이름으로 확인",
    "evidence-missing": "근거가 원문에 없음",
    "evidence-in-quote": "근거가 대사 안에만 있음",
    "evidence-unanchored": "근거에 화자 이름·역할이 없음",
    "role-unresolved": "역할의 이름을 원문에서 못 찾음",
    "unknown-name": "모르는 이름",
    label: "화자 표기",
    evidence: "서술 근거",
    blank: "비움",
    applied: "저장",
    unchanged: "그대로",
    skipped: "건너뜀",
    "single-clean": "한 번 확인 (문제 없음)",
    "swapped-reversed": "화자·상대가 뒤바뀌어 바로잡음",
    "cleared-reversed": "두 판단 모두 저장된 화자를 상대로 봐서 지움",
    "cleared-label": "화자 표기가 서술과 맞지 않아 지움",
    "label-contradicted": "화자 표기가 옆 서술과 맞지 않음",
    "kept-listener": "두 판단이 같은 기존 상대 유지",
    "agreed-listener": "두 판단이 같은 상대 추가",
    "reversed-listener": "저장됐던 화자를 상대로",
    "title-listener": "호칭으로 불린 사람을 상대로",
    "address-book": "호칭 사전의 부르는 말로 불린 사람을 상대로",
    settled: "규칙으로 확정",
    "settled-label": "규칙으로 확정 · 화자 표기",
    "settled-narration": "규칙으로 확정 · 옆 서술",
    "settled-sender": "규칙으로 확정 · 메시지 작성자",
    "differs-from-stored": "저장 값과 다른 판단",
    "listener-differs": "상대가 저장 값과 다름",
    "listener-rejected": "상대 근거 부족",
    role: "역할로만 나온 화자",
    "listener-evidence": "상대 근거가 원문에 없음",
    "listener-relay": "전해 달라는 제3자",
    "listener-unknown-name": "모르는 상대 이름",
    "kept-agreed": "두 판단과 부른 상대가 맞아 기존 값 유지",
    "empty-speaker": "저장된 화자가 없음",
    relocated: "원문 위치를 고침",
    "pointer-updated": "같은 메시지에서 대사를 찾아 위치를 고침"
  };
  const attributionWord = (code) => String(code || "").split(",").filter(Boolean).map((c) => ATTRIBUTION_WORDS[c] || c).join(", ");
  function attributionEntryHtml(d) {
    const who = (a) => a ? `${esc(a.by || "미확정")} → ${esc(Array.isArray(a.to) ? a.to.join("·") || "미확정" : a.to || "미확정")}` : "응답 없음";
    const why = (a) => a?.byReason ? ` (${esc(attributionWord(a.byReason))})` : "";
    const lines = [`${sceneRef(d.scene, "", {})}<strong>#${esc(d.number)}.${esc(d.sentence)}</strong>${d.source === "rule" ? " · 규칙" : ""}${d.from ? ` · 전에는 #${esc(d.from.number)}.${esc(d.from.sentence)}` : ""}`];
    if (d.role)
      lines.push(`역할: ${esc(d.role)}${d.roleName ? ` → ${esc(d.roleName)}` : " (장면에서 이름을 못 찾음)"}`);
    if (d.first !== undefined && d.source !== "rule")
      lines.push(`첫 판단: ${who(d.first)}${why(d.first)}`, d.asked === 1 ? "두 번째 판단: 묻지 않음 (첫 판단에 문제 없음)" : `두 번째 판단: ${who(d.second)}${why(d.second)}`);
    if (d.reask)
      lines.push(`다시 물음: ${who(d.reask)}${why(d.reask)}`);
    if (d.violations?.length)
      lines.push(`검토 이유: ${esc(attributionWord(d.violations.join(",")))}`);
    if (d.asked === 2 && d.flags?.length)
      lines.push(`다시 물은 이유: ${esc(attributionWord(d.flags.join(",")))}`);
    if (d.fired?.length)
      lines.push(`적용한 규칙: ${esc(attributionWord(d.fired.join(",")))}`);
    if (d.rejected?.length)
      lines.push(`받아들이지 않은 이유: ${esc(attributionWord(d.rejected.join(",")))}`);
    if (d.before)
      lines.push(`저장 전: ${who(d.before)}`);
    if (d.after)
      lines.push(`저장 후: ${who(d.after)}`);
    lines.push(`결과: ${esc(attributionWord(d.decision))}${d.rule ? ` · ${esc(attributionWord(d.rule))}` : d.agreed?.reason ? ` · ${esc(attributionWord(d.agreed.reason))}` : ""}`);
    const at = `${d.number}.${d.sentence}`;
    return `<p data-at="${esc(at)}"${attributionHidden(at) ? " hidden" : ""}>${lines.join("<br>")}</p>`;
  }
  const attributionHidden = (at) => {
    const f = attributionFilter.trim().replace(/^#/, "");
    return !!f && !(at === f || at.startsWith(f.includes(".") ? f : `${f}.`));
  };
  function attributionSummaryHtml(r) {
    const rows = (r.summary || []).filter((x) => x.unchanged || x.settled || x.skipped || x.changed || x.moved);
    if (!rows.length)
      return "";
    const part = (n, word) => n ? `${word} ${n}` : "";
    return `<p class="hint">${rows.map((x) => `${esc(x.scene || "?")}: ${[part(x.changed, "바뀜"), part(x.listed, "목록"), part(x.unchanged, "그대로"), part(x.settled, "규칙 확정"), part(x.skipped, "변화 없어 건너뜀"), part(x.moved, "위치 고침")].filter(Boolean).join(" · ")}`).join("<br>")}</p>`;
  }
  function attributionLogHtml(info, sj) {
    const stored = Array.isArray(info.attributionLog) ? info.attributionLog : lazyData("attribution")?.runs || null;
    const runs = stored || [];
    const count = stored ? stored.length : info.attributionRuns || 0;
    const byPlace = (a, b) => a.number - b.number || a.sentence - b.sentence;
    const live = sj.state === "running" && (sj.attributionDiagnostics || []).length ? [...sj.attributionDiagnostics].sort(byPlace) : null;
    const tally = (c) => c ? ` · 확인 ${c.reviewed ?? 0} · 두 번 물음 ${c.second ?? 0} · 건너뜀 ${(c.skipped ?? 0) + (c.settled ?? 0)} · 모델 호출 ${c.calls ?? 0}` : "";
    if (!count && !live)
      return "";
    const changed = (entries) => entries.filter((d) => d.decision === "applied").length;
    const run = (r, i) => `<details${i === 0 && !live ? " open" : ""}><summary>${esc((r.at || "").replace("T", " ").slice(0, 16))} · ${esc(r.reason || "")}${r.mode ? ` · ${esc(attributionModeLabel(r.mode))}` : ""} · ${r.entries.length}줄 · 바뀜 ${changed(r.entries)}${esc(tally(r.counts))}${r.dropped ? ` · ${r.dropped}줄은 기록 한도로 생략` : ""}</summary>${(r.notes || []).map((n) => `<p class="hint">${esc(n)}</p>`).join("")}${attributionSummaryHtml(r)}${r.entries.map(attributionEntryHtml).join("")}</details>`;
    const wait = stored ? "" : lazyError("attribution") ? `<div class="note">${esc(lazyError("attribution"))}</div>` : '<p class="hint">불러오는 중…</p>';
    return `<details data-list="attrlog"${attributionFilter || openLists.has("attrlog") ? " open" : ""}><summary>대사 확인 기록 (${count}회${live ? " · 진행 중" : ""}) · 확인 방식: ${esc(attributionModeLabel(info.attributionCheck?.mode))}</summary><p class="hint">화자·상대 판단과 저장 결과입니다. 서버에 방마다 최근 5회까지 남고, 정리가 끝나거나 서버를 다시 켜도 유지됩니다. 바뀌었거나 다시 물었거나 받아들이지 않은 대사는 모두 남고, 문제없이 그대로인 대사는 장면별 개수로만 보입니다. 대사 원문과 근거 문구는 기록하지 않습니다.</p>${wait}<label>대사 번호로 찾기<input id="attributionFilter" value="${esc(attributionFilter)}" placeholder="예: #1.24" autocomplete="off"></label>${live ? `<details open><summary>진행 중 (${live.length}${esc(tally(sj.attributionProgress))})</summary>${live.map(attributionEntryHtml).join("")}</details>` : ""}${runs.map(run).join("")}</details>`;
  }
  const dayOfScene = (sc) => String(sc?.time || "").match(/^\s*\d{2,4}-\d{1,2}-\d{1,2}(?:\s*\([^)]*\))?/)?.[0]?.trim() || "";
  const lineKey = (name) => String(name || "").toLowerCase().replace(/[\s"'“”‘’「」『』.,!?·~\-_()]/g, "");
  function storyLines() {
    const map = new Map;
    for (const sc of store?.scenes || []) {
      if (sc.ooc)
        continue;
      for (const l of sc.lines || []) {
        const key = lineKey(l.name);
        if (!key)
          continue;
        const line = map.get(key) || { name: l.name, scenes: [], now: null, nowScene: null };
        line.scenes.push(sc.id);
        if (l.now) {
          line.now = l.now;
          line.nowScene = sc.id;
        }
        map.set(key, line);
      }
    }
    const order = (id) => (store?.scenes || []).findIndex((x) => x.id === id);
    return [...map.values()].sort((a, b) => order(b.scenes.at(-1)) - order(a.scenes.at(-1)));
  }
  function afterOf(sc) {
    const inside = (n) => typeof n === "number" && sc.start <= n && n <= sc.end;
    const out = [];
    for (const t of threadList()) {
      if (t.plan || t.mergedInto || !inside(t.openedAt?.number ?? t.evidence?.[0]?.number))
        continue;
      if (t.status !== "open" && t.closed?.how && !/에 합침/.test(t.closed.how))
        out.push({ t, text: shown(t.closed.how), end: sceneOf(t.closed?.at?.number ?? t.closed?.evidence?.[0]?.number) });
      else if (t.status === "open" && t.latest?.text && (t.latest.number ?? 0) > sc.end)
        out.push({ t, text: shown(t.latest.text), now: true, end: sceneOf(t.latest.number) });
    }
    return out.slice(0, 3);
  }
  const elsewhereNote = (sc) => sc.elsewhere?.length ? `<small class="hint">따로 있던 사람: ${esc(sc.elsewhere.map(nameShown).join("·"))}</small>` : "";
  function viewTimeline() {
    if (!store)
      return emptyRoom();
    const scenes = (store.scenes || []).filter((x) => !x.ooc);
    if (!scenes.length)
      return `<h1>시간순</h1><div class="empty">${icon("clock")}아직 장면이 없습니다.</div>`;
    const chapterOf = new Map;
    for (const c of store.chapters || [])
      for (const id of c.scenes || [])
        chapterOf.set(id, c);
    const lines = storyLines();
    const days = [];
    for (const sc of scenes) {
      const d = dayOfScene(sc) || "날짜 모름";
      if (!days.length || days.at(-1).day !== d)
        days.push({ day: d, list: [] });
      days.at(-1).list.push(sc);
    }
    let lastChapter = null;
    const card = (sc) => {
      const c = chapterOf.get(sc.id);
      const chapterHead = c && c !== lastChapter ? `<div class="tl-chapter"><span class="pill neutral">${esc(c.id)}</span> ${esc(shown(c.title))}</div>` : "";
      lastChapter = c || lastChapter;
      const time = String(sc.time || "").replace(dayOfScene(sc), "").trim();
      const star = (sc.events || []).some((e) => e.importance === "critical");
      const after = afterOf(sc);
      const own = lines.filter((l) => l.scenes.includes(sc.id));
      return `${chapterHead}<div class="tl-scene" data-tl="sc-${esc(sc.id)}">
        <div class="tl-head">${sceneLink(sc)}<small>${esc([time, sc.place].filter(Boolean).join(" · "))}</small>${star ? '<span class="pill">★ 결정적</span>' : ""}${elsewhereNote(sc)}</div>
        <p>${esc(shown(sc.summary))}</p>
        ${after.map((a) => `<p class="tl-after"><small>${a.now ? "지금" : "그 뒤"}</small> ${esc(shown(a.t.title))} — ${esc(a.text)}${a.end && a.end.id !== sc.id ? ` ${sceneLink(a.end)}` : ""}</p>`).join("")}
        ${own.length ? `<p class="tl-lines">${own.map((l) => `<span class="pill neutral">줄기 · ${esc(l.name)}</span>`).join(" ")}</p>` : ""}
      </div>`;
    };
    return `<div class="eyebrow">STORY · ${scenes.length} SCENES</div><h1>시간순</h1>
      <p class="intro">작중 날짜별로 장면을 이어 보여 줍니다. 장면에서 시작된 일이 그 뒤 어떻게 됐는지(그 뒤 · 지금)와 그 장면의 줄기도 함께 보입니다. 장면 번호를 누르면 장면·챕터 화면에서 열립니다.</p>
      ${(() => {
      if (tlRoom !== room) {
        tlRoom = room;
        tlDay = null;
        tlMonth = null;
        tlPart = null;
      }
      const at = days.findIndex((d) => d.day === tlDay);
      const i = at >= 0 ? at : days.length - 1;
      const d = days[i];
      lastChapter = i > 0 ? chapterOf.get(days[i - 1].list.at(-1).id) || null : null;
      const parts = TL_PARTS.map((p) => ({ ...p, list: d.list.filter((sc) => partOf(sc) === p.key) })).filter((p) => p.list.length);
      const part = d.list.length > TL_PART_MIN && parts.length > 1 ? parts.find((p) => p.key === tlPart) || null : null;
      const shownList = part ? part.list : d.list;
      const chips = d.list.length > TL_PART_MIN && parts.length > 1 ? `<div class="tl-parts"><button class="${part ? "" : "is-on"}" data-act="tlPart" data-part="">하루 전체 <small>${d.list.length}</small></button>${parts.map((p) => `<button class="${part === p ? "is-on" : ""}" data-act="tlPart" data-part="${p.key}">${p.label} <small>${p.list.length}</small></button>`).join("")}</div>` : "";
      return `${timelineCalendar(days, d)}${chips}
        <section class="tl-day"><div class="tl-stamp"><b>${esc(d.day)}</b><small>장면 ${shownList.length}${part ? ` · ${part.label}` : ""}</small></div><div class="tl-list">${shownList.map(card).join("")}</div></section>
        <div class="buttons tl-steps">${i > 0 ? `<button data-act="tlDay" data-day="${esc(days[i - 1].day)}">‹ ${esc(days[i - 1].day)}</button>` : ""}${i < days.length - 1 ? `<button data-act="tlDay" data-day="${esc(days[i + 1].day)}">${esc(days[i + 1].day)} ›</button>` : ""}</div>`;
    })()}`;
  }
  let tlDay = null;
  let tlPart = null;
  let tlMonth = null;
  let tlRoom = null;
  const TL_PART_MIN = 8;
  const TL_PARTS = [{ key: "dawn", label: "새벽", from: 0, to: 5 }, { key: "morning", label: "오전", from: 6, to: 11 }, { key: "afternoon", label: "오후", from: 12, to: 17 }, { key: "evening", label: "저녁", from: 18, to: 20 }, { key: "night", label: "밤", from: 21, to: 23 }, { key: "unknown", label: "시각 모름", from: -1, to: -1 }];
  const partOf = (sc) => {
    const m = String(sc.time || "").match(/(\d{1,2}):\d{2}/);
    if (!m)
      return "unknown";
    const h = Number(m[1]);
    return (TL_PARTS.find((p) => h >= p.from && h <= p.to) || TL_PARTS.at(-1)).key;
  };
  const storyYmd = (day) => {
    const m = String(day || "").match(/^(\d{2,4})-(\d{1,2})-(\d{1,2})/);
    if (!m)
      return null;
    const y = Number(m[1]);
    return { y: y < 100 ? 2000 + y : y, m: Number(m[2]), d: Number(m[3]) };
  };
  function timelineCalendar(days, shownDay) {
    const dated = days.map((d) => ({ d, ymd: storyYmd(d.day) })).filter((x) => x.ymd);
    const undated = days.filter((d) => !storyYmd(d.day));
    const chips = undated.map((d) => `<button class="${d === shownDay ? "is-on" : ""}" data-act="tlDay" data-day="${esc(d.day)}">${esc(d.day)} <small>${d.list.length}</small></button>`).join("");
    if (!dated.length)
      return `<div class="tl-cal">${chips}</div>`;
    const months = [...new Set(dated.map((x) => `${x.ymd.y}-${x.ymd.m}`))];
    const shownYmd = storyYmd(shownDay.day);
    const current = tlMonth && months.includes(tlMonth) ? tlMonth : shownYmd ? `${shownYmd.y}-${shownYmd.m}` : months.at(-1);
    const [y, m] = current.split("-").map(Number);
    const mi = months.indexOf(current);
    const byDate = new Map(dated.filter((x) => x.ymd.y === y && x.ymd.m === m).map((x) => [x.ymd.d, x.d]));
    const first = new Date(y, m - 1, 1).getDay();
    const count = new Date(y, m, 0).getDate();
    const cells = [];
    for (let k = 0;k < first; k++)
      cells.push("<span></span>");
    for (let n = 1;n <= count; n++) {
      const d = byDate.get(n);
      cells.push(d ? `<button class="${d === shownDay ? "is-on" : ""}" data-act="tlDay" data-day="${esc(d.day)}" title="${esc(d.day)} · 장면 ${d.list.length}">${n}<small>${d.list.length}</small></button>` : `<span class="tl-off">${n}</span>`);
    }
    return `<div class="tl-cal">
      <div class="tl-cal-head"><button class="ghost" data-act="tlMonth" data-month="${esc(months[mi - 1] || "")}" ${mi > 0 ? "" : "disabled"}>‹</button><b>${y}년 ${m}월</b><button class="ghost" data-act="tlMonth" data-month="${esc(months[mi + 1] || "")}" ${mi < months.length - 1 ? "" : "disabled"}>›</button></div>
      <div class="tl-cal-grid">${["일", "월", "화", "수", "목", "금", "토"].map((w) => `<span class="tl-week">${w}</span>`).join("")}${cells.join("")}</div>
      ${chips ? `<div class="tl-cal-extra">${chips}</div>` : ""}
    </div>`;
  }
  function viewLines() {
    if (!store)
      return emptyRoom();
    const lines = storyLines();
    const titleOf = (id) => (store.scenes || []).find((x) => x.id === id);
    return `<div class="eyebrow">STORY LINES · ${lines.length}</div><h1>줄기</h1>
      <p class="intro">떨어진 장면이라도 같은 일을 따라가면 한 줄기로 묶고, 줄기마다 지금 어디까지 왔는지 한 줄을 둡니다. 장면을 정리할 때 함께 적고(호출이 따로 늘지 않음), 답변에는 요즘 줄기와 떠오른 장면의 줄기가 들어갑니다.</p>
      ${(() => {
      const bare = (store.scenes || []).filter((x) => !x.ooc && !(x.lines || []).length && !(store.lineFillTried || []).includes(x.id)).length;
      return bare >= 3 ? `<div class="note">줄기가 없는 장면이 <b>${bare}개</b> 있습니다(줄기 기능이 생기기 전에 정리한 장면). 장면 요약만 읽어 채웁니다(원문은 안 읽음, 모델 호출 약 ${Math.ceil(bare / 30)}번). 다음 장면 정리 때도 저절로 채웁니다. <button data-act="fillLines">지금 채우기</button></div>` : (store.scenes || []).some((x) => x.linesFilled) ? `<p class="hint">앞 장면의 줄기는 장면 요약만 읽어 채운 것입니다. 이상하면 <button class="ghost" data-act="refillLines">채운 줄기 다시 만들기</button></p>` : "";
    })()}
      ${lines.length ? lines.map((l) => `<div class="paper" data-line="${esc(l.name)}"><h2>${esc(shown(l.name))}</h2>
        <div class="record-links">${l.scenes.map((id) => sceneLink(titleOf(id) || { id, title: "" })).join("")}</div>
        ${l.now ? `<p class="tl-after"><small>지금</small> ${esc(shown(l.now))}${l.nowScene ? ` <small>(${esc(l.nowScene)} 기준)</small>` : ""}</p>` : '<p class="hint">지금 상태가 아직 없습니다.</p>'}
        <details><summary class="hint">고치기</summary><div class="form-grid">
          <label class="full">줄기 이름 (이 줄기가 붙은 장면 모두 바뀜)<input data-line-name value="${esc(l.name)}" maxlength="30"></label>${trEdit(l.name)}
          <label class="full">지금 어디까지 왔는지<textarea class="event-field" data-line-now>${esc(l.now || "")}</textarea></label>${trEdit(l.now)}
        </div><div class="buttons"><button data-act="editLine">저장</button></div></details>
      </div>`).join("") : `<div class="empty">${icon("folder")}아직 줄기가 없습니다. 0.30.0부터 새로 정리되는 장면에 줄기가 붙습니다(이미 정리된 장면은 다시 정리하면 붙습니다).</div>`}`;
  }
  let selectedPerson = "";
  function personNames() {
    const set = new Set([...store?.cast || info?.cast || [], ...store?.personas || info?.personas || []]);
    for (const c of world?.cards || [])
      set.add(c.name);
    for (const f of store?.facts || [])
      if (f.about)
        set.add(f.about);
    return [...set].filter(Boolean);
  }
  function viewPerson() {
    if (!store)
      return emptyRoom();
    const people = personNames();
    if (!people.length)
      return `<h1>인물별</h1><div class="empty">${icon("person")}아직 인물이 없습니다.</div>`;
    if (selectedPerson && !people.includes(selectedPerson))
      selectedPerson = "";
    loadWaPeople();
    return `<div class="eyebrow">PEOPLE · ${people.length}</div><h1>인물별</h1>
      <p class="intro">사람마다 두 구역으로 모았습니다. 「설정집에서」는 세계관 설정집의 외형 · 성격 · 관계(이 방이 세계관에 연결돼 있을 때, 고치는 것은 설정집에서), 「이 방의 기억」은 이 방에서 정리된 지금 상태 · 알게 된 사실 · 수첩입니다. 「자세히」에서 장면 · 대사 · 끝나지 않은 일까지 봅니다.</p>
      ${people.map(personCard).join("")}`;
  }
  function personDetail(p) {
    const all = store.facts || [];
    const facts = all.filter((f) => f.about === p && !(f.replacedBy && all.some((x) => x.id === f.replacedBy)));
    const notes = (world?.notes || {})[p] || [];
    const card = (world?.cards || []).find((c) => c.name === p);
    const items = threadList().filter((t) => t.status === "open" && !t.plan && [t.who, t.toward].some((n) => n && String(n).includes(p)));
    const scenes = (store.scenes || []).filter((x) => !x.ooc && (x.present || []).includes(p));
    const quotes = [];
    for (const sc of [...store.scenes || []].reverse())
      for (const e of sc.events || [])
        for (const q of e.quotes || [])
          if ((q.by === p || q.to === p) && quotes.length < 12)
            quotes.push({ sc, q });
    const allCalls = names?.address?.entries || [];
    const callLabel = (e) => {
      const t = allCalls.find((x) => x.id === e.pairWith);
      return t ? `${e.term}(${t.term})` : e.term;
    };
    const calls = allCalls.filter((e) => (e.from === p || e.to === p) && !(e.pairOf && allCalls.some((x) => x.id === e.pairOf)));
    const field = (label, v) => v && (!Array.isArray(v) || v.length) ? `<dt>${label}</dt><dd>${esc(Array.isArray(v) ? v.join(" · ") : v)}</dd>` : "";
    const section = (key, title, count, body, openNow = false) => `<details class="paper person-sec" data-list="person:${esc(key)}" ${openLists.has(`person:${key}`) || openNow ? "open" : ""}><summary><b>${title}</b> · ${count}</summary>${body}</details>`;
    return `<div class="person-detail"><div class="paper"><h2>${esc(nameShown(p))} · 자세히</h2>
        ${card ? `<dl class="person-now">${field("있는 곳", card.location)}${field("차림", card.outfit)}${field("다친 곳", card.injuries)}${field("가진 것", card.carrying)}${field("기분", card.mood)}${field("그 밖", card.other)}</dl>` : '<p class="hint">지금 상태 기록이 없습니다(상태·장소·물건에서 켜고 고칠 수 있음).</p>'}
        ${(() => {
      const own = calls.filter((e) => e.from === p);
      const theirs = calls.filter((e) => e.to === p && e.from !== p);
      const list = (xs, side) => xs.map((e) => `${esc(nameShown(side === "to" ? e.to : e.from))}: “${esc(callLabel(e))}”`).join(" · ");
      const who = nameShown(p);
      return `${own.length ? `<p class="hint"><b>${esc(who)}${josa(who, "이", "가")} 부르는 말</b> — ${list(own, "to")}</p>` : ""}${theirs.length ? `<p class="hint"><b>${esc(who)}${josa(who, "을", "를")} 부르는 말</b> — ${list(theirs, "from")}</p>` : ""}`;
    })()}
        <div class="buttons"><button class="ghost" data-tab="world">상태 고치기</button><button class="ghost" data-tab="names">이름·호칭 고치기</button></div>
      </div>
      ${section("facts", "알게 된 사실", facts.length, facts.length ? facts.map((f) => `<p class="person-row">${esc(shown(f.text))}${f.state ? ` <small>(${esc(f.sceneId || "")} 기준)</small>` : ""} <a href="#" class="record-link chip" data-goto-fact="${esc(f.id)}"><span class="chip-id">${esc(f.id)}</span></a></p>`).join("") : '<p class="hint">없습니다.</p>', true)}
      ${section("notes", "수첩 (본인만 아는 다짐)", notes.length, notes.length ? notes.map((n) => `<p class="person-row">${n.star ? "★ " : ""}${n.when ? `<small>(${esc(shown(n.when))})</small> ` : ""}${esc(shown(n.text))}</p>`).join("") + '<div class="buttons"><button class="ghost" data-tab="notebook">수첩에서 고치기</button></div>' : '<p class="hint">없습니다.</p>')}
      ${section("items", "이 사람의 끝나지 않은 일", items.length, items.length ? items.map((t) => `<p class="person-row"><span class="pill ${t.kind === "promise" ? "" : "neutral"}">${esc(KIND[t.kind] || t.kind)}</span> ${esc(shown(t.title))} <a href="#" class="record-link chip" data-goto-thread="${esc(t.id)}"><span class="chip-id">${esc(t.id)}</span></a></p>`).join("") : '<p class="hint">없습니다.</p>', items.length > 0)}
      ${section("scenes", "함께한 장면", scenes.length, scenes.length ? `<div class="record-links">${scenes.slice(-30).map((x) => sceneLink(x)).join("")}</div>` : '<p class="hint">없습니다.</p>')}
      ${section("quotes", "주고받은 대사 (최근 12개)", quotes.length, quotes.length ? quotes.map(({ sc, q }) => {
      const l = quoteLine(q);
      return `<div class="quote-card"><small>${esc(sc.id)} · ${esc(l.who)}</small><blockquote>${esc(l.text)}</blockquote></div>`;
    }).join("") : '<p class="hint">없습니다.</p>')}</div>`;
  }
  const waPeople = { room: "", at: 0, loading: false, entities: [], relations: [], linked: false };
  function loadWaPeople() {
    if (waPeople.loading || waPeople.room === room && Date.now() - waPeople.at < 30000)
      return;
    if (!worldTab.available)
      return;
    waPeople.loading = true;
    const id = room;
    (async () => {
      try {
        const e = await api("GET", `/api/world-archive/rooms/${encodeURIComponent(id)}/entities`);
        const r = e?.worldId ? await api("GET", `/api/world-archive/rooms/${encodeURIComponent(id)}/relations`).catch(() => ({ relations: [] })) : { relations: [] };
        Object.assign(waPeople, { room: id, at: Date.now(), linked: Boolean(e?.worldId), entities: (e?.entities || []).filter((x) => x.type === "person"), relations: r?.relations || [] });
      } catch {
        Object.assign(waPeople, { room: id, at: Date.now(), linked: false, entities: [], relations: [] });
      } finally {
        waPeople.loading = false;
        if (tab === "person")
          render();
      }
    })();
  }
  const waKey = (x) => String(x || "").normalize("NFC").toLowerCase().replace(/[\s"'“”‘’·,.()]+/g, "");
  function waPersonOf(name) {
    if (waPeople.room !== room || !waPeople.linked)
      return null;
    const keys = new Set([name, nameShown(name)].map(waKey).filter(Boolean));
    return waPeople.entities.find((e) => [e.name, ...e.aliases || []].some((n) => keys.has(waKey(n)))) || null;
  }
  function waRelationsOf(ent) {
    return waPeople.relations.filter((r) => r.from === ent.entityId || r.to === ent.entityId).map((r) => {
      const mine = r.from === ent.entityId;
      const other = mine ? r.toName : r.fromName;
      const what = r.type === "스승·제자" ? mine ? "스승" : "제자" : r.type === "가족" && r.note && mine ? r.note.replace(/과거에는.*$/, "").trim() || "가족" : r.type;
      return `${other} · ${what}`;
    });
  }
  const wfRow = (label, value) => value ? `<div class="world-field"><span>${esc(label)}</span><input readonly value="${esc(value)}" aria-label="${esc(label)}"></div>` : "";
  function personCard(p) {
    const all = store.facts || [];
    const facts = all.filter((f) => f.about === p && !(f.replacedBy && all.some((x) => x.id === f.replacedBy)));
    const notes = (world?.notes || {})[p] || [];
    const card = (world?.cards || []).find((c) => c.name === p);
    const ent = waPersonOf(p);
    const pill = ent ? String(ent.fields?.species || "").trim() || String(ent.fields?.affiliation || "").split(/[,，、]/)[0].trim() : "";
    const rels = ent ? waRelationsOf(ent) : [];
    const wa = ent ? `<p class="eyebrow person-zone">설정집에서 · 세계관</p>
        ${wfRow("외형", ent.fields?.appearance)}${wfRow("성격", ent.fields?.personality)}
        ${rels.length ? `<div class="world-field"><span>관계</span><div class="wf-caps">${rels.map((x) => `<span class="wf-cap">${esc(x)}</span>`).join("")}</div></div>` : ""}
        ${!ent.fields?.appearance && !ent.fields?.personality && !rels.length ? '<p class="hint">설정집에 이 사람의 외형 · 성격 · 관계가 아직 없습니다.</p>' : ""}` : "";
    const now = card ? [card.location, card.carrying, card.injuries, card.mood, card.other].filter(Boolean).join(" · ") : "";
    const last = (list, get) => list.length ? ` · 「${clipText(shown(get(list[list.length - 1])), 40)}」` : "";
    const mem = `<p class="eyebrow person-zone">이 방의 기억</p>
        ${wfRow("지금", now)}${wfRow("알게 된 사실", facts.length ? `${facts.length}개${last(facts, (f) => f.text)}` : "")}${wfRow("수첩", notes.length ? `${notes.length}개${last(notes, (n) => n.text)}` : "")}
        ${!now && !facts.length && !notes.length ? '<p class="hint">이 방의 기억에 아직 이 사람의 상태 · 사실 · 수첩이 없습니다.</p>' : ""}`;
    const open = p === selectedPerson;
    return `<div class="world-card person-card${open ? " is-open" : ""}"><h3>${esc(nameShown(p))}${pill ? ` <span class="pill">${esc(clipText(pill, 16))}</span>` : ""}
        <button class="ghost person-more" data-act="selectPerson" data-id="${esc(open ? "" : p)}" aria-expanded="${open}">${open ? "접기" : "자세히"}</button></h3>${wa}${mem}${open ? personDetail(p) : ""}</div>`;
  }
  const clipText = (t, n) => {
    const s = String(t || "");
    return s.length > n ? `${s.slice(0, n)}…` : s;
  };
  let ledgerFilter = "all";
  let ledgerWho = "all";
  const pickedThreads = new Set;
  const actionLog = [];
  const OLD_AFTER = 40;
  function storyReach() {
    let n = info?.scenes?.coveredThrough || 0;
    for (const t of threadList())
      for (const p of [...t.evidence || [], ...t.clues || []])
        if ((p.number || 0) > n)
          n = p.number;
    return n;
  }
  function lastMention(t) {
    const nums = [...t.evidence || [], ...t.clues || []].map((p) => p.number).filter((n) => typeof n === "number");
    if (typeof t.latest?.number === "number" && !(t.latest.by === "check" || t.latest.scene))
      nums.push(t.latest.number);
    return nums.length ? Math.max(...nums) : t.openedAt?.number || 0;
  }
  const isOld = (t) => storyReach() - lastMention(t) >= OLD_AFTER;
  function ledgerMatch(t) {
    if (ledgerWho !== "all" && ![t.who, t.toward].some((n) => n && String(n).includes(ledgerWho)))
      return false;
    if (ledgerFilter === "all")
      return true;
    if (ledgerFilter === "old")
      return isOld(t);
    return t.kind === ledgerFilter;
  }
  function ledgerTools(open) {
    const shownNow = open.filter((t) => !t.plan && ledgerMatch(t));
    const allOn = shownNow.length && shownNow.every((t) => pickedThreads.has(t.id));
    const people = [...new Set(open.flatMap((t) => [t.who, t.toward]).filter(Boolean).flatMap((n) => String(n).split(/\s*[·,]\s*/)))];
    const chip = (id, label) => `<button class="subtab ${ledgerFilter === id ? "selected" : ""}" data-act="ledgerFilter" data-id="${esc(id)}">${esc(label)}</button>`;
    return `<div class="ledger-tools">
        <div class="subtabs">${chip("all", "전체")}${chip("old", `오래됨 (${OLD_AFTER}개 메시지 넘게 언급 없음) · ${open.filter((t) => !t.plan && isOld(t)).length}`)}${KIND_ORDER.map((k) => chip(k, KIND[k])).join("")}
          <select id="ledgerWho" aria-label="인물로 거르기"><option value="all">모든 인물</option>${people.map((n) => `<option value="${esc(n)}" ${ledgerWho === n ? "selected" : ""}>${esc(nameShown(n))}</option>`).join("")}</select></div>
        <label class="pick-all"><input type="checkbox" id="pickAllLedger" ${allOn ? "checked" : ""}> 보이는 ${shownNow.length}개 모두 고르기</label>
        ${pickedThreads.size ? `<div class="bulk-bar" role="region" aria-label="고른 항목"><span>${pickedThreads.size}개 고름</span><span class="buttons"><button class="ghost" data-act="bulkClear">고르기 풀기</button><button class="primary" data-act="bulkClose">고른 항목 닫기</button></span></div>` : ""}
      </div>`;
  }
  const pickRow = (t) => t.status === "open" && !t.plan ? `<div class="pick-row"><input type="checkbox" data-pick-thread="${esc(t.id)}" ${pickedThreads.has(t.id) ? "checked" : ""} aria-label="${esc(t.id)} 고르기">${threadRow(t)}</div>` : threadRow(t);
  function logAction(text, undo, roomId = room) {
    actionLog.unshift({ at: new Date, text, undo, room: roomId });
    actionLog.length = Math.min(actionLog.length, 8);
  }
  const roomLog = () => actionLog.map((a, i) => ({ a, i })).filter(({ a }) => a.room === room);
  function resetRoomUi() {
    pickedFacts.clear();
    pickedThreads.clear();
    actionLog.length = 0;
    armed = "";
    speechRows = null;
    speechRowsRoom = null;
    scenePicker = null;
    trackerDraft = null;
    namePreview = null;
    restorePreview = null;
    worldForm = { person: "", place: "", keep: "", keepOwner: "" };
    nameForm = { source: "", target: "", display: "", text: true };
    addressForm = { id: "", from: "", to: "", term: "", note: "" };
  }
  let serverStatus = null;
  let serverStatusLoading = false;
  function loadServerStatus() {
    if (serverStatus || serverStatusLoading)
      return;
    serverStatusLoading = true;
    api("GET", "/status").then((st) => {
      serverStatus = st;
      serverStatusLoading = false;
      render();
    }).catch(() => {
      serverStatusLoading = false;
    });
  }
  function versionNote() {
    const server = info?.version;
    if (!server || !VERSION || VERSION.includes("__VERSION__") || server === VERSION)
      return "";
    const newer = (a, b) => {
      const x = String(a).split(/[.-]/).map(Number), y = String(b).split(/[.-]/).map(Number);
      for (let i = 0;i < 3; i++)
        if ((x[i] || 0) !== (y[i] || 0))
          return (x[i] || 0) > (y[i] || 0);
      return false;
    };
    const extNewer = newer(VERSION, server);
    return `<div class="note" role="status"><b>${extNewer ? "기억 모듈을 업데이트해 주세요" : "기억 서재(확장)를 업데이트해 주세요"}</b> · 확장 v${esc(VERSION)} · 모듈 v${esc(server)}<br>
      ${extNewer ? "화면(확장)이 서버의 기억 모듈보다 새 버전이라 새 기능이 동작하지 않을 수 있습니다. 서버에서 설치 명령(install.sh)을 한 번 실행하면 맞춰집니다." : "서버의 기억 모듈이 화면(확장)보다 새 버전입니다. 저장소의 deliverable 폴더에서 새 ZIP을 받아 개인 확장을 바꿔 주세요."}</div>`;
  }
  function trackersCard() {
    const items = world?.trackers?.items || [];
    if (!items.length)
      return "";
    return `<div class="paper"><div class="paper-toolbar"><h2>세고 있는 것</h2><button class="ghost" data-tab="world">고치기 · 추가</button></div>
      <div class="tracker-tiles">${items.map((it) => `<div class="tracker-tile"><small>${withKo(it.label)}</small><b>${esc(it.status?.text || "")}</b>${it.inject && it.inject !== "off" ? "<small>답변에 넣음</small>" : ""}</div>`).join("")}</div></div>`;
  }
  function suggestionsCard() {
    const open = threadList().filter((t) => t.status === "open" && !t.plan);
    const old = open.filter(isOld);
    const overdue = (info?.deadlines || []).filter((d) => d.state === "overdue");
    const plans = threadList().filter((t) => t.status === "open" && t.plan);
    const rows = [];
    if (old.length)
      rows.push(`<div class="next-row"><span class="sev bad"></span><div><b>오래된 항목 ${old.length}개</b><small>${OLD_AFTER}개 메시지 넘게 언급이 없는 끝나지 않은 일입니다. 끝났는지 한 번에 보고 골라서 닫을 수 있습니다.</small></div><button class="primary" data-act="openOld">확인하기</button></div>`);
    if (overdue.length)
      rows.push(`<div class="next-row"><span class="sev"></span><div><b>지난 기한 ${overdue.length}개</b><small>${overdue.slice(0, 2).map((d) => esc(shown(d.title))).join(" · ")}</small></div><button data-tab="ledger">보기</button></div>`);
    if (plans.length)
      rows.push(`<div class="next-row"><span class="sev ok"></span><div><b>작가 계획 ${plans.length}개</b><small>이야기에서 이미 드러난 계획이 있으면 닫아 주세요(답변에 "인물들은 모름"으로 계속 들어갑니다).</small></div><button data-tab="ledger">보기</button></div>`);
    if (!rows.length)
      return "";
    return `<div class="paper"><h2>손볼 것</h2>${rows.join("")}</div>`;
  }
  function recentCard() {
    const day = Date.now() - 86400000;
    const auto = threadList().filter((t) => t.status !== "open" && t.updatedAt && Date.parse(t.updatedAt) > day && !/직접/.test(t.closed?.how || "")).slice(0, 5);
    const logged = roomLog();
    if (!logged.length && !auto.length)
      return "";
    const time = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    return `<div class="paper"><h2>최근 바뀐 것</h2>
      ${logged.map(({ a, i }) => `<div class="recent-row"><small>${time(a.at)}</small><span>${esc(a.text)}</span>${a.undo ? `<button class="ghost" data-act="undoAction" data-id="${i}">되돌리기</button>` : "<span></span>"}</div>`).join("")}
      ${auto.map((t) => `<div class="recent-row"><small>자동</small><span>${esc(t.id)} ${esc(shown(t.title))} 닫힘 — ${esc(shown(t.closed?.how || ""))}</span><button class="ghost" data-act="reopen" data-id="${esc(t.id)}">다시 열기</button></div>`).join("")}
    </div>`;
  }
  const kTok = (n) => n >= 1e4 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n || 0);
  let meterData = null, meterRoom = "", meterBusy = false;
  function loadMeter(force = false) {
    if (!room || meterBusy || !force && meterRoom === room)
      return;
    meterBusy = true;
    const asked = room;
    api("GET", "/api/ext/meter/" + encodeURIComponent(asked)).then((d) => {
      meterData = d;
      meterRoom = asked;
      meterBusy = false;
      render();
    }).catch(() => {
      meterRoom = asked;
      meterData = null;
      meterBusy = false;
    });
  }
  function meterCard() {
    if (meterRoom !== room || !meterData)
      return '<div class="paper"><h2>토큰 계량</h2><p class="hint">불러오는 중…</p></div>';
    const m = meterData, l = m.last, names = { organize: "정리", recall: "회상", check: "점검", embed: "임베딩" };
    const cost = (c) => c.costKnown ? " · 비용 $" + Number(c.cost).toFixed(4) + (c.costKnown < c.n ? " (일부만)" : "") : "";
    const row = (label, c) => '<div class="cost-row"><span>' + label + "</span><b>호출 " + c.n + "번</b><small>입력 " + kTok(c.input) + " · 출력 " + kTok(c.output) + " 토큰" + cost(c) + (c.estimated ? " (" + c.estimated + "번은 어림)" : "") + "</small></div>";
    const last = l ? '<div class="cost-row"><span>마지막 주입' + (l.dryRun ? " (미리보기)" : "") + "</span><b>" + l.chars.toLocaleString() + "자 · " + l.tokens.toLocaleString() + " 토큰</b><small>" + (l.approximate ? "어림(글자 수 ÷ 4)" : esc(l.tokenizer || "호스트 토크나이저")) + " · " + esc(new Date(l.at).toLocaleString()) + "</small></div>" : '<p class="hint">아직 이 방에서 기억을 넣은 답변이 없습니다.</p>';
    const rows = Object.keys(names).filter((k) => m.calls[k]?.n).map((k) => row(names[k], m.calls[k])).join("");
    return '<div class="paper"><h2>토큰 계량</h2><p class="hint">호스트 토큰 표의 「기억」 항목은 기억이 든 메시지 전체로 잡혀 크게 보일 수 있습니다. 아래는 실제로 넣은 기억 글만 센 값입니다. 숫자만 저장하며 글은 남기지 않습니다.</p>' + last + (m.total.n ? "<h3>이 방의 기억 모델 호출 합계</h3>" + rows + row("합계", m.total) : '<p class="hint">이 방에서 기억 모델을 부른 기록이 없습니다.</p>') + '<div class="buttons"><button class="ghost" data-act="meterRefresh">새로고침</button><button class="ghost" data-act="meterReset"' + (m.total.n ? "" : " disabled") + ">합계 비우기</button></div></div>";
  }
  function costCard() {
    const u = serverStatus?.usage;
    if (!u)
      return "";
    const line = (label, d) => `<div class="cost-row"><span>${label}</span><b>호출 ${d.calls}번</b><small>입력 ${kTok(d.input)} · 출력 ${kTok(d.output)} 토큰${d.estimated ? " (일부 어림)" : ""}</small></div>`;
    return `<div class="paper"><h2>기억 비용</h2><p class="hint">기억 모듈이 정리·점검·번역에 쓴 모델 호출입니다(답변 자체는 빼고, 모든 방 합계).</p>${line("오늘", u.today)}${line("최근 7일", u.week)}</div>`;
  }
  function injectBars() {
    const text = info?.rendered || "";
    if (!text)
      return "";
    const parts = [];
    let current = { name: "안내문", size: 0 };
    for (const line of text.split(`
`)) {
      const head = line.match(/^\[([^\]\n]{1,40})\]/);
      if (head && !/^\[(Memory:|End of memory)/.test(line)) {
        parts.push(current);
        current = { name: head[1], size: 0 };
      }
      current.size += line.length + 1;
    }
    parts.push(current);
    const total = parts.reduce((n, p) => n + p.size, 0) || 1;
    const merged = [...parts.reduce((m, p) => m.set(p.name, (m.get(p.name) || 0) + p.size), new Map)].sort((a, b) => b[1] - a[1]);
    return `<div class="paper"><h2>섹션별 분량</h2>${merged.map(([name, size]) => `<div class="bar-row"><span>${esc(name)}</span><span class="bar"><span style="width:${Math.max(1, Math.round(size / total * 100))}%"></span></span><small>${Math.round(size / total * 100)}%</small></div>`).join("")}</div>`;
  }
  const VIEWS = { timeline: viewTimeline, lines: viewLines, person: viewPerson, notebook: viewNotebook, home: viewHome, setup: viewSetup, scenes: viewScenes, search: viewSearch, facts: viewFacts, ledger: viewLedger, promises: viewPromises, life: viewLife, world: viewWorld, names: viewNames, inject: viewInject, settings: viewSettings, worldarchive: () => "" };
  function subTabs() {
    const views = groupOf(tab)[3];
    if (views.length < 2)
      return "";
    return `<div class="subtabs" role="tablist">${views.map((v) => `<button class="subtab ${v === tab ? "selected" : ""}" role="tab" aria-selected="${v === tab}" data-tab="${v}">${esc(SUBTAB[v] || v)}</button>`).join("")}</div>`;
  }
  function render() {
    if (trRoom !== room) {
      trMap = {};
      trPending = 0;
      trError = "";
      trWorking = false;
      trRoom = room;
    }
    if (!root)
      return;
    launcher?.setAttribute("data-theme", theme);
    launcher?.setAttribute("aria-expanded", String(open));
    root.querySelector("#backdrop").hidden = !open;
    root.host.setAttribute("data-font", font);
    root.querySelector("#panel").classList.toggle("is-running", Boolean(busy || info && running()));
    root.querySelector("#panel").hidden = !open;
    LV.onOpen?.(open);
    if (!open)
      return;
    const here = groupOf(tab);
    lastIn[here[0]] = tab;
    for (const b of root.querySelectorAll("nav button")) {
      const g = GROUPS.find((x) => x[0] === b.dataset.groupTab);
      if (!g) {
        b.classList.toggle("selected", b.dataset.tab === tab);
        continue;
      }
      if (g[0] === "worldarchive")
        b.hidden = !worldTab.available;
      b.classList.toggle("selected", g === here);
      b.dataset.tab = lastIn[g[0]] || g[3][0];
    }
    const roomOption = (r) => `<option value="${esc(r.id)}" ${r.id === room ? "selected" : ""}>${r.enabled ? "● " : ""}${esc(roomLabel(r))}</option>`;
    const recent = recentRooms().map((id) => rooms.find((r) => r.id === id)).filter(Boolean);
    root.querySelector("#roomSelect").innerHTML = rooms.length ? recent.length > 1 ? `<optgroup label="최근 연 방">${recent.map(roomOption).join("")}</optgroup><optgroup label="모든 방">${rooms.filter((r) => !recent.includes(r)).map(roomOption).join("")}</optgroup>` : rooms.map(roomOption).join("") : "<option>채팅방 없음</option>";
    const toggle = root.querySelector("#roomEnabled");
    toggle.checked = Boolean(info?.enabled);
    root.querySelector("#enabledLabel").textContent = info?.enabled ? "이 방에서 기억 사용 중" : "이 방에서 사용 안 함";
    const progress = info?.job?.state === "running" && info.job.total ? ` (${info.job.stage || "장부"} ${info.job.done}/${info.job.total})` : info?.sceneJob?.state === "running" ? " (장면 정리)" : "";
    root.querySelector("#status").textContent = busy ? "처리 중…" : running() ? `정리 중입니다${progress}… 3초마다 새로 확인합니다.` : notice;
    const err = root.querySelector("#error");
    err.hidden = !lastError;
    err.textContent = lastError;
    const content = root.querySelector("#content");
    const scroll = content.scrollTop;
    const folds = foldState(content);
    const jobError = info?.job?.error || info?.sceneJob?.error;
    const warning = jobError ? `<div class="note" role="alert">기억 정리를 마치지 못했습니다. ${esc(jobError)}</div>` : "";
    const translation = trPending || trError ? `<div class="note" role="status">${trError ? `한국어 번역을 마치지 못했습니다. ${esc(trError)}` : trWorking ? "한국어 번역 중입니다." : trAuto ? "한국어 번역이 남아 있습니다." : "자동 번역이 꺼져 있어 일부 항목이 영어로 보입니다."} ${trPending ? `남은 항목: ${trPending}개.` : ""} <button data-act="retryTranslation">${trAuto || trError ? "남은 항목 다시 번역" : "지금 번역"}</button></div>` : "";
    content.innerHTML = warning + translation + subTabs() + VIEWS[tab]();
    restoreFolds(content, folds);
    content.scrollTop = scroll;
    showWorldTab(content);
    root.querySelector("#inspector").innerHTML = inspector();
    const n = root.querySelector("#themeToggle");
    n.innerHTML = icon(theme === "dark" ? "sun" : "moon");
    root.host.setAttribute("data-theme", theme);
    launcher?.setAttribute("data-theme", theme);
    if (tab === "scenes") {
      const sel = root.querySelector(".file-index.is-selected");
      sel?.scrollIntoView?.({ block: "nearest", inline: "center" });
    }
    if (focus) {
      const target = focus.kind === "thread" ? root.querySelector(`[data-tid="${CSS.escape(focus.id)}"]`) : root.querySelector(`[data-fact="${CSS.escape(focus.id)}"]`);
      focus = null;
      if (target) {
        target.closest("details.paper")?.setAttribute("open", "");
        if (target.tagName === "DETAILS")
          target.open = true;
        target.classList.add("is-focus");
        target.scrollIntoView?.({ block: "center" });
      }
    }
    ensureLazyParts();
  }
  async function handle(actName, el) {
    const id = el?.dataset?.id;
    const chat = encodeURIComponent(room);
    if (actName !== "fresh" && !actName.startsWith("deleteFact") && actName !== "closeThread" && actName !== "factBulkDelete" && actName !== "rebuildChapters" && actName !== "deleteRoutine" && !["trackerUndoApplied", "nameApply", "mergeApply", "aliasApply", "nameUndo", "nameAutoUndo", "groupApply", "aliasRemove", "nameForget", "nameForgetAll", "backupDownload", "restoreApply", "restoreUndo", "addressDelete", "stateReset", "placeDelete", "keepDelete", "noteDelete", "noteRebuildAll", "trackerDelete", "trackerDropStart"].includes(actName))
      armed = "";
    switch (actName) {
      case "meterRefresh":
        loadMeter(true);
        return;
      case "meterReset":
        if (!confirm("이 방의 기억 모델 호출 합계를 비웁니다. 계속할까요?"))
          return;
        return act(async () => {
          meterData = await api("POST", "/api/ext/meter/" + chat + "/reset", {});
          meterRoom = room;
        }, "이 방의 토큰 합계를 비웠습니다.");
      case "factPickClear":
        pickedFacts.clear();
        return render();
      case "factBulkExclude": {
        const left = new Set(info?.recallPrefs?.excluded || []);
        const ids = [...pickedFacts].filter((f) => !left.has(f));
        return act(async () => {
          for (const f of ids)
            await api("POST", `/chats/${chat}/recall-prefs`, { id: f, action: "exclude" });
          pickedFacts.clear();
        }, `사실 ${ids.length}개를 답변에서 뺐습니다. 각 사실의 '빼기 해제'로 되돌릴 수 있습니다.`);
      }
      case "factBulkDelete": {
        if (armed !== "factBulkDelete") {
          armed = "factBulkDelete";
          return render();
        }
        armed = "";
        const ids = [...pickedFacts];
        return act(async () => {
          for (const f of ids)
            await api("DELETE", `/chats/${chat}/facts/${encodeURIComponent(f)}`);
          pickedFacts.clear();
        }, `사실 ${ids.length}개를 지웠습니다.`);
      }
      case "ledgerFilter":
        ledgerFilter = id || "all";
        return render();
      case "openOld":
        tab = "ledger";
        ledgerFilter = "old";
        ensureScenes();
        return render();
      case "bulkClear":
        pickedThreads.clear();
        return render();
      case "bulkClose": {
        const ids = [...pickedThreads];
        if (!ids.length)
          return;
        const closeRoom = room;
        return act(async () => {
          const closed = [];
          try {
            for (const t of ids) {
              await api("POST", `/chats/${chat}/threads/${encodeURIComponent(t)}/close`, { how: "직접 닫음" });
              closed.push(t);
            }
          } finally {
            if (closed.length) {
              if (room === closeRoom)
                for (const t of closed)
                  pickedThreads.delete(t);
              logAction(`${closed.join(", ")} 닫음`, { act: "reopen", ids: closed }, closeRoom);
            }
          }
        }, `${ids.length}개를 닫았습니다. 되돌리려면 위의 '되돌리기'를 눌러 주세요.`);
      }
      case "undoAction": {
        const entry = actionLog[Number(id)];
        if (!entry?.undo)
          return;
        if (entry.room !== room) {
          lastError = "다른 방에서 한 작업이라 되돌릴 수 없습니다.";
          return render();
        }
        const { act: kind, ids } = entry.undo;
        return act(async () => {
          for (const t of ids)
            await api("POST", `/chats/${chat}/threads/${encodeURIComponent(t)}/${kind}`, kind === "close" ? { how: "직접 닫음" } : undefined);
          entry.undo = null;
          entry.text += " → 되돌림";
        }, "되돌렸습니다.");
      }
      case "speechRowAdd": {
        const last = speechRows?.at(-1);
        speechRows = [...speechRows || [], { from: last?.from || 1, mark: last ? "[" : '"', lang: last?.lang === "en" ? "it" : "en" }];
        return render();
      }
      case "fillLines":
        return act(async () => {
          const r = await api("POST", `/chats/${chat}/lines/fill`, {});
          if (!r.started)
            throw Error("채울 장면이 없습니다.");
        }, "줄기를 채우는 중입니다. 잠시 뒤 새로고침하면 보입니다.");
      case "editLine": {
        const box = el.closest("[data-line]");
        if (!box)
          return;
        const fixes = koreanEditsIn(box);
        const from = box.dataset.line;
        const fields = { name: box.querySelector("[data-line-name]").value, now: box.querySelector("[data-line-now]").value };
        return act(async () => api("POST", `/chats/${chat}/lines/edit`, { ...await applyKoreanEdits(fixes, fields), from }), "줄기를 저장했습니다.");
      }
      case "routinePeopleSave": {
        const people = [...root.querySelectorAll("[data-routine-person]")].filter((x) => x.checked).map((x) => x.dataset.routinePerson);
        return act(() => api("POST", `/chats/${chat}/routine-people`, { people }), people.length ? `기록할 인물을 ${people.length}명으로 정했습니다.` : "기록이 있는 모든 사람을 보여 줍니다.");
      }
      case "refillLines":
        return act(async () => {
          await api("POST", `/chats/${chat}/lines/fill`, { redo: true });
        }, "채운 줄기를 지우고 다시 만드는 중입니다. 잠시 뒤 새로고침하면 보입니다.");
      case "tlDay": {
        tlDay = el.dataset.day || null;
        tlMonth = null;
        tlPart = null;
        render();
        const box = root.querySelector("#content");
        if (box)
          box.scrollTop = 0;
        return;
      }
      case "tlPart": {
        tlPart = el.dataset.part || null;
        render();
        const box = root.querySelector("#content");
        if (box)
          box.scrollTop = 0;
        return;
      }
      case "tlMonth":
        if (el.dataset.month)
          tlMonth = el.dataset.month;
        return render();
      case "speechRowRemove":
        speechRows = (speechRows || []).filter((_, i) => i !== Number(el.dataset.i));
        return render();
      case "setupSave": {
        const body = { lore: setupDraft?.lore ?? "", rules: setupDraft?.rules ?? "" };
        return act(async () => {
          await api("POST", `/chats/${chat}/setup`, body);
          setupDraft = null;
        }, body.lore.trim() || body.rules.trim() ? "배경 설정과 진행 규칙을 저장했습니다. 다음 답글부터 들어갑니다." : "배경 설정과 진행 규칙을 비웠습니다.");
      }
      case "speechSave": {
        const rules = new Map;
        for (const r of speechRows || []) {
          const from = Math.max(1, Math.floor(Number(r.from) || 1));
          rules.set(from, { ...rules.get(from) || {}, [r.mark]: r.lang });
        }
        return act(async () => {
          await api("POST", `/chats/${chat}/speech-marks`, { rules: [...rules].map(([from, marks]) => ({ from, marks })) });
          speechRows = null;
        }, rules.size ? "페르소나 말 표시를 저장했습니다. 이미 저장된 대사도 다음 정리 때 언어를 붙입니다." : "페르소나 말 표시를 지웠습니다.");
      }
      case "retryTranslation":
        return act(async () => {
          const result = await api("POST", `/chats/${chat}/translations/retry`);
          notice = result.alreadyWorking ? "이미 번역 중입니다." : result.missing === 0 ? "남은 번역이 없습니다." : "남은 항목을 번역하고 있습니다.";
        });
      case "deleteSelectedMemory":
        if (!confirm("선택한 기억을 삭제하시겠습니까?"))
          return;
        return act(() => api("DELETE", `/chats/${chat}/selected-memory/${encodeURIComponent(el.dataset.selectedId)}`), "선택한 기억을 삭제했습니다.");
      case "orphanDelete": {
        const id = el.dataset.orphanId;
        if (!id || !confirm("이 삭제된 방의 기억을 영구 삭제합니다. 되돌릴 수 없습니다. 계속할까요?"))
          return;
        return act(async () => {
          await api("DELETE", `/orphans/${encodeURIComponent(id)}`, { confirm: true });
          orphans = (await api("GET", "/orphans")).orphans;
        }, "삭제된 방의 기억을 지웠습니다.");
      }
      case "orphanDeleteAll":
        if (!orphans?.length || !confirm(`삭제된 방 ${orphans.length}개의 기억을 모두 영구 삭제합니다. 되돌릴 수 없습니다. 계속할까요?`))
          return;
        return act(async () => {
          const r = await api("POST", "/orphans/delete-all", { confirm: true });
          orphans = (await api("GET", "/orphans")).orphans;
          notice = `삭제된 방 ${r.deleted.length}개의 기억을 지웠습니다.`;
        });
      case "resetPanel":
        resetPanelGeometry();
        notice = "창 위치와 크기를 처음대로 돌렸습니다.";
        return render();
      case "refresh":
        rooms = [];
        return act(refresh, "새로 불러왔습니다.", { reload: false });
      case "worldLinkRoom":
        worldTab.working = true;
        return act(async () => {
          try {
            await linkRoomToWorld();
          } finally {
            worldTab.working = false;
          }
        }, "이 방을 세계관에 연결했습니다.");
      case "start":
        return act(() => api("POST", `/chats/${chat}/start`, { fresh: false }), "정리를 시작했습니다.");
      case "fresh":
        if (armed !== "fresh") {
          armed = "fresh";
          return render();
        }
        armed = "";
        return act(() => api("POST", `/chats/${chat}/start`, { fresh: true }), "처음부터 다시 정리를 시작했습니다.");
      case "restoreChoose":
        root.querySelector("#restoreFile")?.click();
        return;
      case "backupDownload":
        return act(async () => {
          const r = await api("GET", `/chats/${chat}/backup${backupVectors ? "?vectors=1" : ""}`);
          saveFile(r.fileName, JSON.stringify(r.backup));
          notice = r.backup.header.jobRunning ? "백업을 내려받았습니다. 정리 작업이 돌아가는 중이어서 파일끼리 시점이 조금 다를 수 있습니다." : "백업을 내려받았습니다.";
        }, "", { reload: false });
      case "restoreCancel":
        restorePreview = null;
        return render();
      case "restoreApply": {
        const p = restorePreview;
        if (!p || p.room !== room)
          return;
        if (p.data.crossRoomRequired && !p.cross) {
          lastError = '다른 방의 백업을 적용하려면 "다른 방의 백업을 이 방에 적용"을 체크해 주세요.';
          armed = "";
          return render();
        }
        if (armed !== "restoreApply") {
          armed = "restoreApply";
          return render();
        }
        armed = "";
        return act(async () => {
          await api("POST", `/chats/${chat}/restore/apply`, { backup: p.doc, crossRoom: p.cross });
          restorePreview = null;
        }, "백업을 불러왔습니다. 문제가 있으면 설정의 ‘불러오기 되돌리기’로 돌릴 수 있습니다.");
      }
      case "restoreUndo":
        if (armed !== "restoreUndo") {
          armed = "restoreUndo";
          return render();
        }
        armed = "";
        return act(() => api("POST", `/chats/${chat}/restore/undo`), "불러오기를 되돌렸습니다.");
      case "tidy":
        return act(() => api("POST", `/chats/${chat}/tidy`), "장부 점검을 시작했습니다.");
      case "stop":
        return act(() => api("POST", `/chats/${chat}/stop`), "멈추는 중입니다.");
      case "rebuildChapters":
        if (armed !== "chapters") {
          armed = "chapters";
          return render();
        }
        armed = "";
        selectedGroup = "";
        return act(() => api("POST", `/chats/${chat}/chapters/rebuild`), "챕터를 다시 묶기 시작했습니다.");
      case "namePreview": {
        readNameForm();
        if (!nameForm.source || !nameForm.target) {
          lastError = "바꿀 이름과 기준 이름을 모두 골라 주세요.";
          return render();
        }
        const form = { ...nameForm };
        return act(async () => {
          namePreview = { kind: "rename", room, form, data: await api("POST", `/chats/${chat}/names/preview`, form) };
        }, "", { reload: false });
      }
      case "nameSuggest": {
        nameForm = { source: el.dataset.source, target: el.dataset.target, display: "", text: false };
        const form = { ...nameForm };
        return act(async () => {
          namePreview = { kind: "rename", room, form, data: await api("POST", `/chats/${chat}/names/preview`, form) };
        }, "", { reload: false });
      }
      case "nameApply": {
        if (armed !== "nameApply") {
          armed = "nameApply";
          return render();
        }
        armed = "";
        const { form, data } = namePreview;
        return act(async () => {
          await api("POST", `/chats/${chat}/names/apply`, { ...form, token: data.token, confirm: true });
          namePreview = null;
          names = null;
        }, `${form.source} → ${form.target}: 이름을 바꿨습니다.`);
      }
      case "groupPreview": {
        readGroupForm();
        if (!groupForm.target || !groupForm.picked.length) {
          lastError = "기준 이름과 묶을 이름을 골라 주세요.";
          return render();
        }
        const form = { target: groupForm.target, sources: groupForm.picked, text: groupForm.text };
        return act(async () => {
          namePreview = { kind: "group", room, form, data: await api("POST", `/chats/${chat}/names/group-preview`, form) };
        }, "", { reload: false });
      }
      case "groupApply": {
        if (armed !== "groupApply") {
          armed = "groupApply";
          return render();
        }
        armed = "";
        const { form, data } = namePreview;
        return act(async () => {
          await api("POST", `/chats/${chat}/names/group-apply`, { ...form, token: data.token, confirm: true });
          namePreview = null;
          groupForm = { target: "", picked: [], text: false };
          names = null;
        }, `${form.sources.length}개 이름을 ${form.target}(으)로 묶었습니다.`);
      }
      case "groupClear":
        readGroupForm();
        groupForm = { ...groupForm, picked: [] };
        return render();
      case "sameToGroup": {
        readGroupForm();
        const target = el.dataset.target;
        const picked = groupForm.target === target ? groupForm.picked : [];
        groupForm = { target, picked: [...new Set([...picked, el.dataset.source])], text: groupForm.text };
        notice = `‘${el.dataset.source}’을(를) ${target} 묶기에 담았습니다. 위 「여러 이름 한꺼번에 묶기」에서 미리 보기 하세요.`;
        return render();
      }
      case "sameFind":
        return act(async () => {
          const r = await api("POST", `/chats/${chat}/names/model-same`);
          names = null;
          notice = r.note || `${r.asked}개 이름을 살펴 ${r.items.length}건을 찾았습니다.`;
        }, "", { reload: false });
      case "aliasRemove": {
        const key = `aliasRemove:${el.dataset.person}|${el.dataset.alias}`;
        if (armed !== key) {
          armed = key;
          return render();
        }
        armed = "";
        return act(async () => {
          await api("POST", `/chats/${chat}/names/alias`, { action: "remove", person: el.dataset.person, alias: el.dataset.alias });
          names = null;
        }, `${el.dataset.person}에서 ‘${el.dataset.alias}’을(를) 뗐습니다.`);
      }
      case "aliasAdd": {
        const alias = root.querySelector(`#${el.dataset.input}`)?.value.trim() || "";
        if (!alias) {
          lastError = "더할 이름을 적어 주세요.";
          return render();
        }
        return act(async () => {
          await api("POST", `/chats/${chat}/names/alias`, { action: "add", person: el.dataset.person, alias });
          names = null;
        }, `${el.dataset.person}에 ‘${alias}’을(를) 더했습니다.`);
      }
      case "mergePreview":
        return act(async () => {
          namePreview = { kind: "merge", room, form: null, data: await api("POST", `/chats/${chat}/names/merge-preview`) };
        }, "", { reload: false });
      case "mergeApply": {
        if (armed !== "mergeApply") {
          armed = "mergeApply";
          return render();
        }
        armed = "";
        const token = namePreview?.data?.token;
        return act(async () => {
          await api("POST", `/chats/${chat}/names/merge`, { token, confirm: true });
          namePreview = null;
          names = null;
        }, "중복 이름을 합쳤습니다.");
      }
      case "aliasPreview": {
        const form = { alias: el.dataset.alias, display: (root.querySelector(`#${el.dataset.input}`)?.value || "").trim() };
        if (!form.display) {
          lastError = "글에 쓸 표기를 적어 주세요.";
          return render();
        }
        return act(async () => {
          namePreview = { kind: "alias", room, form, data: await api("POST", `/chats/${chat}/names/alias-text-preview`, form) };
        }, "", { reload: false });
      }
      case "aliasApply": {
        if (armed !== "aliasApply") {
          armed = "aliasApply";
          return render();
        }
        armed = "";
        const { form, data } = namePreview;
        return act(async () => {
          await api("POST", `/chats/${chat}/names/alias-text-apply`, { ...form, token: data.token, confirm: true });
          namePreview = null;
          names = null;
        }, `글 속 ${form.alias} → ${form.display}: 표기를 바꿨습니다.`);
      }
      case "stateUnlock":
        return act(async () => {
          await api("POST", `/chats/${chat}/state`, { action: "unlock", name: el.dataset.name, field: el.dataset.field });
          world = null;
        }, "이 항목을 자동 기록으로 되돌렸습니다.");
      case "stateAdd": {
        const name = (root.querySelector("#stateNewName")?.value || "").trim();
        if (!name)
          return;
        return act(async () => {
          await api("POST", `/chats/${chat}/state`, { action: "add", name });
          worldForm.person = "";
          world = null;
        }, "인물 카드를 추가했습니다.");
      }
      case "stateReset": {
        const name = el.dataset.name;
        if (armed !== `stateReset:${name}`) {
          armed = `stateReset:${name}`;
          return render();
        }
        armed = "";
        return act(async () => {
          await api("POST", `/chats/${chat}/state`, { action: "reset", name });
          world = null;
          const n = await api("GET", `/chats/${chat}/names`).catch(() => null);
          notice = (n?.unused || []).some((x) => x.name === name) ? `카드의 직접 고침을 지웠습니다. ‘${name}’은(는) 기억에 쓰인 곳이 없어요 — 이름 정리 › 목록 정리에서 인물 목록에서도 뺄 수 있습니다.` : "카드의 직접 고침을 지웠습니다.";
        });
      }
      case "placeUnlock":
        return act(async () => {
          await api("POST", `/chats/${chat}/places`, { action: "unlock", id, field: el.dataset.field });
          world = null;
        }, "이 항목을 자동 기록으로 되돌렸습니다.");
      case "placeAdd": {
        const name = (root.querySelector("#placeNewName")?.value || "").trim();
        if (!name)
          return;
        return act(async () => {
          await api("POST", `/chats/${chat}/places`, { action: "add", name });
          worldForm.place = "";
          world = null;
        }, "장소를 추가했습니다.");
      }
      case "placeDelete":
        if (armed !== `placeDelete:${id}`) {
          armed = `placeDelete:${id}`;
          return render();
        }
        armed = "";
        return act(async () => {
          await api("POST", `/chats/${chat}/places`, { action: "delete", id });
          world = null;
        }, "장소를 지웠습니다.");
      case "conflictAnswer": {
        const answer = el.dataset.answer;
        const text = { keepA: "앞의 것을 남기고 뒤의 것은 기억 칸에서 뺐습니다.", keepB: "뒤의 것을 남기고 앞의 것은 기억 칸에서 뺐습니다.", both: "둘 다 맞는 것으로 표시했습니다.", dismiss: "이 충돌을 무시했습니다.", reopen: "다시 열었습니다." }[answer];
        if (!text)
          return;
        return act(async () => {
          await api("POST", `/chats/${chat}/conflicts/${encodeURIComponent(id)}`, { action: answer });
          conflicts = null;
        }, text);
      }
      case "keepUnlock":
        return act(async () => {
          await api("POST", `/chats/${chat}/keepsakes`, { action: "unlock", id, field: el.dataset.field });
          world = null;
        }, "이 항목을 자동 기록으로 되돌렸습니다.");
      case "trackerNew":
        trackerDraft = trackerDraft ? null : tkBlank();
        return render();
      case "trackerCancel":
        trackerDraft = null;
        return render();
      case "trackerEdit": {
        const it = world?.trackers?.items?.find((x) => x.id === id);
        if (!it)
          return;
        trackerDraft = tkFromItem(it);
        return render();
      }
      case "trackerSave": {
        readTrackerForm();
        const d = { ...trackerDraft };
        return act(async () => {
          await api("POST", `/chats/${chat}/trackers`, d.id ? { action: "edit", id: d.id, item: tkBody(d) } : { action: "add", item: tkBody(d) });
          trackerDraft = null;
          world = null;
        }, d.id ? "트래커를 고쳤습니다." : "트래커를 추가했습니다.");
      }
      case "trackerDelete":
        if (armed !== `trackerDelete:${id}`) {
          armed = `trackerDelete:${id}`;
          return render();
        }
        armed = "";
        return act(async () => {
          await api("POST", `/chats/${chat}/trackers`, { action: "delete", id });
          if (trackerDraft?.id === id)
            trackerDraft = null;
          world = null;
        }, "트래커를 지웠습니다.");
      case "trackerStart":
        return act(async () => {
          await api("POST", `/chats/${chat}/trackers`, { action: "start", id });
          if (trackerDraft?.id === id)
            trackerDraft = null;
          world = null;
        }, "오늘을 새 시작일로 기록했습니다.");
      case "trackerAddStart": {
        const date = (root.querySelector(`[data-tk-new="${id}"]`)?.value || "").trim();
        if (!date)
          return;
        return act(async () => {
          await api("POST", `/chats/${chat}/trackers`, { action: "addStart", id, date });
          if (trackerDraft?.id === id)
            trackerDraft = null;
          world = null;
        }, "시작일을 추가했습니다.");
      }
      case "trackerDropStart": {
        const date = el.dataset.date;
        if (armed !== `trackerDropStart:${id}:${date}`) {
          armed = `trackerDropStart:${id}:${date}`;
          return render();
        }
        armed = "";
        return act(async () => {
          await api("POST", `/chats/${chat}/trackers`, { action: "removeStart", id, date });
          if (trackerDraft?.id === id)
            trackerDraft = null;
          world = null;
        }, "시작일을 지웠습니다.");
      }
      case "trackerAnswer": {
        const answer = el.dataset.answer;
        return act(async () => {
          await api("POST", `/chats/${chat}/trackers`, { action: answer, sid: el.dataset.sid });
          world = null;
        }, answer === "accept" ? "시작일로 기록했습니다." : "제안을 무시했습니다. 다시 묻지 않습니다.");
      }
      case "trackerUndoApplied":
        if (armed !== `trackerUndoApplied:${el.dataset.aid}`) {
          armed = `trackerUndoApplied:${el.dataset.aid}`;
          return render();
        }
        armed = "";
        return act(async () => {
          await api("POST", `/chats/${chat}/trackers`, { action: "undoApplied", aid: el.dataset.aid });
          world = null;
        }, "자동으로 적용한 시작일을 되돌렸습니다. 이 제안은 다시 적용하지 않습니다.");
      case "scenePickOpen":
        scenePicker = scenePicker?.scene === id ? null : { scene: id, trackerId: "", label: "", p1: "", p2: "" };
        return render();
      case "scenePickApply": {
        readScenePicker();
        const p = { ...scenePicker };
        const people = [p.p1, p.p2].map((x) => String(x || "").trim()).filter(Boolean);
        return act(async () => {
          await api("POST", `/chats/${chat}/trackers`, { action: "fromScene", sceneId: id, id: p.trackerId, label: p.label, scope: people.length === 0 ? "room" : people.length === 1 ? "person" : "pair", people });
          scenePicker = null;
          world = null;
        }, "이 장면의 날짜를 시작일로 기록했습니다.");
      }
      case "keepAdd": {
        const name = (root.querySelector("#keepNewName")?.value || "").trim();
        const owner = (root.querySelector("#keepNewOwner")?.value || "").trim();
        if (!name)
          return;
        return act(async () => {
          await api("POST", `/chats/${chat}/keepsakes`, { action: "add", name, owner });
          worldForm.keep = "";
          worldForm.keepOwner = "";
          world = null;
        }, "소중한 물건을 추가했습니다.");
      }
      case "noteSave": {
        const text = root.querySelector(`[data-note-text="${CSS.escape(id)}"]`)?.value ?? "";
        const when = root.querySelector(`[data-note-when="${CSS.escape(id)}"]`)?.value;
        const fixes = koreanEditsIn(root.querySelector(`[data-note="${CSS.escape(id)}"]`));
        return act(async () => {
          const body = await applyKoreanEdits(fixes, { text, ...when != null ? { when } : {} });
          await api("POST", `/chats/${chat}/notebook`, { action: "edit", id, ...body });
          world = null;
        }, "메모를 저장했습니다.");
      }
      case "noteStar":
      case "noteUnstar":
        return act(async () => {
          await api("POST", `/chats/${chat}/notebook`, { action: actName === "noteStar" ? "star" : "unstar", id });
          world = null;
        }, actName === "noteStar" ? "중요로 표시했습니다. 이 인물이 장면에 있으면 늘 먼저 들어갑니다." : "중요 표시를 뺐습니다.");
      case "noteRebuild":
      case "noteRebuildAll":
        if (actName === "noteRebuildAll" && armed !== "noteRebuildAll") {
          armed = "noteRebuildAll";
          return render();
        }
        armed = "";
        return act(async () => {
          const r = await api("POST", `/chats/${chat}/notebook/rebuild`, { all: actName === "noteRebuildAll" });
          if (info)
            info.notebookJob = r.notebookJob;
        }, "수첩 받기를 시작했습니다. 채팅은 계속하셔도 됩니다.", { reload: false });
      case "planAnswers": {
        const on = !info?.planAnswers;
        return act(async () => {
          const r = await api("POST", `/chats/${chat}/plan-answers`, { on });
          if (info)
            info.planAnswers = r.planAnswers;
        }, on ? "작가 계획의 답까지 답변에 넣습니다." : "작가 계획은 감추는 것만 답변에 넣습니다.", { reload: false });
      }
      case "oocLoad":
        return act(async () => {
          oocList = await api("GET", `/chats/${chat}/ooc`);
          oocRoom = room;
          openLists.add("ooc");
        }, "", { reload: false });
      case "oocSet":
      case "oocMark": {
        const body = actName === "oocMark" ? { number: Number(root.querySelector("#oocNumber")?.value || 0), ooc: true } : { id, ooc: el?.dataset?.ooc === "null" ? null : el?.dataset?.ooc === "true" };
        if (actName === "oocMark" && !body.number)
          return;
        return act(async () => {
          oocList = await api("POST", `/chats/${chat}/ooc`, body);
          oocRoom = room;
          openLists.add("ooc");
        }, "저장했습니다. 새로 정리되는 기억부터 적용됩니다.", { reload: false });
      }
      case "noteRebuildStop":
        return act(async () => {
          const r = await api("POST", `/chats/${chat}/notebook/rebuild`, { stop: true });
          if (info)
            info.notebookJob = r.notebookJob;
        }, "지금 묶음까지 하고 멈춥니다.", { reload: false });
      case "noteDelete":
        if (armed !== `noteDelete:${id}`) {
          armed = `noteDelete:${id}`;
          return render();
        }
        armed = "";
        return act(async () => {
          await api("POST", `/chats/${chat}/notebook`, { action: "delete", id });
          world = null;
        }, "메모를 지웠습니다. 다시 정리해도 되살아나지 않습니다.");
      case "keepDelete":
        if (armed !== `keepDelete:${id}`) {
          armed = `keepDelete:${id}`;
          return render();
        }
        armed = "";
        return act(async () => {
          await api("POST", `/chats/${chat}/keepsakes`, { action: "delete", id });
          world = null;
        }, "소중한 물건을 지웠습니다.");
      case "addressSave": {
        readAddressForm();
        const form = { ...addressForm };
        const body = form.id ? { action: "edit", id: form.id, entry: form } : { action: "add", entry: form };
        return act(async () => {
          await api("POST", `/chats/${chat}/address`, body);
          addressForm = { id: "", from: "", to: "", term: "", note: "" };
          names = null;
        }, form.id ? "호칭을 고쳤습니다." : "호칭을 추가했습니다.");
      }
      case "addressEdit": {
        const e = (names?.address?.entries || []).find((x) => x.id === id);
        if (!e)
          return;
        addressForm = { id: e.id, from: e.from, to: e.to, term: e.term, note: e.note || "" };
        return render();
      }
      case "addressSplit":
        return act(async () => {
          await api("POST", `/chats/${chat}/address`, { action: "split", id });
          names = null;
        }, "둘을 따로 보도록 했습니다.");
      case "addressCancel":
        addressForm = { id: "", from: "", to: "", term: "", note: "" };
        return render();
      case "addressDelete":
        if (armed !== `addressDelete:${id}`) {
          armed = `addressDelete:${id}`;
          return render();
        }
        armed = "";
        return act(async () => {
          await api("POST", `/chats/${chat}/address`, { action: "delete", id });
          if (addressForm.id === id)
            addressForm = { id: "", from: "", to: "", term: "", note: "" };
          names = null;
        }, "호칭을 지웠습니다. 대사에 다시 나와도 자동으로 만들지 않습니다(아래 「지운 호칭」에서 되살릴 수 있습니다).");
      case "addressUnblock": {
        const key = el.dataset.key || "";
        return act(async () => {
          await api("POST", `/chats/${chat}/address`, { action: "unblock", key });
          names = null;
        }, "지운 호칭을 되살렸습니다. 다음 정리 때 대사에 있으면 다시 올라옵니다.");
      }
      case "suggestAccept":
      case "suggestIgnore": {
        const accept = actName === "suggestAccept";
        return act(async () => {
          await api("POST", `/chats/${chat}/address/suggestion/${encodeURIComponent(id)}`, { action: accept ? "accept" : "ignore" });
          names = null;
        }, accept ? "제안을 받아들였습니다." : "제안을 무시했습니다. 다시 묻지 않습니다.");
      }
      case "suggestUndo":
        return act(async () => {
          await api("POST", `/chats/${chat}/address/applied/${encodeURIComponent(id)}/undo`);
          names = null;
        }, "자동으로 적용한 것을 되돌렸습니다. 이 제안은 다시 적용하지 않습니다.");
      case "nameCancel":
        namePreview = null;
        armed = "";
        return render();
      case "nameDismiss":
        return act(async () => {
          await api("POST", `/chats/${chat}/names/dismiss`, { source: el.dataset.source, target: el.dataset.target });
          names = null;
        }, "다른 사람으로 두었습니다. 다시 묻지 않습니다.");
      case "nameForget":
      case "nameForgetAll": {
        const list = actName === "nameForgetAll" ? (names?.unused || []).map((x) => x.name) : [el.dataset.name];
        const key = actName === "nameForgetAll" ? "nameForgetAll" : `nameForget:${el.dataset.name}`;
        if (armed !== key) {
          armed = key;
          return render();
        }
        armed = "";
        return act(async () => {
          const r = await api("POST", `/chats/${chat}/names/forget`, { names: list, confirm: true });
          names = null;
          notice = `${r.taken.map((t) => t.name).join(", ")}을(를) 인물 목록에서 뺐습니다. 기억에 쓰인 기록은 그대로입니다. 「뺀 이름」에서 되돌릴 수 있습니다.`;
        });
      }
      case "nameForgetUndo":
        return act(async () => {
          const r = await api("POST", `/chats/${chat}/names/forget-undo`, { name: el.dataset.name });
          names = null;
          notice = `${r.restored}을(를) 인물 목록에 되돌렸습니다.`;
        });
      case "nameAutoUndo":
        if (armed !== `nameAutoUndo:${id}`) {
          armed = `nameAutoUndo:${id}`;
          return render();
        }
        armed = "";
        return act(async () => {
          const r = await api("POST", `/chats/${chat}/names/auto-undo`, { id });
          names = null;
          notice = `${r.source} → ${r.target} 자동 합침을 되돌렸습니다. 이 짝은 다시 자동으로 합치지 않습니다.${r.kept ? ` 그 뒤에 다시 고친 ${r.kept}곳은 그대로 두었습니다.` : ""}`;
        });
      case "nameUndo":
        if (armed !== "nameUndo") {
          armed = "nameUndo";
          return render();
        }
        armed = "";
        return act(async () => {
          const r = await api("POST", `/chats/${chat}/names/undo`);
          names = null;
          notice = `${r.source} → ${r.target} 바꾸기를 되돌렸습니다.${r.kept ? ` 그 뒤에 다시 고친 ${r.kept}곳은 그대로 두었습니다.` : ""}`;
        });
      case "addRoutine": {
        const row = el.closest(".routine-row");
        const who = root.querySelector('.routine-new [data-f="who"]').value.trim();
        return act(() => api("POST", `/chats/${chat}/routine`, { action: "add", item: { ...readRoutineRow(row), who } }), "생활 기록을 추가했습니다.");
      }
      case "saveRoutine": {
        const row = el.closest(".routine-row");
        const old = (info.routineItems || []).find((r) => r.key === row.dataset.rkey);
        const koBox = row.querySelector('[data-f="textKo"]');
        const koFix = koBox && koBox.value.trim() && koBox.value.trim() !== koBox.dataset.koOld && row.querySelector('[data-f="text"]').value === koBox.dataset.koSrc ? [{ en: koBox.dataset.koSrc, ko: koBox.value.trim() }] : [];
        return act(async () => api("POST", `/chats/${chat}/routine`, { action: "edit", key: row.dataset.rkey, item: { ...await applyKoreanEdits(koFix, readRoutineRow(row)), who: old?.who } }), "생활 기록을 고쳤습니다.");
      }
      case "deleteRoutine": {
        const key = el.closest(".routine-row").dataset.rkey;
        if (armed !== `routine:${key}`) {
          armed = `routine:${key}`;
          return render();
        }
        armed = "";
        return act(() => api("POST", `/chats/${chat}/routine`, { action: "delete", key }), "생활 기록을 지웠습니다.");
      }
      case "recallMark":
        return act(() => api("POST", `/chats/${chat}/recall-prefs`, { id, action: el.dataset.mark }), el.dataset.mark === "pin" ? "중요 표시를 바꿨습니다." : "빼기 표시를 바꿨습니다.");
      case "recallTest": {
        recallTestText = root.querySelector("#recallTestText").value;
        return act(async () => {
          recallTest = await api("POST", `/chats/${chat}/recall-test`, { text: recallTestText });
        }, "회상 시험을 마쳤습니다.");
      }
      case "saveArc": {
        const ed = root.querySelector("#arcEditor");
        const fixes = koreanEditsIn(ed);
        const body = { title: ed.querySelector("#aTitle").value, summary: ed.querySelector("#aSummary").value, turns: ed.querySelector("#aTurns").value.split(`
`), keep: ed.querySelector("#aKeep").value.split(`
`) };
        const aid = ed.dataset.id;
        return act(async () => api("PATCH", `/chats/${chat}/arcs/${encodeURIComponent(aid)}`, await applyKoreanEdits(fixes, body)), "큰 흐름을 저장했습니다.");
      }
      case "saveChapter": {
        const ed = root.querySelector("#chapterEditor");
        const fixes = koreanEditsIn(ed);
        const body = { title: ed.querySelector("#cTitle").value, summary: ed.querySelector("#cSummary").value, turns: ed.querySelector("#cTurns").value.split(`
`), keep: ed.querySelector("#cKeep").value.split(`
`) };
        const cid = ed.dataset.id;
        return act(async () => api("PATCH", `/chats/${chat}/chapters/${encodeURIComponent(cid)}`, await applyKoreanEdits(fixes, body)), "챕터를 저장했습니다.");
      }
      case "saveScene": {
        const fixes = koreanEditsIn(root.querySelector("#sceneEditor"));
        const { id: sid, body } = readScene();
        return act(async () => api("PATCH", `/chats/${chat}/scenes/${encodeURIComponent(sid)}`, await applyKoreanEdits(fixes, body)), "장면을 저장했습니다.");
      }
      case "saveFact": {
        const row = root.querySelector(`[data-fact="${CSS.escape(id)}"]`);
        const unaware = row.querySelector('[data-f="unaware"]');
        const guess = row.querySelector('[data-f="guess"]');
        const knownBy = row.querySelector('[data-f="knownBy"]');
        const fixes = koreanEditsIn(row);
        const body = { text: row.querySelector("textarea").value, ...unaware ? { unaware: unaware.value, guess: guess.value } : {}, ...knownBy ? { knownBy: knownBy.value } : {} };
        return act(async () => api("PATCH", `/chats/${chat}/facts/${encodeURIComponent(id)}`, await applyKoreanEdits(fixes, body)), "사실을 저장했습니다.");
      }
      case "deleteFact":
        if (armed !== `fact:${id}`) {
          armed = `fact:${id}`;
          return render();
        }
        armed = "";
        return act(() => api("DELETE", `/chats/${chat}/facts/${encodeURIComponent(id)}`), "사실을 삭제했습니다.");
      case "editThread": {
        const box = root.querySelector(`[data-thread="${CSS.escape(id)}"]`);
        const fixes = koreanEditsIn(box);
        const body = {};
        for (const f of ["title", "who", "toward", "detail", "latest", "need", "mystery", "unaware", "guess", "dueDate", "dueTime"]) {
          const el = box?.querySelector(`[data-f="${f}"]`);
          if (el)
            body[f] = el.value;
        }
        return act(async () => api("POST", `/chats/${chat}/threads/${encodeURIComponent(id)}/edit`, await applyKoreanEdits(fixes, body)), `${id} 항목을 저장했습니다.`);
      }
      case "reopen":
        return act(() => api("POST", `/chats/${chat}/threads/${encodeURIComponent(id)}/reopen`), `${id} 항목을 다시 열었습니다.`);
      case "closeThread":
        if (armed !== `close:${id}`) {
          armed = `close:${id}`;
          return render();
        }
        armed = "";
        return act(() => api("POST", `/chats/${chat}/threads/${encodeURIComponent(id)}/close`, { how: "직접 닫음" }), `${id} 항목을 닫았습니다.`);
      case "saveEmbedding": {
        const model = root.querySelector("#setEmbedding")?.value.trim() || "";
        const mode = root.querySelector("#setEmbedMode")?.value || "connection";
        return act(async () => {
          const r = await api("POST", "/settings/embedding", { mode, model });
          const st = await api("GET", "/status");
          serverSettings = st.settings;
          serverEmbedding = st.embedding || null;
          if (mode !== "off" && info?.enabled)
            await api("POST", `/chats/${chat}/start`, {}).catch(() => {});
          notice = mode === "off" ? "뜻으로 찾기를 껐습니다." : `임베딩을 연결했습니다: ${r.model} (${r.dimensions}차원). 새로 만들 색인이 있으면 이어서 만듭니다.`;
        });
      }
      case "saveLanguage": {
        const memoryLanguage = root.querySelector("#setMemLang")?.value || "auto";
        const writeLanguage = root.querySelector("#setWriteLang")?.value || "auto";
        const writeChanged = writeLanguage !== (["ko", "en", "zh"].includes(serverSettings?.writeLanguage) ? serverSettings.writeLanguage : "auto");
        const translateConnection = root.querySelector("#setTrConn")?.value || "";
        const translateQuotes = Boolean(root.querySelector("#setTrQuotes")?.checked);
        const autoTranslate = Boolean(root.querySelector("#setAutoTr")?.checked);
        return act(async () => {
          await api("POST", "/settings/language", { memoryLanguage, writeLanguage, translateConnection, translateQuotes, autoTranslate });
          serverSettings = (await api("GET", "/status")).settings;
          if (room)
            info = await api("GET", `/chats/${encodeURIComponent(room)}`).catch(() => info);
        }, writeChanged && (writeLanguage === "en" || writeLanguage === "zh" || writeLanguage === "ko") ? `기억 언어를 저장했습니다. 새 기억부터 ${{ zh: "중국어", en: "영어", ko: "한국어" }[writeLanguage]}로 정리합니다. 이미 정리된 기억은 넣을 때 번역합니다(전부 그 언어로 저장하려면 한눈에 → 처음부터 다시 정리).` : writeChanged ? "기억 언어를 저장했습니다. 새 기억부터 채팅 언어로 정리합니다." : memoryLanguage === "auto" ? "기억 언어를 저장했습니다." : "기억 언어를 저장했습니다. 다시 정리할 필요 없이, 이 방의 기억을 바로 번역해 둡니다.");
      }
      case "routineOnHere": {
        if (!room)
          throw Error("현재 채팅방을 먼저 선택해 주세요.");
        const mode = serverSettings?.routine === false ? "on" : "default";
        return act(() => api("POST", `/chats/${encodeURIComponent(room)}/routine-mode`, { mode }), "이 방에서 최근 생활 기록을 켰습니다. 새 메시지부터 이어서 기록합니다.");
      }
      case "dateFixAdd": {
        const number = root.querySelector("#dateFixNumber")?.value.trim();
        const date = root.querySelector("#dateFixDate")?.value.trim();
        const time = root.querySelector("#dateFixTime")?.value.trim();
        return act(async () => {
          const r = await api("POST", `/chats/${encodeURIComponent(room)}/dates`, { action: "add", number: number ? Number(number) : null, date, time });
          notice = `작중 날짜를 정했습니다.${r.redated ? ` 날짜가 바뀐 장면 ${r.redated}개를 고쳤습니다.` : ""}`;
        });
      }
      case "dateFixRemove":
        return act(async () => {
          const r = await api("POST", `/chats/${encodeURIComponent(room)}/dates`, { action: "remove", id });
          notice = `직접 정한 날짜를 지웠습니다.${r.redated ? ` 날짜가 바뀐 장면 ${r.redated}개를 고쳤습니다.` : ""}`;
        });
      case "saveOrganizePreferences": {
        const npcCoverage = root.querySelector("#setNpcCoverage")?.value, quoteMode = root.querySelector("#setQuoteMode")?.value, detailLevel = root.querySelector("#setDetailLevel")?.value;
        if (!room)
          throw Error("현재 채팅방을 먼저 선택해 주세요.");
        return act(async () => {
          await api("POST", `/chats/${encodeURIComponent(room)}/organize-preferences`, { npcCoverage, quoteMode, detailLevel });
        }, "정리 방식을 저장했습니다. 새로 정리할 내용부터 적용됩니다.");
      }
      case "saveSettings": {
        const connection = root.querySelector("#setConnection")?.value;
        const recall = root.querySelector("#setRecall")?.value;
        const amount = root.querySelector("#setRecallAmount")?.value;
        const length = root.querySelector("#setChapterLength")?.value;
        const style = root.querySelector("#setRecallStyle")?.value;
        const attribution = root.querySelector("#setAttributionCheck")?.value;
        const changes = [];
        if (connection && connection !== (serverSettings?.connection || ""))
          changes.push(["/settings", { connection }]);
        if (recall && recall !== (serverSettings?.recall || "model"))
          changes.push(["/settings/recall", { mode: recall }]);
        if (amount && amount !== (serverSettings?.recallAmount || "normal"))
          changes.push(["/settings/recall-amount", { amount }]);
        if (length && length !== (serverSettings?.chapterLength || "normal"))
          changes.push(["/settings/chapter-length", { length }]);
        if (style && style !== (serverSettings?.recallStyle || "natural"))
          changes.push(["/settings/recall-style", { style }]);
        if (attribution && attribution !== (serverSettings?.attributionCheck || "default"))
          changes.push(["/settings/attribution-check", { mode: attribution }]);
        if (!changes.length) {
          notice = "변경된 설정이 없습니다.";
          return render();
        }
        return act(async () => {
          for (const [path, body] of changes)
            await api("POST", path, body);
          serverSettings = (await api("GET", "/status")).settings;
        }, "설정을 저장했습니다.", { reload: false });
      }
      default:
    }
  }
  function embedMode() {
    const e = serverSettings?.embedding;
    if (e === null)
      return "off";
    return e?.model ? "manual" : "connection";
  }
  async function openSettings() {
    try {
      const [status, list, gone] = await Promise.all([api("GET", "/status"), api("GET", "/api/connections").catch(() => []), api("GET", "/orphans").catch(() => null)]);
      orphans = gone?.orphans || null;
      serverSettings = status.settings;
      serverEmbedding = status.embedding || null;
      connections = (Array.isArray(list) ? list : list?.connections || []).map((c) => ({ id: c.id, name: c.name, model: c.model }));
    } catch (error) {
      lastError = error.message;
    }
    render();
  }
  const LAUNCH_ICON = `<svg class="launch-icon" viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M4 11L4.75 11A2.05 2.05 0 0 0 8.85 11L10.35 11A2.05 2.05 0 0 0 14.45 11L15.95 11A2.05 2.05 0 0 0 20.05 11L21.55 11A2.05 2.05 0 0 0 25.65 11L27.15 11A2.05 2.05 0 0 0 31.25 11L32.75 11A2.05 2.05 0 0 0 36.85 11L38.35 11A2.05 2.05 0 0 0 42.45 11L43.95 11A2.05 2.05 0 0 0 48.05 11L49.55 11A2.05 2.05 0 0 0 53.65 11L55.15 11A2.05 2.05 0 0 0 59.25 11L60 11L60 11.57A2.05 2.05 0 0 0 60 15.68L60 16.82A2.05 2.05 0 0 0 60 20.93L60 22.07A2.05 2.05 0 0 0 60 26.18L60 27.32A2.05 2.05 0 0 0 60 31.43L60 32.58A2.05 2.05 0 0 0 60 36.67L60 37.83A2.05 2.05 0 0 0 60 41.92L60 43.08A2.05 2.05 0 0 0 60 47.17L60 48.33A2.05 2.05 0 0 0 60 52.42L60 53L59.25 53A2.05 2.05 0 0 0 55.15 53L53.65 53A2.05 2.05 0 0 0 49.55 53L48.05 53A2.05 2.05 0 0 0 43.95 53L42.45 53A2.05 2.05 0 0 0 38.35 53L36.85 53A2.05 2.05 0 0 0 32.75 53L31.25 53A2.05 2.05 0 0 0 27.15 53L25.65 53A2.05 2.05 0 0 0 21.55 53L20.05 53A2.05 2.05 0 0 0 15.95 53L14.45 53A2.05 2.05 0 0 0 10.35 53L8.85 53A2.05 2.05 0 0 0 4.75 53L4 53L4 52.42A2.05 2.05 0 0 0 4 48.33L4 47.17A2.05 2.05 0 0 0 4 43.08L4 41.92A2.05 2.05 0 0 0 4 37.83L4 36.67A2.05 2.05 0 0 0 4 32.58L4 31.43A2.05 2.05 0 0 0 4 27.32L4 26.18A2.05 2.05 0 0 0 4 22.07L4 20.93A2.05 2.05 0 0 0 4 16.82L4 15.68A2.05 2.05 0 0 0 4 11.57Z" fill="#f1eee7" stroke="#0000002e" stroke-width=".5"/><rect x="9" y="15.5" width="46" height="33" fill="none" stroke="#141414" stroke-width=".9"/><line x1="43.5" y1="16.5" x2="43.5" y2="47.5" stroke="#141414" stroke-width=".9" stroke-dasharray="1.6 1.6"/><text x="26.2" y="30.3" font-family="Georgia,'Times New Roman',serif" font-weight="700" font-size="6" text-anchor="middle" fill="#141414" letter-spacing=".25">MEMORY</text><text x="26.2" y="38.6" font-family="ui-monospace,Menlo,monospace" font-size="3.4" text-anchor="middle" fill="#141414" letter-spacing=".2">ADMIT ONE</text><path d="M49.3 27.7C49.815999999999995 31.484 49.815999999999995 31.484 53.599999999999994 32C49.815999999999995 32.516 49.815999999999995 32.516 49.3 36.3C48.784 32.516 48.784 32.516 45 32C48.784 31.484 48.784 31.484 49.3 27.7Z" fill="#141414"/></svg>`;
  const LAUNCHER_CSS = `
#memory-module-launcher{position:fixed;right:18px;bottom:122px;z-index:2147483647;width:64px;height:64px;padding:0;margin:0;border:0;border-radius:0;
  background:transparent;box-shadow:none;color:inherit;line-height:0;display:grid;place-items:center;cursor:grab;touch-action:none;
  user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;
  filter:drop-shadow(0 3px 6px #00000038);transition:transform .15s,filter .15s}
#memory-module-launcher:hover{background:transparent;transform:translateY(-2px) rotate(-3deg);filter:drop-shadow(0 6px 9px #00000050)}
#memory-module-launcher:active{background:transparent;transform:scale(.95)}
#memory-module-launcher.dragging{cursor:grabbing;transform:rotate(-5deg) scale(1.06);filter:drop-shadow(0 10px 14px #00000060);transition:none}
#memory-module-launcher:focus-visible{outline:3px solid #aaa7e5;outline-offset:3px}
#memory-module-launcher[data-theme=dark]{filter:drop-shadow(0 3px 7px #000000a0)}
#memory-module-launcher .launch-icon{width:100%;height:100%;display:block;pointer-events:none}
@media(max-width:720px){#memory-module-launcher{width:58px;height:58px}}
`;
  const LAUNCH_POS_KEY = "memory-module-launch-pos";
  function placeLaunch(launch, pos) {
    if (!pos || launch.dataset.exdHidden !== undefined)
      return;
    const w = launch.offsetWidth || 50;
    const h = launch.offsetHeight || 50;
    const x = Math.min(Math.max(pos.x * innerWidth - w / 2, 6), innerWidth - w - 6);
    const y = Math.min(Math.max(pos.y * innerHeight - h / 2, 6), innerHeight - h - 6);
    launch.style.left = `${Math.round(x)}px`;
    launch.style.top = `${Math.round(y)}px`;
    launch.style.right = "auto";
    launch.style.bottom = "auto";
  }
  function makeDraggable(launch) {
    let pos = null;
    try {
      pos = JSON.parse(localStorage.getItem(LAUNCH_POS_KEY) || "null");
    } catch {}
    if (pos && !(pos.x >= 0 && pos.x <= 1 && pos.y >= 0 && pos.y <= 1))
      pos = null;
    placeLaunch(launch, pos);
    let drag = null;
    let moved = false;
    launch.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !e.isTrusted)
        return;
      const r = launch.getBoundingClientRect();
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top };
      moved = false;
      try {
        launch.setPointerCapture(e.pointerId);
      } catch {}
    });
    launch.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id)
        return;
      if (!moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6)
        return;
      if (!moved) {
        moved = true;
        launch.classList.add("dragging");
      }
      const w = launch.offsetWidth;
      const h = launch.offsetHeight;
      pos = { x: (e.clientX - drag.dx + w / 2) / innerWidth, y: (e.clientY - drag.dy + h / 2) / innerHeight };
      placeLaunch(launch, pos);
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id)
        return;
      drag = null;
      launch.classList.remove("dragging");
      if (moved) {
        try {
          localStorage.setItem(LAUNCH_POS_KEY, JSON.stringify(pos));
        } catch {}
      }
    };
    launch.addEventListener("pointerup", end);
    launch.addEventListener("pointercancel", end);
    launch.addEventListener("click", (e) => {
      if (moved) {
        moved = false;
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    }, true);
    addEventListener("resize", () => placeLaunch(launch, pos));
    launch.addEventListener("dblclick", () => {
      pos = null;
      try {
        localStorage.removeItem(LAUNCH_POS_KEY);
      } catch {}
      for (const k of ["left", "top", "right", "bottom"])
        launch.style.removeProperty(k);
    });
  }
  const PANEL_GEO_KEY = "memory-module-panel-geometry";
  const PANEL_MIN_W = 520;
  const PANEL_MIN_H = 360;
  const PANEL_NARROW = 720;
  const PANEL_COMPACT_W = 900;
  function clampPanelGeometry(g, vw, vh) {
    if (!g || ![g.x, g.y, g.w, g.h].every(Number.isFinite) || !(g.w > 0) || !(g.h > 0))
      return null;
    if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw < PANEL_MIN_W || vh < PANEL_MIN_H)
      return null;
    const w = Math.round(Math.min(vw, Math.max(PANEL_MIN_W, g.w)));
    const h = Math.round(Math.min(vh, Math.max(PANEL_MIN_H, g.h)));
    return { x: Math.round(Math.min(Math.max(0, g.x), vw - w)), y: Math.round(Math.min(Math.max(0, g.y), vh - h)), w, h };
  }
  let panelGeo = null;
  function panelViewport() {
    return { vw: window.innerWidth || document.documentElement?.clientWidth || 0, vh: window.innerHeight || document.documentElement?.clientHeight || 0 };
  }
  function panelIsFree() {
    return panelViewport().vw > PANEL_NARROW;
  }
  function loadPanelGeometry() {
    try {
      const g = JSON.parse(localStorage.getItem(PANEL_GEO_KEY) || "null");
      panelGeo = g && typeof g === "object" ? { x: Number(g.x), y: Number(g.y), w: Number(g.w), h: Number(g.h) } : null;
    } catch {
      panelGeo = null;
    }
  }
  function savePanelGeometry() {
    try {
      localStorage.setItem(PANEL_GEO_KEY, JSON.stringify(panelGeo));
    } catch {}
  }
  function applyPanelGeometry() {
    return;
    const panel = root?.querySelector("#panel");
    if (!panel)
      return;
    const { vw, vh } = panelViewport();
    const g = panelIsFree() ? clampPanelGeometry(panelGeo, vw, vh) : null;
    if (g) {
      const w = `min(${g.w}px, 100vw)`;
      const h = `min(${g.h}px, 100vh)`;
      Object.assign(panel.style, { left: `clamp(0px, ${g.x}px, calc(100vw - ${w}))`, top: `clamp(0px, ${g.y}px, calc(100vh - ${h}))`, width: w, height: h, transform: "none" });
    } else {
      for (const k of ["left", "top", "width", "height", "transform"])
        panel.style.removeProperty(k);
    }
    const width = g ? g.w : panel.getBoundingClientRect?.().width || vw;
    if (g)
      panel.setAttribute("data-compact", width < PANEL_COMPACT_W ? "true" : "false");
    else
      panel.removeAttribute?.("data-compact");
  }
  function resetPanelGeometry() {
    panelGeo = null;
    try {
      localStorage.removeItem(PANEL_GEO_KEY);
    } catch {}
    applyPanelGeometry();
  }
  function setupPanelMove() {
    const panel = root.querySelector("#panel");
    loadPanelGeometry();
    let op = null;
    const begin = (mode) => (e) => {
      if (e.button !== 0 || !panelIsFree())
        return;
      if (mode === "move" && e.target.closest?.("button,select,input,textarea,a,label,summary,.room-menu"))
        return;
      const r = panel.getBoundingClientRect();
      op = { mode, id: e.pointerId, sx: e.clientX, sy: e.clientY, g: { x: r.left, y: r.top, w: r.width, h: r.height }, el: e.currentTarget };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {}
      if (mode === "move")
        e.preventDefault();
    };
    const move = (e) => {
      if (!op || e.pointerId !== op.id)
        return;
      const dx = e.clientX - op.sx;
      const dy = e.clientY - op.sy;
      const g = { ...op.g };
      if (op.mode === "move") {
        g.x += dx;
        g.y += dy;
      } else {
        if (op.mode !== "resize-b")
          g.w += dx;
        if (op.mode !== "resize-r")
          g.h += dy;
      }
      const { vw, vh } = panelViewport();
      if (op.mode !== "move") {
        g.w = Math.min(g.w, vw - g.x);
        g.h = Math.min(g.h, vh - g.y);
      }
      panelGeo = clampPanelGeometry(g, vw, vh);
      applyPanelGeometry();
    };
    const end = (e) => {
      if (!op || e.pointerId !== op.id)
        return;
      try {
        op.el.releasePointerCapture?.(op.id);
      } catch {}
      op = null;
      if (panelGeo)
        savePanelGeometry();
    };
    const bind = (el, mode) => {
      if (!el)
        return;
      el.addEventListener("pointerdown", begin(mode));
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", end);
      el.addEventListener("pointercancel", end);
    };
    bind(root.querySelector(".topbar"), "move");
    bind(root.querySelector("#resizeCorner"), "resize");
    bind(root.querySelector("#resizeRight"), "resize-r");
    bind(root.querySelector("#resizeBottom"), "resize-b");
    const refit = () => {
      if (open)
        applyPanelGeometry();
    };
    addEventListener("resize", refit);
    addEventListener("orientationchange", refit);
    window.visualViewport?.addEventListener("resize", refit);
  }
  let launcher = null;
  let onPageKey = null;
  function makeLauncher() {
    document.getElementById("memory-module-launcher")?.remove();
    if (!document.getElementById("memory-module-launcher-style")) {
      const style = document.createElement("style");
      style.id = "memory-module-launcher-style";
      style.textContent = LAUNCHER_CSS;
      (document.head || document.documentElement).append(style);
    }
    const button = document.createElement("button");
    button.type = "button";
    button.id = "memory-module-launcher";
    button.setAttribute("data-drawer-launcher", "");
    button.setAttribute("aria-label", "기억 서재 열기");
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-expanded", "false");
    button.title = "기억 서재 (끌어서 옮길 수 있습니다 · 두 번 누르면 제자리)";
    button.innerHTML = LAUNCH_ICON;
    (document.body || document.documentElement).append(button);
    return button;
  }
  const worldTab = { available: false, gone: false, instance: null, linked: null, linkRoom: "", worlds: null, working: false };
  async function checkWorldTab() {
    if (worldTab.gone)
      return;
    let ok = false;
    try {
      const r = await LV.fetch("/api/world-archive/status", { credentials: "same-origin", cache: "no-store", headers: { "x-marinara-csrf": "1" } });
      ok = r.ok && Boolean((await r.json())?.version);
    } catch {}
    ok = ok && Boolean(globalThis.__memoryWorldPanel?.start);
    const was = worldTab.available;
    worldTab.available = ok;
    if (!ok)
      worldTab.gone = true;
    try {
      if (ok)
        document.documentElement.dataset.memoryWorldTab = "on";
      else
        delete document.documentElement.dataset.memoryWorldTab;
    } catch {}
    if (!ok && tab === "worldarchive")
      tab = "home";
    if (was !== ok)
      render();
  }
  async function loadWorldLinkState() {
    const id = room;
    worldTab.linkRoom = id;
    worldTab.linked = null;
    try {
      const get = async (p) => {
        const r = await LV.fetch(p, { credentials: "same-origin", cache: "no-store", headers: { "x-marinara-csrf": "1" } });
        if (!r.ok)
          throw Error(String(r.status));
        return r.json();
      };
      const r = await get(`/api/world-archive/rooms/${encodeURIComponent(id)}`);
      if (worldTab.linkRoom !== id)
        return;
      worldTab.linked = Boolean(r?.worldId);
      if (!worldTab.linked)
        worldTab.worlds = (await get("/api/world-archive/worlds")).worlds || [];
    } catch (error) {
      worldTab.linked = false;
      worldTab.worlds = worldTab.worlds || [];
    }
    render();
  }
  function worldLinkCard() {
    const worlds = worldTab.worlds || [];
    const opts = worlds.map((w) => `<option value="${esc(w.worldId)}">${esc(w.name)}</option>`).join("");
    return `<div class="paper"><h2>세계관</h2><p class="hint">이 방은 세계관 설정집의 세계관에 연결돼 있지 않습니다. 연결하면 이 칸에서 설정집을 보고 고칠 수 있고, 기억을 정리할 때 설정집 관계를 함께 씁니다.</p>
      ${worlds.length ? `<label>연결할 세계관<select id="worldLinkPick">${opts}</select></label>` : '<p class="hint">아직 세계관이 없습니다. 이 방 이름으로 새 세계관을 만들어 연결합니다.</p>'}
      <div class="buttons"><button class="primary" data-act="worldLinkRoom" ${worldTab.working ? "disabled" : ""}>이 방을 세계관에 연결하기</button></div></div>`;
  }
  async function linkRoomToWorld() {
    const pick = root.querySelector("#worldLinkPick")?.value || "";
    const send = async (method, p, body) => {
      const r = await LV.fetch(p, { method, credentials: "same-origin", cache: "no-store", headers: { "x-marinara-csrf": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok)
        throw Error(d?.error || String(r.status));
      return d;
    };
    let worldId = pick;
    if (!worldId)
      worldId = (await send("POST", "/api/world-archive/worlds", { name: roomLabel(rooms.find((r) => r.id === room) || { id: room }) || "새 세계관" })).worldId;
    await send("PUT", `/api/world-archive/rooms/${encodeURIComponent(room)}`, { worldId });
    worldTab.linked = true;
  }
  function showWorldTab(content) {
    const box = root.querySelector("#worldMount");
    const here = tab === "worldarchive" && worldTab.available;
    if (here && worldTab.linkRoom !== room)
      loadWorldLinkState();
    const panel = here && worldTab.linked === true;
    content.hidden = panel;
    box.hidden = !panel;
    if (here && !panel)
      content.innerHTML = worldTab.linked === false ? worldLinkCard() : '<p class="hint">세계관 연결을 확인하는 중…</p>';
    if (!panel)
      return;
    if (!worldTab.instance) {
      try {
        worldTab.instance = globalThis.__memoryWorldPanel.start(box, { theme });
      } catch (error) {
        box.textContent = `세계관 칸을 열지 못했습니다: ${error?.message || error}`;
      }
    } else
      worldTab.instance.setTheme?.(theme);
    if (!worldTab.railTimer)
      worldTab.railTimer = setInterval(() => {
        if (tab !== "worldarchive" || !root) {
          clearInterval(worldTab.railTimer);
          worldTab.railTimer = null;
          return;
        }
        const el = root.querySelector("#inspector");
        const html = inspector();
        if (el && el.innerHTML !== html)
          el.innerHTML = html;
      }, 1500);
  }
  function openLibrary() {
    if (open || disposed)
      return;
    open = true;
    if (worldTab.available) {
      worldTab.linkRoom = "";
      checkWorldTab();
    }
    const current = activeChatId();
    if (current && current !== room) {
      room = current;
      resetRoomUi();
      store = null;
      storeRoom = "";
      trMap = {};
      trPending = 0;
      searchDraft = searchQuery = "";
      recallTest = null;
    }
    act(refresh, null, { reload: false });
    if (tab === "settings")
      openSettings();
    render();
    applyPanelGeometry();
    launcher?.setAttribute("aria-expanded", "true");
  }
  function closeLibrary() {
    if (!open)
      return;
    open = false;
    clearTimeout(pollTimer);
    render();
    launcher?.setAttribute("aria-expanded", "false");
    if (launcher && launcher.offsetParent !== null && root?.activeElement)
      launcher.focus({ preventScroll: true });
  }
  let selectedButton = null, selectionTimer = null, selectedPending = null;
  function selectionChanged() {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      if (!selectedButton || disposed || open || busy) {
        if (selectedButton)
          selectedButton.hidden = true;
        return;
      }
      const sel = window.getSelection?.();
      if (!sel || sel.isCollapsed || sel.rangeCount !== 1 || !activeChatId()) {
        selectedButton.hidden = true;
        return;
      }
      const range = sel.getRangeAt(0);
      const parts = LV.selectionParts(range);
      const boxes = range.getClientRects(), rect = boxes[boxes.length - 1];
      if (!rect || !parts.length || parts.length > 30 || parts.reduce((n, p) => n + p.text.length, 0) > 50000) {
        selectedButton.hidden = true;
        return;
      }
      selectedPending = { chatId: activeChatId(), parts };
      selectedButton.style.left = Math.max(8, Math.min(window.innerWidth - 150, rect.right - 140)) + "px";
      selectedButton.style.top = Math.max(8, rect.top - 46) + "px";
      selectedButton.hidden = false;
    }, 120);
  }
  function hideSelectedButton() {
    if (selectedButton)
      selectedButton.hidden = true;
  }
  function installSelectionButton() {
    selectedButton = document.createElement("button");
    selectedButton.type = "button";
    selectedButton.textContent = "기억으로 정리";
    selectedButton.hidden = true;
    selectedButton.setAttribute("style", "position:fixed;z-index:2147483647;pointer-events:auto;min-height:44px;min-width:44px;padding:9px 13px;border:1px solid #d4c9bc;border-radius:12px;background:#fffaf3;color:#423b37;font:600 15px sans-serif;box-shadow:0 4px 16px #0003;touch-action:manipulation");
    root.append(selectedButton);
    selectedButton.addEventListener("mousedown", (e) => e.preventDefault());
    selectedButton.addEventListener("touchstart", (e) => e.preventDefault(), { passive: false });
    const save = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const selected = selectedPending;
      selectedPending = null;
      hideSelectedButton();
      if (!selected || busy)
        return;
      if (activeChatId() !== selected.chatId) {
        alert("채팅방이 바뀌었습니다. 다시 선택해 주세요.");
        return;
      }
      room = selected.chatId;
      store = null;
      storeRoom = "";
      tab = "home";
      open = true;
      render();
      act(() => api("POST", `/chats/${encodeURIComponent(selected.chatId)}/selected-memory`, { parts: selected.parts }), "선택한 글을 기억으로 정리했습니다.");
    };
    selectedButton.addEventListener("click", save);
    selectedButton.addEventListener("touchend", save, { passive: false });
    document.addEventListener("selectionchange", selectionChanged);
    window.addEventListener?.("scroll", hideSelectedButton, true);
  }
  function install() {
    const element = document.createElement("div");
    element.id = "memory-module-library";
    root = element.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${UI_CSS}${EXTRA_CSS}${THEME_CSS}${LV.css}</style>
      <div id="backdrop" hidden></div>
      <section id="panel" role="dialog" aria-label="기억 서재" aria-modal="true" hidden>
        <aside class="sidebar"><div class="brand"><span class="logo" aria-hidden="true"><i class="disc"></i><i class="sleeve"></i></span><div>기억 서재<small>MEMORY MODULE</small></div></div>
          <div class="nav-label">YOUR MEMORIES</div>
          <nav>${GROUPS.map(([id, label, i, views]) => `<button data-tab="${views[0]}" data-group-tab="${id}">${icon(i)}<span>${label}</span></button>`).join("")}</nav>
          <div class="side-bottom"><label class="room-switch"><span id="enabledLabel">이 방에서 사용 안 함</span><input id="roomEnabled" type="checkbox" role="switch" aria-label="이 방에서 기억 사용"></label>
            <button data-act="refresh">${icon("refresh")}서버에서 새로고침</button><small>기억 서재 · 기억 모듈판 v${VERSION}</small></div>
        </aside>
        <div class="workspace">
          <header class="topbar"><div class="crumb"><select id="roomSelect" aria-label="채팅방"></select></div>
            <button id="themeToggle" class="theme-toggle" aria-label="화면 밝기 바꾸기"></button>
            <button id="close" class="close" aria-label="기억 서재 닫기" title="닫기">${icon("close")}</button></header>
          <div id="status" role="status"></div><div id="error" hidden></div>
          <main id="content"></main>
          <div id="worldMount" class="world-mount" hidden></div>
        </div>
        <aside class="inspector" id="inspector"></aside>

      </section>`;
    element.setAttribute("style", "position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;display:block!important;");
    LV.mountHost(element);
    root.host.setAttribute("data-theme", theme);
    launcher?.setAttribute("data-theme", theme);
    installSelectionButton();
    checkWorldTab();
    for (const type of ["keydown", "keypress", "keyup"])
      root.addEventListener(type, (e) => e.stopPropagation());
    root.addEventListener("input", (e) => {
      if (e.target.id === "memorySearchInput")
        searchDraft = e.target.value;
      if (e.target.dataset?.setup && setupDraft && setupDraftRoom === room)
        setupDraft[e.target.dataset.setup] = e.target.value;
      if (["nameSource", "nameTarget", "nameDisplay"].includes(e.target.id))
        readNameForm();
      if (["addrFrom", "addrTo", "addrTerm", "addrNote"].includes(e.target.id))
        readAddressForm();
      if (e.target.id === "stateNewName")
        worldForm.person = e.target.value;
      if (e.target.id === "placeNewName")
        worldForm.place = e.target.value;
      if (e.target.id === "keepNewName")
        worldForm.keep = e.target.value;
      if (e.target.id === "keepNewOwner")
        worldForm.keepOwner = e.target.value;
      if (e.target.dataset?.tk)
        readTrackerForm();
      if (e.target.dataset?.sp)
        readScenePicker();
      if (e.target.id === "attributionFilter") {
        attributionFilter = e.target.value;
        for (const el of root.querySelectorAll("[data-at]"))
          el.hidden = attributionHidden(el.dataset.at);
      }
    });
    root.addEventListener("submit", (e) => {
      if (e.target.id !== "memorySearch")
        return;
      e.preventDefault();
      searchDraft = root.querySelector("#memorySearchInput").value;
      searchQuery = searchDraft.trim();
      render();
    });
    launcher = makeLauncher();
    makeDraggable(launcher);
    LV.toggle = () => open ? closeLibrary() : openLibrary();
    launcher.addEventListener("click", LV.toggle);
    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && open && !e.isComposing) {
        e.preventDefault();
        closeLibrary();
      }
    });
    onPageKey = (e) => {
      if (e.key === "Escape" && open && !e.isComposing && !e.defaultPrevented)
        closeLibrary();
    };
    document.addEventListener("keydown", onPageKey);
    window.memoryModuleLibrary = { open: openLibrary, close: closeLibrary, toggle: () => open ? closeLibrary() : openLibrary(), isOpen: () => open, launcher };
    window.dispatchEvent(new CustomEvent("memory-module:ready", { detail: { launcher } }));
    root.querySelector("#close").onclick = () => closeLibrary();
    root.querySelector("#backdrop").onclick = () => closeLibrary();
    root.querySelector("#themeToggle").onclick = () => {
      theme = theme === "dark" ? "light" : "dark";
      try {
        localStorage.setItem("memory-module-theme", theme);
      } catch {}
      render();
    };
    root.querySelector("#roomSelect").onchange = (e) => {
      rememberRoomTab(room, tab);
      room = e.target.value;
      resetRoomUi();
      noteRecentRoom(room);
      tab = roomTab(room) || tab;
      store = null;
      storeRoom = "";
      searchDraft = searchQuery = "";
      recallTest = null;
      selectedScene = "";
      act(() => loadRoom(room), null, { reload: false });
    };
    root.querySelector("#roomEnabled").onchange = (e) => {
      const on = e.target.checked;
      act(() => api("POST", `/chats/${encodeURIComponent(room)}/${on ? "enable" : "disable"}`), on ? "이 방에서 기억을 켰습니다. 처음 켜셨다면 ‘이어서 정리’를 눌러 주세요." : "이 방의 기억 갱신을 껐습니다.");
    };
    root.addEventListener("change", (e) => {
      const speechRow = e.target.closest?.("[data-speech-row]");
      if (speechRow && speechRows) {
        const r = speechRows[Number(speechRow.dataset.speechRow)];
        if (r) {
          if ("speechFrom" in e.target.dataset)
            r.from = Math.max(1, Math.floor(Number(e.target.value) || 1));
          if ("speechMark" in e.target.dataset)
            r.mark = e.target.value;
          if ("speechLang" in e.target.dataset)
            r.lang = e.target.value;
        }
        return render();
      }
      if (e.target.dataset?.pickFact) {
        if (e.target.checked)
          pickedFacts.add(e.target.dataset.pickFact);
        else
          pickedFacts.delete(e.target.dataset.pickFact);
        return render();
      }
      if (e.target.dataset?.pickThread) {
        if (e.target.checked)
          pickedThreads.add(e.target.dataset.pickThread);
        else
          pickedThreads.delete(e.target.dataset.pickThread);
        return render();
      }
      if (e.target.id === "pickAllLedger") {
        for (const t of threadList().filter((x) => x.status === "open" && !x.plan && ledgerMatch(x))) {
          if (e.target.checked)
            pickedThreads.add(t.id);
          else
            pickedThreads.delete(t.id);
        }
        return render();
      }
      if (e.target.id === "searchKind" || e.target.id === "searchWho") {
        if (e.target.id === "searchKind")
          searchKind = e.target.value;
        else
          searchWho = e.target.value;
        return render();
      }
      if (e.target.id === "ledgerWho") {
        ledgerWho = e.target.value;
        return render();
      }
      if (e.target.id === "setNoteLang") {
        const language = e.target.value;
        const chat = room;
        return act(async () => {
          world = await api("POST", `/chats/${encodeURIComponent(chat)}/notebook/language`, { language });
          worldRoom = chat;
        }, "수첩 언어를 저장했습니다. 새로 적는 메모부터 적용됩니다.", { reload: false });
      }
      if (e.target.id === "setRoomWriteLang") {
        const lang = e.target.value;
        const chat = room;
        return act(async () => {
          await api("POST", `/chats/${encodeURIComponent(chat)}/write-language`, { lang });
        }, lang === "follow" ? "이 방은 모든 방 설정을 따릅니다." : "이 방의 기억 정리 언어를 저장했습니다. 새로 정리되는 기억부터 적용됩니다.");
      }
      if (["nameSource", "nameTarget", "nameText"].includes(e.target.id)) {
        readNameForm();
        return render();
      }
      if (e.target.id === "setFont") {
        font = e.target.value === "own" ? "own" : "marinara";
        try {
          localStorage.setItem("memory-module-font", font);
        } catch {}
        return render();
      }
      if (e.target.id === "setRoomMode") {
        const mode = e.target.value === "simulator" ? "simulator" : "character";
        act(() => api("POST", `/chats/${encodeURIComponent(room)}/mode`, { mode }), mode === "simulator" ? "세계 시뮬레이터로 바꿨습니다. 다음 정리부터 적용됩니다." : "캐릭터 RP로 바꿨습니다. 다음 정리부터 적용됩니다.");
      }
      if (e.target.dataset?.groupPick !== undefined || e.target.id === "groupTarget" || e.target.id === "groupText")
        readGroupForm();
      if (e.target.id === "setDatesFromText") {
        const on = e.target.checked;
        act(async () => {
          const r = await api("POST", `/chats/${encodeURIComponent(room)}/dates`, { fromText: on });
          notice = `${on ? "메시지 글에서도 날짜를 읽습니다." : "메시지 글의 날짜는 읽지 않고 트래커와 직접 정한 날짜만 씁니다."}${r.redated ? ` 날짜가 바뀐 장면 ${r.redated}개를 고쳤습니다.` : ""}`;
        });
      }
      if (e.target.id === "setWorldLink") {
        const on = e.target.checked;
        act(() => api("POST", `/chats/${encodeURIComponent(room)}/world-link`, { on }), on ? "설정집 연동을 켰습니다. 다음 정리부터 적용됩니다." : "설정집 연동을 껐습니다. 다음 정리부터 적용됩니다.");
      }
      if (e.target.dataset?.tk && ["type", "scope", "unit"].includes(e.target.dataset.tk)) {
        readTrackerForm();
        return render();
      }
      if (e.target.dataset?.sp === "trackerId") {
        readScenePicker();
        return render();
      }
      if (e.target.dataset?.tkStart) {
        const id = e.target.dataset.tkStart;
        const body = { action: "editStart", id, from: e.target.dataset.from, to: e.target.value };
        act(async () => {
          await api("POST", `/chats/${encodeURIComponent(room)}/trackers`, body);
          if (trackerDraft?.id === id)
            trackerDraft = null;
          world = null;
        }, "시작일을 고쳤습니다.");
      }
      if (e.target.dataset?.featureGlobal) {
        const key = e.target.dataset.featureGlobal;
        const on = e.target.checked;
        const label = (info?.features || []).find((f) => f.key === key)?.label || key;
        act(async () => {
          await api("POST", "/settings/features", { key, on });
          serverSettings = (await api("GET", "/status")).settings;
        }, `${label} 모든 방 기본값을 ${on ? "켰습니다. 기본값을 따르는 방에 바로 적용됩니다." : "껐습니다. 기본값을 따르는 방에서는 쓰지 않습니다(이미 있는 기록은 남아 있습니다)."}`);
      }
      if (e.target.dataset?.attributionRoom) {
        const mode = e.target.value;
        act(() => api("POST", `/chats/${encodeURIComponent(room)}/attribution-check`, { mode }), "이 방의 대사 확인 방식을 저장했습니다. 다음 정리부터 적용됩니다.");
      }
      if (e.target.dataset?.hideTags) {
        const box = e.target.closest(".feature-row");
        const pick = (k) => box.querySelector(`input[data-hide-tags="${k}"]`).value;
        act(() => api("POST", "/api/ext/hide-blocks", { chatId: room, extra: pick("extra"), keep: pick("keep") }), "이 방의 빼고 읽기 태그를 저장했습니다. 다음 정리부터 적용됩니다.");
      }
      if (e.target.dataset?.featureRoom) {
        const key = e.target.dataset.featureRoom;
        const mode = e.target.value;
        const label = (info?.features || []).find((f) => f.key === key)?.label || key;
        act(() => api("POST", `/chats/${encodeURIComponent(room)}/feature-mode`, { key, mode }), `이 방의 ${label} 설정을 저장했습니다.`);
      }
      if (e.target.classList?.contains("ko-edit")) {
        const box = e.target;
        const field = box.closest(".world-field")?.querySelector("input[data-state-field], input[data-place-field], input[data-keep-field]");
        const after = box.value.trim();
        if (!field || !after || after === box.dataset.koOld)
          return;
        (async () => {
          try {
            const r = await api("POST", `/chats/${encodeURIComponent(room)}/translations/back`, { items: [{ en: box.dataset.koSrc, ko: after }] });
            const next = r?.items?.[0]?.en;
            if (!next)
              throw Error("원래 언어로 옮기지 못했습니다. 잠시 뒤 다시 해 주세요.");
            field.value = next;
            field.dispatchEvent(new Event("change", { bubbles: true }));
          } catch (error) {
            lastError = error?.message || String(error);
            render();
          }
        })();
        return;
      }
      if (e.target.dataset?.stateField) {
        const body = { action: "set", name: e.target.dataset.stateName, field: e.target.dataset.stateField, value: e.target.value };
        act(async () => {
          await api("POST", `/chats/${encodeURIComponent(room)}/state`, body);
          world = null;
        }, "고친 항목을 저장했습니다. 이 항목은 자동 기록이 덮어쓰지 않습니다.");
      }
      if (e.target.dataset?.placeField) {
        const field = e.target.dataset.placeField;
        const body = field === "aliases" ? { action: "aliases", id: e.target.dataset.placeId, value: e.target.value } : { action: "set", id: e.target.dataset.placeId, field, value: e.target.value };
        act(async () => {
          await api("POST", `/chats/${encodeURIComponent(room)}/places`, body);
          world = null;
        }, field === "aliases" ? "다른 이름을 저장했습니다." : "고친 항목을 저장했습니다. 이 항목은 자동 기록이 덮어쓰지 않습니다.");
      }
      if (e.target.dataset?.placeMerge) {
        const from = e.target.dataset.placeMerge;
        const into = e.target.value;
        if (!into)
          return;
        act(async () => {
          await api("POST", `/chats/${encodeURIComponent(room)}/places`, { action: "merge", id: from, into });
          world = null;
        }, "두 장소를 하나로 합쳤습니다. 합친 쪽 이름은 다른 이름으로 남습니다.");
      }
      if (e.target.dataset?.keepField) {
        const field = e.target.dataset.keepField;
        const id = e.target.dataset.keepId;
        const body = field === "aliases" ? { action: "aliases", id, value: e.target.value } : { action: "set", id, field, value: e.target.value };
        act(async () => {
          await api("POST", `/chats/${encodeURIComponent(room)}/keepsakes`, body);
          world = null;
        }, field === "aliases" ? "다른 이름을 저장했습니다." : "고친 항목을 저장했습니다. 이 항목은 자동 기록이 덮어쓰지 않습니다.");
      }
      if (e.target.dataset?.keepMerge) {
        const from = e.target.dataset.keepMerge;
        const into = e.target.value;
        if (!into)
          return;
        act(async () => {
          await api("POST", `/chats/${encodeURIComponent(room)}/keepsakes`, { action: "merge", id: from, into });
          world = null;
        }, "두 물건을 하나로 합쳤습니다. 합친 쪽 이름은 다른 이름으로 남습니다.");
      }
      if (e.target.dataset?.addressUse) {
        const id = e.target.dataset.addressUse;
        const on = e.target.checked;
        act(async () => {
          await api("POST", `/chats/${encodeURIComponent(room)}/address`, { action: "toggle", id, on });
          names = null;
        }, on ? "이 호칭을 대사 확인에 쓰도록 했습니다." : "이 호칭을 대사 확인에 쓰지 않도록 했습니다.");
      }
      if (e.target.id === "setBackupVectors") {
        backupVectors = e.target.checked;
        return render();
      }
      if (e.target.id === "restoreCross") {
        if (restorePreview)
          restorePreview.cross = e.target.checked;
        armed = "";
        return render();
      }
      if (e.target.id === "restoreFile") {
        const file = e.target.files?.[0];
        const from = room;
        e.target.value = "";
        if (!file)
          return;
        armed = "";
        act(async () => {
          restorePreview = null;
          if (file.size > 50 * 1024 * 1024)
            throw Error("백업 파일이 너무 큽니다(최대 50MB).");
          let doc;
          try {
            doc = JSON.parse(await file.text());
          } catch {
            throw Error("백업 파일을 읽지 못했습니다. 기억 서재에서 내려받은 .json 파일인지 확인해 주세요.");
          }
          const data = await api("POST", `/chats/${encodeURIComponent(from)}/restore/preview`, { backup: doc });
          restorePreview = { room: from, doc, data, cross: false };
        }, "백업을 확인했습니다. 아래 내용을 보시고 불러올지 정해 주세요.", { reload: false });
      }
      if (e.target.id === "setWindow") {
        const window2 = Number(e.target.value);
        act(async () => {
          if (!Number.isInteger(window2) || window2 <= 0)
            throw Error("창 크기는 1 이상의 정수로 적어 주세요.");
          await api("POST", "/api/ext/settings", { window: window2 });
          serverSettings = (await api("GET", "/status")).settings;
        }, "루미버스 메시지 제한이 꺼져 있을 때 쓸 창 크기를 저장했습니다.");
        return;
      }
      if (["setWriteLang", "setMemLang", "setTrConn", "setTrQuotes"].includes(e.target.id)) {
        handle("saveLanguage");
        return;
      }
      const instant = { setConnection: ["/settings", "connection", "기억 정리에 쓸 연결을 저장했습니다."], setRecall: ["/settings/recall", "mode", "회상 방식을 저장했습니다."], setRecallAmount: ["/settings/recall-amount", "amount", "회상 양을 저장했습니다."], setChapterLength: ["/settings/chapter-length", "length", "지난 이야기 흐름 길이를 저장했습니다."], setRecallStyle: ["/settings/recall-style", "style", "기억을 드러내는 정도를 저장했습니다."] }[e.target.id];
      if (instant && e.target.value) {
        const value = e.target.value;
        act(async () => {
          await api("POST", instant[0], { [instant[1]]: value });
          serverSettings = (await api("GET", "/status")).settings;
        }, instant[2]);
      }
    });
    root.addEventListener("click", (e) => {
      const link = e.target.closest("a.record-link");
      if (link) {
        e.preventDefault();
        armed = "";
        if (link.dataset.gotoScene) {
          selectedScene = link.dataset.gotoScene;
          selectedGroup = null;
          tab = "scenes";
          root.querySelector("#content").scrollTop = 0;
        } else if (link.dataset.gotoChapter) {
          selectedGroup = link.dataset.gotoChapter;
          selectedScene = selectedArc = "";
          tab = "scenes";
          root.querySelector("#content").scrollTop = 0;
        } else if (link.dataset.gotoArc) {
          selectedArc = link.dataset.gotoArc;
          tab = "scenes";
          root.querySelector("#content").scrollTop = 0;
        } else if (link.dataset.gotoThread) {
          tab = "ledger";
          focus = { kind: "thread", id: link.dataset.gotoThread };
        } else if (link.dataset.gotoFact) {
          tab = "facts";
          focus = { kind: "fact", id: link.dataset.gotoFact };
        }
        ensureScenes();
        return render();
      }
      const n = e.target.closest("button");
      if (n?.dataset.act === "clearSearch") {
        searchDraft = searchQuery = "";
        render();
        root.querySelector("#memorySearchInput")?.focus();
        return;
      }
      if (!n || busy)
        return;
      if (n.dataset.act === "selectPerson") {
        selectedPerson = n.dataset.id || "";
        return render();
      }
      if (n.dataset.tab) {
        tab = n.dataset.tab;
        armed = "";
        if (tab === "settings")
          openSettings();
        ensureScenes();
        ensureNames();
        ensureWorld();
        ensureConflicts();
        ensureRecallReport();
        return render();
      }
      if (n.dataset.group !== undefined) {
        selectedGroup = n.dataset.group;
        selectedScene = "";
        selectedArc = "";
        return render();
      }
      if (n.dataset.arc !== undefined) {
        selectedArc = selectedArc === n.dataset.arc ? "" : n.dataset.arc;
        return render();
      }
      if (n.dataset.scene) {
        selectedScene = n.dataset.scene;
        if (n.dataset.goto)
          tab = "scenes";
        return render();
      }
      if (n.dataset.act)
        handle(n.dataset.act, n);
    });
    root.addEventListener("toggle", (e) => {
      const key = e.target?.dataset?.list;
      if (key)
        e.target.open ? openLists.add(key) : openLists.delete(key);
      if (key === "attrlog" && e.target.open)
        ensureLazyParts();
    }, true);
    root.addEventListener("change", (e) => {
      if (e.target.id === "setEnabled") {
        const side = root.querySelector("#roomEnabled");
        side.checked = e.target.checked;
        side.onchange({ target: side });
      }
    });
  }
  const EXTRA_CSS = `
.world-mount{display:block;height:calc(100% - 8px);min-height:560px;overflow:hidden}.world-mount[hidden]{display:none!important}#content[hidden]{display:none!important}
    .memory-search{margin-bottom:18px}.memory-search input{flex:1;min-width:120px}.memory-search .buttons{flex-wrap:wrap}
    #launch{position:fixed;right:18px;bottom:122px;width:64px;height:64px;padding:0;border:0;border-radius:0;place-items:center;color:inherit;
      background:transparent!important;box-shadow:none!important;filter:drop-shadow(0 3px 5px #00000040);transition:transform .18s,filter .18s}
    #launch:not(:disabled):hover{background:transparent;transform:translateY(-2px) rotate(-3deg);filter:drop-shadow(0 6px 9px #00000050)}
    #launch:not(:disabled):active{background:transparent;transform:scale(.95)}
    #launch.dragging{transform:rotate(-5deg) scale(1.06);filter:drop-shadow(0 10px 14px #00000060)}
    #launch .launch-icon{width:64px;height:64px;display:block}
    :host([data-theme=dark]) #launch,:host([data-theme=dark]) #launch:not(:disabled):hover{background:transparent;filter:drop-shadow(0 3px 7px #000000a0)}
    #roomSelect{max-width:min(360px,100%);font-size:12px;padding:7px 10px;border-radius:10px}
    .fact-row{border-top:1px solid var(--im-line);padding:10px 0}.fact-row:first-of-type{border-top:0}.fact-row label{margin:0 0 6px}
    .fact-row textarea{min-height:64px}
    #eventEditor article,#recEditor article{background:var(--im-field);padding:14px;border:1px solid var(--im-line);border-radius:12px;margin:12px 0}
    .metric-row{flex-wrap:wrap}.metric{min-width:120px}
    pre{max-height:none}
    @media(max-width:720px){.metric{min-width:calc(50% - 6px)}#launch{width:58px;height:58px}#launch .launch-icon{width:58px;height:58px}}
  `;
  function cleanup() {
    disposed = true;
    clearTimeout(selectionTimer);
    document.removeEventListener("selectionchange", selectionChanged);
    window.removeEventListener?.("scroll", hideSelectedButton, true);
    selectedButton?.remove();
    clearTimeout(pollTimer);
    root?.host?.remove();
    launcher?.remove();
    document.getElementById("memory-module-launcher-style")?.remove();
    if (onPageKey)
      document.removeEventListener("keydown", onPageKey);
    if (window.memoryModuleLibrary?.launcher === launcher)
      delete window.memoryModuleLibrary;
  }
  (() => {
    const fetch = (input, init) => LV.fetch(input, init);
    const localStorage2 = { getItem: (k) => k === "marinara-active-chat-id" ? LV.activeChatId() || null : globalThis.localStorage.getItem(k), setItem: (k, v) => {
      if (k !== "marinara-active-chat-id")
        globalThis.localStorage.setItem(k, v);
    }, removeItem: (k) => {
      if (k !== "marinara-active-chat-id")
        globalThis.localStorage.removeItem(k);
    } };
    const __WORLD_ARCHIVE_EMBEDDED__ = true;
    (() => {
      const EMBEDDED = typeof __WORLD_ARCHIVE_EMBEDDED__ !== "undefined" && __WORLD_ARCHIVE_EMBEDDED__ === true;
      if (!EMBEDDED && document.getElementById("marinara-world-archive-root"))
        return;
      const VERSION = "0.8.4-beta";
      const PANEL_CONTRACT = 2;
      const UPDATE_MSG = "세계관 칸을 쓰려면 기억 서재(또는 설정집)를 업데이트해 주세요. 지금은 보기만 할 수 있습니다.";
      const BASE = "/api/world-archive";
      const GRAIN = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .09 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")`;
      const STAMP = "M4 11L4.75 11A2.05 2.05 0 0 0 8.85 11L10.35 11A2.05 2.05 0 0 0 14.45 11L15.95 11A2.05 2.05 0 0 0 20.05 11L21.55 11A2.05 2.05 0 0 0 25.65 11L27.15 11A2.05 2.05 0 0 0 31.25 11L32.75 11A2.05 2.05 0 0 0 36.85 11L38.35 11A2.05 2.05 0 0 0 42.45 11L43.95 11A2.05 2.05 0 0 0 48.05 11L49.55 11A2.05 2.05 0 0 0 53.65 11L55.15 11A2.05 2.05 0 0 0 59.25 11L60 11L60 11.57A2.05 2.05 0 0 0 60 15.68L60 16.82A2.05 2.05 0 0 0 60 20.93L60 22.07A2.05 2.05 0 0 0 60 26.18L60 27.32A2.05 2.05 0 0 0 60 31.43L60 32.58A2.05 2.05 0 0 0 60 36.67L60 37.83A2.05 2.05 0 0 0 60 41.92L60 43.08A2.05 2.05 0 0 0 60 47.17L60 48.33A2.05 2.05 0 0 0 60 52.42L60 53L59.25 53A2.05 2.05 0 0 0 55.15 53L53.65 53A2.05 2.05 0 0 0 49.55 53L48.05 53A2.05 2.05 0 0 0 43.95 53L42.45 53A2.05 2.05 0 0 0 38.35 53L36.85 53A2.05 2.05 0 0 0 32.75 53L31.25 53A2.05 2.05 0 0 0 27.15 53L25.65 53A2.05 2.05 0 0 0 21.55 53L20.05 53A2.05 2.05 0 0 0 15.95 53L14.45 53A2.05 2.05 0 0 0 10.35 53L8.85 53A2.05 2.05 0 0 0 4.75 53L4 53L4 52.42A2.05 2.05 0 0 0 4 48.33L4 47.17A2.05 2.05 0 0 0 4 43.08L4 41.92A2.05 2.05 0 0 0 4 37.83L4 36.67A2.05 2.05 0 0 0 4 32.58L4 31.43A2.05 2.05 0 0 0 4 27.32L4 26.18A2.05 2.05 0 0 0 4 22.07L4 20.93A2.05 2.05 0 0 0 4 16.82L4 15.68A2.05 2.05 0 0 0 4 11.57Z";
      const KINDS = [
        { type: "person", label: "인물", en: "PEOPLE", icon: "person", hint: "이 세계에 사는 사람들. 외형·성격 같은 기본 정보와, 사건으로 바뀐 「지금 상태」를 따로 적어 둡니다." },
        { type: "place", label: "장소", en: "PLACES", icon: "place", hint: "건물, 방, 숲, 도시. 고정된 구조와 출입구·연결을 적어 둡니다. 누가 잠깐 들른 일은 여기가 아니라 기억 쪽에 남습니다." },
        { type: "group", label: "집단", en: "GROUPS", icon: "group", hint: "가문, 학교, 기숙사, 동아리, 조직. 구성원과 위계를 적어 둡니다." },
        { type: "rule", label: "규칙", en: "RULES", icon: "rule", hint: "법, 제도, 관례, 금기, 학교 규칙처럼 지켜야 하는 것. 내용은 메모 칸에 적어 주세요." },
        { type: "system", label: "시스템", en: "SYSTEMS", icon: "gear", hint: "마법, 능력, 경제, 점수처럼 이 세계가 돌아가는 원리. 작동 방식과 제약·대가를 적어 둡니다." },
        { type: "schedule", label: "일정", en: "SCHEDULE", icon: "calendar", hint: "수업 시간표, 반복 행사, 정기 활동. 언제·어디서·누가를 적어 둡니다." },
        { type: "history", label: "역사", en: "HISTORY", icon: "book", hint: "이야기가 시작되기 전의 일과 세계관 연혁. 시기·장소·관련 인물과 결과를 적어 둡니다. 이야기 안에서 지금 일어나는 일은 기억 쪽에 남습니다." },
        { type: "custom", label: "기타", en: "MISC", icon: "star", hint: "어디에도 안 맞는 이 세계만의 설정. 필요한 칸은 「칸 추가」로 만들 수 있습니다." }
      ];
      const KIND = Object.fromEntries(KINDS.map((k) => [k.type, k]));
      const ICONS = {
        overview: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17M3.5 12h17" stroke-dasharray="1.6 2"/><path d="M12 8.6l.9 2.5 2.5.9-2.5.9-.9 2.5-.9-2.5-2.5-.9 2.5-.9z"/>',
        person: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.8 3.6-5.6 7-5.6s6.2 1.8 7 5.6"/>',
        place: '<path d="M4 20h16M6 20V9l6-4.5L18 9v11"/><path d="M10 20v-5h4v5"/>',
        group: '<circle cx="9" cy="9" r="3"/><circle cx="16.5" cy="10" r="2.4"/><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6M14.6 14.6c2.5-.3 4.6 1 5.4 3.9"/>',
        rule: '<path d="M7 3.5h10v17H7z"/><path d="M10 8h4M10 11.5h4M10 15h2.5"/>',
        gear: '<path d="M17.7 9.9L20 10.1v3.8l-2.3.2-.1.4 1.4 1.8-2.7 2.7-1.8-1.4-.4.1-.2 2.3h-3.8l-.2-2.3-.4-.1-1.8 1.4L5 16.3l1.4-1.8-.1-.4L4 13.9v-3.8l2.3-.2.1-.4L5 7.7 7.7 5l1.8 1.4.4-.1.2-2.3h3.8l.2 2.3.4.1L16.3 5 19 7.7l-1.4 1.8z"/><circle cx="12" cy="12" r="2.6"/>',
        book: '<path d="M12 6.8C10 5.3 7.2 4.9 4 5.3v13c3.2-.4 6 0 8 1.5 2-1.5 4.8-1.9 8-1.5v-13c-3.2-.4-6 0-8 1.5zM12 6.8v13"/>',
        calendar: '<rect x="4" y="5.5" width="16" height="14.5" rx="1"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>',
        star: '<path d="M12 4l1.8 6.2L20 12l-6.2 1.8L12 20l-1.8-6.2L4 12l6.2-1.8z"/>',
        world: '<circle cx="12" cy="12" r="8.5"/><ellipse cx="12" cy="12" rx="3.6" ry="8.5"/><path d="M3.8 9h16.4M3.8 15h16.4"/>',
        close: '<path d="m6 6 12 12M18 6 6 18"/>',
        sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
        moon: '<path d="M20 14.2A8 8 0 0 1 9.8 4 8 8 0 1 0 20 14.2z"/>',
        search: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>',
        back: '<path d="M14.5 6 8.5 12l6 6"/>',
        score: '<path d="M5 20V11M12 20V5M19 20v-6"/><path d="M3.5 20h17" opacity=".5"/>',
        log: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/><path d="M3.5 12h2M18.5 12h2" opacity=".5"/>'
      };
      const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ""}</svg>`;
      const LAUNCH_ICON = `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="${STAMP}" fill="#f1eee7" stroke="#0000002e" stroke-width=".5"/><rect x="9" y="15.5" width="46" height="33" fill="none" stroke="#141414" stroke-width=".9"/><line x1="43.5" y1="16.5" x2="43.5" y2="47.5" stroke="#141414" stroke-width=".9" stroke-dasharray="1.6 1.6"/><text x="26.2" y="29.6" font-family="Georgia,'Times New Roman',serif" font-weight="700" font-size="6.4" text-anchor="middle" fill="#141414" letter-spacing=".3">WORLD</text><text x="26.2" y="37.8" font-family="ui-monospace,Menlo,monospace" font-size="3.4" text-anchor="middle" fill="#141414" letter-spacing=".25">ARCHIVE</text><circle cx="49.3" cy="32" r="3.9" fill="none" stroke="#141414" stroke-width=".55" stroke-dasharray=".9 .9"/><path d="M49.3 28.9l.55 2.55 2.55.55-2.55.55-.55 2.55-.55-2.55-2.55-.55 2.55-.55z" fill="#141414"/></svg>`;
      const BRAND = `<svg class="brand-mark" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="21" fill="none" stroke="currentColor" stroke-width="1"/><circle cx="24" cy="24" r="14.5" fill="none" stroke="currentColor" stroke-width=".8" stroke-dasharray="1.4 2.2"/><path d="M24 2v44M2 24h44" stroke="currentColor" stroke-width=".5" opacity=".55"/><path d="M24 14.5l2 7.5 7.5 2-7.5 2-2 7.5-2-7.5-7.5-2 7.5-2z" fill="currentColor"/><circle cx="37" cy="12" r="1.1" fill="currentColor"/><circle cx="11" cy="35" r=".8" fill="currentColor"/><circle cx="35.5" cy="36.5" r=".6" fill="currentColor"/></svg>`;
      const CSS2 = `
:host{all:initial;--wa-ink:#151515;--wa-paper:#f4f1ea;--wa-paper2:#ebe7dd;--wa-muted:#6d685f;--wa-line:#15151526;--wa-field:#faf8f3;--wa-field-line:#1515153a;--wa-soft:#e4dfd3;--wa-side:#151515;--wa-side-ink:#ece8df;
  --wa-serif:var(--font-y2k,"Gowun Batang","Nanum Myeongjo","Noto Serif KR",Georgia,serif);--wa-mono:ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace;
  --wa-sans:var(--font-y2k,"Pretendard","Noto Sans KR",-apple-system,system-ui,sans-serif);--wa-grain:${GRAIN};
  font:14px/1.65 var(--wa-sans);color:var(--wa-ink)}
:host([data-theme=dark]){--wa-ink:#ece8df;--wa-paper:#1b1a18;--wa-paper2:#131312;--wa-muted:#a39d92;--wa-line:#ece8df2b;--wa-field:#222120;--wa-field-line:#ece8df40;--wa-soft:#2a2826;--wa-side:#0c0c0b}
*{box-sizing:border-box}[hidden]{display:none!important}
button,input,select,textarea{font:inherit;color:inherit}
button{cursor:pointer;border:1.5px solid var(--wa-ink);background:transparent;border-radius:3px;padding:8px 14px;transition:background .15s,transform .15s}
button:hover{background:var(--wa-soft)}button:disabled{opacity:.45;cursor:default}
button.primary{background:var(--wa-ink);color:var(--wa-paper);font-weight:700}
button.primary:hover{background:#000}:host([data-theme=dark]) button.primary:hover{background:#fff}
button.quiet{border-color:transparent;color:var(--wa-muted);padding:6px 8px}button.quiet:hover{color:var(--wa-ink);background:transparent;text-decoration:underline}
button.danger{color:#a3321f;border-color:#a3321f}:host([data-theme=dark]) button.danger{color:#f0a18f;border-color:#f0a18f}
:focus-visible{outline:3px solid #8fa3c9;outline-offset:2px}
.icon{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
input,select,textarea{width:100%;border-radius:3px;background:var(--wa-field);border:1px solid var(--wa-field-line);padding:9px 11px;line-height:1.55;font-size:15px}
textarea{min-height:84px;resize:vertical}
label.f{display:block;font:700 14px/1.45 var(--wa-serif);letter-spacing:0;color:var(--wa-ink);margin:16px 0 6px}
label.f em{display:block;font:12.5px/1.5 var(--wa-sans);letter-spacing:0;font-style:normal;color:var(--wa-muted);margin:2px 0 0}
.c-line{margin:6px 0 0;font:600 13.5px/1.5 var(--wa-serif);color:var(--wa-ink)}
.c-two{margin:6px 0 0;font-size:13px;line-height:1.55;color:var(--wa-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.c-hid{display:flex;flex-wrap:wrap;gap:5px;margin-top:10px}
.hid-cap{display:inline-block;margin-left:8px;font:12px/1.5 var(--wa-sans);color:var(--wa-muted);border:1px dashed var(--wa-muted);border-radius:999px;padding:0 9px;vertical-align:middle}.c-hid .hid-cap{margin-left:0}
.list-bar{margin:4px 0 16px}.bar-gap{flex:0 0 14px}
h3.grp{font:700 16px/1.4 var(--wa-serif);margin:22px 0 10px;display:flex;align-items:baseline;gap:8px}h3.grp small{font:12px var(--wa-sans);color:var(--wa-muted)}
.fact-caps{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 10px}
.fact-cap{display:inline-flex;align-items:baseline;gap:7px;border:1.2px solid var(--wa-ink);border-radius:999px;padding:4px 13px;font:600 14px/1.45 var(--wa-serif);background:transparent;color:var(--wa-ink)}.fact-cap small{font:12px var(--wa-sans);color:var(--wa-muted);font-weight:400}button.fact-cap{cursor:pointer}
.rel-caps{display:flex;flex-wrap:wrap;gap:8px}.rel-cap{border:1px solid var(--wa-line);border-radius:999px;padding:4px 12px;background:transparent;color:var(--wa-ink);font:13.5px/1.45 var(--wa-sans);cursor:pointer;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}.rel-cap b{font-family:var(--wa-serif)}.rel-cap small{color:var(--wa-muted);font-size:12px}.rel-cap .note-dot{font-style:normal;color:var(--wa-muted);margin-left:4px}
small.was,.past.was{color:#2f5fa8}
.hid-toggle{display:inline-flex;align-items:center;gap:6px;margin:6px 0 0;font:12.5px var(--wa-sans);color:var(--wa-muted);border:1px dashed var(--wa-line);border-radius:999px;padding:2px 10px}.hid-toggle input{width:auto;margin:0}
.rel-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px 0;border-bottom:1px dashed var(--wa-line)}.rel-row span{flex:1;min-width:180px}.rel-row select{width:auto;max-width:220px;padding:5px 8px}.rel-row.add{border-bottom:0}
.cal-form input{max-width:200px}
.caps{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 8px}.caps button{border:1px solid var(--wa-line);border-radius:999px;padding:5px 13px;background:transparent;font:14px/1.4 var(--wa-serif);color:var(--wa-ink);cursor:pointer}.caps button.on{background:var(--wa-ink);color:var(--wa-paper);border-color:var(--wa-ink)}
.budget-now{margin:4px 0 0;font-size:13px}.budget-now b{color:#a33a2a;font-weight:600}
.ko{font-family:var(--wa-serif)!important;letter-spacing:0!important;text-transform:none!important}
.ko.lab{font-weight:700!important;font-size:14px!important;line-height:1.45!important;color:var(--wa-ink)!important;opacity:1!important}
.ko.sm{font-size:12.5px!important;line-height:1.5!important}

#launch{position:fixed;right:18px;bottom:196px;z-index:2147483600;width:64px;height:64px;padding:0;border:0;background:transparent;filter:drop-shadow(0 3px 6px #0005);transition:transform .2s}
#launch:hover{background:transparent;transform:translateY(-2px) rotate(3deg)}
#launch svg{width:100%;height:100%;display:block}
@media(max-width:720px){#launch{width:58px;height:58px;bottom:186px}}
#backdrop{position:fixed;inset:0;z-index:2147483601;background:#0a0a0a8c;backdrop-filter:grayscale(1)}
#panel{position:fixed;z-index:2147483602;left:50%;top:50%;transform:translate(-50%,-50%);width:min(1280px,96vw);height:min(880px,92vh);
  display:grid;grid-template-columns:200px minmax(0,1fr) 248px;background:var(--wa-grain),var(--wa-paper);color:var(--wa-ink);border:1.5px solid var(--wa-ink);border-radius:6px;box-shadow:0 30px 90px #0007;overflow:hidden}

.side{position:relative;display:flex;flex-direction:column;padding:28px 16px 18px;background:var(--wa-grain),var(--wa-side);color:var(--wa-side-ink);min-width:0}
.side:after{content:"";position:absolute;top:10px;bottom:10px;right:-1px;border-right:2px dashed #ece8df55;pointer-events:none}
.brand{display:flex;align-items:center;gap:10px;padding:0 6px 26px}
.brand-mark{width:44px;height:44px;flex:none;color:var(--wa-side-ink)}
.brand b{display:block;font:700 18px/1.2 var(--wa-serif);letter-spacing:-.5px}
.brand small{display:block;font:7.5px/1.8 var(--wa-mono);letter-spacing:2.4px;color:#ece8df99;white-space:nowrap}
.nav-label{font:9px var(--wa-mono);letter-spacing:3px;color:#ece8df80;padding:6px 12px 10px}
nav{display:flex;flex-direction:column;gap:4px}
nav button{display:flex;align-items:center;gap:11px;width:100%;text-align:left;border:1px solid transparent;color:#ece8dfcc;padding:10px 12px;font-size:13px}
nav button:hover{background:#ece8df14;color:#fff}
nav button .n{margin-left:auto;font:10px var(--wa-mono);opacity:.6}
nav button.on{background:#ece8df;color:#151515;font-weight:700;
  -webkit-mask:radial-gradient(circle at 0 50%,#0000 6px,#000 6.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% 50%,#0000 6px,#000 6.5px) right/51% 100% no-repeat;
  mask:radial-gradient(circle at 0 50%,#0000 6px,#000 6.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% 50%,#0000 6px,#000 6.5px) right/51% 100% no-repeat}
.side-bottom{margin-top:auto;padding-top:20px;display:grid;gap:8px}
.side-bottom button{display:flex;align-items:center;gap:8px;border:1px solid #ece8df55;color:var(--wa-side-ink);font-size:12px}
.side-bottom button:hover{background:#ece8df14}
.side-bottom small{font:9.5px var(--wa-mono);color:#ece8df80;letter-spacing:.5px;padding:0 4px}

.work{display:flex;flex-direction:column;min-width:0;min-height:0}
.top{display:flex;align-items:center;gap:12px;padding:18px 28px;border-bottom:1.5px solid var(--wa-ink)}
.top select{max-width:340px}
.top .grow{flex:1}
.round{width:42px;height:42px;padding:0;border-radius:50%!important;display:grid;place-items:center;border:1px solid var(--wa-ink)}
main{flex:1;overflow:auto;padding:30px 30px 60px}
.eyebrow{display:flex;align-items:center;gap:10px;font:10.5px var(--wa-mono);letter-spacing:3px;opacity:.75;margin:0 0 8px}
.eyebrow:after{content:"";flex:1;max-width:220px;border-top:1px dashed currentColor;opacity:.6}
h1{font:800 28px/1.3 var(--wa-serif);letter-spacing:-.5px;margin:0 0 10px;overflow-wrap:anywhere}
h2{font:700 17px/1.4 var(--wa-serif);margin:0 0 10px}
.intro{color:var(--wa-muted);margin:0 0 22px;max-width:760px;text-align:justify;white-space:pre-wrap}
.msg{font-size:13px;margin:0 0 16px;padding:9px 13px;border:1.5px dashed currentColor;border-radius:3px;white-space:pre-wrap}
.msg.bad{color:#a3321f}:host([data-theme=dark]) .msg.bad{color:#f0a18f}
.paper{background:var(--wa-grain),var(--wa-paper);border:1.5px solid var(--wa-ink);border-radius:4px;box-shadow:4px 4px 0 var(--wa-ink);padding:20px 22px;margin:0 4px 22px 0}
.paper .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.sub{color:var(--wa-muted);font-size:12.5px}
.pill{display:inline-block;font:10px/1.6 var(--wa-mono);letter-spacing:1.5px;text-transform:uppercase;border:1px solid var(--wa-ink);border-radius:2px;padding:1px 7px;transform:rotate(-2deg);white-space:nowrap}
pre{white-space:pre-wrap;word-break:break-word;font:12.5px/1.65 var(--wa-mono);margin:12px 0 0;max-height:340px;overflow:auto;background:var(--wa-field);border:1px dashed var(--wa-field-line);border-radius:3px;padding:14px}

/* admission stubs */
.stubs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:0 0 24px}
.stub{position:relative;text-align:left;background:var(--wa-grain),var(--wa-paper);border:0;border-radius:0;padding:16px 16px 26px;outline:1.5px solid var(--wa-ink);outline-offset:-6px;filter:drop-shadow(0 2px 3px #0002);
  -webkit-mask:radial-gradient(circle at 0 50%,#0000 7px,#000 7.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% 50%,#0000 7px,#000 7.5px) right/51% 100% no-repeat;
  mask:radial-gradient(circle at 0 50%,#0000 7px,#000 7.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% 50%,#0000 7px,#000 7.5px) right/51% 100% no-repeat}
.stub:hover{background:var(--wa-grain),var(--wa-soft)}
.stub:after{content:"";position:absolute;left:14px;right:14px;bottom:10px;height:7px;opacity:.35;background:repeating-linear-gradient(90deg,currentColor 0 1px,#0000 1px 3px,currentColor 3px 5px,#0000 5px 7px)}
.stub strong{display:block;font:800 26px/1.2 var(--wa-serif)}
.stub small{font-size:11.5px;color:var(--wa-muted)}

/* entity cards */
.toolbar{display:flex;gap:10px;align-items:center;margin:0 0 18px}
.search{position:relative;flex:1;max-width:360px}
.search input{padding-left:36px}
.search .icon{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:var(--wa-muted)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:18px;padding:0 4px 4px 0}
.card{position:relative;display:flex;flex-direction:column;justify-content:flex-start;align-items:stretch;width:100%;text-align:left;padding:16px 18px 14px;background:var(--wa-grain),var(--wa-paper);border:1.5px solid var(--wa-ink);border-radius:4px;box-shadow:3px 3px 0 var(--wa-ink)}
.card:hover{background:var(--wa-grain),var(--wa-paper);transform:translate(-1px,-1px);box-shadow:4px 4px 0 var(--wa-ink)}
.card .nm{font:700 17px/1.35 var(--wa-serif);padding-right:48px;overflow-wrap:anywhere}
.card .al{font:10.5px/1.5 var(--wa-mono);color:var(--wa-muted);letter-spacing:.3px;margin-top:2px;overflow-wrap:anywhere}
.card .pin{position:absolute;right:12px;top:14px}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 0}
.chip{font-size:11.5px;line-height:1.5;padding:2px 10px;border:1px solid var(--wa-ink);border-radius:999px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chip:nth-child(even){border-radius:2px}
.fact .past,.sec .past,.state .past{display:block;margin-top:3px;font-size:11.5px;color:var(--wa-muted)}.pending{display:block;margin-top:4px;font-size:12px}
.card .hit{margin:8px 0 0;font-size:12.5px;color:var(--wa-muted)}.card .hit mark{background:var(--accent-soft,#f3e2a8);color:inherit;padding:0 1px;border-radius:2px}
.card .snip{margin:10px 0 12px;font-size:12.5px;color:var(--wa-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;text-align:justify}
.card .foot{margin-top:auto;margin-bottom:0;padding-top:8px;padding-top:8px;border-top:1px dashed var(--wa-line);font:9.5px var(--wa-mono);letter-spacing:1.5px;color:var(--wa-muted);display:flex;justify-content:space-between}
.empty{padding:40px 20px;text-align:center;border:1.5px dashed var(--wa-line);border-radius:4px;color:var(--wa-muted)}
.empty h2{color:var(--wa-ink)}

/* detail sheet */
.sheet-head{display:flex;gap:18px;align-items:flex-start;justify-content:space-between;flex-wrap:wrap}
.sheet-head .al{font:11px var(--wa-mono);color:var(--wa-muted);letter-spacing:.5px;margin:-4px 0 0}
.facts{display:flex;flex-wrap:wrap;gap:10px;margin:18px 0 6px}
.fact{min-width:120px;max-width:100%;padding:10px 18px 12px;background:var(--wa-grain),var(--wa-paper);outline:1.2px solid var(--wa-ink);outline-offset:-4px;
  -webkit-mask:radial-gradient(circle at 0 50%,#0000 5px,#000 5.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% 50%,#0000 5px,#000 5.5px) right/51% 100% no-repeat;
  mask:radial-gradient(circle at 0 50%,#0000 5px,#000 5.5px) left/51% 100% no-repeat,radial-gradient(circle at 100% 50%,#0000 5px,#000 5.5px) right/51% 100% no-repeat}
.fact small{display:block;font:9.5px var(--wa-mono);letter-spacing:1.5px;color:var(--wa-muted)}
.fact b{font:700 15px var(--wa-serif);overflow-wrap:anywhere}
.sec{padding:16px 0 4px;border-top:1px dashed var(--wa-line);margin-top:14px}
.sec small,.state small{display:block;font:10px var(--wa-mono);letter-spacing:2px;color:var(--wa-muted);margin-bottom:6px}
.sec p,.state p{margin:0;white-space:pre-wrap;text-align:justify;overflow-wrap:anywhere}
.tt-wrap{overflow-x:auto;margin:4px 0 8px}.tt{border-collapse:collapse;font-size:13px;min-width:100%}.tt th,.tt td{border:1px solid var(--wa-line);padding:6px 8px;vertical-align:top;text-align:left}.tt thead th{font:10px var(--wa-mono);letter-spacing:1px;color:var(--wa-muted)}.tt td small{display:block}.tt td.wide{opacity:.5;font-style:italic}.tt-clash{border:1.5px dashed var(--wa-ink);border-radius:3px;padding:8px 10px;margin:4px 0 8px}.tt-clash p{margin:4px 0}.tt-form{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px}.tt-form input{min-width:0;flex:1 1 120px}
.roster-add{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px}.roster-add select{max-width:100%}
.state{margin-top:18px;padding:14px 16px;border:1.5px dashed var(--wa-ink);border-radius:3px}
.meta{margin-top:20px;font:10px var(--wa-mono);letter-spacing:1px;color:var(--wa-muted)}
.actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:20px}
.actions .grow{flex:1}

/* forms */
.grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0 14px}
.grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 14px}
.extra-row{display:grid;grid-template-columns:minmax(0,180px) minmax(0,1fr) auto;gap:8px;align-items:start;margin-top:8px}
.check{display:flex;gap:8px;align-items:center;margin-top:16px;font-size:13px}.check input{width:auto}
.ask{display:inline-flex;flex-wrap:wrap;gap:8px;align-items:center;padding:6px 10px;border:1.5px dashed #a3321f;border-radius:3px;color:#a3321f;font-size:13px}
:host([data-theme=dark]) .ask{border-color:#f0a18f;color:#f0a18f}
.back{display:inline-flex;align-items:center;gap:4px;border:0;padding:4px 0;margin:0 0 14px;color:var(--wa-muted);font-size:13px}
.back:hover{background:transparent;color:var(--wa-ink)}

/* rail */
.rail{border-left:1.5px solid var(--wa-ink);padding:26px 20px;overflow:auto;display:flex;flex-direction:column;gap:14px}
.rail-title{font:10.5px var(--wa-mono);letter-spacing:2px;text-transform:uppercase}
.rail .room{font:700 16px/1.4 var(--wa-serif);overflow-wrap:anywhere}
.chart{position:relative;width:150px;height:150px;margin:6px auto 0}
.chart svg{width:100%;height:100%}
.chart .num{position:absolute;inset:0;display:grid;place-content:center;text-align:center}
.chart .num b{font:800 22px/1 var(--wa-serif)}
.chart .num small{font:9px var(--wa-mono);letter-spacing:1.5px;color:var(--wa-muted);margin-top:4px}
.rail hr{border:0;border-top:1.5px dashed var(--wa-line);margin:4px 0;width:100%}
.rail p{margin:0;font-size:12px;color:var(--wa-muted);text-align:justify}
.rail .row{display:flex;flex-wrap:wrap;gap:6px}

/* automatic updates */
.auto-line{display:flex;gap:8px;align-items:flex-start}.auto-line .dot{margin-top:6px}
/* v0.8.4: 정리할 모델 band — the one coloured strip on the page */
.model-band{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;justify-content:space-between;margin:0 0 18px;padding:10px 14px;background:#f5e3b5;color:#3d2a05;border:1.5px solid #a8741a;border-left-width:6px;border-radius:3px;font:600 13.5px/1.5 var(--wa-serif)}
.model-band button{flex:none;background:#a8741a;color:#fff8e6;border:1.5px solid #a8741a;font-weight:700}
.model-band button:hover{background:#8a5e12;border-color:#8a5e12}
.model-band.small{margin:0;padding:8px 10px;font-size:12px}
:host([data-theme=dark]) .model-band{background:#3b2d12;color:#f6e2b0;border-color:#d9a640}
:host([data-theme=dark]) .model-band button{background:#d9a640;color:#241a05;border-color:#d9a640}
.pick-flash{outline:3px solid #d9a640;outline-offset:2px}
.dot{display:inline-block;flex:none;width:8px;height:8px;border-radius:50%;border:1.5px solid var(--wa-ink)}
.dot.on{background:var(--wa-ink)}
.dot.run{background:var(--wa-ink);animation:blink 1s infinite}
@keyframes blink{50%{opacity:.25}}
.err{color:#a3321f;font-size:12.5px}:host([data-theme=dark]) .err{color:#f0a18f}
.toggle{display:flex;gap:10px;align-items:center;font-size:14px;cursor:pointer}
.toggle input{appearance:none;-webkit-appearance:none;width:44px;height:24px;border-radius:999px;border:1.5px solid var(--wa-ink);background:var(--wa-field);position:relative;padding:0;flex:none;cursor:pointer}
.toggle input:before{content:"";position:absolute;top:3px;left:3px;width:15px;height:15px;border-radius:50%;background:var(--wa-ink);transition:transform .15s}
.toggle input:checked{background:var(--wa-ink)}.toggle input:checked:before{background:var(--wa-paper);transform:translateX(20px)}
.auto-tag{font:9.5px var(--wa-mono);letter-spacing:1px;margin-left:6px;opacity:.7}
.hist{list-style:none;margin:0;padding:0}
.hist li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 12px;padding:12px 0;border-top:1px dashed var(--wa-line)}
.hist li:first-child{border-top:0}
.hist .what{overflow-wrap:anywhere}.hist .what b{font-family:var(--wa-serif)}
.hist .ev{grid-column:1;font-size:12.5px;color:var(--wa-muted);text-align:justify}
.hist .when{font:10px var(--wa-mono);letter-spacing:1px;color:var(--wa-muted)}
.hist li.undone .what{text-decoration:line-through;opacity:.55}
.hist .side-act{grid-row:1/span 3;grid-column:2;align-self:center}
@media(max-width:1080px){#panel{grid-template-columns:190px minmax(0,1fr)}.rail{display:none}}
@media(max-width:720px){
  #panel{inset:0;left:0;top:0;transform:none;width:100vw;height:100dvh;border:0;border-radius:0;grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr)}
  .side{padding:12px 12px 8px}
  .side:after{top:auto;left:8px;right:8px;bottom:-1px;border-right:0;border-bottom:2px dashed #ece8df55}
  .brand{padding:0 52px 10px 2px}.brand-mark{width:32px;height:32px}.brand b{font-size:16px}
  .nav-label,.side-bottom{display:none}
  nav{flex-direction:row;overflow-x:auto;gap:4px;scrollbar-width:none}
  nav button{width:auto;flex:none;padding:7px 11px;font-size:12.5px;gap:6px}nav button .n{margin-left:2px}
  nav button .icon{width:15px;height:15px}
  .top{padding:10px 14px}.top select{max-width:none}
  #themeToggle{width:36px;height:36px}
  #close{position:fixed;right:12px;top:12px;z-index:5;background:#f3efe7;color:#151515;border:1.5px solid #151515;width:38px;height:38px}
  :host([data-theme=dark]) #close{background:#262522;color:#f3efe7;border-color:#f3efe7}
  main{padding:20px 16px 50px}
  h1{font-size:23px}
  .stubs{grid-template-columns:repeat(2,minmax(0,1fr))}
  .cards{grid-template-columns:1fr}
  .toolbar{flex-wrap:wrap}.search{max-width:none;flex:1 1 100%}.toolbar>span{display:none}.toolbar>.primary{flex:1}
  .grid3,.grid2{grid-template-columns:1fr}
  .extra-row{grid-template-columns:1fr auto}.extra-row textarea{grid-column:1/-1}
  .paper{padding:16px}
  .mobile-only{display:block!important}
}
.mobile-only{display:none}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
/* 기억 서재의 「세계관」 칸 안: no button, no backdrop, the window fills the tab */
:host([data-embedded]){display:block;height:100%}
:host([data-embedded]) #launch,:host([data-embedded]) #backdrop,:host([data-embedded]) #close{display:none!important}
:host([data-embedded]) #panel{position:relative;left:auto;top:auto;transform:none;width:100%;height:100%;min-height:560px;z-index:auto;box-shadow:none;border-radius:0}
/* ===== v0.6.0 세계관 칸 (시안 C · E · F · G, 사용자 확정 2026-11-21) — 기억 서재 클래스 이름(subtabs · world-card · rail-stat …)을 그대로 씀 ===== */
:host{--wt-cream:#f3efe2;--wt-cream-line:#ddd5bf;--wt-c1:#e3e8f2;--wt-c1-line:#c9d2e3;--wt-c3:#ecebe8;--wt-c3-line:#d6d4cf;--wt-c4:#dfe6e9;--wt-c4-line:#c5d0d5;--wt-c6:#eef0f6;--wt-c6-line:#d3d8e6;--wt-c7:#e6ece4;--wt-c7-line:#cad6c6;--wt-c8:#ece6ee;--wt-c8-line:#d6cbdb;
  --wt-white:#fff;--wt-night:#1b1c22;--wt-night-ink:#eeebe3;--wt-night-sub:#a9adbd;--wt-blue:#4c5d8f;--wt-gothic:"Gowun Batang","Nanum Myeongjo","Noto Serif KR",Georgia,serif}
:host([data-theme=dark]){--wt-cream:#2a2721;--wt-cream-line:#4a4437;--wt-c1:#252a33;--wt-c1-line:#3a4252;--wt-c3:#292826;--wt-c3-line:#413f3b;--wt-c4:#242a2c;--wt-c4-line:#3a4649;--wt-c6:#272930;--wt-c6-line:#3e4250;--wt-c7:#252a24;--wt-c7-line:#3c4639;--wt-c8:#2a262c;--wt-c8-line:#453c49;
  --wt-white:#1f1e1c;--wt-night:#0d0d0c;--wt-night-ink:#ece8df;--wt-night-sub:#a39d92;--wt-blue:#a9b6d8}
.subtabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 16px}
.subtab{border:1px solid var(--wa-line);background:var(--wa-paper);color:var(--wa-ink);border-radius:999px;padding:5px 12px;font-size:11px;line-height:1.6}
.subtab:hover{background:var(--wa-soft)}.subtab.selected{background:var(--wa-ink);color:var(--wa-paper);border-color:var(--wa-ink)}
.wt-years{display:flex;gap:6px;flex-wrap:wrap;margin:4px 0 6px;align-items:center}.wt-years>span{font-size:11px;color:var(--wa-muted);margin-right:4px}
.wt-year{padding:5px 14px;border:1px solid var(--wa-ink);border-radius:999px;font:600 13px var(--wt-gothic);line-height:1.4}
.wt-year.past{opacity:.55}.wt-year.now{background:var(--wa-ink);color:var(--wa-paper)}.wt-year.next{border-style:dashed;opacity:.75}
.wt-year.none{border:1px dashed var(--wa-line);font:12px var(--wa-sans);color:var(--wa-muted)}.wt-year.on{outline:2px solid var(--wa-ink);outline-offset:2px}.wt-year.now.on{outline:0}
.wt-eyebrow{font:10px var(--wa-mono);letter-spacing:2px;color:var(--wa-muted);margin:18px 0 2px;display:flex;align-items:center;gap:10px}.wt-eyebrow:after{content:"";flex:1;max-width:220px;border-top:1px dashed currentColor;opacity:.6}
.wt-h1{margin:0 0 4px}.wt-h1 span{font-size:18px;color:var(--wa-muted);font-weight:700}.wt-lead{margin:0 0 6px;color:var(--wa-muted)}
.wt-find{width:100%;margin:10px 0 0;padding:9px 14px;border:1px solid var(--wa-line);border-radius:999px;background:transparent}
.wt-sec{margin:22px 0 8px;display:flex;align-items:center;gap:10px;font-size:13px;font-weight:700}.wt-sec:after{content:"";flex:1;border-top:1px dashed var(--wa-line)}
.wt-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.cap{display:inline-block;padding:3px 11px;border:1px solid var(--wa-ink);border-radius:999px;font-size:11px;line-height:1.6;white-space:nowrap;background:transparent;max-width:100%;overflow:hidden;text-overflow:ellipsis}
button.cap:hover{background:var(--wa-soft)}.cap.ghost{border-style:dashed;color:var(--wa-muted)}
.world-card{border-top:1px solid var(--wa-line);padding:12px 0}.world-card h3{margin:0 0 6px;display:flex;align-items:center;gap:8px;font:700 15px var(--wa-serif)}.world-card h3 button{border:0;padding:0;font:inherit}
.world-field{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:4px 0}.world-field>span{flex:0 0 64px;font-size:11px}
.wt-grp{font-size:11px;color:var(--wa-muted);margin:6px 0 3px}
.wt-rule{display:flex;align-items:flex-start;gap:12px;padding:11px 0;border-bottom:1px solid var(--wa-line)}
.wt-rule .tcap{flex:none;width:74px;box-sizing:border-box;text-align:center;border:1px solid var(--wa-line);border-radius:999px;padding:2px 6px;margin-top:2px;font:12px/1.5 var(--wa-sans);letter-spacing:0;color:var(--wa-ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wt-rule .tcap.none{border-style:dashed;color:var(--wa-muted)}
.wt-rule .rb{min-width:0;flex:1}.wt-rule .rt{display:inline;border:0;padding:0;background:transparent;text-align:left;color:var(--wa-ink);font:700 15px/1.45 var(--wa-serif);letter-spacing:0;cursor:pointer}
.wt-rule .rt:hover{text-decoration:underline}.wt-rule .kind{margin-left:6px;font-size:12px;color:var(--wa-muted)}
.wt-rule .rd{margin:3px 0 0;color:var(--wa-ink);opacity:.86;font-size:13.5px;line-height:1.6;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.emb-view{display:flex;justify-content:flex-end;margin:-6px 0 10px}.emb-view .view-lang{margin-right:0}
.view-lang{display:inline-flex;flex:none;white-space:nowrap;align-items:center;gap:2px;border:1px solid var(--wa-line);border-radius:999px;padding:2px;margin-right:8px}.view-lang small{font-size:12px;color:var(--wa-muted);padding:0 6px 0 8px}
.view-lang button{border:0;border-radius:999px;padding:3px 11px;background:transparent;color:var(--wa-ink);font:12.5px/1.5 var(--wa-sans);letter-spacing:0;cursor:pointer}.view-lang button.on{background:var(--wa-ink);color:var(--wa-paper)}
.back-check{margin:14px 0 0;padding:12px 14px;border:1px solid var(--wa-ink);border-radius:10px}.back-check h4{margin:0 0 8px;font:700 14px/1.45 var(--wa-serif)}.back-check dl{margin:0}.back-check dt{font-size:12.5px;color:var(--wa-muted);margin-top:8px}.back-check dd{margin:2px 0 0}.back-check dd.to{font-family:var(--wa-serif)}
.wt-rgrp{margin:16px 0 2px;font:700 14px/1.45 var(--wa-serif);letter-spacing:0;color:var(--wa-ink)}.wt-rgrp small{font:12.5px var(--wa-sans);color:var(--wa-muted);margin-left:6px}
.caps button .rec{font-size:10.5px;margin-left:6px;padding:0 6px;border:1px dashed currentColor;border-radius:9px;opacity:.85;font-weight:600}.budget-rec{margin:6px 0 0}.law-out{margin:6px 0 0}
.topic-bar{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 8px}.topic-bar .cap{font-size:12.5px;padding:3px 12px;border-color:var(--wa-line);color:var(--wa-ink);cursor:pointer}
.topic-bar .cap.on{background:var(--wa-ink);border-color:var(--wa-ink);color:var(--wa-paper)}.topic-bar .cap small{opacity:.7;margin-left:3px}.topic-bar .cap.opt{border-style:dashed}
.wt-empty{color:var(--wa-muted);font-size:12.5px;margin:6px 0}
/* 시간표 (시안 E) */
.wt-tt{width:100%;border-collapse:separate;border-spacing:6px 0;table-layout:fixed;margin:0 -6px}
.wt-tt th{font:600 15px/1.2 var(--wt-gothic);padding:8px 0 10px;border-bottom:1.5px solid var(--wa-ink);text-align:center}
.wt-tt th small{display:block;font:9px var(--wa-mono);letter-spacing:2px;color:var(--wa-muted);margin-top:3px}
.wt-tt th.today{background:var(--wt-cream);border-radius:10px 10px 0 0}.wt-tt th.blank{width:64px;border:0}
.wt-tt td{vertical-align:top;padding:3px 0}.wt-tt td.t{width:64px;text-align:right;padding:10px 6px 0 0;font-size:11px;color:var(--wa-muted)}.wt-tt td.t b{display:block;color:var(--wa-ink);font:600 12px var(--wt-gothic)}
.wt-tt td.todaycol{background:var(--wt-cream);padding:3px 4px}.wt-tt td.todaycol.end{border-radius:0 0 10px 10px;padding-bottom:7px}.wt-tt th.today{padding-left:4px;padding-right:4px}
.wt-c{border-radius:12px;padding:10px 10px 9px;height:100%;min-height:58px;border:1px solid transparent;text-align:left;width:100%;display:block}
.wt-c b{display:block;font:600 14px/1.25 var(--wt-gothic);overflow-wrap:anywhere}.wt-c small{display:block;font-size:10px;color:var(--wa-muted);margin-top:3px}
.wt-c.s1{background:var(--wt-c1);border-color:var(--wt-c1-line)}.wt-c.s2{background:var(--wt-cream);border-color:var(--wt-cream-line)}.wt-c.s3{background:var(--wt-c3);border-color:var(--wt-c3-line)}
.wt-c.s4{background:var(--wt-c4);border-color:var(--wt-c4-line)}.wt-c.s5{background:var(--wt-c6);border-color:var(--wt-c6-line)}.wt-c.s6{background:var(--wt-c7);border-color:var(--wt-c7-line)}.wt-c.s7{background:var(--wt-c8);border-color:var(--wt-c8-line)}
.wt-c.changed{background:var(--wt-white);border-color:var(--wa-ink)}.wt-c.wide{opacity:.55}
.wt-was{font-size:10px;color:var(--wt-blue);margin-top:4px}
.wt-free{border:1px dashed var(--wa-line);border-radius:12px;min-height:58px}
.wt-lunch td{padding:0}.wt-lunch td.l{text-align:center;font-size:11px;color:var(--wa-muted);letter-spacing:6px;padding:4px 0;border-top:1px dashed var(--wa-line);border-bottom:1px dashed var(--wa-line)}
.wt-night{background:var(--wt-night);color:var(--wt-night-ink);border-radius:12px;padding:10px;position:relative;overflow:hidden;min-height:58px;border:1px solid var(--wt-night);text-align:left;width:100%;display:block}
:host([data-theme=dark]) .wt-night{border-color:var(--wa-field-line)}
.wt-night b{display:block;color:var(--wt-night-ink);font:600 14px/1.25 var(--wt-gothic)}.wt-night small{display:block;color:var(--wt-night-sub);font-size:10px;margin-top:3px}
.wt-night i{position:absolute;width:2px;height:2px;border-radius:50%;background:var(--wt-night-ink);opacity:.75}
.wt-clash{font-size:12px;margin:6px 0;color:var(--wa-muted)}
.wt-dtab{display:none;gap:6px;margin:6px 0 14px}.wt-dtab button{flex:1;text-align:center;padding:8px 0;border:1px solid var(--wa-ink);border-radius:999px;font:600 14px var(--wt-gothic)}
.wt-dtab button.td{background:var(--wt-cream)}.wt-dtab button.on{background:var(--wa-ink);color:var(--wa-paper)}
.wt-day{display:none}.wt-drow{display:grid;grid-template-columns:58px minmax(0,1fr);gap:10px;margin-bottom:8px;align-items:stretch}
.wt-drow .t{text-align:right;font-size:11px;color:var(--wa-muted);padding-top:10px}.wt-drow .t b{display:block;color:var(--wa-ink);font:600 12px var(--wt-gothic)}
.wt-dlunch{text-align:center;font-size:11px;letter-spacing:6px;color:var(--wa-muted);border-top:1px dashed var(--wa-line);border-bottom:1px dashed var(--wa-line);padding:4px 0;margin:4px 0 10px 68px}
/* 학사일정 (시안 F) */
.wt-mon{display:flex;align-items:baseline;gap:10px;margin:22px 0 8px}.wt-mon b{font:600 20px var(--wt-gothic)}.wt-mon small{font:9px var(--wa-mono);letter-spacing:2px;color:var(--wa-muted)}
.wt-mon:after{content:"";flex:1;border-top:1.5px solid var(--wa-ink);transform:translateY(-5px)}
.wt-newyear{display:flex;align-items:center;gap:12px;margin:28px 0 4px}.wt-newyear b{font:600 26px var(--wt-gothic)}.wt-newyear:after{content:"";flex:1;border-top:3px double var(--wa-ink)}
.wt-ev{display:grid;grid-template-columns:62px minmax(0,1fr) auto;gap:12px;align-items:center;padding:9px 12px;border-radius:12px;margin:6px 0;background:var(--wa-paper);border:1px solid var(--wa-line);width:100%;text-align:left;font-weight:400}
.wt-ev:hover{background:var(--wa-paper);filter:brightness(.98)}
.wt-ev .d{text-align:center;font:600 20px/1 var(--wt-gothic)}.wt-ev .d small{display:block;font:10px var(--wa-mono);color:var(--wa-muted);margin-top:4px;letter-spacing:1px}
.wt-ev .n b{display:block;font:600 15px var(--wt-gothic);overflow-wrap:anywhere}.wt-ev .n small{color:var(--wa-muted);font-size:11px}
.wt-ev .k{font-size:11px;padding:3px 10px;border-radius:999px;border:1px solid var(--wa-ink);white-space:nowrap}
.wt-ev.past{opacity:.45}.wt-ev.c1{background:var(--wt-c1);border-color:var(--wt-c1-line)}.wt-ev.c2{background:var(--wt-cream);border-color:var(--wt-cream-line)}.wt-ev.c3{background:var(--wt-c3);border-color:var(--wt-c3-line)}
.wt-ev.next{background:var(--wt-night);color:var(--wt-night-ink);border-color:var(--wt-night)}:host([data-theme=dark]) .wt-ev.next{background:#2b2924;border-color:#e8dfc4}
.wt-ev.next .n small,.wt-ev.next .d small{color:var(--wt-night-sub)}.wt-ev.next .k{border-color:var(--wt-night-ink)}
.wt-ev.cancel .n b{text-decoration:line-through}.wt-ev.cancel .k{border-style:dashed;color:var(--wa-muted)}.wt-ev.noyear{border-style:dashed}
.wt-today{display:flex;align-items:center;gap:8px;margin:12px 0;color:var(--wt-blue);font-size:11px;font-weight:700}
.wt-today:before{content:"";width:9px;height:9px;border-radius:50%;background:var(--wt-blue)}.wt-today:after{content:"";flex:1;border-top:1.5px solid var(--wt-blue)}
.wt-ev .was{color:var(--wt-blue);font-size:10px;margin-left:6px}
/* 오른쪽 칸 (기억 서재 inspector와 같은 모양) */
.rail-stat{display:flex;align-items:center;gap:14px;padding:8px 0}.rail-stat b{flex:none;width:64px;height:64px;border-radius:50%;display:grid;place-items:center;font:700 15px var(--wa-serif);color:#151515;
  background:radial-gradient(circle,#151515 0 1.6px,#f4f1ea 2.2px 14px,#151515 14.5px 15.5px,#0000 16px),repeating-radial-gradient(circle,#151515 0 1.1px,#2a2a2a 1.5px 2.4px);box-shadow:0 3px 8px #0004;transition:transform .6s}
.rail-stat:hover b{transform:rotate(200deg)}
.rail-stat span{font-size:13px;line-height:1.5}.rail-stat small{display:block;font-size:11px;color:var(--wa-muted)}
.rail-divider{border-top:1.5px dashed var(--wa-line);margin:18px 0}.rail-note h3{font:700 13px var(--wa-serif);margin:0 0 6px}.rail-note p{font-size:11px;color:var(--wa-muted);margin:0;line-height:1.8}
/* 기억 서재의 「세계관」 칸 안: 옆 메뉴 · 위 · 오른쪽 칸 없이 내용만(기억 서재가 그 셋을 가짐) */
:host([data-embedded]) #panel{grid-template-columns:minmax(0,1fr);border:0;background:transparent}
:host([data-embedded]) .side,:host([data-embedded]) .top,:host([data-embedded]) .rail{display:none!important}
:host([data-embedded]) main{padding:24px 30px 40px}
@media(max-width:720px){
  .wt-tt{display:none}.wt-dtab{display:flex}.wt-day.on{display:block}
  .wt-rule{gap:10px}.wt-rule .tcap{width:64px;font-size:11.5px}
  .view-lang{margin-right:4px}.view-lang small{display:none}.view-lang button{padding:3px 8px}
  .wt-ev{grid-template-columns:46px minmax(0,1fr) auto;gap:8px;padding:8px 10px}.wt-ev .k{font-size:10px;padding:2px 7px}
  :host([data-embedded]) main{padding:16px 14px 40px}
}
`;
      function boot(target, opts = {}) {
        const host = document.createElement("div");
        host.id = target ? "marinara-world-archive-tab" : "marinara-world-archive-root";
        if (target)
          host.setAttribute("data-embedded", "");
        const root = host.attachShadow({ mode: "open" });
        root.innerHTML = `<style>${CSS2}</style>
    <button id="launch" type="button" aria-label="세계관 설정집 열기" aria-expanded="false">${LAUNCH_ICON}</button>
    <div id="backdrop" hidden></div>
    <section id="panel" role="dialog" aria-modal="true" aria-label="세계관 설정집" hidden>
      <aside class="side"></aside>
      <div class="work"><div class="top"></div><main></main></div>
      <aside class="rail"></aside>
    </section>`;
        (target || document.body || document.documentElement).append(host);
        const $ = (s) => root.querySelector(s);
        const el = { launch: $("#launch"), backdrop: $("#backdrop"), panel: $("#panel"), side: $(".side"), top: $(".top"), main: $("main"), rail: $(".rail") };
        const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
        const store = {
          get(k, d = "") {
            try {
              return localStorage2.getItem(k) ?? d;
            } catch {
              return d;
            }
          },
          set(k, v) {
            try {
              localStorage2.setItem(k, v);
            } catch {}
          }
        };
        const st = {
          viewKo: store.get("world-archive-view") === "ko",
          theme: opts.theme || store.get("world-archive-theme") || (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
          readOnly: false,
          fields: {},
          worlds: [],
          worldId: store.get("world-archive-world") || null,
          entities: [],
          room: null,
          roomName: "",
          preview: null,
          view: "tabs",
          tab: null,
          year: null,
          tabQuery: "",
          ttDay: null,
          rosterOpen: new Set,
          fromTabs: false,
          detail: null,
          editing: null,
          draft: null,
          ask: null,
          query: "",
          msg: "",
          bad: false,
          busy: false,
          loaded: false,
          auto: null,
          history: [],
          connections: null,
          pairs: [],
          dupes: false
        };
        const activeChatId = () => store.get("marinara-active-chat-id", "");
        const world = () => st.worlds.find((w) => w.worldId === st.worldId) || null;
        async function api(method, path, body) {
          if (st.readOnly && method !== "GET")
            throw Error(UPDATE_MSG);
          const init = { method, credentials: "same-origin", cache: "no-store", headers: { "x-marinara-csrf": "1" } };
          if (method !== "GET") {
            init.headers["content-type"] = "application/json";
            init.body = JSON.stringify(body ?? {});
          }
          let res;
          try {
            res = await fetch(path.startsWith("/api/") ? path : BASE + path, init);
          } catch {
            throw Error("서버에 연결하지 못했습니다. 마리나라가 다시 켜지는 중이라면 잠시 뒤에 다시 시도해 주세요.");
          }
          const text = await res.text();
          let data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = { error: text.slice(0, 200) };
          }
          if (res.status === 404 && path === "/status")
            throw Error("서버에 World Archive 모듈이 없거나 꺼져 있습니다. 서버 쪽 설치를 먼저 확인해 주세요.");
          if (res.status === 401)
            throw Error("마리나라 로그인이 끝났습니다. 페이지를 새로 고쳐 다시 로그인해 주세요.");
          if (!res.ok)
            throw Error(data?.error || `서버 오류 (${res.status})`);
          return data;
        }
        async function run(fn, ok) {
          if (st.busy)
            return;
          st.busy = true;
          st.msg = "";
          try {
            await fn();
            if (ok) {
              st.msg = ok;
              st.bad = false;
            }
          } catch (e) {
            st.msg = e?.message || String(e);
            st.bad = true;
          } finally {
            st.busy = false;
            render();
          }
        }
        async function loadWorlds() {
          st.worlds = (await api("GET", "/worlds")).worlds || [];
          if (!world()) {
            const linked = st.room?.worldId && st.worlds.some((w) => w.worldId === st.room.worldId) ? st.room.worldId : null;
            st.worldId = linked || st.worlds[0]?.worldId || null;
          }
          if (st.worldId)
            store.set("world-archive-world", st.worldId);
        }
        async function loadEntities() {
          st.entities = st.worldId ? (await api("GET", `/worlds/${st.worldId}/entities`)).entities || [] : [];
          st.relations = st.worldId ? (await api("GET", `/worlds/${st.worldId}/relations`).catch(() => ({ relations: [] }))).relations || [] : [];
          st.rosters = {};
          try {
            const d = st.worldId ? await api("GET", `/worlds/${st.worldId}/duplicates`) : {};
            st.pairs = d.pairs || [];
            st.differ = d.differ || [];
          } catch {
            st.pairs = [];
            st.differ = [];
          }
          try {
            st.groupSuggest = st.worldId ? (await api("GET", `/worlds/${st.worldId}/group-suggestions`)).suggestions || [] : [];
          } catch {
            st.groupSuggest = [];
          }
          if (st.detail && !st.entities.some((e) => e.entityId === st.detail))
            st.detail = null;
        }
        async function loadRoom() {
          const id = activeChatId();
          st.room = null;
          st.preview = null;
          st.roomName = "";
          if (!id)
            return;
          st.room = await api("GET", `/rooms/${encodeURIComponent(id)}`);
          if (st.room.worldId)
            st.preview = await api("GET", `/rooms/${encodeURIComponent(id)}/preview`);
          try {
            st.roomName = (await api("GET", `/api/chats/${encodeURIComponent(id)}`))?.name || "";
          } catch {}
          st.auto = null;
          if (st.room.worldId) {
            try {
              st.auto = await api("GET", `/rooms/${encodeURIComponent(id)}/auto`);
            } catch {}
          }
          pollAuto();
        }
        async function loadHistory() {
          st.history = st.worldId ? (await api("GET", `/worlds/${st.worldId}/history`)).changes || [] : [];
        }
        async function loadScores() {
          const id = activeChatId();
          st.scores = id && st.room?.worldId === st.worldId && world()?.scoreboard?.name ? await api("GET", `/rooms/${encodeURIComponent(id)}/scores`) : null;
        }
        async function loadConnections() {
          try {
            st.connections = (await api("GET", "/connections")).connections || [];
          } catch {
            st.connections = [];
          }
        }
        let pollTimer = null;
        function pollAuto() {
          clearTimeout(pollTimer);
          if (st.auto?.job?.state !== "running" || el.panel.hidden)
            return;
          pollTimer = setTimeout(async () => {
            try {
              const id = activeChatId();
              st.auto = await api("GET", `/rooms/${encodeURIComponent(id)}/auto`);
              if (st.auto.job?.state !== "running") {
                await loadEntities();
                st.preview = await api("GET", `/rooms/${encodeURIComponent(id)}/preview`);
                if (st.view === "log")
                  await loadHistory();
                if (st.view === "scores")
                  await loadScores();
              }
            } catch {}
            if (!st.busy)
              render();
            pollAuto();
          }, 1500);
        }
        async function loadAll(followRoom) {
          const status = await api("GET", "/status");
          st.fields = status.fields || {};
          st.topics = status.topics || [];
          st.serverVersion = status.version || null;
          st.readOnly = Number(status.contract || 1) !== PANEL_CONTRACT;
          await loadRoom();
          if (followRoom && st.room?.worldId)
            st.worldId = st.room.worldId;
          await loadWorlds();
          await loadEntities();
          st.loaded = true;
        }
        const ANIMAL_RE = /\b(?:cats?|kittens?|dogs?|pupp(?:y|ies)|hounds?|wol(?:f|ves)|fox(?:es)?|owls?|ravens?|crows?|snakes?|serpents?|rats?|mice|mouse|toads?|phoenix(?:es)?|dragons?|stags?|deer|bears?|rabbits?|hares?|horses?|ponies|pony|kneazles?|half-kneazle|leopards?|panthers?|birds?|ferrets?)\b|고양이|강아지|늑대|여우|부엉이|올빼미|까마귀|뱀|쥐|두꺼비|불사조|드래곤|사슴|곰|토끼|니즐|표범|새$|개$|말$|용$/i;
        const isAnimal = (e) => ANIMAL_RE.test(String(e?.fields?.species || "").trim());
        const defs = (type, e) => (st.fields[type] || []).filter((x) => !x.optional || (world()?.personFields || []).includes(x.key)).map((x) => x.key === "hair" && isAnimal(e) ? { ...x, label: "털 · 깃털" } : x);
        const count = (type) => st.entities.filter((e) => e.type === type).length;
        const fmtDate = (iso) => {
          const d = new Date(iso);
          return isNaN(d) ? "" : `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
        };
        const shortId = (id) => String(id || "").slice(0, 4).toUpperCase();
        const roomTitle = () => esc(st.roomName || (activeChatId() ? "지금 채팅방" : "열린 채팅방 없음"));
        function sideHtml() {
          const items = [["tabs", "세계관", "world", null], ["overview", "한눈에", "overview", null], ...KINDS.map((k) => [k.type, k.label, k.icon, count(k.type)]), ...world()?.scoreboard?.name ? [["scores", "점수판", "score", null]] : [], ["log", "기록", "log", null]];
          return `
      <div class="brand">${BRAND}<div><b>세계관 설정집</b><small>WORLD ARCHIVE</small></div></div>
      <div class="nav-label">YOUR WORLD</div>
      <nav>${items.map(([v, label, ic, n]) => `<button type="button" data-act="go" data-view="${v}" class="${st.view === v ? "on" : ""}" ${!st.worldId && v !== "overview" ? "disabled" : ""}>${icon(ic)}<span>${label}</span>${n == null || !st.worldId ? "" : `<span class="n">${n}</span>`}</button>`).join("")}</nav>
      <div class="side-bottom">
        ${st.worldId ? `<button type="button" data-act="go" data-view="world">${icon("world")}세계관 정보 고치기</button>` : ""}
        <button type="button" data-act="go" data-view="new-world">${icon("star")}새 세계관 만들기</button>
        <small>세계관 설정집 v${VERSION}</small>
      </div>`;
        }
        function viewLangHtml() {
          return st.worldId ? `<span class="view-lang" role="group" aria-label="보기"><small>보기</small><button type="button" data-act="view-lang" data-lang="orig" aria-pressed="${!st.viewKo}" class="${st.viewKo ? "" : "on"}">원문</button><button type="button" data-act="view-lang" data-lang="ko" aria-pressed="${!!st.viewKo}" class="${st.viewKo ? "on" : ""}">한국어${st.koBusy ? " …" : ""}</button></span>` : "";
        }
        const refreshViewLang = () => root.querySelectorAll(".view-lang").forEach((x) => {
          x.outerHTML = viewLangHtml();
        });
        function topHtml() {
          const opts = st.worlds.map((w) => `<option value="${esc(w.worldId)}" ${w.worldId === st.worldId ? "selected" : ""}>${esc(w.name)}${w.worldId === st.room?.worldId ? "  · 이 방" : ""}</option>`).join("");
          return `${st.worlds.length ? `<select id="worldSelect" aria-label="세계관 고르기">${opts}</select>` : '<span class="sub">아직 세계관이 없습니다</span>'}
      <span class="grow"></span>
      ${viewLangHtml()}
      <button id="themeToggle" class="round" type="button" data-act="theme" aria-label="${st.theme === "dark" ? "밝게" : "어둡게"}">${icon(st.theme === "dark" ? "sun" : "moon")}</button>
      <button id="close" class="round" type="button" data-act="close" aria-label="닫기">${icon("close")}</button>`;
        }
        function chartSvg(ratio) {
          const r = 62, c = 2 * Math.PI * r, fill = Math.max(0, Math.min(1, ratio));
          return `<svg viewBox="0 0 150 150" aria-hidden="true">
      <circle cx="75" cy="75" r="72" fill="none" stroke="currentColor" stroke-width=".8"/>
      <circle cx="75" cy="75" r="${r}" fill="none" stroke="currentColor" stroke-width="1" stroke-dasharray="1.5 3" opacity=".55"/>
      <circle cx="75" cy="75" r="${r}" fill="none" stroke="currentColor" stroke-width="3.2" stroke-dasharray="${(c * fill).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 75 75)"/>
      <circle cx="75" cy="75" r="46" fill="none" stroke="currentColor" stroke-width=".6" opacity=".5"/>
      <path d="M75 0v18M75 132v18M0 75h18M132 75h18" stroke="currentColor" stroke-width=".7"/>
      <circle cx="122" cy="30" r="1.4" fill="currentColor"/><circle cx="28" cy="118" r="1" fill="currentColor"/><circle cx="125" cy="117" r=".8" fill="currentColor"/></svg>`;
        }
        function roomState() {
          if (!activeChatId())
            return { kind: "none" };
          const linked = st.room?.worldId;
          if (!linked)
            return { kind: "unlinked" };
          if (linked === st.worldId)
            return { kind: "this" };
          return { kind: "other", name: st.worlds.find((w) => w.worldId === linked)?.name || "다른 세계관" };
        }
        function roomButtons() {
          const s = roomState();
          if (s.kind === "none" || !st.worldId)
            return "";
          if (s.kind === "this")
            return `<button type="button" data-act="unlink">연결 끊기</button>`;
          return `<button class="primary" type="button" data-act="link">이 세계관을 읽게 하기</button>`;
        }
        function roomLine() {
          const s = roomState();
          if (s.kind === "none")
            return "채팅방을 하나 열면 여기서 연결할 수 있습니다.";
          if (s.kind === "unlinked")
            return "아직 어떤 세계관도 읽지 않습니다.";
          if (s.kind === "this")
            return "지금 이 세계관을 읽고 있습니다.";
          return `지금은 「${esc(s.name)}」을(를) 읽고 있습니다.`;
        }
        function modelBandHtml(small) {
          const w = world();
          if (!w || st.readOnly || w.auto?.enabled && w.auto?.connectionId)
            return "";
          const has = !!w.auto?.connectionId;
          const text = has ? "자동 반영이 꺼져 있어요 — 정리할 모델은 기억 서재와 따로예요" : "정리할 모델을 아직 안 골랐어요 — 기억 서재와 따로 골라요";
          return `<div class="model-band${small ? " small" : ""}" role="status"><span>${text}</span><button type="button" data-act="pick-model">${has ? "켜기" : "고르기"}</button></div>`;
        }
        function autoHtml(compact) {
          const s = roomState();
          if (s.kind !== "this")
            return "";
          const w = world();
          const a = st.auto;
          const job = a?.job;
          if (!w.auto?.enabled || !w.auto.connectionId)
            return modelBandHtml(compact);
          const running = job?.state === "running";
          const status = running ? `${esc(job.stage || "읽는 중")}` : `메시지 ${w.auto.every}개마다 읽습니다${a?.pending != null ? ` · 아직 안 읽은 메시지 ${a.pending}개` : ""}`;
          const last = job && !running && job.state === "done" ? `<div class="sub">지난번: 새 설정 ${job.added}개 · 바뀐 칸 ${job.changed}개${job.dropped ? ` · 근거가 없어 뺀 것 ${job.dropped}개` : ""}${job.fieldsDropped ? ` · 근거와 안 맞아 뺀 칸 ${job.fieldsDropped}개` : ""}</div>` : "";
          const err = job?.state === "error" ? `<div class="err">${esc(job.error)}</div>` : "";
          const cost = a?.past?.messages ? ` · 메시지 ${a.past.messages}개 · 약 ${Math.max(1, Math.round(a.past.tokens / 1000)).toLocaleString()}천 토큰` : "";
          const again = st.ask === "restart" ? `<span class="ask">지난 대화를 처음부터 읽을까요${cost ? `(${cost.slice(3)})` : ""}? 토큰이 많이 듭니다. 설정은 지우지 않고, 읽은 위치만 처음으로 돌아갑니다. <button type="button" data-act="read-restart">다시 읽기</button><button class="quiet" type="button" data-act="ask" data-key="">취소</button></span>` : `<button class="quiet" type="button" data-act="ask" data-key="restart">지난 대화도 읽기(토큰 많이 듦)${cost}</button>`;
          return `<div class="auto-line"><span class="dot ${running ? "run" : "on"}"></span><span class="sub">자동 반영 · ${status}</span></div>${last}${err}
      ${running ? "" : `<div class="row" style="margin-top:8px"><button type="button" data-act="read-now" ${a?.pending === 0 ? "disabled" : ""}>지금 읽기</button>${compact ? "" : again}</div>`}`;
        }
        function railHtml() {
          const p = st.preview;
          const s = roomState();
          return `${st.view === "tabs" && world() ? `${worldRailHtml()}<hr>` : ""}
      <div class="rail-title">이 방</div>
      <div class="room">${roomTitle()}</div>
      <p>${roomLine()}</p>
      <div class="row">${roomButtons()}</div>
      ${autoHtml(true)}
      ${(s.kind === "this" || s.kind === "other") && p ? `
        <div class="chart">${chartSvg(p.chars / Math.max(1, p.budget))}<div class="num"><b>${p.chars.toLocaleString()}</b><small>/ ${p.budget.toLocaleString()}자</small></div></div>
        <p>이번 답변에 설정 <b>${p.included.length}개</b>가 들어갑니다.${p.omitted.length ? ` 글자 수 한도 때문에 <b>${p.omitted.length}개</b>가 빠졌습니다. 「늘 먼저 넣기」한 설정이 먼저 들어갑니다.` : ""}</p>` : ""}
      <hr>
      <p>프리셋에 <b>{{world}}</b>를 넣은 자리에 연결한 세계관 설정이 들어갑니다. 설정은 서버에 저장되어 다른 기기에서도 똑같이 보입니다.</p>`;
        }
        function overviewHtml() {
          const w = world();
          const stubs = KINDS.map((k) => [k.type, k.label]);
          const p = st.preview;
          return `
      <div class="eyebrow">WORLD ARCHIVE · V${VERSION}</div>
      <h1>${esc(w.name)}</h1>
      <p class="intro">${w.description ? esc(w.description) : "시대·배경 설명이 아직 없습니다. 「세계관 정보 고치기」에서 적어 두면 설정 맨 앞에 함께 들어갑니다."}</p>
      <div class="stubs">${stubs.map(([t, label]) => `<button class="stub" type="button" data-act="go" data-view="${t}"><strong>${count(t)}</strong><small>${label}</small></button>`).join("")}</div>
      <div class="paper">
        <h2>이 방 · ${roomTitle()}</h2>
        <p class="sub" style="margin:0 0 12px">${roomLine()}</p>
        <div class="row">${roomButtons()}</div>
        ${roomState().kind === "this" ? `<div style="margin-top:14px;padding-top:12px;border-top:1px dashed var(--wa-line)">${autoHtml(false)}</div>` : ""}
      </div>
      ${roomState().kind === "this" && p ? `
      <div class="paper">
        <div class="row" style="justify-content:space-between"><h2 style="margin:0">이번 답변에 들어갈 내용</h2><span class="pill">${p.chars.toLocaleString()} / ${p.budget.toLocaleString()}자</span></div>
        <p class="sub" style="margin:8px 0 0">설정 ${p.included.length}개${p.omitted.length ? ` · 글자 수 한도 때문에 ${p.omitted.length}개 빠짐` : ""}${p.skipped > 0 ? ` · 장면 밖이라 뺀 것 ${p.skipped}개` : ""}. 프리셋의 {{world}} 자리에 이대로 들어갑니다.</p>${lawOutHtml(p)}
        <pre>${esc(p.text) || "(비어 있음)"}</pre>
      </div>
      <div class="paper">
        <h2 style="margin:0">삽화용 외형 · {{world_looks}}</h2>
        <p class="sub" style="margin:8px 0 0">삽화 에이전트 프롬프트에 <b>{{world_looks}}</b>를 넣으면, 장면에 나온 인물 가운데 외형 칸이 있는 사람만 들어갑니다. 최근 메시지에 나온 사람이 먼저입니다.${p.looks?.omitted?.length ? ` 길이 때문에 ${p.looks.omitted.length}명 빠짐.` : ""}</p>
        <pre>${esc(p.looks?.text || "") || (p.looks?.sceneKnown ? "(장면에 외형이 적힌 인물이 없음)" : "(다음 답변부터 장면을 압니다)")}</pre>
      </div>` : ""}
      <div class="paper mobile-only"><p class="sub" style="margin:0">프리셋에 <b>{{world}}</b>를 넣은 자리에 연결한 세계관 설정이 들어갑니다.</p></div>`;
        }
        const nameOfId = (id) => st.entities.find((x) => x.entityId === id)?.name || "";
        function cardLine(e) {
          const f = e.fields || {};
          if (e.type === "person") {
            const where = e.room ? `지내는 곳 ${nameOfId(e.room)}` : e.work ? `일하는 곳 ${nameOfId(e.work)}` : "";
            const on = world()?.personFields || [];
            const year = on.includes("year") && f.year ? /^\d+$/.test(String(f.year).trim()) ? `${String(f.year).trim()}학년` : f.year : "";
            return [f.age, f.gender, on.includes("house") ? f.house : "", year, where].filter(Boolean).join(" · ");
          }
          return defs(e.type).filter((x) => x.kind === "line" && f[x.key]).slice(0, 3).map((x) => f[x.key]).join(" · ");
        }
        function cardTwo(e) {
          const f = e.fields || {};
          if (e.type === "person")
            return [f.appearance, f.personality].filter(Boolean);
          const texts = defs(e.type).filter((x) => x.kind === "text" && x.key !== "state" && f[x.key]).map((x) => f[x.key]);
          return [...texts, e.description].filter(Boolean).slice(0, 2);
        }
        function cardHtml(e) {
          const line = cardLine(e);
          const two = cardTwo(e);
          const hid = Object.keys(e.hidden || {}).map((k) => defs(e.type).find((x) => x.key === k)?.label || k);
          return `<button class="card" type="button" data-act="open" data-id="${esc(e.entityId)}" data-search="${esc([e.name, ...e.aliases].join(" ").toLowerCase())}">
      ${e.pinned ? '<span class="pill pin">고정</span>' : ""}
      <div class="nm">${esc(e.name)}</div>
      ${line ? `<p class="c-line">${esc(line)}</p>` : ""}
      ${two.map((t) => `<p class="c-two">${esc(t)}</p>`).join("")}
      ${hid.length ? `<div class="c-hid">${hid.map((h) => `<span class="hid-cap">${esc(h)} · 숨은 설정</span>`).join("")}</div>` : ""}
    </button>`;
        }
        const LIST_MODES = { person: [["group", "집단으로 묶기"], ["place", "장소로 묶기"], ["abc", "가나다"]], other: [["place", "장소로 묶기"], ["abc", "가나다"]] };
        function listGroups(type, list) {
          const mode = st.listMode?.[type] || (type === "person" ? "group" : "abc");
          if (mode === "abc")
            return [[null, list]];
          const out = new Map;
          const put = (k, e) => {
            if (!out.has(k))
              out.set(k, []);
            out.get(k).push(e);
          };
          if (mode === "group" && type === "person") {
            const groups = st.entities.filter((x) => x.type === "group");
            for (const g of groups)
              if (!st.rosters?.[g.entityId])
                loadRoster(g.entityId);
            const where = new Map;
            for (const g of [...groups].sort((a, b) => a.name.localeCompare(b.name, "ko"))) {
              for (const m of st.rosters?.[g.entityId]?.members || [])
                if (!where.has(m.entityId))
                  where.set(m.entityId, [g.name, m.kind]);
            }
            const KIND_WORD = { member: "", staff: " · 맡은 사람 · 선생님", past: " · 지난 구성원", animal: " · 함께 사는 동물" };
            for (const e of list) {
              const at = where.get(e.entityId);
              put(at ? `${at[0]}${KIND_WORD[at[1]] ?? ""}` : "소속 없음", e);
            }
          } else {
            const m = worldMap();
            for (const e of list) {
              const at = e.type === "person" ? e.room || e.work : e.type === "place" ? m.top(e.entityId) : e.appliesTo && e.appliesTo !== "world" ? e.appliesTo : e.base || null;
              put(at ? nameOfId(at) || "어디인지 모름" : e.appliesTo === "world" ? "세계 전체" : "어디인지 모름", e);
            }
          }
          const last = (k) => /^(소속 없음|어디인지 모름)/.test(k);
          return [...out].sort(([a], [b]) => Number(last(a)) - Number(last(b)) || a.localeCompare(b, "ko"));
        }
        function listBar(type) {
          const mode = st.listMode?.[type] || (type === "person" ? "group" : "abc");
          const fl = st.listFilter || {};
          const cap = (act, key, label, on) => `<button type="button" class="${on ? "on" : ""}" data-act="${act}" data-type="${type}" data-key="${key}" aria-pressed="${on}">${label}</button>`;
          return `<div class="caps list-bar">${(LIST_MODES[type] || LIST_MODES.other).map(([k, l]) => cap("list-mode", k, l, mode === k)).join("")}<span class="bar-gap"></span>${cap("list-filter", "hidden", "숨은 설정 있음", fl.hidden)}${type === "person" ? cap("list-filter", "recur", "반복 등장만", fl.recur) : ""}</div>`;
        }
        function listHtml(type) {
          const k = KIND[type];
          const fl = st.listFilter || {};
          const list = st.entities.filter((e) => e.type === type && (!fl.hidden || Object.keys(e.hidden || {}).length) && (!fl.recur || type !== "person" || e.pinned || (e.seen?.n || 0) >= 2)).sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name, "ko"));
          return `
      <div class="eyebrow">${k.en} · ${list.length}</div>
      <h1>${k.label}</h1>
      <p class="intro">${k.hint}</p>
      <div class="toolbar">
        ${list.length ? `<label class="search">${icon("search")}<input id="q" type="search" placeholder="이름 · 다른 이름 · 내용으로 찾기" value="${esc(st.query)}" aria-label="찾기"></label>` : ""}
        <span style="flex:1"></span>
        <button class="primary" type="button" data-act="new" data-type="${type}">새 ${k.label}</button>
      </div>
      ${type === "group" && st.groupSuggest?.length ? `<p class="sub" style="margin:-6px 0 14px">소속 칸에만 있는 이름 · ${st.groupSuggest.map((g) => `<button class="quiet" type="button" data-act="group-make" data-name="${esc(g.name)}" title="${esc(g.people.join(", "))}의 소속 칸${g.owner ? ` · 지금은 「${esc(g.owner)}」의 다른 이름` : ""}">${esc(g.name)} · 집단으로 만들기</button>`).join(" ")}</p>` : ""}
      ${type === "schedule" && !st.readOnly ? `<p class="sub" style="margin:-6px 0 14px"><button class="quiet" type="button" data-act="cal-gather" title="날짜가 정해진 한 번뿐인 행사 일정을 그 집단·장소의 학사일정으로 옮깁니다(코드로)">학사일정으로 모으기</button> <button class="quiet" type="button" data-act="tt-gather" title="요일·시간이 정해진 수업·일과 일정을 그 집단·사람의 시간표 칸으로 옮깁니다. 코드로 먼저 하고, 안 되는 것만 작은 호출 한 번">시간표로 모으기</button></p>` : ""}
      ${pairsOf(type).length || (type === "rule" || type === "system") && (st.differ || []).length ? `<p style="margin:-6px 0 14px"><button class="quiet" type="button" data-act="dupes">${type === "person" ? "같은 사람일 수 있음" : "같은 것일 수 있음"} ${pairsOf(type).length}쌍${(type === "rule" || type === "system") && (st.differ || []).length ? ` · 서로 다른 말 ${st.differ.length}묶음` : ""}</button></p>` : ""}
      ${listBar(type)}
      ${list.length ? `${listGroups(type, list).map(([g, items]) => `${g ? `<h3 class="grp">${esc(g)} <small>${items.length}</small></h3>` : ""}<div class="cards">${items.map(cardHtml).join("")}</div>`).join("")}<p class="sub" id="noHit" hidden>찾는 이름이 없습니다.</p>` : `<div class="empty"><h2>아직 ${k.label} 설정이 없습니다</h2><p>「새 ${k.label}」으로 첫 항목을 만들어 주세요.</p></div>`}`;
        }
        function copula(word) {
          const c = String(word).trim().slice(-1).charCodeAt(0);
          return c >= 44032 && c <= 55203 && (c - 44032) % 28 ? "이에요" : "예요";
        }
        async function loadRoster(id) {
          st.rosters = st.rosters || {};
          if (st.rosters[id])
            return;
          st.rosters[id] = { loading: true };
          try {
            st.rosters[id] = await api("GET", `/worlds/${st.worldId}/entities/${id}/members`);
          } catch {
            st.rosters[id] = { members: [], failed: true };
          }
          if (st.detail === id || st.view === "tabs" || st.view === "person" && !st.detail)
            render();
        }
        let EDIT_ON = false;
        const editOn = () => EDIT_ON && !st.readOnly;
        const REL_TYPES_C = ["가족", "소속", "친구", "적대", "연인", "스승·제자", "위치", "기타"];
        function relEditHtml(e) {
          const rels = (st.relations || []).filter((x) => x.from === e.entityId || x.to === e.entityId);
          const nameOf = (id) => st.entities.find((x) => x.entityId === id)?.name || "?";
          const row = (x) => `<div class="rel-row"><span><b>${esc(nameOf(x.from))}</b> → <b>${esc(nameOf(x.to))}</b></span><select data-rel-type="${esc(x.relationId)}" aria-label="관계 종류">${REL_TYPES_C.map((t) => `<option ${t === x.type ? "selected" : ""}>${t}</option>`).join("")}</select><button class="quiet" type="button" data-act="rel-type" data-id="${esc(x.relationId)}">종류 바꾸기</button><button class="quiet" type="button" data-act="rel-flip" data-id="${esc(x.relationId)}">방향 바꾸기</button><button class="quiet" type="button" data-act="rel-del" data-id="${esc(x.relationId)}">빼기</button></div>`;
          const others = st.entities.filter((x) => x.entityId !== e.entityId).sort((a, b) => a.name.localeCompare(b.name, "ko"));
          return `<div class="sec rel-edit"><small>관계</small>${rels.map(row).join("") || '<p class="sub">아직 이어진 관계가 없습니다.</p>'}
      <div class="rel-row add"><select id="relTo" aria-label="이을 설정">${others.map((x) => `<option value="${esc(x.entityId)}">${esc(x.name)} · ${esc(KIND[x.type]?.label || "")}</option>`).join("")}</select><select id="relType" aria-label="관계 종류">${REL_TYPES_C.map((t) => `<option>${t}</option>`).join("")}</select><button type="button" data-act="rel-add" data-id="${esc(e.entityId)}">관계 더하기</button></div></div>`;
        }
        function calAddHtml(e) {
          return `<div class="tt-form cal-form"><input id="calDate" maxlength="10" placeholder="날짜(1891-09-01)" aria-label="날짜"><input id="calName" maxlength="60" placeholder="행사 이름" aria-label="행사 이름"><input id="calPlace" maxlength="60" placeholder="장소(비워도 돼요)" aria-label="장소"><button type="button" data-act="cal-add" data-id="${esc(e.entityId)}">일정 더하기</button></div>`;
        }
        function rosterHtml(g) {
          const r = st.rosters?.[g.entityId];
          if (!r || r.loading) {
            if (!r)
              loadRoster(g.entityId);
            return '<div class="sec"><small>구성원 명단</small><p class="sub">불러오는 중…</p></div>';
          }
          const list = r.members || [];
          const inList = new Set(list.map((m) => m.entityId));
          const chip = (m) => `<button class="quiet" type="button" data-act="open" data-id="${esc(m.entityId)}">${esc(m.name)}${m.unnamed ? " <small>(이름 모름)</small>" : ""}${m.via ? ` <small>· ${esc(m.via)}</small>` : ""}</button>${editOn() ? `<button class="quiet" type="button" data-act="member-off" data-group="${esc(m.viaId || g.entityId)}" data-id="${esc(m.entityId)}" title="${esc(m.via || g.name)}의 명단에서 빼기 — 그 인물의 소속 칸에서 이 이름을 지웁니다" aria-label="${esc(m.name)} 빼기">×</button>` : ""}`;
          const part = (kind, label) => {
            const rows = list.filter((m) => m.kind === kind);
            return rows.length ? `<p><small>${label} ${rows.length}</small><br>${rows.map(chip).join("")}</p>` : "";
          };
          const named = list.filter((m) => !m.unnamed).length;
          const others = st.entities.filter((x) => x.type === "person" && !inList.has(x.entityId)).sort((a, b) => a.name.localeCompare(b.name, "ko"));
          const add = editOn() && others.length ? `<span class="roster-add"><select id="rosterPick" aria-label="명단에 더할 인물">${others.map((x) => `<option value="${esc(x.entityId)}">${esc(x.name)}</option>`).join("")}</select><button class="quiet" type="button" data-act="member-add" data-group="${esc(g.entityId)}">명단에 더하기</button></span>` : "";
          const body = list.length ? part("member", "구성원") + part("staff", "맡은 사람") + part("past", "지난 구성원") + part("animal", "함께 사는 동물") : '<p class="sub">아직 이 집단에 소속된 인물이 없습니다.</p>';
          const head = r.counts?.total ? `이름 아는 사람 ${r.counts.known}명 / 전체 ${r.counts.total}명` : `${list.length}명${named !== list.length ? ` (이름 아는 사람 ${named}명)` : ""}`;
          return `<div class="sec"><small>구성원 명단 · ${head} · 인물마다 적힌 소속으로 모음</small>${body}${add}</div>`;
        }
        const TT_DAYS = ["월", "화", "수", "목", "금", "토", "일", "평일", "매일"];
        function ttSlotRank(s) {
          const t = String(s);
          let m = t.match(/^(\d+)\s*교시/);
          if (m)
            return Number(m[1]) * 100;
          m = t.match(/^(\d{1,2}):(\d{2})/);
          if (m)
            return Number(m[1]) * 60 + Number(m[2]);
          m = t.match(/^(\d{1,2})\s*시/);
          if (m)
            return Number(m[1]) * 60;
          const w = ["새벽", "아침", "오전", "점심", "오후", "저녁", "밤", "자정"].findIndex((x) => t.startsWith(x));
          return w >= 0 ? [300, 420, 540, 720, 840, 1080, 1260, 1440][w] : 2000;
        }
        function timetableHtml(e) {
          const cells = Object.entries(e.timetable?.cells || {});
          const days = TT_DAYS.filter((d) => cells.some(([, c]) => c.day === d));
          const slots = [...new Set(cells.map(([, c]) => c.slot))].sort((a, b) => ttSlotRank(a) - ttSlotRank(b) || a.localeCompare(b, "ko"));
          const cellHtml = (day, slot) => {
            const key = `${day}|${slot}`;
            const c = e.timetable.cells[key];
            if (!c)
              return "<td></td>";
            const past = c.past?.[0] ? `<small class="past">이전: ${esc(c.past[0].value)}</small>` : "";
            const wait = c.pending ? `<small class="pending">대화에서는 「${esc(c.pending.value)}」${copula(c.pending.value)} <button class="quiet" type="button" data-act="cell-pending" data-id="${esc(e.entityId)}" data-key="${esc(key)}">적용</button><button class="quiet" type="button" data-act="cell-pending" data-id="${esc(e.entityId)}" data-key="${esc(key)}" data-discard="1">무시</button></small>` : "";
            return `<td class="${(e.timetable.wide || []).includes(key) ? "wide" : ""}" title="${esc(c.evidence || "")}${(e.timetable.wide || []).includes(key) ? " — 이 시간 안에 더 자세한 칸이 있어 바탕으로만 보여 줍니다" : ""}">${esc(c.value)}${c.source === "auto" ? '<span class="auto-tag">· 자동</span>' : ""}${past}${wait}</td>`;
          };
          const table = cells.length ? `<div class="tt-wrap"><table class="tt"><thead><tr><th></th>${days.map((d) => `<th>${esc(d)}</th>`).join("")}</tr></thead><tbody>${slots.map((sl) => `<tr><th>${esc(sl)}</th>${days.map((d) => cellHtml(d, sl)).join("")}</tr>`).join("")}</tbody></table></div>` : '<p class="sub">아직 칸이 없습니다.</p>';
          const label = (k) => {
            const c = e.timetable.cells[k];
            return c ? `${c.day} ${c.slot} ${c.value}` : k;
          };
          const clash = (e.timetable.overlaps || []).filter(([a, b]) => e.timetable.cells[a] && e.timetable.cells[b]);
          const clashHtml = clash.length ? `<div class="tt-clash" role="status"><b>시간이 겹쳐요 ${clash.length}</b>${clash.map(([a, b]) => `<p>${[a, b].map((k) => `${esc(label(k))}${st.readOnly ? "" : ` <button class="quiet" type="button" data-act="cell-clear" data-id="${esc(e.entityId)}" data-key="${esc(k)}">이 칸 지우기</button>`}`).join(" ↔ ")}</p>`).join("")}</div>` : "";
          const owner = st.entities.find((x) => x.entityId === e.timetable.ownerId);
          const form = !editOn() ? "" : `<div class="tt-form"><select id="ttDay" aria-label="요일">${TT_DAYS.map((d) => `<option>${d}</option>`).join("")}</select><input id="ttSlot" maxlength="24" placeholder="때(1교시 · 오전 · 09:00–10:30)" aria-label="때"><input id="ttValue" maxlength="80" placeholder="내용(비우면 그 칸을 지움)" aria-label="내용"><button class="quiet" type="button" data-act="cell-save" data-id="${esc(e.entityId)}">칸 저장</button></div>`;
          return `<div class="sec"><small>시간표${owner ? ` · ${esc(owner.name)}` : ""} · 칸 ${cells.length}</small>${clashHtml}${table}${form}</div>`;
        }
        function appliesHtml(e) {
          const where = st.entities.find((x) => x.entityId === e.appliesTo);
          const tag = e.sources?.appliesTo === "auto" ? '<span class="auto-tag">· 자동</span>' : "";
          const opts = st.entities.filter((x) => x.type === "place" || x.type === "group").sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name, "ko") : a.type === "group" ? -1 : 1);
          const pick = !editOn() ? "" : `<span class="roster-add"><select id="appliesPick" aria-label="적용되는 곳"><option value="" ${e.appliesTo ? "" : "selected"}>모름</option><option value="world" ${e.appliesTo === "world" ? "selected" : ""}>세계 전체</option>${opts.map((x) => `<option value="${esc(x.entityId)}" ${x.entityId === e.appliesTo ? "selected" : ""}>${esc(x.name)} · ${x.type === "group" ? "집단" : "장소"}</option>`).join("")}</select><button class="quiet" type="button" data-act="applies-set" data-id="${esc(e.entityId)}">바꾸기</button></span>`;
          const shown = where ? `<button class="quiet" type="button" data-act="open" data-id="${esc(where.entityId)}">${esc(where.name)}</button>` : e.appliesTo === "world" ? "세계 전체" : "모름 <small>(장면 방식에서 맨 뒤에 넣음)</small>";
          return `<div class="sec"><small>적용되는 곳${tag}</small><p>${shown}</p>${pick}</div>`;
        }
        function baseHtml(g) {
          const at = st.entities.find((x) => x.entityId === g.base);
          const tag = g.sources?.base === "auto" ? '<span class="auto-tag">· 자동</span>' : "";
          const places = st.entities.filter((x) => x.type === "place").sort((a, b) => a.name.localeCompare(b.name, "ko"));
          const pick = !editOn() ? "" : `<span class="roster-add"><select id="basePick" aria-label="본거지"><option value="">없음</option>${places.map((x) => `<option value="${esc(x.entityId)}" ${x.entityId === g.base ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select><button class="quiet" type="button" data-act="base-set" data-id="${esc(g.entityId)}">바꾸기</button></span>`;
          return `<div class="sec"><small>본거지${tag}</small><p>${at ? `<button class="quiet" type="button" data-act="open" data-id="${esc(at.entityId)}">${esc(at.name)}</button>` : '<span class="sub">없음</span>'}</p>${pick}</div>`;
        }
        function roomHtml(p) {
          const at = st.entities.find((x) => x.entityId === p.room);
          const tag = p.sources?.room === "auto" ? '<span class="auto-tag">· 자동</span>' : "";
          const places = st.entities.filter((x) => x.type === "place").sort((a, b) => a.name.localeCompare(b.name, "ko"));
          const past = (p.roomPast || []).map((x) => st.entities.find((y) => y.entityId === x.placeId)?.name).filter(Boolean);
          if (!at && !past.length && !editOn())
            return "";
          const pick = !editOn() ? "" : `<span class="roster-add"><select id="roomPick" aria-label="지내는 곳"><option value="">없음</option>${places.map((x) => `<option value="${esc(x.entityId)}" ${x.entityId === p.room ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select><button class="quiet" type="button" data-act="room-set" data-id="${esc(p.entityId)}">바꾸기</button></span>`;
          return `<div class="sec"><small>지내는 곳${tag}</small><p>${at ? `<button class="quiet" type="button" data-act="open" data-id="${esc(at.entityId)}">${esc(at.name)}</button>` : '<span class="sub">없음</span>'}${past.length ? ` <small class="past">이전: ${esc(past.join(", "))}</small>` : ""}</p>${pick}</div>`;
        }
        function stayingHtml(pl) {
          const row = (key, label) => {
            const who = st.entities.filter((x) => x.type === "person" && x[key] === pl.entityId).sort((a, b) => a.name.localeCompare(b.name, "ko"));
            return who.length ? `<div class="sec"><small>${label} · ${who.length}</small><p>${who.map((x) => `<button class="quiet" type="button" data-act="open" data-id="${esc(x.entityId)}">${esc(x.name)}</button>`).join(" ")}</p></div>` : "";
          };
          return row("room", "지내는 사람") + row("work", "여기서 일하는 사람");
        }
        function workHtml(p) {
          const at = p.work && st.entities.find((x) => x.entityId === p.work);
          return at ? `<div class="sec"><small>일하는 곳${p.sources?.work === "auto" ? '<span class="auto-tag">· 자동</span>' : ""}</small><p><button class="quiet" type="button" data-act="open" data-id="${esc(at.entityId)}">${esc(at.name)}</button></p></div>` : "";
        }
        function calendarHtml(e) {
          const list = Object.values(e.calendar?.events || {}).sort((a, b) => String(a.date || "9999").replace(/^--/, "0000-").localeCompare(String(b.date || "9999").replace(/^--/, "0000-")));
          const rows = list.map((x) => `<li class="${x.cancelled ? "undone" : ""}"><b>${esc(x.date ? x.date.replace(/^--/, "연도 모름 ") : x.when || "")}${x.end ? ` ~ ${esc(x.end)}` : ""}</b> ${esc(x.name)}${x.place ? ` · ${esc(x.place)}` : ""}${x.who ? ` · ${esc(x.who)}` : ""}${x.cancelled ? " · 취소" : ""}${x.source === "auto" ? '<span class="auto-tag">· 자동</span>' : ""}${x.past?.[0] ? ` <small class="past">이전: ${esc(x.past[0].date)}</small>` : ""}${x.pending ? ` <small class="pending">대화에서는 ${esc(x.pending.date || "")}${x.pending.cancelled ? " 취소" : ""} <button class="quiet" type="button" data-act="event-pending" data-id="${esc(e.entityId)}" data-event="${esc(x.id)}">적용</button><button class="quiet" type="button" data-act="event-pending" data-id="${esc(e.entityId)}" data-event="${esc(x.id)}" data-discard="1">무시</button></small>` : ""}</li>`).join("");
          return `<div class="sec"><small>학사일정 · ${list.length}</small>${rows ? `<ul class="hist">${rows}</ul>` : '<p class="sub">아직 일정이 없습니다.</p>'}</div>`;
        }
        function tidyHtml() {
          const t = st.tidy;
          const once = t?.once || [];
          if (!t || !t.items.length && !t.fields.length && !once.length)
            return "";
          const items = t.items.map((x) => `<li><b>${esc(x.name)}</b> <small>${esc(x.why || "")}</small> <button class="quiet" type="button" data-act="tidy-trash" data-id="${esc(x.entityId)}">휴지통으로</button><button class="quiet" type="button" data-act="tidy-keep" data-id="${esc(x.entityId)}">남기기</button></li>`).join("");
          const fields = t.fields.map((x) => `<li><b>${esc(x.name)}</b> · ${x.key === "description" ? "메모" : x.key === "appearance" ? "외형" : "성격"}: ${esc(x.value)} <small>${esc(x.why || "")}</small> <button class="quiet" type="button" data-act="tidy-clear" data-id="${esc(x.entityId)}" data-key="${esc(x.key)}">칸 비우기</button><button class="quiet" type="button" data-act="tidy-keep" data-id="${esc(x.entityId)}" data-key="${esc(x.key)}">남기기</button></li>`).join("");
          const onceRows = once.map((x) => `<li><b>${esc(x.name)}</b> <small>${esc(KIND[x.type]?.label || "")}${x.topic ? ` · ${esc(x.topic)}` : ""}</small> <button class="quiet" type="button" data-act="tidy-keep" data-id="${esc(x.entityId)}">남기기</button><button class="quiet" type="button" data-act="tidy-trash" data-id="${esc(x.entityId)}">휴지통으로</button></li>`).join("");
          return `<div class="paper"><h2>잡다한 설정 정리 · 후보 ${t.items.length + t.fields.length + once.length}</h2><p class="hint">지우지 않았습니다. 고른 것만 휴지통으로 가고 기록에서 되돌릴 수 있습니다.</p>${items || fields ? `<h3 class="grp">① 오래가지 않는 것 같아요 <small>모델 판정</small></h3>` : ""}${items ? `<ul class="hist">${items}</ul>` : ""}${fields ? `<ul class="hist">${fields}</ul>` : ""}${onceRows ? `<h3 class="grp">② 한 번만 나왔어요 — 남길까요 <small>${once.length}개</small></h3><ul class="hist">${onceRows}</ul>` : ""}</div>`;
        }
        function detailHtml(e) {
          const k = KIND[e.type];
          const d = defs(e.type, e);
          const f = e.fields || {};
          const src = e.sources || {};
          const tag = (k) => e.hidden?.[k] ? '<span class="hid-cap" title="프로필 블록에만 있고 이야기에는 아직 나오지 않았습니다">아직 드러나지 않음</span>' : "";
          const was = (k) => e.past?.[k]?.[0] ? `<small class="past was">이전: ${esc(e.past[k][0].value)} <button class="quiet" type="button" data-act="past-prompt" data-id="${esc(e.entityId)}" data-key="${esc(k)}" title="켜면 {{world}}에 「(과거: …)」가 붙습니다">${e.pastInPrompt?.[k] ? "프롬프트에 넣는 중 · 끄기" : "프롬프트에도 넣기"}</button></small>` : "";
          const wait = (k) => e.pending?.[k] ? `<small class="pending">대화에서는 「${esc(e.pending[k].value)}」${copula(e.pending[k].value)} <button class="quiet" type="button" data-act="pending" data-id="${esc(e.entityId)}" data-key="${esc(k)}">적용</button><button class="quiet" type="button" data-act="pending-drop" data-id="${esc(e.entityId)}" data-key="${esc(k)}">무시</button></small>` : "";
          const roomP = e.type === "person" && e.room ? st.entities.find((x) => x.entityId === e.room) : null;
          const workP = e.type === "person" && e.work ? st.entities.find((x) => x.entityId === e.work) : null;
          const facts = [
            ...d.filter((x) => x.kind === "line" && f[x.key]).map((x) => `<span class="fact-cap"><small>${esc(x.label)}</small>${esc(f[x.key])}${tag(x.key)}</span>${was(x.key)}${wait(x.key)}`),
            roomP ? `<button class="fact-cap" type="button" data-act="open" data-id="${esc(roomP.entityId)}"><small>지내는 곳</small>${esc(roomP.name)}</button>` : "",
            workP ? `<button class="fact-cap" type="button" data-act="open" data-id="${esc(workP.entityId)}"><small>일하는 곳</small>${esc(workP.name)}</button>` : ""
          ].join("");
          const ORDER = ["appearance", "personality", "background", "family"];
          const textDefs = d.filter((x) => x.kind === "text" && x.key !== "state" && f[x.key]).sort((a, b) => (ORDER.indexOf(a.key) + 1 || 99) - (ORDER.indexOf(b.key) + 1 || 99));
          const secs = textDefs.map((x) => `<div class="sec"><small>${esc(x.label)}${tag(x.key)}</small><p>${esc(f[x.key])}</p>${was(x.key)}${wait(x.key)}</div>`).join("");
          const extra = (e.extra || []).filter((x) => x.value).map((x) => `<div class="sec"><small>${esc(x.label)}</small><p>${esc(x.value)}</p></div>`).join("");
          const memo = e.description ? `<div class="sec"><small>${d.length ? "메모" : "내용"}${tag("description")}</small><p>${esc(e.description)}</p></div>` : "";
          const once = isOnce(e) ? '<div class="sec"><small>한 번 나옴</small><p>대화의 한 묶음에서만 나왔어요. 설정집에는 두고 {{world}}에는 넣지 않아요. 다시 나오거나 고정하면 들어가요.</p></div>' : "";
          const nameOfRel = (id) => st.entities.find((x) => x.entityId === id)?.name || "?";
          const relDiffers = (st.relations || []).filter((r) => r.differs && (r.from === e.entityId || r.to === e.entityId)).map((r) => `<div class="sec"><small>${esc(r.type)} · 서로 다른 말을 해요</small><p>지금: <b>${esc(nameOfRel(r.from))}</b> → <b>${esc(nameOfRel(r.to))}</b> 안 ↔ 다른 말: <b>${esc(nameOfRel(r.differs.from))}</b> → <b>${esc(nameOfRel(r.differs.to))}</b> 안</p>${r.differs.evidence ? `<p class="ev">${quoted(r.differs.evidence)}</p>` : ""}${st.readOnly ? "" : `<div class="row"><button class="quiet" type="button" data-act="rel-keep" data-id="${esc(r.relationId)}">지금대로 두기</button><button class="quiet" type="button" data-act="rel-flip" data-id="${esc(r.relationId)}">방향 바꾸기</button></div>`}</div>`).join("");
          const differs = Object.entries(e.differs || {}).map(([k, x]) => `<div class="sec"><small>${esc(d.find((y) => y.key === k)?.label || k)} · 서로 다른 말을 해요</small><p>${esc(e.fields?.[k] || "")} ↔ ${esc(x.value)}</p>${x.evidence ? `<p class="ev">${quoted(x.evidence)}</p>` : ""}</div>`).join("");
          const rumors = Object.entries(e.rumors || {}).map(([k, r]) => `<div class="sec"><small>${esc(d.find((x) => x.key === k)?.label || k)} · 확인 안 됨 · ${esc(r.by || "소문")}의 말</small><p>${esc(r.value)}</p></div>`).join("");
          const rels = (st.relations || []).filter((r) => r.from === e.entityId || r.to === e.entityId).map((r) => {
            const other = st.entities.find((x) => x.entityId === (r.from === e.entityId ? r.to : r.from));
            if (!other)
              return "";
            return `<button class="rel-cap" type="button" data-act="open" data-id="${esc(other.entityId)}"${r.note ? ` title="${esc(r.note)}"` : ""}><small>${esc(r.type)}</small> <b>${esc(other.name)}</b>${r.note ? '<i class="note-dot" aria-hidden="true">·</i>' : ""}</button>`;
          }).join("");
          const relSec = rels ? `<div class="sec"><small>관계</small><div class="rel-caps">${rels}</div></div>` : "";
          const empty = !facts && !secs && !extra && !memo && !f.state && !rels;
          const askKey = `entity:${e.entityId}`;
          return `
      ${st.fromTabs ? `<button class="back" type="button" data-act="go" data-view="tabs">${icon("back")}세계관 칸으로</button>` : `<button class="back" type="button" data-act="go" data-view="${e.type}">${icon("back")}${k.label} 목록</button>`}
      <div class="paper">
        <div class="sheet-head">
          <div>
            <div class="eyebrow">${k.label}</div>
            <h1 style="margin-bottom:6px">${esc(e.name)}</h1>
            ${e.aliases.length ? `<p class="al">다른 이름 · ${esc(e.aliases.join(", "))}</p>` : ""}
            ${e.nameSuggest && e.nameSuggest !== e.name && !st.readOnly ? `<p class="sub" style="margin:6px 0 0">대화에서는 「${esc(e.nameSuggest)}」${copula(e.nameSuggest)} 더 많이 불려요. 대표 이름을 바꿀까요? <button class="quiet" type="button" data-act="name-suggest" data-id="${esc(e.entityId)}">바꾸기</button></p>` : ""}
            ${e.glossaryName && e.glossaryName !== e.name ? `<p class="sub" style="margin:6px 0 0">번역 단어장에는 「${esc(e.glossaryName)}」${copula(e.glossaryName)} <button class="quiet" type="button" data-act="glossary-name" data-id="${esc(e.entityId)}">적용</button></p>` : ""}
          </div>
          ${e.pinned ? '<span class="pill">늘 먼저 넣기</span>' : ""}${e.nameCheck ? `<span class="pill" title="근거 문장에는 「${esc(e.nameCheck.said)}」이(가) 나옵니다. 이름을 확인해 주세요(고치면 사라집니다).">이름 확인 필요</span>` : ""}
        </div>
        ${facts ? `<div class="fact-caps">${facts}</div>` : ""}
        ${once}${differs}${relDiffers}${rumors}${e.type === "rule" || e.type === "system" ? appliesHtml(e) : ""}${e.type === "group" ? baseHtml(e) : ""}${e.type === "place" ? stayingHtml(e) : ""}${e.timetable ? timetableHtml(e) : ""}${e.calendar ? calendarHtml(e) : ""}${secs}${extra}${memo}${e.type === "group" ? rosterHtml(e) : ""}
        ${f.state ? `<div class="state"><small>지금${tag("state")}</small><p>${esc(f.state)}</p>${was("state")}${wait("state")}</div>` : ""}
        ${relSec}
        ${empty ? '<p class="sub" style="margin-top:16px">아직 적힌 칸이 없습니다. 「고치기」에서 채워 주세요.</p>' : ""}
        <div class="meta">${k.en} · ${shortId(e.entityId)} · 만든 날 ${fmtDate(e.createdAt)} · 고친 날 ${fmtDate(e.updatedAt)} · ${e.provenance?.source === "auto" ? "대화에서 자동으로 추가" : "직접 입력"}${Object.values(src).includes("auto") ? ` · 자동으로 채운 칸: ${esc(Object.entries(src).filter(([, v]) => v === "auto").map(([key]) => d.find((x) => x.key === key)?.label || (key === "description" ? "메모" : key)).join(", "))}` : ""}${e.provenance?.evidence ? `<br>근거 “${esc(e.provenance.evidence)}”` : ""}</div>
        <div class="actions">
          <button class="primary" type="button" data-act="edit" data-id="${esc(e.entityId)}">고치기</button>
          <button type="button" data-act="pin" data-id="${esc(e.entityId)}">${e.pinned ? "고정 풀기" : "늘 먼저 넣기"}</button>
          <span class="grow"></span>
          ${st.ask === askKey ? `<span class="ask">정말 지울까요? <button class="danger" type="button" data-act="delete" data-id="${esc(e.entityId)}">지우기</button><button class="quiet" type="button" data-act="ask" data-key="">취소</button></span>` : `<button class="quiet" type="button" data-act="ask" data-key="${askKey}">지우기</button>`}
        </div>
      </div>`;
        }
        const clip = (v, n) => {
          const x = String(v || "");
          return x.length > n ? `${x.slice(0, n)}…` : x;
        };
        function personSide(e) {
          const f = e.fields || {};
          const rows = defs(e.type).filter((x) => f[x.key]).map((x) => `<div class="sec"><small>${esc(x.label)}${e.sources?.[x.key] === "auto" ? '<span class="auto-tag">· 자동</span>' : ""}</small><p>${esc(clip(f[x.key], 160))}</p></div>`).join("");
          const memo = e.description ? `<div class="sec"><small>메모</small><p>${esc(clip(e.description, 160))}</p></div>` : "";
          return `<div>
      <h2 style="margin:0 0 2px">${esc(e.name)}</h2>
      ${e.aliases.length ? `<p class="sub" style="margin:0">다른 이름 · ${esc(e.aliases.join(", "))}</p>` : ""}
      ${rows}${memo}${!rows && !memo ? '<p class="sub" style="margin-top:10px">아직 적힌 칸이 없습니다.</p>' : ""}
    </div>`;
        }
        const pairsOf = (type) => (st.pairs || []).filter((p) => (p.type || "person") === type);
        function dupesHtml() {
          const byId = (id) => st.entities.find((e) => e.entityId === id);
          const type = KIND[st.view] ? st.view : "person";
          const person = type === "person";
          const pairs = pairsOf(type).map((p) => ({ ...p, ea: byId(p.a), eb: byId(p.b) })).filter((p) => p.ea && p.eb);
          return `
      <button class="back" type="button" data-act="go" data-view="${type}">${icon("back")}${KIND[type].label} 목록</button>
      <div class="eyebrow">${person ? "PEOPLE · SAME PERSON?" : "SAME ONE?"} · ${pairs.length}</div>
      <h1>${person ? "같은 사람일 수 있음" : "같은 것일 수 있음"}</h1>
      <p class="intro">이름이나 다른 이름이 겹치거나, 자동 반영이 같은 것인지 헷갈려 한 ${person ? "인물" : "설정"}입니다. 같은 ${person ? "사람" : "것"}이면 「합치기」로 하나로 모을 수 있습니다. 자동으로 합치지는 않습니다. 합친 뒤에도 「기록」에서 되돌릴 수 있습니다.</p>
      ${pairs.length ? pairs.map(({ a, b, why, ea, eb }) => {
            const key = `merge:${a}:${b}`;
            return `<div class="paper">
          <p class="sub" style="margin:0 0 10px">${esc(why)}</p>
          <div class="grid2">${personSide(ea)}${personSide(eb)}</div>
          <div class="actions">
            ${st.ask === key ? `<span class="ask">어느 이름을 남길까요? 다른 쪽 이름은 다른 이름으로 들어가고, 빈 칸은 다른 쪽 내용으로 채웁니다. 직접 쓴 칸은 그대로 둡니다.
                  <button class="danger" type="button" data-act="merge" data-keep="${esc(a)}" data-drop="${esc(b)}">「${esc(ea.name)}」 남기기</button>
                  <button class="danger" type="button" data-act="merge" data-keep="${esc(b)}" data-drop="${esc(a)}">「${esc(eb.name)}」 남기기</button>
                  <button class="quiet" type="button" data-act="ask" data-key="">취소</button></span>` : `<button class="primary" type="button" data-act="ask" data-key="${key}">합치기</button>
                 <button type="button" data-act="dismiss" data-a="${esc(a)}" data-b="${esc(b)}">${person ? "다른 사람이에요" : "다른 것이에요"}</button>`}
          </div>
        </div>`;
          }).join("") : `<div class="empty"><h2>${person ? "같은 사람일 수 있는 인물이" : "같은 것일 수 있는 설정이"} 없습니다</h2><p>이름이나 다른 이름이 겹치는 설정이 생기면 여기에 보입니다.</p></div>`}
      ${differHtml(type)}`;
        }
        function differHtml(type) {
          if (type !== "rule" && type !== "system")
            return "";
          const byId = (id) => st.entities.find((e) => e.entityId === id);
          const groups = (st.differ || []).map((g) => ({ ...g, list: g.ids.map(byId).filter(Boolean) })).filter((g) => g.list.length >= 2 && g.list.some((e) => e.type === type));
          if (!groups.length)
            return "";
          return `<div class="eyebrow" style="margin-top:22px">SAYS DIFFERENT THINGS? · ${groups.length}</div>
      <h2>서로 다른 말을 해요</h2>
      <p class="intro">같은 대상(이름의 두 낱말)을 다루는 규칙 · 시스템이에요. 서로 부딪치면 하나만 남기거나 합쳐 주세요. 자동으로 바꾸지는 않아요.</p>
      ${groups.map((g) => `<div class="paper"><p class="sub" style="margin:0 0 8px">「${esc(g.topic)}」</p><ul>${g.list.map((e) => `<li><b>${esc(e.name)}</b> <small>${esc(KIND[e.type]?.label || e.type)}${e.description ? ` · ${esc(e.description.slice(0, 80))}` : ""}</small></li>`).join("")}</ul></div>`).join("")}`;
        }
        function fieldInput(x, value, hideLabel, hidden, orig) {
          const hint = x.hint ? `<em>${esc(x.hint)}</em>` : "";
          const tr = orig != null ? ` data-orig="${esc(orig)}" data-ko="${esc(value)}" data-label="${esc(x.label)}"` : "";
          const label = `<label class="f" for="fd-${x.key}" ${hideLabel ? "hidden" : ""}>${esc(x.label)}${hint}</label>`;
          const hid = hidden === undefined ? "" : `<label class="hid-toggle"><input type="checkbox" data-hidden="${x.key}" ${hidden ? "checked" : ""}> 아직 드러나지 않음</label>`;
          return x.kind === "line" ? `<div>${label}<input id="fd-${x.key}" data-field="${x.key}" maxlength="200" value="${esc(value)}"${tr}>${hid}</div>` : `<div>${label}<textarea id="fd-${x.key}" data-field="${x.key}" maxlength="2000"${tr}>${esc(value)}</textarea>${hid}</div>`;
        }
        function extraRow(x = { label: "", value: "" }) {
          return `<div class="extra-row" data-extra><input data-x="label" maxlength="40" placeholder="칸 이름 (예: 좋아하는 것)" value="${esc(x.label)}"><textarea data-x="value" maxlength="2000" rows="1" style="min-height:42px">${esc(x.value)}</textarea><button class="quiet" type="button" data-act="drop-extra">빼기</button></div>`;
        }
        function moreEdit(e, type) {
          EDIT_ON = true;
          try {
            const places = st.entities.filter((x) => x.type === "place").sort((a, b) => a.name.localeCompare(b.name, "ko"));
            const work = type === "person" ? `<label class="f" for="fd-work">일하는 곳<em>가게 · 장소. 소속 칸에서 자동으로 잇기도 해요</em></label><select id="fd-work" style="max-width:360px"><option value="">없음</option>${places.map((x) => `<option value="${esc(x.entityId)}" ${x.entityId === e.work ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>` : "";
            const topic = type === "rule" || type === "system" ? `<label class="f" for="fd-topic">주제<em>규칙 · 시스템 화면에서 주제로 거를 때 써요</em></label><select id="fd-topic" style="max-width:240px"><option value="">고르지 않음</option>${(st.topics || []).map((t) => `<option ${t === e.topic ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>` : "";
            return [
              type === "person" ? roomHtml(e) + work : "",
              type === "rule" || type === "system" ? appliesHtml(e) + topic : "",
              type === "group" ? baseHtml(e) + rosterHtml(e) : "",
              e.timetable ? timetableHtml(e) : "",
              e.calendar ? calendarHtml(e) + calAddHtml(e) : "",
              relEditHtml(e)
            ].join("");
          } finally {
            EDIT_ON = false;
          }
        }
        const backCheckHtml = (plan) => `<div class="back-check" id="backCheck" data-no-tr><h4>원문 언어로 이렇게 저장해요</h4><dl>${plan.changed.map((c) => `<dt>${esc(c.label)} · 고친 글</dt><dd>${esc(c.ko)}</dd><dt>저장될 원문</dt><dd class="to">${esc(c.to)}</dd>`).join("")}</dl><div class="actions"><button class="primary" type="button" data-act="back-save">이대로 저장</button><button class="quiet" type="button" data-act="back-cancel">다시 고치기</button></div></div>`;
        function formHtml(e, type) {
          const isNew = st.editing === "new";
          const v = st.draft || e || {};
          const k = KIND[type];
          const d = defs(type, v);
          const f = v.fields || {};
          const lines = d.filter((x) => x.kind === "line");
          const texts = d.filter((x) => x.kind === "text" && x.key !== "state");
          const state = d.find((x) => x.key === "state");
          const hidOf = (key) => isNew || !e || !(e.fields || {})[key] ? undefined : Boolean(e.hidden?.[key]);
          const koOf = (orig) => st.viewKo && !isNew && e && !st.draft && koCache.get(String(orig || "").trim()) || null;
          const fi = (x, hideLabel) => {
            const ko = koOf(f[x.key]);
            return fieldInput(x, ko || f[x.key] || "", hideLabel, hidOf(x.key), ko ? (e.fields || {})[x.key] : undefined);
          };
          const descKo = koOf(v.description);
          return `
      <button class="back" type="button" data-act="cancel">${icon("back")}${isNew ? `${k.label} 목록` : "돌아가기"}</button>
      <div class="eyebrow">${k.en} · ${isNew ? "새로 만들기" : "고치기"}</div>
      <h1>${isNew ? `새 ${k.label}` : esc(e?.name || "")}</h1>
      <p class="intro">직접 고친 칸은 그 뒤로 자동 반영이 덮어쓰지 않습니다.</p>
      <form class="paper" id="entityForm" onsubmit="return false">
        <div class="grid2">
          <div><label class="f" for="fd-name">이름</label><input id="fd-name" maxlength="120" value="${esc(v.name || "")}"></div>
          <div><label class="f" for="fd-type">종류</label><select id="fd-type">${KINDS.map((x) => `<option value="${x.type}" ${x.type === type ? "selected" : ""}>${x.label}</option>`).join("")}</select></div>
        </div>
        <label class="f" for="fd-aliases">다른 이름<em>애칭·영어 표기·직함. 쉼표로 나눠 주세요</em></label>
        <input id="fd-aliases" value="${esc((v.aliases || []).join(", "))}">
        ${st.viewKo && !isNew ? '<p class="sub" data-no-tr>한국어 보기로 고치는 중이에요. 바꾼 칸만 저장할 때 원문 언어로 되돌려 두 글을 같이 보여 드려요.</p>' : ""}
        ${lines.length ? `<div class="grid3">${lines.map((x) => fi(x, false)).join("")}</div>` : ""}
        ${texts.map((x) => fi(x, false)).join("")}
        ${state ? `<div class="state"><small>지금 상태 · 사건으로 바뀐 것</small><p class="sub" style="margin:0 0 8px">${esc(state.hint || "")}</p>${fi(state, true)}</div>` : ""}
        ${!isNew && e ? moreEdit(e, type) : ""}
        <label class="f">추가 칸<em>이 항목에만 필요한 칸</em></label>
        <div id="extras">${(v.extra || []).map(extraRow).join("")}</div>
        <button type="button" data-act="add-extra" style="margin-top:8px">칸 추가</button>
        <label class="f" for="fd-desc">${d.length ? "메모" : "내용"}</label>
        <textarea id="fd-desc" maxlength="4000"${descKo ? ` data-orig="${esc(e.description)}" data-ko="${esc(descKo)}" data-label="메모"` : ""}>${esc(descKo || v.description || "")}</textarea>
        <label class="check"><input type="checkbox" id="fd-pinned" ${v.pinned ? "checked" : ""}> 늘 먼저 넣기 (글자 수가 모자랄 때 이 설정부터 넣습니다)</label>
        <div class="actions"><button class="primary" type="button" data-act="save">저장</button><button class="quiet" type="button" data-act="cancel">취소</button></div>
      </form>`;
        }
        function connSelectHtml(id, chosen, single) {
          const list = st.connections || [];
          const pick = chosen || (single && list.length === 1 ? list[0].id : "");
          return `<select id="${id}"><option value="">${st.connections == null ? "불러오는 중…" : list.length ? "(골라 주세요)" : "(마리나라에 연결이 없어요)"}</option>${list.map((c) => `<option value="${esc(c.id)}" ${c.id === pick ? "selected" : ""}>${esc(c.name)}${c.model ? ` · ${esc(c.model)}` : ""}</option>`).join("")}</select>`;
        }
        function newWorldHtml(first) {
          if (st.connections == null && !st.connLoading) {
            st.connLoading = true;
            loadConnections().finally(() => {
              st.connLoading = false;
              const old = root.getElementById("nw-conn");
              if (old && !old.value)
                old.outerHTML = connSelectHtml("nw-conn", "", true);
            });
          }
          return `
      <div class="eyebrow">WORLD ARCHIVE · NEW</div>
      <h1>${first ? "첫 세계관 만들기" : "새 세계관"}</h1>
      <p class="intro">세계관 하나에 인물·장소·규칙 같은 설정을 모아 두고, 채팅방마다 어떤 세계관을 읽을지 고릅니다. 여러 방이 같은 세계관을 함께 써도 됩니다.</p>
      <form class="paper" onsubmit="return false">
        <label class="f" for="nw-name">세계관 이름</label><input id="nw-name" maxlength="120" placeholder="예: 별빛 학원">
        <label class="f" for="nw-desc">시대·배경<em>설정 맨 앞에 들어갑니다</em></label><textarea id="nw-desc" maxlength="4000" placeholder="예: 1988년, 산 위의 기숙학교."></textarea>
        <label class="f" for="nw-conn">정리할 모델(마리나라 연결)<em>대화를 읽고 설정을 정리할 모델이에요. 기억 서재가 쓰는 모델과 따로입니다. 같은 걸 골라도 돼요. 나중에 「세계관 정보」에서 골라도 돼요</em></label>
        <div style="max-width:420px">${connSelectHtml("nw-conn", "", true)}</div>
        <label class="toggle" style="margin-top:14px"><input type="checkbox" id="nw-auto" checked> 자동 반영 켜기</label>
        <div class="actions"><button class="primary" type="button" data-act="create-world">만들기</button>${first ? "" : '<button class="quiet" type="button" data-act="go" data-view="overview">취소</button>'}</div>
      </form>`;
        }
        const BUDGETS = [3000, 5000, 6000, 8000, 12000, 20000, 30000];
        const BUDGET_REC = { ko: 3000, en: 6000 };
        const lawOutHtml = (p) => p?.lawOmitted ? `<p class="sub law-out"><b>규칙 · 시스템 ${p.lawOmitted}개가 글자 수 때문에 빠졌어요</b> — ${p.suggest === "pin" ? "30,000자로도 다 안 들어가요. 꼭 필요한 규칙은 카드에서 「늘 먼저 넣기」를 켜 주세요" : `추천 ${Number(p.suggest).toLocaleString()}자`}</p>` : "";
        function budgetHtml(w) {
          const cur = w.injectChars;
          const custom = st.budgetCustom || !BUDGETS.includes(cur);
          const p = st.preview && st.preview.worldId === w.worldId ? st.preview : null;
          const lang = w.summaryLang === "en" || w.summaryLang === "ko" ? w.summaryLang : p?.lang || "ko";
          const rec = BUDGET_REC[lang];
          const now = p ? `<p class="sub budget-now">지금 들어가는 글: ${Number(p.chars || 0).toLocaleString()}자 / ${Number(p.budget || cur).toLocaleString()}자${p.omitted?.length ? ` · <b>글자가 모자라 설정 ${p.omitted.length}개가 빠졌어요</b>` : ""}</p>${lawOutHtml(p)}` : "";
          return `<label class="f" for="w-budget">{{world}}에 넣을 글자 수<em>넘치면 고정하지 않은 설정부터 빠집니다. 늘리면 모델에 보내는 글도 그만큼 길어져요</em></label>
        <div class="caps" role="radiogroup" aria-label="{{world}}에 넣을 글자 수">${BUDGETS.map((n) => `<button type="button" role="radio" aria-checked="${!custom && cur === n}" class="${!custom && cur === n ? "on" : ""}" data-act="budget" data-n="${n}">${n.toLocaleString()}자${n === rec ? '<small class="rec">추천</small>' : ""}</button>`).join("")}<button type="button" role="radio" aria-checked="${custom}" class="${custom ? "on" : ""}" data-act="budget" data-n="custom">직접 입력</button></div>
        <p class="sub budget-rec">추천: ${lang === "en" ? "영어로 정리하는 세계관은 6,000자(설정이 많으면 8,000자)" : "한국어로 정리하는 세계관은 3,000자(설정이 많으면 5,000자)"}. 영어는 같은 내용이 글자로 약 2배 길어요 — 영어 6,000자 ≈ 1,600토큰, 한국어 3,000자 ≈ 1,200토큰.</p>
        <input id="w-budget" type="number" min="300" max="40000" step="100" value="${cur}" style="max-width:200px" ${custom ? "" : "hidden"} aria-label="직접 입력(300~40000자)">${now}`;
        }
        function worldHtml() {
          const w = world();
          return `
      <div class="eyebrow">WORLD · SETTINGS</div>
      <h1>세계관 정보</h1>
      <form class="paper" onsubmit="return false">
        <label class="f" for="w-name">이름</label><input id="w-name" maxlength="120" value="${esc(w.name)}">
        <label class="f" for="w-desc">시대·배경<em>설정 맨 앞에 들어갑니다</em></label><textarea id="w-desc" maxlength="4000" style="min-height:120px">${esc(w.description)}</textarea>
        ${budgetHtml(w)}
        <label class="f" for="w-mode">넣는 방식<em>어느 쪽이든 고정 → 장면 인물(짧게라도) → 규칙 · 시스템(짧게라도) → 자세히 → 남는 자리에 나머지 순서예요. 장면 방식은 최근 메시지 12개에 이름이 나온 것과 그곳의 규칙을 먼저 넣고, 다른 곳의 규칙은 넣지 않아요</em></label><select id="w-mode" style="max-width:360px"><option value="all" ${w.injectMode === "scene" ? "" : "selected"}>전부 넣기</option><option value="scene" ${w.injectMode === "scene" ? "selected" : ""}>장면에 나온 것 먼저(남는 자리에 나머지)</option></select>
        <label class="f" for="w-year">학년도 시작 달<em>시간표와 학사일정을 학년도로 나눕니다(이야기 속 날짜를 알 때)</em></label><select id="w-year" style="max-width:200px">${Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}" ${(w.yearStart || 9) === i + 1 ? "selected" : ""}>${i + 1}월</option>`).join("")}</select>
        <label class="f">{{world}} 맨 끝 두 줄<em>글자 수 안에서 고정 설정 다음으로 먼저 자리를 잡습니다</em></label>
        <label class="check"><input type="checkbox" id="w-tail-cast" ${w.tail?.cast !== false ? "checked" : ""}> [이미 있는 인물] — 이름 목록(600자까지, 최근 순 · 넘으면 「외 N명」)</label>
        <label class="check"><input type="checkbox" id="w-tail-bal" ${w.tail?.balance !== false ? "checked" : ""}> [균형] — 반복 등장 인물(두 번 이상 나왔거나 고정) 수를 칸별로</label>
        <label class="f" for="w-balance">균형 볼 칸<em>쉼표로 나눔 · 4개까지 · 기본 성별. 인물 칸 이름(성별 · 종 · 소속 …)이 아니면 인물의 추가 칸으로 생기고, 자동 반영은 근거가 있을 때만 채웁니다</em></label><input id="w-balance" maxlength="100" value="${esc(((w.balance?.length) ? w.balance : ["성별"]).join(", "))}">
        <label class="f" for="w-lang">정리 언어<em>자동: 이 방 기억 서재의 기억 언어(없으면 한국어). 영어로 정리하면 이름은 원문 그대로 두고 번역 단어장의 한국어 이름은 다른 이름에 넣어요</em></label><select id="w-lang" style="max-width:360px">${[["auto", "자동"], ["ko", "한국어"], ["en", "영어"]].map(([v, l]) => `<option value="${v}" ${(w.summaryLang || "auto") === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        <label class="f">인물 추가 칸<em>학교 세계에서 켜요. 소속 · 명단으로 알 수 있으면 코드가 채우고, 사람이 쓴 칸은 덮지 않아요</em></label><div class="row">${[["house", "기숙사"], ["year", "학년"]].map(([k, l]) => `<label class="check"><input type="checkbox" data-pf="${k}" ${(w.personFields || []).includes(k) ? "checked" : ""}> ${l}</label>`).join("")}</div>
        <label class="f" for="w-names">{{world}} 이름 표기<em>자동: 영어로 진행하는 방에서는 「원래 표기(한국어)」</em></label><select id="w-names" style="max-width:360px">${[["auto", "자동"], ["ko", "한국어만"], ["original", "원래 표기(한국어)"]].map(([v, l]) => `<option value="${v}" ${(w.nameStyle || "auto") === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        <div class="grid2">
          <div><label class="f" for="w-board">점수판 이름<em>비우면 점수를 찾지 않습니다 (예: 기숙사 점수)</em></label><input id="w-board" maxlength="40" value="${esc(w.scoreboard?.name || "")}"></div>
          <div><label class="f" for="w-unit">단위<em>예: 점</em></label><input id="w-unit" maxlength="10" value="${esc(w.scoreboard?.unit || "")}" style="max-width:140px"></div>
        </div>
        <div class="actions"><button class="primary" type="button" data-act="save-world">저장</button></div>
      </form>
      <form class="paper" onsubmit="return false">
        <h2>자동 반영</h2>
        <p class="sub" style="margin:0 0 4px">이 세계관을 읽는 방에서 답변이 오면, 아직 안 읽은 대화를 읽고 새 인물·장소·규칙과 새로 밝혀진 사실을 바로 설정에 넣습니다. 원문에 근거가 있는 것만 넣고, 직접 쓴 칸은 덮어쓰지 않습니다. 바뀐 내용은 「기록」에서 하나씩 되돌릴 수 있습니다. 가장 최근 메시지 두 개는 리롤될 수 있어 다음 차례에 읽습니다.</p>
        <p class="sub" style="margin:0 0 4px"><b>기억 서재가 쓰는 모델과 따로입니다. 같은 걸 골라도 돼요.</b></p>
        <label class="toggle" style="margin-top:14px"><input type="checkbox" id="a-on" ${w.auto?.enabled ? "checked" : ""}> 자동 반영 켜기</label>
        <div class="grid2">
          <div><label class="f" for="a-conn">정리할 모델(마리나라 연결)<em>저렴하고 긴 글을 잘 읽는 모델</em></label>
            ${connSelectHtml("a-conn", w.auto?.connectionId || "", false)}</div>
          <div><label class="f" for="a-every">몇 메시지마다 읽을까요<em>2~50</em></label><input id="a-every" type="number" min="2" max="50" value="${w.auto?.every ?? 6}" style="max-width:140px"></div>
        </div>
        <div class="actions"><button class="primary" type="button" data-act="save-auto">저장</button></div>
      </form>
      <div class="paper">
        <h2>인물 종 채우기 <small>추가 기능</small></h2>
        <p class="sub" style="margin:0 0 12px">「종」 칸이 생기기 전에 읽은 인물은 종이 비어 있습니다. 누를 때만, 종이 빈 인물의 이름 · 다른 이름 · 외형 · 메모를 모아 100명씩 작은 호출로 묻고, 사람이 아닌 존재(반려동물 · 마법 생물 같은)에만 종을 적습니다. 직접 고친 칸은 건드리지 않고, 기록에서 하나씩 되돌릴 수 있습니다. 자동 반영 연결을 씁니다.</p>
        ${tidyHtml()}
        <div class="row"><button type="button" data-act="tidy" title="한 번 스친 물건·주문 같은 규칙·시스템·일정과, 성격·메모에 섞인 사건을 후보로만 고릅니다(작은 호출). 지우지는 않습니다.">잡다한 설정 정리</button><button type="button" data-act="species-fill">인물 종 채우기</button><button type="button" data-act="hair-fill" title="머리색 · 눈색이 빈 인물을 외형 글에서만 뽑습니다(작은 호출, 지어내지 않음).">머리색 · 눈색 채우기</button><button type="button" data-act="applies-fill" title="적용되는 곳이 빈 규칙·시스템을 이름·분류·내용만으로 한 번에 묻습니다(작은 호출). 근거가 없으면 모름으로 둡니다.">규칙 적용되는 곳 채우기</button><button type="button" data-act="topic-fill" title="주제가 빈 규칙·시스템을 이름·분류·내용만으로 한 번에 묻습니다(작은 호출).">규칙 주제 채우기</button><button type="button" data-act="topic-redo" title="자동으로 붙은 주제도 다시 매깁니다(사람이 고친 것은 그대로, 기록에서 되돌릴 수 있음).">주제 다시 매기기</button><button type="button" data-act="location-fill" title="아직 어느 장소 안에도 없는 장소를 위치 칸으로 먼저 잇고, 남은 것만 작은 호출로 묻습니다.">장소 위치 채우기</button></div>
      </div>
      <div class="paper">
        <h2>백업 · 복원</h2>
        <p class="sub" style="margin:0 0 12px">이 세계관의 설정 · 관계 · 기록을 파일 하나로 내려받습니다. 복원하면 「(복원)」이 붙은 새 세계관이 생기고, 지금 세계관은 그대로입니다. 방 연결은 복원되지 않습니다.</p>
        <div class="row"><button type="button" data-act="backup">백업 내려받기</button><label class="quiet" style="cursor:pointer;padding:6px 8px">백업에서 복원<input id="restore-file" type="file" accept="application/json,.json" hidden></label></div>
      </div>
      <div class="paper">
        <h2>세계관 지우기</h2>
        <p class="sub" style="margin:0 0 12px">설정 ${st.entities.length}개도 함께 지워지고, 이 세계관을 읽던 방들은 연결이 끊깁니다. 서버의 world-archive/trash 폴더에 사본이 남습니다.</p>
        ${st.ask === "world" ? `<span class="ask">정말 「${esc(w.name)}」을(를) 지울까요? <button class="danger" type="button" data-act="delete-world">지우기</button><button class="quiet" type="button" data-act="ask" data-key="">취소</button></span>` : '<button class="danger" type="button" data-act="ask" data-key="world">세계관 지우기</button>'}
      </div>`;
        }
        const ACTION_TEXT = {
          create: (c) => `새 ${KIND[c.type]?.label || "설정"} <b>${esc(c.name)}</b>${c.by === "person" ? " · 직접 만듦" : ""}`,
          edit: (c) => {
            const label = { name: "이름", description: "메모", aliases: "다른 이름", pinned: "고정", extra: "추가 칸", type: "종류" };
            const keys = (c.keys || []).map((k) => label[k] || (st.fields[c.type] || []).find((f) => f.key === k)?.label || k);
            return `<b>${esc(c.name)}</b> · 직접 고침${keys.length ? `: ${esc(keys.join(", "))}` : ""}`;
          },
          field: (c) => `<b>${esc(c.name)}</b> · ${esc((st.fields[c.type] || []).find((f) => f.key === c.key)?.label || c.key)}: ${c.before ? `${esc(c.before)} → ` : ""}${esc(c.after)}${c.correction ? " · 정정됨" : ""}${c.why ? ` · ${esc(c.why)}` : ""}`,
          rumor: (c) => `<b>${esc(c.name)}</b> · ${esc((st.fields[c.type] || []).find((f) => f.key === c.key)?.label || c.key)}: 확인 안 됨 「${esc(c.after)}」 · ${esc(c.by2 || "소문")}의 말`,
          alias: (c) => `<b>${esc(c.name)}</b> · 다른 이름 「${esc(c.after)}」`,
          memo: (c) => `<b>${esc(c.name)}</b> · 메모: ${esc(c.after)}${c.why ? ` · ${esc(c.why)}` : ""}`,
          merge: (c) => `<b>${esc(c.name)}</b> · 「${esc(c.dropName)}」와(과) 합침`,
          rename: (c) => `<b>${esc(c.before)}</b> → <b>${esc(c.after)}</b> · 번역 단어장의 이름으로`,
          "relation-add": (c) => `관계 <b>${esc(c.name)}</b> · ${esc(c.relation?.type || "")}${c.relation?.note ? ` (${esc(c.relation.note)})` : ""}`,
          "relation-note": (c) => `관계 <b>${esc(c.name)}</b> · ${c.before ? `${esc(c.before)} → ` : ""}${esc(c.after)}`,
          "relation-differs": (c) => `관계 <b>${esc(c.name)}</b> · ${esc(c.relation?.type || "")} 서로 다른 말 — 그대로 둠`,
          "relation-flip": (c) => `관계 <b>${esc(c.name)}</b> · ${esc(c.relation?.type || "")} 방향 바뀜`,
          "relation-remove": (c) => `관계 <b>${esc(c.name)}</b> · ${esc(c.relation?.type || "")} 끝남`,
          cell: (c) => `<b>${esc(c.name)}</b> · ${esc(String(c.key || "").replace("|", " "))}: ${c.before ? `${esc(c.before)} → ` : ""}${c.after ? esc(c.after) : "지움"}${c.moved ? ` · 시간표로 옮김(${esc((st.fields[c.moved.type] || []).find((f) => f.key === c.moved.key)?.label || c.moved.key)} 칸에서)` : ""}`,
          event: (c) => `<b>${esc(c.name)}</b> · ${esc(c.after?.name || c.before?.name || "")}: ${c.before?.date && c.after?.date && c.before.date !== c.after.date ? `${esc(c.before.date)} → ` : ""}${esc(c.after?.date || c.after?.when || "")}${c.after?.cancelled && !c.before?.cancelled ? " · 취소" : ""}${c.after ? "" : " 지움"}`,
          "cell-pending": (c) => `<b>${esc(c.name)}</b> · ${esc(String(c.key || "").replace("|", " "))}: 대화에서는 「${esc(c.after)}」`,
          base: (c) => `<b>${esc(c.name)}</b> · 본거지: ${esc(c.beforeName || "없음")} → ${esc(c.afterName || "없음")}`,
          extra: (c) => `<b>${esc(c.name)}</b> · ${esc(c.key)}: ${c.before ? `${esc(c.before)} → ` : ""}${esc(c.after)}`,
          room: (c) => `<b>${esc(c.name)}</b> · 지내는 곳: ${esc(c.beforeName || "없음")} → ${esc(c.afterName || "없음")}`,
          work: (c) => `<b>${esc(c.name)}</b> · 일하는 곳: ${esc(c.beforeName || "없음")} → ${esc(c.afterName || "없음")}`,
          reveal: (c) => `<b>${esc(c.name)}</b> · ${esc((st.fields[c.type] || []).find((f) => f.key === c.key)?.label || c.key)}: 이야기에 드러남`,
          hide: (c) => `<b>${esc(c.name)}</b> · ${esc((st.fields[c.type] || []).find((f) => f.key === c.key)?.label || c.key)}: 아직 드러나지 않음(프로필에만 있음)`,
          applies: (c) => `<b>${esc(c.name)}</b> · 적용되는 곳: ${esc(c.beforeName || "세계 전체")} → ${esc(c.afterName || "세계 전체")}`,
          "alias-remove": (c) => `<b>${esc(c.name)}</b> · 이름이 아닌 다른 이름 「${esc(c.alias)}」 뗌`,
          "alias-move": (c) => `<b>${esc(c.name)}</b> · 다른 이름 「${esc(c.alias)}」을(를) 새 집단 「${esc(c.to)}」(으)로 옮김`,
          delete: (c) => `<b>${esc(c.name)}</b> 지움${c.relations?.length ? ` · 관계 ${c.relations.length}개도 함께` : ""}`
        };
        const quoted = (t) => `“${esc(String(t).trim().replace(/^["“”'「『]+|["“”'」』]+$/g, ""))}”`;
        const fmtTime = (iso) => {
          const d = new Date(iso);
          return isNaN(d) ? "" : `${fmtDate(iso)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
        };
        function historyHtml() {
          const list = st.history;
          return `
      <div class="eyebrow">HISTORY · ${list.length}</div>
      <h1>기록</h1>
      <p class="intro">자동 반영이 바꾼 내용과 직접 합친 인물입니다. 잘못 들어간 건 「되돌리기」로 하나씩 되돌릴 수 있습니다. 그 뒤에 다시 바뀌었거나 직접 고친 설정은 되돌리지 않습니다.</p>
      ${list.length ? `<div class="paper"><ul class="hist">${list.map((c) => `
        <li class="${c.undoneAt ? "undone" : ""}">
          <div class="what">${(ACTION_TEXT[c.action] || (() => esc(c.action)))(c)}</div>
          ${c.evidence ? `<div class="ev">${quoted(c.evidence)}</div>` : ""}
          <div class="when">${fmtTime(c.at)}${c.undoneAt ? " · 되돌림" : ""}</div>
          <div class="side-act">${c.undoneAt ? "" : `<button class="quiet" type="button" data-act="undo" data-id="${esc(c.id)}">되돌리기</button>`}</div>
        </li>`).join("")}</ul></div>` : '<div class="empty"><h2>아직 기록이 없습니다</h2><p>자동 반영을 켜면 대화에서 찾은 설정이 여기에 남습니다.</p></div>'}`;
        }
        function scoresHtml() {
          const w = world();
          const b = w.scoreboard || {};
          const unit = esc(b.unit || "");
          const sc = st.scores;
          const head = `
      <div class="eyebrow">SCOREBOARD · ${roomTitle()}</div>
      <h1>${esc(b.name || "점수판")}</h1>
      <p class="intro">이 방의 점수입니다. 자동 반영이 대화에서 「누가 몇 점을, 왜」를 근거 문장과 함께 찾고, 합계는 코드가 더합니다. 리롤·수정·삭제로 사라진 메시지의 점수는 합계에서 빠집니다. 합계는 {{world}}에 「[점수]」 줄로 들어갑니다.</p>`;
          if (!sc)
            return head + '<div class="empty"><h2>이 방이 이 세계관을 읽지 않습니다</h2><p>점수판은 방마다 따로입니다. 이 세계관에 연결한 방에서 열어 주세요.</p></div>';
          const totals = sc.totals.length ? `<div class="stubs">${sc.totals.map((t) => `<div class="stub"><strong>${t.total.toLocaleString()}${unit}</strong><small>${esc(t.target)}</small></div>`).join("")}</div>` : '<p class="sub">아직 점수가 없습니다.</p>';
          const add = `
      <form class="paper" onsubmit="return false">
        <h2>손으로 더하기 · 빼기</h2>
        <div class="grid2">
          <div><label class="f" for="sc-target">대상</label><input id="sc-target" maxlength="60" list="sc-targets"><datalist id="sc-targets">${sc.totals.map((t) => `<option value="${esc(t.target)}">`).join("")}</datalist></div>
          <div><label class="f" for="sc-delta">점수<em>빼려면 -10처럼</em></label><input id="sc-delta" type="number" step="1" style="max-width:140px"></div>
        </div>
        <label class="f" for="sc-reason">이유</label><input id="sc-reason" maxlength="200">
        <div class="actions"><button class="primary" type="button" data-act="score-add">기록하기</button></div>
      </form>`;
          const list = sc.events.length ? `<div class="paper"><h2>기록 ${sc.events.length}</h2><ul class="hist">${sc.events.map((e) => `
        <li class="${e.undoneAt || e.gone ? "undone" : ""}">
          <div class="what"><b>${esc(e.target)}</b> ${e.delta > 0 ? "+" : ""}${e.delta}${unit}${e.reason ? ` · ${esc(e.reason)}` : ""}${e.by === "person" ? " · 직접" : ""}</div>
          ${e.evidence ? `<div class="ev">${quoted(e.evidence)}</div>` : ""}
          <div class="when">${fmtTime(e.at)}${e.gone ? " · 메시지가 사라져 합계에서 뺌" : ""}${e.undoneAt ? " · 되돌림" : ""}</div>
          <div class="side-act">${e.undoneAt ? `<button class="quiet" type="button" data-act="score-undo" data-id="${esc(e.eventId)}" data-undo="0">다시 넣기</button>` : `<button class="quiet" type="button" data-act="score-undo" data-id="${esc(e.eventId)}" data-undo="1">되돌리기</button>`}</div>
        </li>`).join("")}</ul></div>` : "";
          return head + `<div class="paper">${totals}</div>` + add + list;
        }
        const DAY_EN = { 월: "MON", 화: "TUE", 수: "WED", 목: "THU", 금: "FRI", 토: "SAT", 일: "SUN" };
        const MONTH_EN = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
        const KO_DAYS = ["일", "월", "화", "수", "목", "금", "토"];
        const WEEK = ["월", "화", "수", "목", "금", "토", "일"];
        const ROLE_RE = /(교수|교사|선생|사감|기숙사장|반장|감독생|교장|부교장|학장|원장|단장|부단장|회장|부회장|대장|주장|관리인|관리자|사서|집사|하인|하녀|시종|주인|점원|지배인|족장|우두머리|지도자|수장|창립자|설립자|출신|졸업)/;
        const hasYear = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""));
        const utc = (d) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
        const dowOf = (d) => KO_DAYS[new Date(utc(d)).getUTCDay()];
        const fmtKo = (d) => hasYear(d) ? `${Number(d.slice(0, 4))}년 ${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일` : String(d || "").replace(/^--(\d\d)-(\d\d)$/, (_, m, dd) => `${Number(m)}월 ${Number(dd)}일`);
        function schoolYearOf(date) {
          if (!hasYear(date))
            return null;
          const start = world()?.yearStart || 9;
          const y = Number(date.slice(0, 4));
          const first = Number(date.slice(5, 7)) >= start ? y : y - 1;
          return start === 1 ? String(first) : `${first}–${String(first + 1).slice(-2)}`;
        }
        const storyToday = () => st.room?.worldId === st.worldId && st.room?.story?.date ? st.room.story : null;
        const SQ = (x) => String(x || "").normalize("NFC").toLowerCase().replace(/[\s"'“”‘’·,.()]+/g, "");
        const GROUP_ENDS = ["마법학교", "기숙사", "기사단", "가문", "집안", "일가", "학교", "학원", "조직", "무리", "일행", "family", "school", "house"];
        const groupKeysC = (g) => [...new Set([g.name, ...g.aliases || []].map(SQ).flatMap((k) => {
          const end = GROUP_ENDS.find((x) => k.endsWith(x) && k.length - x.length >= 2);
          return [k, end ? k.slice(0, -end.length) : k];
        }))].filter((k) => k.length >= 2);
        const GROUP_BUILDING = ["성", "성채", "본관", "교정", "캠퍼스", "본부", "castle", "campus", "grounds", "manor", "estate", "hall", "headquarters", "hq"];
        const VEHICLE = /(열차|기차|마차|보트|급행|호차|(^|\s)배(\s|$)|express|train|carriage|coach|boat)/i;
        function groupOfPlaceC(p, all) {
          if (p?.type !== "place" || VEHICLE.test(String(p.name || "")))
            return null;
          const nm = SQ(p.name);
          const own = all.find((g) => g.type === "group" && groupKeysC(g).some((k) => GROUP_BUILDING.some((w) => nm === k + w)));
          if (own)
            return own;
          const t = SQ(p?.fields?.location);
          if (!t)
            return null;
          if (all.some((x) => x.type === "place" && x.entityId !== p.entityId && [x.name, ...x.aliases || []].some((n) => SQ(n).length >= 2 && SQ(n) === t)))
            return null;
          const len = (g) => Math.max(0, ...groupKeysC(g).filter((k) => t.includes(k)).map((k) => k.length));
          return all.filter((g) => g.type === "group" && len(g) > 0).sort((a, b) => len(b) - len(a))[0] || null;
        }
        function worldMap() {
          const byId = new Map(st.entities.map((e) => [e.entityId, e]));
          const rels = st.relations || [];
          const up = new Map;
          for (const r of rels)
            if (r.type === "위치" && byId.get(r.from)?.type === "place" && byId.get(r.to)?.type === "place" && !up.has(r.from))
              up.set(r.from, r.to);
          const chain = (id) => {
            const out = [];
            const seen = new Set([id]);
            let x = id;
            while (up.has(x) && !seen.has(up.get(x))) {
              x = up.get(x);
              seen.add(x);
              out.push(x);
            }
            return out;
          };
          const top = (id) => chain(id).at(-1) || id;
          const inGroup = new Map;
          for (const p of st.entities.filter((e) => e.type === "place" && !up.has(e.entityId))) {
            const g = groupOfPlaceC(p, st.entities);
            if (g)
              inGroup.set(p.entityId, g.entityId);
          }
          const tabTop = (id) => inGroup.get(top(id)) || top(id);
          const heads = new Set(inGroup.values());
          const groupUp = new Map;
          for (const r of rels)
            if (r.type === "소속" && byId.get(r.from)?.type === "group" && byId.get(r.to)?.type === "group" && !groupUp.has(r.from))
              groupUp.set(r.from, r.to);
          const groupHome = (g) => {
            const seen = new Set;
            let x = g;
            while (x && !seen.has(x.entityId)) {
              seen.add(x.entityId);
              if (x.base && byId.get(x.base)?.type === "place")
                return tabTop(x.base);
              if (heads.has(x.entityId))
                return x.entityId;
              x = byId.get(groupUp.get(x.entityId));
            }
            return null;
          };
          const homeOf = (id) => {
            const e = byId.get(id);
            return !e ? null : e.type === "place" ? tabTop(id) : e.type === "group" ? groupHome(e) : e.type === "person" && e.room && byId.has(e.room) ? tabTop(e.room) : null;
          };
          const tabs = new Map;
          const tabOf = (id) => {
            if (!tabs.has(id))
              tabs.set(id, { key: id, place: byId.get(id), places: [], groups: [], rules: [], sheets: [], cals: [] });
            return tabs.get(id);
          };
          const everywhere = { key: "world", rules: [], sheets: [], cals: [] };
          const lost = { key: "unknown", rules: [], groups: [], places: [], sheets: [], cals: [] };
          for (const p of st.entities.filter((e) => e.type === "place")) {
            const t = tabTop(p.entityId);
            if (t !== p.entityId)
              tabOf(t).places.push(p);
            else
              tabOf(p.entityId);
          }
          for (const g of st.entities.filter((e) => e.type === "group")) {
            const h = groupHome(g);
            (h ? tabOf(h).groups : lost.groups).push(g);
          }
          for (const e of st.entities) {
            if (RULEISH.has(e.type)) {
              if (e.appliesTo === "world")
                everywhere.rules.push(e);
              else {
                const h = e.appliesTo && homeOf(e.appliesTo);
                (h ? tabOf(h).rules : lost.rules).push(e);
              }
            }
            if (e.timetable) {
              const h = homeOf(e.timetable.ownerId);
              (h ? tabOf(h).sheets : lost.sheets).push(e);
            }
            if (e.calendar) {
              if (!e.calendar.ownerId)
                everywhere.cals.push(e);
              else {
                const h = homeOf(e.calendar.ownerId);
                (h ? tabOf(h).cals : lost.cals).push(e);
              }
            }
          }
          const size = (t) => t.places.length + t.groups.length + t.rules.length + t.sheets.length + t.cals.length;
          const list = [...tabs.values()].filter((t) => t.place);
          for (const t of list)
            if (!size(t) && t.place.type === "place")
              lost.places.push(t.place);
          const big = list.filter((t) => size(t) && (t.place.type === "place" || heads.has(t.key))).sort((a, b) => size(b) - size(a) || a.place.name.localeCompare(b.place.name, "ko"));
          const pathOf = (p, key) => [...chain(p.entityId).reverse().filter((id) => id !== key).map((id) => byId.get(id)?.name), p.name].filter(Boolean).join(" › ");
          return { byId, big, everywhere, lost, size, pathOf, top: tabTop, homeOf, up, groupUp };
        }
        const RULEISH = new Set(["rule", "system"]);
        const caps = (list, label = (e) => e.name) => `<div class="wt-row">${list.map((e) => `<button class="cap" type="button" data-act="open" data-id="${esc(e.entityId)}" data-q="${esc(label(e).toLowerCase())}">${esc(label(e))}</button>`).join("")}</div>`;
        const ruleText = (e) => e.description || e.fields?.how || e.fields?.category || "";
        const LAW_NAME = /([^\s마]법(\s|$)|령(\s|$)|규칙|제도)|\b(?:laws?|decrees?|statutes?|acts?|codes?|charters?|treaty|treaties|rules?|regulations?|edicts?)\b/i;
        function isOnce(e) {
          return world()?.onceReady !== false && ["rule", "system", "custom", "history"].includes(e.type) && !(e.appliesTo && e.appliesTo !== "world") && !e.pinned && e.provenance?.source !== "manual" && !Object.values(e.sources || {}).includes("manual") && !LAW_NAME.test(e.name) && Number.isFinite(e.seen?.n) && e.seen.n < 2;
        }
        const topicRank = (t) => {
          const i = (st.topics || []).indexOf(t);
          return i < 0 ? 99 : i;
        };
        const ruleRow = (e) => `<div class="wt-rule" data-q="${esc(`${e.name} ${ruleText(e)} ${e.topic || ""}`.toLowerCase())}"><span class="tcap${e.topic ? "" : " none"}">${esc(e.topic || "주제 없음")}</span><div class="rb"><button class="rt" type="button" data-act="open" data-id="${esc(e.entityId)}">${esc(e.name)}</button>${st.ruleKind ? `<small class="kind">${e.type === "system" ? "시스템" : "규칙"}</small>` : ""}${ruleText(e) ? `<p class="rd">${esc(clip(ruleText(e), 220))}</p>` : ""}</div></div>`;
        function topicBar(list) {
          const n = (t) => list.filter((e) => t === "" ? true : (e.topic || "그 밖") === t).length;
          const pick = st.topicFilter || "";
          const caps = ["", ...st.topics || []].filter((t) => t === "" || t === pick || n(t)).map((t) => `<button class="cap${t === pick ? " on" : ""}" type="button" data-act="topic-filter" data-topic="${esc(t)}" aria-pressed="${t === pick}">${t ? esc(t) : "전부"}<small>${n(t)}</small></button>`).join("");
          const onceN = list.filter(isOnce).length;
          const opts = `${onceN || st.hideOnce ? `<button class="cap opt${st.hideOnce ? " on" : ""}" type="button" data-act="hide-once" aria-pressed="${!!st.hideOnce}">한 번 나옴 숨기기<small>${onceN}</small></button>` : ""}<button class="cap opt${st.ruleKind ? " on" : ""}" type="button" data-act="rule-kind" aria-pressed="${!!st.ruleKind}">규칙 · 시스템 나눠 보기</button>${!st.readOnly && st.entities.some((e) => RULEISH_T.has(e.type) && !e.topic && e.sources?.topic !== "manual") ? '<button class="cap opt" type="button" data-act="topic-fill" title="주제가 빈 규칙 · 시스템을 이름 · 분류 · 내용만으로 한 번에 묻습니다(작은 호출).">주제 채우기</button>' : ""}`;
          return `<div class="topic-bar" role="group" aria-label="주제로 거르기">${caps}${opts}</div>`;
        }
        const RULEISH_T = new Set(["rule", "system"]);
        function rulesHtml(list, key = null) {
          const m = key ? worldMap() : null;
          const pick = st.topicFilter || "";
          const shown = list.filter((e) => (!pick || (e.topic || "그 밖") === pick) && !(st.hideOnce && isOnce(e)));
          const sort = (a, b) => topicRank(a.topic) - topicRank(b.topic) || a.name.localeCompare(b.name, "ko");
          let rows;
          if (!m)
            rows = shown.slice().sort(sort).map(ruleRow).join("");
          else {
            const bigName = m.byId.get(key)?.name || "";
            const blocks = new Map;
            for (const e of shown) {
              const at = e.appliesTo && e.appliesTo !== key ? m.byId.get(e.appliesTo) : null;
              const label = at ? at.name : `${bigName} 전체`;
              if (!blocks.has(label))
                blocks.set(label, { whole: !at, path: at ? m.pathOf(at, key) : "", list: [] });
              blocks.get(label).list.push(e);
            }
            const order = [...blocks.entries()].sort(([a, x], [b, y]) => y.whole - x.whole || x.path.localeCompare(y.path, "ko") || a.localeCompare(b, "ko"));
            rows = order.length < 2 && order[0]?.[1].whole ? order[0][1].list.sort(sort).map(ruleRow).join("") : order.map(([label, b]) => `<h4 class="wt-rgrp">${esc(label)}<small>${b.list.length}</small></h4>${b.list.sort(sort).map(ruleRow).join("")}`).join("");
          }
          return `${topicBar(list)}${rows || '<p class="wt-empty">고른 주제에 맞는 것이 없습니다.</p>'}`;
        }
        function roleIn(p, g) {
          const aff = String(p?.fields?.affiliation || "");
          const named = aff.split(/[,，、]/).filter((x) => [g.name, ...g.aliases || []].some((n) => n && x.includes(n)));
          const piece = (named.length ? named : aff.split(/[,，、]/)).find((x) => ROLE_RE.test(x)) || "";
          let t = piece;
          for (const n of [g.name, ...g.aliases || []])
            t = t.split(n).join(" ");
          t = t.replace(/\s+/g, " ").trim();
          return t || (piece.match(ROLE_RE) || [""])[0];
        }
        const shortVia = (via, g) => {
          const have = new Set(String(g.name).split(/\s+/));
          const left = String(via).split(/\s+/).filter((x) => !have.has(x) && !String(g.name).includes(x)).join(" ");
          return left || via;
        };
        function rosterCard(g, subs = []) {
          const r = st.rosters?.[g.entityId];
          if (!r || r.loading) {
            if (!r)
              loadRoster(g.entityId);
            return `<div class="world-card" data-q="${esc(g.name.toLowerCase())}"><h3><button type="button" data-act="open" data-id="${esc(g.entityId)}">${esc(g.name)}</button> <span class="pill">집단</span></h3><p class="wt-empty">명단을 불러오는 중…</p></div>`;
          }
          const list = r.members || [];
          const byId = new Map(st.entities.map((e) => [e.entityId, e]));
          const open = st.rosterOpen?.has(g.entityId);
          const cap = (m, extra) => `<button class="cap" type="button" data-act="open" data-id="${esc(m.entityId)}" data-q="${esc(m.name.toLowerCase())}">${esc(m.name)}${m.unnamed ? " (이름 모름)" : extra ? ` · ${esc(extra)}` : ""}</button>`;
          const part = (kind, label, more) => {
            const rows = list.filter((m) => m.kind === kind);
            if (!rows.length)
              return "";
            const shown = kind === "member" && !open && rows.length > 6 ? rows.slice(0, 5) : rows;
            const rest = rows.length - shown.length;
            return `<div class="wt-grp">${label}${more || ""}</div><div class="wt-row">${shown.map((m) => cap(m, kind === "member" ? m.via ? shortVia(m.via, g) : "" : roleIn(byId.get(m.entityId), g))).join("")}${rest ? `<button class="cap ghost" type="button" data-act="roster-more" data-id="${esc(g.entityId)}">+ ${rest}명</button>` : ""}</div>`;
          };
          const c = r.counts || {};
          const head = c.total ? ` · 이름 아는 사람 ${c.known}명 / 전체 ${c.total}명` : ` · ${list.filter((m) => m.kind === "member").length}명`;
          const small = subs.length ? `<div class="wt-grp">작은 집단</div><div class="wt-row">${subs.map((x) => `<button class="cap" type="button" data-act="open" data-id="${esc(x.entityId)}" data-q="${esc(x.name.toLowerCase())}">${esc(x.name)}${x.fields?.size ? ` · ${esc(x.fields.size)}` : ""}</button>`).join("")}</div>` : "";
          const body = list.length ? part("member", "구성원", head) + small + part("staff", "맡은 사람") + part("past", "지난 구성원") + part("animal", "함께 사는 동물") : small + `<p class="wt-empty">아직 이 집단에 소속된 인물이 없습니다.${c.total ? ` 전체 ${c.total}명` : ""}</p>`;
          return `<div class="world-card" data-q="${esc([g.name, ...list.map((m) => m.name)].join(" ").toLowerCase())}"><h3><button type="button" data-act="open" data-id="${esc(g.entityId)}">${esc(g.name)}</button> <span class="pill">집단</span></h3>${body}</div>`;
        }
        function ttGrid(e) {
          const cellsAll = Object.entries(e.timetable?.cells || {});
          if (!cellsAll.length)
            return '<p class="wt-empty">아직 칸이 없습니다.</p>';
          const today = storyToday()?.weekday || (storyToday() ? dowOf(storyToday().date) : null);
          const spread = (d) => d === "평일" ? ["월", "화", "수", "목", "금"] : d === "매일" ? WEEK : [d];
          const at = new Map;
          for (const [k, c] of cellsAll)
            for (const d of spread(c.day))
              if (!at.has(`${d}|${c.slot}`))
                at.set(`${d}|${c.slot}`, [k, c]);
          const days = WEEK.filter((d, i) => i < 5 || cellsAll.some(([, c]) => spread(c.day).includes(d)));
          const slots = [...new Set(cellsAll.map(([, c]) => c.slot))].sort((a, b) => ttSlotRank(a) - ttSlotRank(b) || a.localeCompare(b, "ko"));
          const tones = new Map;
          const TONES = ["s1", "s2", "s3", "s4", "s5", "s6", "s7"];
          for (const s of slots)
            for (const d of days) {
              const c = at.get(`${d}|${s}`)?.[1];
              const subj = c && (c.subject || c.value);
              if (subj && !tones.has(subj))
                tones.set(subj, TONES[tones.size % TONES.length]);
            }
          const night = (s) => /밤|자정|새벽/.test(s) || ttSlotRank(s) >= 1200 && ttSlotRank(s) < 2000;
          const lesson = (s) => Number((String(s).match(/^(\d+)\s*교시/) || [])[1]) || null;
          const HOURS = ["", "한", "두", "세", "네", "다섯"];
          const covered = new Set;
          const span = new Map;
          for (const d of days)
            for (let i = 0;i < slots.length; i++) {
              const c = at.get(`${d}|${slots[i]}`)?.[1];
              if (!c || !(c.hours > 1) || !lesson(slots[i]))
                continue;
              let n = 1;
              while (n < c.hours && slots[i + n] && lesson(slots[i + n]) === lesson(slots[i]) + n && !at.has(`${d}|${slots[i + n]}`)) {
                covered.add(`${d}|${slots[i + n]}`);
                n++;
              }
              span.set(`${d}|${slots[i]}`, n);
            }
          const stars = '<i style="left:14%;top:22%"></i><i style="left:72%;top:18%"></i><i style="left:46%;top:76%"></i><i style="left:88%;top:62%"></i><i style="left:28%;top:58%"></i>';
          const box = (d, s, tall) => {
            const hit = at.get(`${d}|${s}`);
            if (!hit)
              return night(s) ? "" : '<div class="wt-free"></div>';
            const [k, c] = hit;
            const subj = c.subject || c.value;
            const extra = c.value !== subj ? c.value.startsWith(subj) ? c.value.slice(subj.length).replace(/^[\s·,—–-]+/, "") : c.value : "";
            const sub = [c.place, c.hours > 1 ? `${HOURS[c.hours] || c.hours} 시간` : "", extra].filter(Boolean).join(" · ");
            const was = c.past?.[0] ? `<div class="wt-was">이전: ${esc(c.past[0].value)}</div>` : "";
            const wait = c.pending ? `<div class="wt-was">대화에서는 「${esc(c.pending.value)}」</div>` : "";
            const q = esc(`${c.value} ${c.place || ""}`.toLowerCase());
            if (night(s))
              return `<button class="wt-night" type="button" data-act="open" data-id="${esc(e.entityId)}" data-q="${q}" title="${esc(c.evidence || "")}">${stars}<b>${esc(subj)}</b><small>${esc(sub)}</small>${was}</button>`;
            const cls = c.past?.[0] ? "changed" : tones.get(subj) || "s3";
            return `<button class="wt-c ${cls}${(e.timetable.wide || []).includes(k) ? " wide" : ""}" type="button" data-act="open" data-id="${esc(e.entityId)}" data-q="${q}" title="${esc(c.evidence || "")}" ${tall ? `style="min-height:${58 * tall + 6 * (tall - 1)}px"` : ""}><b>${esc(subj)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}${was}${wait}</button>`;
          };
          const morning = (s) => ttSlotRank(s) < 720;
          const lunchAt = slots.findIndex((s, i) => i > 0 && morning(slots[i - 1]) && !morning(s));
          const mid = Math.floor((days.length - 1) / 2);
          const lunchRow = `<tr class="wt-lunch"><td></td>${days.map((d, j) => `<td class="l${d === today ? " todaycol" : ""}">${j === mid ? "점 심" : ""}</td>`).join("")}</tr>`;
          const cellTd = (d, s, i) => {
            const n = span.get(`${d}|${s}`) || 1;
            const cls = d === today ? `todaycol${i + n - 1 === slots.length - 1 ? " end" : ""}` : "";
            return `<td ${n > 1 ? `rowspan="${n}"` : ""} class="${cls}">${box(d, s, n > 1 ? n : 0)}</td>`;
          };
          const rows = slots.map((s, i) => `${i === lunchAt ? lunchRow : ""}<tr><td class="t"><b>${esc(s)}</b></td>${days.map((d) => covered.has(`${d}|${s}`) ? "" : cellTd(d, s, i)).join("")}</tr>`).join("");
          const table = `<table class="wt-tt"><thead><tr><th class="blank"></th>${days.map((d) => `<th class="${d === today ? "today" : ""}">${d}<small>${DAY_EN[d]}</small></th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`;
          const pick = st.ttDay && days.includes(st.ttDay) ? st.ttDay : today && days.includes(today) ? today : days[0];
          const dayRows = (d) => {
            let out = "";
            for (let i = 0;i < slots.length; i++) {
              const s = slots[i];
              if (covered.has(`${d}|${s}`))
                continue;
              if (i === lunchAt)
                out += '<div class="wt-dlunch">점 심</div>';
              const n = span.get(`${d}|${s}`) || 1;
              const label = n > 1 && lesson(s) ? `${lesson(s)}–${lesson(s) + n - 1}교시` : s;
              out += `<div class="wt-drow"><div class="t"><b>${esc(label)}</b></div>${box(d, s) || '<div class="wt-free"></div>'}</div>`;
            }
            return out;
          };
          const phone = `<div class="wt-dtab">${days.map((d) => `<button type="button" data-act="tt-day" data-day="${d}" class="${d === pick ? "on" : d === today ? "td" : ""}">${d}</button>`).join("")}</div>${days.map((d) => `<div class="wt-day ${d === pick ? "on" : ""}">${dayRows(d)}</div>`).join("")}`;
          const clash = (e.timetable.overlaps || []).length ? `<p class="wt-clash">시간이 겹치는 칸이 ${e.timetable.overlaps.length}쌍 있어요 — 칸을 눌러 고르세요.</p>` : "";
          return clash + table + phone;
        }
        const kindWord = (n) => /시험/.test(n) ? "시험" : /방학/.test(n) ? "방학" : /경기|시합|대회/.test(n) ? "경기" : /연회|축제|파티/.test(n) ? "연회" : "행사";
        const kindTone = (k) => ({ 시험: "c3", 경기: "c1", 방학: "c2", 연회: "c2", 행사: "c2" })[k] || "c2";
        function calList(e, year) {
          const all = Object.values(e.calendar?.events || {});
          const evs = all.filter((x) => year === "none" ? !hasYear(x.date) : schoolYearOf(x.date) === year).sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
          if (!evs.length)
            return '<p class="wt-empty">이 학년도에는 일정이 없습니다.</p>';
          const today = storyToday()?.date || null;
          const next = today ? evs.find((x) => hasYear(x.date) && x.date >= today && !x.cancelled) : null;
          let out = "";
          let lastMonth = "";
          let lastYear = "";
          let todayShown = !today || year === "none";
          for (const x of evs) {
            if (hasYear(x.date)) {
              const y = x.date.slice(0, 4);
              const m = x.date.slice(5, 7);
              if (!todayShown && x.date >= today) {
                out += `<div class="wt-today">오늘 · ${esc(fmtKo(today))}</div>`;
                todayShown = true;
              }
              if (lastYear && y !== lastYear)
                out += `<div class="wt-newyear"><b>${y}</b></div>`;
              if (`${y}-${m}` !== lastMonth)
                out += `<div class="wt-mon"><b>${Number(m)}월</b><small>${MONTH_EN[Number(m) - 1]} ${y}</small></div>`;
              lastYear = y;
              lastMonth = `${y}-${m}`;
            }
            const left = today && hasYear(x.date) ? Math.round((utc(x.date) - utc(today)) / 86400000) : null;
            const kw = kindWord(x.name);
            const k = x.cancelled ? "취소" : left != null && left > 0 ? `${left}일 뒤` : left === 0 ? "오늘" : kw;
            const sub = x.end ? `${fmtKo(x.date)} ~ ${fmtKo(x.end)}${x.place ? ` · ${x.place}` : ""}` : [x.place, x.who].filter(Boolean).join(" · ") || (x.cancelled ? "취소됨" : "");
            const was = x.past?.[0]?.date ? `<span class="was">이전: ${esc(x.past[0].date.slice(5).replace("-", "/"))}</span>` : "";
            const cls = ["wt-ev", x === next ? "next" : kindTone(kw), left != null && left < 0 ? "past" : "", x.cancelled ? "cancel" : "", hasYear(x.date) ? "" : "noyear"].filter(Boolean).join(" ");
            const d = hasYear(x.date) ? `${Number(x.date.slice(8, 10))}<small>${dowOf(x.date)}</small>` : `${Number(String(x.date).slice(-2)) || "?"}<small>${Number(String(x.date).slice(2, 4)) || "?"}월</small>`;
            out += `<button class="${cls}" type="button" data-act="open" data-id="${esc(e.entityId)}" data-q="${esc(`${x.name} ${x.place || ""}`.toLowerCase())}" title="${esc(x.evidence || "")}"><div class="d">${d}</div><div class="n"><b>${esc(x.name)}</b><small>${esc(sub)}${was}</small></div><span class="k">${esc(k)}</span></button>`;
          }
          if (!todayShown)
            out += `<div class="wt-today">오늘 · ${esc(fmtKo(today))}</div>`;
          return out;
        }
        function yearsOf(t) {
          const set = new Set;
          let none = 0;
          for (const s of t.sheets)
            if (s.timetable.year)
              set.add(s.timetable.year);
          for (const c of t.cals)
            for (const x of Object.values(c.calendar.events || {})) {
              const y = schoolYearOf(x.date);
              if (y)
                set.add(y);
              else
                none++;
            }
          const today = storyToday()?.date;
          const years = [...set].sort();
          const now = today ? schoolYearOf(today) : years.at(-1) || null;
          if (now && !set.has(now) && years.length)
            years.push(now), years.sort();
          const chosen = st.year === "none" && none ? "none" : st.year && years.includes(st.year) ? st.year : now || years.at(-1) || (none ? "none" : null);
          return { years, now, none, chosen };
        }
        function yearsHtml(y) {
          if (!y.years.length && !y.none)
            return "";
          const cap = (v) => `<button class="wt-year ${v < y.now ? "past" : v === y.now ? "now" : "next"}${v === y.chosen ? " on" : ""}" type="button" data-act="year" data-year="${esc(v)}">${esc(v)}${v === y.now && storyToday() ? " · 지금" : ""}</button>`;
          return `<div class="wt-years"><span>학년도</span>${y.years.map(cap).join("")}${y.none ? `<button class="wt-year none${y.chosen === "none" ? " on" : ""}" type="button" data-act="year" data-year="none">연도 모름 ${y.none}</button>` : ""}</div>`;
        }
        function subtabsHtml(m, sel) {
          const t = (key, label, n) => `<button class="subtab${sel === key ? " selected" : ""}" type="button" data-act="tab" data-tab="${esc(key)}" role="tab" aria-selected="${sel === key}">${esc(label)}${n != null ? ` ${n}` : ""}</button>`;
          const go2 = (view, label) => `<button class="subtab${st.view === view ? " selected" : ""}" type="button" data-act="go" data-view="${view}">${label}</button>`;
          const w = m.everywhere;
          const lostN = m.lost.rules.length + m.lost.groups.length + m.lost.places.length + m.lost.sheets.length + m.lost.cals.length;
          return `<div class="subtabs" role="tablist">${t("world", "세계 전체", w.rules.length + w.cals.length)}${m.big.map((x) => t(x.key, x.place.name, m.size(x))).join("")}${lostN ? t("unknown", "모름", lostN) : ""}${world()?.scoreboard?.name ? go2("scores", "점수판") : ""}${go2("log", "기록")}${EMBEDDED ? `${go2("overview", "모든 설정")}${go2("world", "세계관 정보")}` : ""}</div>`;
        }
        function tabsHtml() {
          const m = worldMap();
          const keys = ["world", "unknown", ...m.big.map((x) => x.key)];
          const lostN = m.lost.rules.length + m.lost.groups.length + m.lost.places.length + m.lost.sheets.length + m.lost.cals.length;
          const sel = keys.includes(st.tab) ? st.tab : m.big[0]?.key || (m.everywhere.rules.length + m.everywhere.cals.length || !lostN ? "world" : "unknown");
          const today = storyToday();
          const todayLine = today ? ` · 이야기 속 오늘은 ${fmtKo(today.date)}(${today.weekday || dowOf(today.date)})` : "";
          const find = `<input class="wt-find" id="tabq" type="search" placeholder="이 탭에서 찾기" value="${esc(st.tabQuery || "")}" aria-label="이 탭에서 찾기">`;
          const timeParts = (t, y) => {
            const sheets = t.sheets.filter((s) => !y.chosen || y.chosen === "none" || !s.timetable.year || s.timetable.year === y.chosen);
            const ownerName = (s) => m.byId.get(s.timetable.ownerId)?.name || s.name;
            return (y.chosen === "none" ? "" : sheets.map((s) => `<div class="wt-sec">시간표 · ${esc(ownerName(s))}${s.timetable.year ? ` <small class="sub">${esc(s.timetable.year)}</small>` : ""}</div>${ttGrid(s)}`).join("")) + t.cals.map((c) => `<div class="wt-sec">학사일정 · ${esc(m.byId.get(c.calendar.ownerId)?.name || "세계")}${y.chosen ? ` <small class="sub">${y.chosen === "none" ? "연도 모름" : `${esc(y.chosen)} 학년도`}</small>` : ""}</div>${calList(c, y.chosen)}`).join("");
          };
          let body;
          if (sel === "world") {
            const t = m.everywhere;
            const y = yearsOf(t);
            body = `${yearsHtml(y)}<p class="wt-eyebrow">세계 전체</p><h1 class="wt-h1">${esc(world().name)}</h1><p class="wt-lead">어디서나 통하는 규칙 · 시스템이에요. 장면과 상관없이 {{world}}에 들어가요(장면 방식에서는 한도의 3분의 1까지)${todayLine}.</p>${find}
        <div class="wt-sec">규칙 · 시스템</div>${t.rules.length ? rulesHtml(t.rules) : '<p class="wt-empty">아직 세계 전체에 통하는 규칙이 없습니다.</p>'}${timeParts(t, y)}`;
          } else if (sel === "unknown") {
            const t = m.lost;
            body = `<p class="wt-eyebrow">모름</p><h1 class="wt-h1">어디 것인지 모름</h1><p class="wt-lead">아직 어느 장소에도 붙지 않은 것이에요. 카드에서 「적용되는 곳」 · 「본거지」 · 위치 관계를 정하면 그 장소 탭으로 옮겨 가요. 장면 방식에서는 맨 뒤에 들어가요.</p>${find}
        ${t.rules.length ? `<div class="wt-sec">규칙 · 시스템</div>${rulesHtml(t.rules)}` : ""}${t.groups.length ? `<div class="wt-sec">본거지를 모르는 집단</div>${t.groups.map((g) => rosterCard(g)).join("")}` : ""}
        ${t.places.length ? `<div class="wt-sec">따로 있는 장소</div>${caps(t.places)}` : ""}${t.sheets.length || t.cals.length ? timeParts(t, yearsOf(t)) : ""}`;
          } else {
            const t = m.big.find((x) => x.key === sel);
            const y = yearsOf(t);
            const p = t.place;
            const based = t.groups.some((g) => g.base);
            const lead = p.description || p.fields?.use || "";
            const staying = st.entities.filter((e) => e.type === "person" && e.room && m.top(e.room) === p.entityId);
            body = `${yearsHtml(y)}<p class="wt-eyebrow">${p.type === "group" ? "큰 장소 · 집단" : based ? "큰 장소 · 집단 본거지" : "큰 장소"}</p><h1 class="wt-h1">${esc(p.name)}</h1><p class="wt-lead">${esc(lead)}${lead ? /[.!?。」)]$/.test(lead.trim()) ? " " : ". " : ""}이 탭의 규칙은 장면이 여기일 때 모델에게 들어가요${todayLine}.</p>${find}
        ${t.places.length ? `<div class="wt-sec">안의 장소</div>${caps(t.places.slice().sort((a, b) => m.pathOf(a, t.key).localeCompare(m.pathOf(b, t.key), "ko")), (e) => m.pathOf(e, t.key))}` : ""}
        ${t.groups.length ? `<div class="wt-sec">집단 · 명단</div>${t.groups.filter((g) => !t.groups.some((x) => x.entityId === m.groupUp.get(g.entityId))).map((g) => rosterCard(g, t.groups.filter((x) => m.groupUp.get(x.entityId) === g.entityId))).join("")}` : ""}
        ${staying.length ? `<div class="wt-sec">여기서 지내는 사람</div>${caps(staying, (e) => `${e.name} · ${m.byId.get(e.room)?.name || ""}`)}` : ""}
        ${timeParts(t, y)}
        ${t.rules.length ? `<div class="wt-sec">규칙 · 시스템</div>${rulesHtml(t.rules, t.key)}` : ""}
        <p class="wt-empty" style="margin-top:18px"><button class="quiet" type="button" data-act="open" data-id="${esc(p.entityId)}">「${esc(p.name)}」 카드 열기</button></p>`;
          }
          return `${subtabsHtml(m, sel)}${body}<p class="sub" id="tabNoHit" hidden>이 탭에는 찾는 것이 없습니다.</p>`;
        }
        function filterTab() {
          const q = String(st.tabQuery || "").trim().toLowerCase();
          let shown = 0;
          root.querySelectorAll("main [data-q]").forEach((x) => {
            const hit = !q || x.dataset.q.includes(q);
            x.hidden = !hit;
            if (hit)
              shown++;
          });
          const none = $("#tabNoHit");
          if (none)
            none.hidden = !q || shown > 0;
        }
        function worldRailHtml() {
          const w = world();
          if (!w)
            return "";
          const m = worldMap();
          const people = st.entities.filter((e) => e.type === "person");
          const animals = people.filter((e) => String(e.fields?.species || "").trim()).length;
          const rules = st.entities.filter((e) => RULEISH.has(e.type));
          const inside = m.big.reduce((n, t) => n + t.places.length, 0);
          const p = st.preview;
          const today = storyToday();
          return `<div class="rail-title">이 세계관</div>
      <div class="rail-stat"><b>${people.length}</b><span>인물<small>${animals ? `동물 ${animals} 포함` : "&nbsp;"}</small></span></div>
      <div class="rail-stat"><b>${m.big.length}</b><span>큰 장소<small>안의 장소 ${inside}</small></span></div>
      <div class="rail-stat"><b>${rules.length}</b><span>규칙 · 시스템<small>세계 전체 ${m.everywhere.rules.length}</small></span></div>
      <div class="rail-divider"></div>
      <div class="rail-note"><h3>이 방</h3><p>${roomState().kind === "this" ? `「${esc(w.name)}」 세계관을 읽는 중이에요.` : esc(roomLine())}${today ? `<br>이야기 속 오늘: ${esc(fmtKo(today.date))}` : ""}</p></div>
      ${p && roomState().kind === "this" ? `<div class="rail-divider"></div><div class="rail-note"><h3>{{world}}에 들어갈 내용</h3><p>${p.chars.toLocaleString()} / ${p.budget.toLocaleString()}자<br>설정 ${p.included.length}개${p.omitted.length ? ` · 한도 때문에 빠진 것 ${p.omitted.length}개` : ""}${p.skipped > 0 ? ` · 장면 밖 ${p.skipped}개` : ""}</p></div>` : ""}`;
        }
        function mainHtml() {
          if (!st.loaded)
            return st.bad ? "" : '<p class="sub">불러오는 중…</p>';
          if (st.view === "new-world" || !world())
            return newWorldHtml(!st.worlds.length);
          if (st.view === "world")
            return worldHtml();
          if (st.view === "tabs")
            return tabsHtml();
          if (st.view === "log")
            return historyHtml();
          if (st.view === "scores")
            return scoresHtml();
          if (KIND[st.view]) {
            if (st.editing === "new")
              return formHtml(null, st.view);
            const e = st.entities.find((x) => x.entityId === (st.editing || st.detail));
            if (e && st.editing)
              return formHtml(e, st.view);
            if (e)
              return detailHtml(e);
            if (st.dupes)
              return dupesHtml();
            return listHtml(st.view);
          }
          return overviewHtml();
        }
        let lastScreen = "";
        function render() {
          host.setAttribute("data-theme", st.theme);
          el.side.innerHTML = sideHtml();
          el.top.innerHTML = topHtml();
          el.rail.innerHTML = railHtml();
          const screen = `${st.view}|${st.worldId}|${st.detail}|${st.editing}|${st.dupes}|${st.tab}|${st.year}`;
          const keep = screen === lastScreen ? el.main.scrollTop : 0;
          const skew = st.readOnly ? `<p class="msg bad" role="status">${esc(UPDATE_MSG)}</p>` : !target && st.serverVersion && st.serverVersion !== VERSION ? `<p class="msg bad" role="status">서버 쪽 World Archive(v${esc(st.serverVersion)})와 이 화면(v${esc(VERSION)})의 판이 달라요. 서버 쪽을 업데이트해 주세요 — 서버에서 설치 명령을 다시 실행하면 됩니다.</p>` : "";
          const nav = EMBEDDED && st.loaded && world() && st.view !== "tabs" && !st.detail && !st.editing && (["log", "scores", "world", "overview"].includes(st.view) || KIND[st.view]) ? subtabsHtml(worldMap(), null) : "";
          const viewBar = EMBEDDED && st.loaded && st.worldId ? `<div class="emb-view" data-no-tr>${viewLangHtml()}</div>` : "";
          const band = st.loaded && st.view !== "new-world" && !(st.view === "overview" && roomState().kind === "this") ? modelBandHtml(false) : "";
          el.main.innerHTML = band + viewBar + skew + (st.msg && !(st.readOnly && st.msg === UPDATE_MSG) ? `<p class="msg ${st.bad ? "bad" : ""}" role="status">${esc(st.msg)}</p>` : "") + nav + mainHtml();
          el.main.scrollTop = keep;
          lastScreen = screen;
          if (st.query)
            filterCards();
          if (st.view === "tabs" && st.tabQuery)
            filterTab();
          if (st.busy)
            root.querySelectorAll("main button, .rail button").forEach((b) => {
              b.disabled = true;
            });
          koFix([el.side, el.top, el.rail, el.main]);
          if (st.viewKo)
            koView();
          if (st.pickModel && st.view === "world" && !st.busy && st.connections != null) {
            st.pickModel = false;
            const on = root.getElementById("a-on");
            const sel = root.getElementById("a-conn");
            if (on)
              on.checked = true;
            if (sel) {
              sel.closest("form")?.scrollIntoView({ block: "start" });
              sel.focus({ preventScroll: true });
              sel.classList.add("pick-flash");
              setTimeout(() => sel.classList.remove("pick-flash"), 1600);
            }
          }
        }
        const koCache = new Map;
        const koFailed = new Set;
        const needsKo = (t) => /[A-Za-z]{2}/.test(t) && /[a-z]/.test(t) && !/[가-힣]/.test(t);
        let koAsking = false;
        function koNodes() {
          const out = [];
          for (const box of [el.main, el.rail]) {
            const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.parentElement?.closest("input,textarea,select,script,style,[data-no-tr],.eyebrow,.wt-eyebrow,.brand") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
            for (let n = w.nextNode();n; n = w.nextNode()) {
              const t = n.nodeValue.trim();
              if (t && needsKo(t))
                out.push(n);
            }
          }
          return out;
        }
        function koView() {
          const missing = new Set;
          for (const n of koNodes()) {
            const t = n.nodeValue.trim();
            const ko = koCache.get(t);
            if (ko)
              n.nodeValue = n.nodeValue.replace(t, ko);
            else if (!koFailed.has(t))
              missing.add(t);
          }
          if (!missing.size || koAsking || !st.worldId)
            return;
          koAsking = true;
          st.koBusy = true;
          refreshViewLang();
          const texts = [...missing].slice(0, 120);
          const worldId = st.worldId;
          api("POST", `/worlds/${worldId}/translate`, { texts }).then((r) => {
            for (const [k, v] of Object.entries(r.items || {}))
              koCache.set(k, v);
            for (const t of texts)
              if (!koCache.has(t))
                koFailed.add(t);
          }).catch((e) => {
            for (const t of texts)
              koFailed.add(t);
            st.msg = `한국어 보기: ${e?.message || e}`;
            st.bad = true;
          }).finally(() => {
            koAsking = false;
            st.koBusy = false;
            refreshViewLang();
            if (st.viewKo && st.worldId === worldId)
              koView();
          });
        }
        async function koFor(values) {
          const texts = [...new Set(values.map((t) => String(t || "").trim()).filter((t) => t && needsKo(t) && !koCache.has(t)))];
          if (!texts.length)
            return;
          const r = await api("POST", `/worlds/${st.worldId}/translate`, { texts });
          for (const [k, v] of Object.entries(r.items || {}))
            koCache.set(k, v);
        }
        const KO_LABEL = ".eyebrow,.wt-eyebrow,.sec small,.state small,.fact small,.rail-title,.nav-label,.wt-tt th small,.wt-mon small,.chart .num small";
        const KO_NOTE = ".pill,.card .foot,.meta,.hist .when,.auto-tag,.card .al,.sheet-head .al,.side-bottom small,.wt-ev .d small,.brand small";
        function koFix(parts) {
          const hangul = /[가-힣]/;
          for (const part of parts) {
            if (!part)
              continue;
            part.querySelectorAll(KO_LABEL).forEach((x) => {
              if (hangul.test(x.textContent))
                x.classList.add("ko", "lab");
            });
            part.querySelectorAll(KO_NOTE).forEach((x) => {
              if (hangul.test(x.textContent))
                x.classList.add("ko", "sm");
            });
          }
        }
        let searchTimer = null;
        let searchSeq = 0;
        function runSearch() {
          clearTimeout(searchTimer);
          const q = st.query.trim();
          if (!q || !st.worldId) {
            st.hits = null;
            filterCards();
            return;
          }
          filterCards();
          const seq = ++searchSeq;
          searchTimer = setTimeout(async () => {
            try {
              const r = await api("GET", `/worlds/${st.worldId}/search?q=${encodeURIComponent(q)}&types=${encodeURIComponent(KIND[st.view] ? st.view : "")}`);
              if (seq !== searchSeq)
                return;
              st.hits = new Map((r.results || []).map((x, i) => [x.entityId, { ...x, order: i }]));
              filterCards();
            } catch {}
          }, 200);
        }
        const marked = (h) => `${h.label ? `${esc(h.label)} · ` : ""}${esc(h.text.slice(0, h.start))}<mark>${esc(h.text.slice(h.start, h.end))}</mark>${esc(h.text.slice(h.end))}`;
        function filterCards() {
          const q = st.query.trim().toLowerCase();
          let shown = 0;
          root.querySelectorAll(".card").forEach((c) => {
            const found = q && st.hits ? st.hits.get(c.dataset.id) : null;
            const hit = !q || (st.hits ? !!found : c.dataset.search.includes(q));
            c.hidden = !hit;
            c.style.order = found ? String(found.order) : "";
            c.querySelector(".hit")?.remove();
            const show = found?.hits.find((h) => h.where !== "name");
            if (show)
              c.querySelector(".nm")?.insertAdjacentHTML("afterend", `<p class="hit">${marked(show)}</p>`);
            if (hit)
              shown++;
          });
          const none = $("#noHit");
          if (none)
            none.hidden = shown > 0;
        }
        const val = (id) => root.getElementById(id)?.value ?? "";
        const setVal = (v, key, value) => {
          if (key === "description")
            v.description = value;
          else
            v.fields[key] = value;
        };
        async function saveEntity(v) {
          let e;
          if (st.editing === "new")
            e = await api("POST", `/worlds/${st.worldId}/entities`, v);
          else {
            const old = st.entities.find((x) => x.entityId === st.editing);
            e = await api("PATCH", `/worlds/${st.worldId}/entities/${old.entityId}`, { ...v, revision: old.revision });
          }
          st.view = e.type;
          st.detail = e.entityId;
          st.editing = null;
          st.draft = null;
          st.backCheck = null;
          await loadEntities();
          await loadRoom();
        }
        function readForm() {
          const fields = {};
          root.querySelectorAll("[data-field]").forEach((x) => {
            fields[x.dataset.field] = x.value;
          });
          const extra = [...root.querySelectorAll("[data-extra]")].map((r) => ({ label: r.querySelector("[data-x=label]").value, value: r.querySelector("[data-x=value]").value }));
          return {
            name: val("fd-name"),
            type: val("fd-type"),
            aliases: val("fd-aliases").split(/[,，、]/).map((x) => x.trim()).filter(Boolean),
            fields,
            extra,
            description: val("fd-desc"),
            pinned: !!root.getElementById("fd-pinned")?.checked,
            ...root.querySelector("[data-hidden]") ? { hidden: Object.fromEntries([...root.querySelectorAll("[data-hidden]")].map((x) => [x.dataset.hidden, x.checked])) } : {},
            ...root.getElementById("fd-topic") ? { topic: val("fd-topic") } : {},
            ...root.getElementById("fd-work") ? { work: val("fd-work") || null } : {}
          };
        }
        const go = (view) => {
          st.view = view;
          st.hits = null;
          st.dupes = false;
          st.detail = null;
          st.editing = null;
          st.draft = null;
          st.ask = null;
          st.query = "";
          st.msg = "";
          st.fromTabs = false;
        };
        const actions = {
          go: (b) => {
            go(b.dataset.view);
            if (b.dataset.view === "log")
              return run(loadHistory);
            if (b.dataset.view === "scores")
              return run(loadScores);
            if ((b.dataset.view === "world" || b.dataset.view === "new-world") && st.connections == null) {
              render();
              return run(loadConnections);
            }
            render();
          },
          "pick-model": () => {
            go("world");
            st.pickModel = true;
            if (st.connections == null) {
              render();
              return run(loadConnections);
            }
            render();
          },
          "read-now": () => run(async () => {
            st.auto = await api("POST", `/rooms/${encodeURIComponent(activeChatId())}/auto`, { all: true });
            if (st.auto.job?.state !== "running") {
              await loadEntities();
              await loadRoom();
            }
            pollAuto();
          }),
          "read-restart": () => run(async () => {
            st.ask = null;
            st.auto = await api("POST", `/rooms/${encodeURIComponent(activeChatId())}/auto`, { all: true, restart: true });
            if (st.auto.job?.state !== "running") {
              await loadEntities();
              await loadRoom();
            }
            pollAuto();
          }),
          undo: (b) => run(async () => {
            await api("POST", `/worlds/${st.worldId}/history/${b.dataset.id}/undo`, {});
            await loadHistory();
            await loadEntities();
            await loadRoom();
          }, "되돌렸습니다."),
          dupes: () => {
            st.dupes = true;
            st.detail = null;
            st.editing = null;
            st.ask = null;
            st.msg = "";
            render();
          },
          merge: (b) => run(async () => {
            const keep = st.entities.find((x) => x.entityId === b.dataset.keep);
            const drop = st.entities.find((x) => x.entityId === b.dataset.drop);
            if (!keep || !drop)
              throw Error("설정을 찾지 못했습니다. 새로 불러온 뒤 다시 해 주세요.");
            st.ask = null;
            await api("POST", `/worlds/${st.worldId}/merge`, { keepId: keep.entityId, dropId: drop.entityId, keepRevision: keep.revision, dropRevision: drop.revision });
            await loadEntities();
            await loadRoom();
          }, "합쳤습니다. 잘못 합쳤다면 「기록」에서 되돌릴 수 있습니다."),
          dismiss: (b) => run(async () => {
            await api("POST", `/worlds/${st.worldId}/duplicates/dismiss`, { a: b.dataset.a, b: b.dataset.b });
            await loadEntities();
          }, "다른 사람으로 두었습니다. 이 두 사람은 다시 묻지 않습니다."),
          "save-auto": () => run(async () => {
            const w = world();
            const enabled = !!root.getElementById("a-on")?.checked;
            const connectionId = val("a-conn") || null;
            if (enabled && !connectionId)
              throw Error("자동 반영에 쓸 연결을 골라 주세요.");
            await api("PATCH", `/worlds/${w.worldId}`, { auto: { enabled, connectionId, every: Number(val("a-every")) }, revision: w.revision });
            await loadWorlds();
            await loadRoom();
          }, "저장했습니다."),
          "view-lang": (b) => {
            st.viewKo = b.dataset.lang === "ko";
            store.set("world-archive-view", st.viewKo ? "ko" : "orig");
            st.backCheck = null;
            render();
          },
          "back-cancel": () => {
            st.backCheck = null;
            root.getElementById("backCheck")?.remove();
          },
          "back-save": () => run(async () => {
            const plan = st.backCheck;
            if (!plan)
              return;
            st.backCheck = null;
            await saveEntity(plan.v);
          }, "저장했습니다."),
          theme: () => {
            st.theme = st.theme === "dark" ? "light" : "dark";
            store.set("world-archive-theme", st.theme);
            render();
          },
          close: () => toggle(false),
          open: (b) => {
            if (st.view === "tabs") {
              st.fromTabs = true;
              st.view = st.entities.find((x) => x.entityId === b.dataset.id)?.type || st.view;
            }
            st.detail = b.dataset.id;
            st.editing = null;
            st.ask = null;
            st.msg = "";
            render();
          },
          tab: (b) => {
            st.tab = b.dataset.tab;
            st.view = "tabs";
            st.detail = null;
            st.editing = null;
            st.ask = null;
            st.fromTabs = false;
            st.year = null;
            st.tabQuery = "";
            st.ttDay = null;
            render();
          },
          year: (b) => {
            st.year = b.dataset.year;
            render();
          },
          budget: (b) => {
            const input = root.querySelector("#w-budget");
            if (!input)
              return;
            const custom = b.dataset.n === "custom";
            st.budgetCustom = custom;
            if (!custom)
              input.value = b.dataset.n;
            input.hidden = !custom;
            b.parentElement.querySelectorAll("button").forEach((x) => {
              x.classList.toggle("on", x === b);
              x.setAttribute("aria-checked", String(x === b));
            });
            if (custom)
              input.focus();
          },
          "tt-day": (b) => {
            st.ttDay = b.dataset.day;
            render();
          },
          "roster-more": (b) => {
            st.rosterOpen.add(b.dataset.id);
            render();
          },
          new: (b) => {
            st.view = b.dataset.type;
            st.editing = "new";
            st.detail = null;
            st.draft = null;
            st.msg = "";
            render();
          },
          edit: (b) => {
            st.editing = b.dataset.id;
            st.detail = b.dataset.id;
            st.draft = null;
            st.msg = "";
            st.backCheck = null;
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            if (st.viewKo && e)
              return run(() => koFor([...Object.values(e.fields || {}), e.description || ""]));
            render();
          },
          cancel: () => {
            if (st.editing !== "new")
              st.view = st.entities.find((x) => x.entityId === st.editing)?.type || st.view;
            st.editing = null;
            st.draft = null;
            st.msg = "";
            render();
          },
          ask: (b) => {
            st.ask = b.dataset.key || null;
            render();
          },
          "add-extra": () => {
            root.getElementById("extras").insertAdjacentHTML("beforeend", extraRow());
            root.querySelector("#extras [data-extra]:last-child input")?.focus();
          },
          "drop-extra": (b) => b.closest("[data-extra]").remove(),
          save: async () => {
            const v = readForm();
            const shown = [...root.querySelectorAll("[data-orig]")];
            const changed = [];
            for (const x of shown) {
              const key = x.dataset.field || "description";
              const now = x.value;
              if (now === x.dataset.ko)
                setVal(v, key, x.dataset.orig);
              else if (now.trim() && now !== x.dataset.orig)
                changed.push({ key, label: x.dataset.label || key, ko: now });
            }
            if (!changed.length)
              return run(() => saveEntity(v), "저장했습니다.");
            if (st.busy)
              return;
            st.busy = true;
            const btn = root.querySelector('#entityForm [data-act="save"]');
            if (btn) {
              btn.disabled = true;
              btn.textContent = "원문 언어로 되돌리는 중…";
            }
            root.getElementById("backCheck")?.remove();
            let box;
            try {
              const r = await api("POST", `/worlds/${st.worldId}/translate-back`, { texts: changed.map((c) => c.ko), lang: "en" });
              changed.forEach((c, i) => {
                c.to = r.items?.[i] || "";
              });
              if (changed.some((c) => !c.to))
                throw Error("원문 언어로 되돌리지 못했어요. 다시 해 보거나 「원문」 보기에서 고쳐 주세요.");
              for (const c of changed) {
                setVal(v, c.key, c.to);
                koCache.set(c.to.trim(), c.ko);
              }
              st.backCheck = { v, changed };
              box = backCheckHtml(st.backCheck);
            } catch (e) {
              box = `<p class="msg bad" id="backCheck" role="status" data-no-tr>${esc(e?.message || String(e))}</p>`;
            } finally {
              st.busy = false;
              if (btn) {
                btn.disabled = false;
                btn.textContent = "저장";
              }
            }
            root.querySelector("#entityForm > .actions")?.insertAdjacentHTML("beforebegin", box);
            root.getElementById("backCheck")?.scrollIntoView?.({ block: "nearest" });
          },
          "name-suggest": (b) => run(async () => {
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            if (!e?.nameSuggest)
              throw Error("설정을 찾지 못했습니다. 새로 불러온 뒤 다시 해 주세요.");
            const name = e.nameSuggest;
            const aliases = [...e.aliases, e.name].filter((a, i, all) => a !== name && all.indexOf(a) === i).slice(0, 20);
            await api("PATCH", `/worlds/${st.worldId}/entities/${e.entityId}`, { name, aliases, revision: e.revision });
            await loadEntities();
            await loadRoom();
          }, "대표 이름을 바꿨습니다."),
          "glossary-name": (b) => run(async () => {
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            if (!e?.glossaryName)
              throw Error("설정을 찾지 못했습니다. 새로 불러온 뒤 다시 해 주세요.");
            const name = e.glossaryName;
            const aliases = [...e.aliases, e.name].filter((a, i, all) => a !== name && all.indexOf(a) === i).slice(0, 20);
            await api("PATCH", `/worlds/${st.worldId}/entities/${e.entityId}`, { name, aliases, revision: e.revision });
            await loadEntities();
            await loadRoom();
          }, "번역 단어장의 이름으로 바꿨습니다."),
          "group-make": (b) => run(async () => {
            await api("POST", `/worlds/${st.worldId}/group-suggestions`, { name: b.dataset.name });
            await loadEntities();
          }, "집단으로 만들었습니다. 소속 칸이 그 이름을 가리키는 인물은 명단에 들어갑니다."),
          "member-add": (b) => run(async () => {
            const personId = root.getElementById("rosterPick")?.value;
            if (!personId)
              return;
            await api("POST", `/worlds/${st.worldId}/entities/${b.dataset.group}/members`, { personId, on: true });
            await loadEntities();
          }, "명단에 더했습니다. 그 인물의 소속 칸에도 적었습니다."),
          "member-off": (b) => run(async () => {
            await api("POST", `/worlds/${st.worldId}/entities/${b.dataset.group}/members`, { personId: b.dataset.id, on: false });
            await loadEntities();
          }, "명단에서 뺐습니다. 그 인물의 소속 칸에서도 지웠습니다(기록에서 되돌릴 수 있습니다)."),
          pin: (b) => run(async () => {
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            await api("PATCH", `/worlds/${st.worldId}/entities/${e.entityId}`, { pinned: !e.pinned, revision: e.revision });
            await loadEntities();
            await loadRoom();
          }),
          delete: (b) => run(async () => {
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            await api("DELETE", `/worlds/${st.worldId}/entities/${e.entityId}`, { revision: e.revision });
            go(e.type);
            await loadEntities();
            await loadRoom();
          }, "지웠습니다."),
          link: () => run(async () => {
            await api("PUT", `/rooms/${encodeURIComponent(activeChatId())}`, { worldId: st.worldId });
            await loadRoom();
          }, "이제 이 방이 이 세계관을 읽습니다."),
          unlink: () => run(async () => {
            await api("PUT", `/rooms/${encodeURIComponent(activeChatId())}`, { worldId: null });
            await loadRoom();
          }, "연결을 끊었습니다."),
          "create-world": () => run(async () => {
            const w = await api("POST", "/worlds", { name: val("nw-name"), description: val("nw-desc"), auto: { enabled: !!root.getElementById("nw-auto")?.checked, connectionId: val("nw-conn") || null } });
            st.worldId = w.worldId;
            store.set("world-archive-world", w.worldId);
            go("overview");
            await loadWorlds();
            await loadEntities();
          }, "세계관을 만들었습니다."),
          "save-world": () => run(async () => {
            const w = world();
            await api("PATCH", `/worlds/${w.worldId}`, { name: val("w-name"), description: val("w-desc"), injectChars: Number(val("w-budget")), injectMode: val("w-mode") === "scene" ? "scene" : "all", scoreboard: { name: val("w-board"), unit: val("w-unit") }, yearStart: Number(val("w-year")) || 9, nameStyle: val("w-names") || "auto", summaryLang: val("w-lang") || "auto", personFields: [...root.querySelectorAll("[data-pf]")].filter((x) => x.checked).map((x) => x.dataset.pf), tail: { cast: !!root.getElementById("w-tail-cast")?.checked, balance: !!root.getElementById("w-tail-bal")?.checked }, balance: val("w-balance").split(/[,，]/).map((x) => x.trim()).filter(Boolean).slice(0, 4), revision: w.revision });
            await loadWorlds();
            await loadRoom();
          }, "저장했습니다."),
          pending: (b) => run(async () => {
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            await api("POST", `/worlds/${st.worldId}/entities/${e.entityId}/pending/${encodeURIComponent(b.dataset.key)}`, { revision: e.revision });
            await loadEntities();
          }, "대화의 값으로 바꿨습니다. 기록에서 되돌릴 수 있습니다."),
          "pending-drop": (b) => run(async () => {
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            await api("POST", `/worlds/${st.worldId}/entities/${e.entityId}/pending/${encodeURIComponent(b.dataset.key)}`, { revision: e.revision, discard: true });
            await loadEntities();
          }),
          "past-prompt": (b) => run(async () => {
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            if (!e)
              throw Error("설정을 찾지 못했습니다. 새로 불러온 뒤 다시 해 주세요.");
            const k = b.dataset.key;
            await api("PATCH", `/worlds/${st.worldId}/entities/${e.entityId}`, { pastInPrompt: { ...e.pastInPrompt || {}, [k]: !e.pastInPrompt?.[k] }, revision: e.revision });
            await loadEntities();
            await loadRoom();
          }),
          "score-add": () => run(async () => {
            const delta = Number(val("sc-delta"));
            if (!val("sc-target").trim() || !Number.isInteger(delta) || !delta)
              throw Error("대상과 점수(0이 아닌 정수)를 적어 주세요.");
            await api("POST", `/rooms/${encodeURIComponent(activeChatId())}/scores`, { target: val("sc-target"), delta, reason: val("sc-reason") || "손으로 고침" });
            await loadScores();
            await loadRoom();
          }, "기록했습니다."),
          "score-undo": (b) => run(async () => {
            await api("POST", `/rooms/${encodeURIComponent(activeChatId())}/scores/${encodeURIComponent(b.dataset.id)}/undo`, { undo: b.dataset.undo === "1" });
            await loadScores();
            await loadRoom();
          }),
          "cell-save": (b) => run(async () => {
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            await api("PUT", `/worlds/${st.worldId}/timetable/cell`, { entityId: e.entityId, revision: e.revision, day: root.getElementById("ttDay")?.value, slot: root.getElementById("ttSlot")?.value, value: root.getElementById("ttValue")?.value || "" });
            await loadEntities();
          }, "칸을 저장했습니다. 직접 쓴 칸은 대화가 덮어쓰지 않습니다."),
          "applies-set": (b) => run(async () => {
            const v = root.getElementById("appliesPick")?.value || null;
            await api("PUT", `/worlds/${st.worldId}/entities/${b.dataset.id}/applies-to`, { appliesTo: v });
            await loadEntities();
          }, "적용되는 곳을 바꿨습니다. 직접 정한 값은 대화가 덮어쓰지 않습니다."),
          "cell-clear": (b) => run(async () => {
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            const [day, slot] = String(b.dataset.key).split("|");
            await api("PUT", `/worlds/${st.worldId}/timetable/cell`, { entityId: e.entityId, revision: e.revision, day, slot, value: "" });
            await loadEntities();
          }, "그 칸을 지웠습니다. 기록에서 되돌릴 수 있습니다."),
          "event-pending": (b) => run(async () => {
            await api("POST", `/worlds/${st.worldId}/entities/${b.dataset.id}/calendar/pending`, { eventId: b.dataset.event, discard: b.dataset.discard === "1" });
            await loadEntities();
          }),
          "cal-gather": () => run(async () => {
            const r = await api("POST", `/worlds/${st.worldId}/calendar-gather`, {});
            await loadEntities();
            st.bad = false;
            st.msg = r.moved.length ? `학사일정으로 옮겼습니다(${r.moved.length}개): ${r.moved.map((m) => m.name).join(", ")}. 기록에서 되돌릴 수 있습니다.` : "옮길 날짜 일정이 없습니다.";
          }),
          "cell-pending": (b) => run(async () => {
            await api("POST", `/worlds/${st.worldId}/entities/${b.dataset.id}/timetable/pending`, { key: b.dataset.key, discard: b.dataset.discard === "1" });
            await loadEntities();
          }),
          "tt-gather": () => run(async () => {
            const r = await api("POST", `/worlds/${st.worldId}/timetable-gather`, {});
            await loadEntities();
            st.bad = false;
            st.msg = r.moved.length ? `시간표로 옮겼습니다(${r.moved.length}개): ${r.moved.map((m) => m.name).join(", ")}${r.left.length ? ` · 못 옮긴 것 ${r.left.length}개: ${r.left.join(", ")}` : ""}. 기록에서 되돌릴 수 있습니다.` : `옮길 수업·일과 일정이 없습니다${r.left.length ? `(요일·시간이나 주인을 모르는 것 ${r.left.length}개: ${r.left.join(", ")})` : ""}.`;
          }),
          "applies-fill": () => run(async () => {
            const r = await api("POST", `/worlds/${st.worldId}/applies-fill`, {});
            await loadEntities();
            st.bad = false;
            st.msg = `적용되는 곳이 빈 규칙·시스템 ${r.asked}개 가운데 ${r.filled.length}개를 채웠습니다(호출 ${r.calls}번). 나머지는 모름으로 둡니다. 기록에서 되돌릴 수 있습니다.`;
          }),
          "location-fill": () => run(async () => {
            const r = await api("POST", `/worlds/${st.worldId}/location-fill`, {});
            await loadEntities();
            st.bad = false;
            st.msg = `장소를 이었습니다 — 위치 칸으로 ${r.byCode.length}개, 모델로 ${r.byModel.length}개(호출 ${r.calls}번). 큰 장소 ${r.big}개. 기록에서 되돌릴 수 있습니다.`;
          }),
          "list-mode": (b) => {
            st.listMode = { ...st.listMode || {}, [b.dataset.type]: b.dataset.key };
            render();
          },
          "list-filter": (b) => {
            st.listFilter = { ...st.listFilter || {}, [b.dataset.key]: !(st.listFilter || {})[b.dataset.key] };
            render();
          },
          "rel-add": (b) => run(async () => {
            const to = root.getElementById("relTo")?.value;
            if (!to)
              return;
            await api("POST", `/worlds/${st.worldId}/relations`, { from: b.dataset.id, to, type: root.getElementById("relType")?.value || "기타", note: "" });
            await loadEntities();
          }, "관계를 더했습니다."),
          "rel-del": (b) => run(async () => {
            await api("DELETE", `/worlds/${st.worldId}/relations/${b.dataset.id}`);
            await loadEntities();
          }, "관계를 뺐습니다. 기록에서 되돌릴 수 있습니다."),
          "rel-keep": (b) => run(async () => {
            await api("PATCH", `/worlds/${st.worldId}/relations/${b.dataset.id}`, { differs: null });
            await loadEntities();
          }, "지금 방향 그대로 둡니다."),
          "rel-flip": (b) => run(async () => {
            const x = (st.relations || []).find((y) => y.relationId === b.dataset.id);
            if (!x)
              return;
            await api("PATCH", `/worlds/${st.worldId}/relations/${x.relationId}`, { from: x.to, to: x.from });
            await loadEntities();
          }, "방향을 바꿨습니다."),
          "rel-type": (b) => run(async () => {
            const x = (st.relations || []).find((y) => y.relationId === b.dataset.id);
            const type = root.querySelector(`[data-rel-type="${b.dataset.id}"]`)?.value;
            if (!x || !type || type === x.type)
              return;
            await api("POST", `/worlds/${st.worldId}/relations`, { from: x.from, to: x.to, type, note: x.note || "" });
            await api("DELETE", `/worlds/${st.worldId}/relations/${x.relationId}`);
            await loadEntities();
          }, "관계 종류를 바꿨습니다."),
          "cal-add": (b) => run(async () => {
            const name = val("calName").trim();
            const date = val("calDate").trim();
            if (!name || !date)
              throw Error("날짜와 행사 이름을 적어 주세요.");
            await api("PUT", `/worlds/${st.worldId}/calendar/event`, { entityId: b.dataset.id, name, date, place: val("calPlace").trim() });
            await loadEntities();
          }, "일정을 더했습니다."),
          "room-set": (b) => run(async () => {
            await api("PUT", `/worlds/${st.worldId}/entities/${b.dataset.id}/room`, { room: root.getElementById("roomPick")?.value || null });
            await loadEntities();
          }, "지내는 곳을 바꿨습니다."),
          "base-set": (b) => run(async () => {
            await api("PUT", `/worlds/${st.worldId}/entities/${b.dataset.id}/base`, { base: root.getElementById("basePick")?.value || null });
            await loadEntities();
          }, "본거지를 바꿨습니다."),
          tidy: () => run(async () => {
            st.tidy = await api("POST", `/worlds/${st.worldId}/tidy`, {});
            st.bad = false;
            st.msg = `후보 ${st.tidy.items.length + st.tidy.fields.length}개를 골랐습니다(호출 ${st.tidy.calls}번). 아래에서 하나씩 고르세요. 지운 것은 없습니다.`;
          }),
          "tidy-trash": (b) => run(async () => {
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            if (e)
              await api("DELETE", `/worlds/${st.worldId}/entities/${e.entityId}`, { revision: e.revision });
            await loadEntities();
            st.tidy = await api("GET", `/worlds/${st.worldId}/tidy`);
          }, "휴지통으로 보냈습니다. 기록에서 되돌릴 수 있습니다."),
          "tidy-clear": (b) => run(async () => {
            const e = st.entities.find((x) => x.entityId === b.dataset.id);
            if (e)
              await api("PATCH", `/worlds/${st.worldId}/entities/${e.entityId}`, b.dataset.key === "description" ? { description: "", revision: e.revision } : { fields: { ...e.fields, [b.dataset.key]: "" }, revision: e.revision });
            await loadEntities();
            st.tidy = await api("GET", `/worlds/${st.worldId}/tidy`);
          }, "칸을 비웠습니다. 기록에서 되돌릴 수 있습니다."),
          "tidy-keep": (b) => run(async () => {
            st.tidy = await api("POST", `/worlds/${st.worldId}/tidy/keep`, { entityId: b.dataset.id, key: b.dataset.key || null });
          }),
          "topic-filter": (b) => {
            st.topicFilter = b.dataset.topic || "";
            render();
          },
          "hide-once": () => {
            st.hideOnce = !st.hideOnce;
            render();
          },
          "rule-kind": () => {
            st.ruleKind = !st.ruleKind;
            render();
          },
          "topic-redo": () => run(async () => {
            const r = await api("POST", `/worlds/${st.worldId}/topic-fill`, { redo: true });
            await loadEntities();
            st.bad = false;
            st.msg = `규칙·시스템 ${r.asked}개의 주제를 다시 물어 ${r.filled.length}개를 바꿨습니다(호출 ${r.calls}번). 기록에서 되돌릴 수 있습니다.`;
          }),
          "topic-fill": () => run(async () => {
            const r = await api("POST", `/worlds/${st.worldId}/topic-fill`, {});
            await loadEntities();
            st.bad = false;
            st.msg = `주제가 빈 규칙·시스템 ${r.asked}개 가운데 ${r.filled.length}개를 채웠습니다(호출 ${r.calls}번). 기록에서 되돌릴 수 있습니다.`;
          }),
          "hair-fill": () => run(async () => {
            const r = await api("POST", `/worlds/${st.worldId}/hair-fill`, {});
            await loadEntities();
            st.bad = false;
            st.msg = `머리색 · 눈색이 빈 인물 ${r.asked}명 가운데 ${r.filled.length}명을 외형 글에서 채웠습니다(호출 ${r.calls}번). 기록에서 되돌릴 수 있습니다.`;
          }),
          "species-fill": () => run(async () => {
            const r = await api("POST", `/worlds/${st.worldId}/species-fill`);
            await loadEntities();
            st.bad = false;
            st.msg = r.filled.length ? `종을 채웠습니다(${r.filled.length}명): ${r.filled.map((x) => `${x.name} — ${x.species}`).join(", ")}. 기록에서 되돌릴 수 있습니다.` : `종이 빈 인물 ${r.asked}명 가운데 사람이 아닌 존재를 찾지 못했습니다.`;
          }),
          backup: () => run(async () => {
            const w = world();
            const file = await api("GET", `/worlds/${w.worldId}/export`);
            const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 1)], { type: "application/json" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = `세계관-${w.name.replace(/[\/:*?"<>|]+/g, "_")}-${new Date().toISOString().slice(0, 10)}.json`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 5000);
          }, "백업 파일을 내려받았습니다."),
          "delete-world": () => run(async () => {
            const w = world();
            await api("DELETE", `/worlds/${w.worldId}`, { revision: w.revision });
            st.worldId = null;
            go("overview");
            await loadWorlds();
            await loadEntities();
            await loadRoom();
          }, "지웠습니다.")
        };
        root.addEventListener("click", (ev) => {
          const b = ev.target.closest("button");
          if (!b || b.disabled)
            return;
          if (b === el.launch)
            return toggle();
          const act = b.dataset.act;
          if (act && actions[act])
            actions[act](b);
        });
        root.addEventListener("change", (ev) => {
          if (ev.target.id === "worldSelect") {
            st.worldId = ev.target.value;
            store.set("world-archive-world", st.worldId);
            const keep = KIND[st.view] || st.view === "log" || st.view === "tabs" ? st.view : "overview";
            st.tab = null;
            st.year = null;
            go(keep);
            run(async () => {
              await loadEntities();
              if (keep === "log")
                await loadHistory();
            });
            st.scores = null;
          } else if (ev.target.id === "fd-type" && st.editing) {
            const now = readForm();
            st.draft = { ...now, fields: { ...st.draft?.fields || {}, ...now.fields } };
            st.view = now.type;
            render();
          }
        });
        root.addEventListener("change", (ev) => {
          if (ev.target.id !== "restore-file" || !ev.target.files?.[0])
            return;
          const f = ev.target.files[0];
          ev.target.value = "";
          run(async () => {
            let file;
            try {
              file = JSON.parse(await f.text());
            } catch {
              throw Error("백업 파일을 읽지 못했습니다.");
            }
            const r = await api("POST", "/worlds/import", file);
            await loadWorlds();
            st.worldId = r.world.worldId;
            go("overview");
            await loadEntities();
            await loadRoom();
          }, "새 세계관으로 복원했습니다.");
        });
        root.addEventListener("input", (ev) => {
          if (ev.target.id === "q") {
            st.query = ev.target.value;
            runSearch();
          }
          if (ev.target.id === "tabq") {
            st.tabQuery = ev.target.value;
            filterTab();
          }
        });
        el.backdrop.addEventListener("click", () => toggle(false));
        root.addEventListener("keydown", (ev) => {
          if (!target && ev.key === "Escape" && !el.panel.hidden)
            toggle(false);
        });
        let watch = null;
        let lastChat = "";
        function toggle(open = el.panel.hidden) {
          el.panel.hidden = !open;
          el.backdrop.hidden = !open;
          el.launch.hidden = open || tabShown();
          el.launch.setAttribute("aria-expanded", String(open));
          clearInterval(watch);
          clearTimeout(pollTimer);
          if (!open)
            return;
          lastChat = activeChatId();
          render();
          run(() => loadAll(true));
          watch = setInterval(() => {
            const now = activeChatId();
            if (now !== lastChat && !st.busy) {
              lastChat = now;
              run(loadRoom);
            }
          }, 1000);
        }
        function tabShown() {
          return !target && document.documentElement.dataset.memoryWorldTab === "on";
        }
        if (!target)
          setInterval(() => {
            if (el.panel.hidden)
              el.launch.hidden = tabShown();
          }, 2000);
        if (target)
          toggle(true);
        else
          render();
        return { host, setTheme(t) {
          if (t === "dark" || t === "light") {
            st.theme = t;
            render();
          }
        }, railHtml: () => st.loaded ? worldRailHtml() : "" };
      }
      if (EMBEDDED)
        globalThis.__memoryWorldPanel = { version: VERSION, contract: PANEL_CONTRACT, start: (target, opts) => boot(target, opts) };
      else
        boot(null);
    })();
  })();
  install();
  host.onCleanup?.(cleanup);
  return { launcher, toggle: () => LV.toggle(), open: () => {
    if (!open)
      LV.toggle();
  }, close: closeLibrary, isOpen: () => open, dispose: cleanup, setRoom: (id) => {
    room = id;
  } };
}

// src/frontend.js
function setup(ctx, opts = {}) {
  const doc = opts.document || globalThis.document;
  const win = opts.window || globalThis.window;
  const link = createLink(ctx, opts.link);
  const hosts = new Set;
  let alive = true;
  const guard = createOverlayGuard({ doc, win });
  const memoryGuard = guard.register({ label: "기억 서재 닫기", close: () => memory?.close(), escape: true });
  const getChatId = () => {
    try {
      const c = ctx.getActiveChat?.();
      if (c && typeof c.chatId === "string")
        return c.chatId;
    } catch {}
    try {
      return ctx.state?.get?.("chat.active")?.chatId || "";
    } catch {
      return "";
    }
  };
  const fireChat = () => {
    setTimeout(() => {
      shell?.refresh?.();
    }, 0);
  };
  const offs = [attachSummarizationFrontend(ctx), attachPresetStatusFrontend(ctx)];
  for (const ev of ["CHAT_SWITCHED", "CHAT_CHANGED"]) {
    try {
      const off = ctx.events?.on?.(ev, fireChat);
      if (typeof off === "function")
        offs.push(off);
    } catch {}
  }
  try {
    const off = ctx.state?.subscribe?.("chat.active", fireChat);
    if (typeof off === "function")
      offs.push(off);
  } catch {}
  const mountHost = (el) => {
    hosts.add(el);
    (doc.body || doc.documentElement).append(el);
  };
  const { marinara, runCleanups } = createMarinara(link);
  let memory = null;
  let launcherVisible = true;
  const memoryLV = {
    css: MEMORY_OVERRIDES,
    selectionParts: (range) => selectedMessageParts(range, doc),
    fetch: createFetch(link),
    syncGlossary: (id) => link.call("POST", "ext/translator/sync", { chatId: id }),
    activeChatId: getChatId,
    mountHost,
    onOpen: (open) => memoryGuard.sync(open),
    toggle: null
  };
  const seedTheme = () => {
    try {
      if (win.localStorage?.getItem("memory-module-theme"))
        return;
      const bg = win.getComputedStyle(doc.documentElement).getPropertyValue("--lumiverse-bg") || "";
      const m = bg.match(/[\d.]+/g);
      if (m && m.length >= 3) {
        const lum = (0.2126 * +m[0] + 0.7152 * +m[1] + 0.0722 * +m[2]) / 255;
        win.localStorage?.setItem("memory-module-theme", lum < 0.5 ? "dark" : "light");
      }
    } catch {}
  };
  const mountMemoryNow = () => {
    if (memory || !alive)
      return memory;
    seedTheme();
    try {
      memory = mountMemory(marinara, memoryLV);
      setLauncherVisible(memory?.launcher, launcherVisible);
    } catch (e) {
      console.warn("[memory-library] 기억 서재 화면을 열지 못했어요", e);
    }
    return memory;
  };
  const openMemory = () => {
    const m = mountMemoryNow();
    return m?.open();
  };
  let shell = null;
  shell = createShell(ctx, {
    link,
    getChatId,
    openMemory,
    isOpen: () => memory?.isOpen() === true,
    doc,
    setFloatingButtonVisible: (visible) => {
      launcherVisible = visible;
      setLauncherVisible(memory?.launcher, visible);
    }
  });
  mountMemoryNow();
  return () => {
    alive = false;
    for (const off of offs) {
      try {
        off();
      } catch {}
    }
    try {
      shell.dispose();
    } catch {}
    try {
      memory?.dispose();
    } catch {}
    try {
      runCleanups();
    } catch {}
    for (const h of hosts) {
      try {
        h.remove();
      } catch {}
    }
    try {
      guard.dispose();
    } catch {}
    link.dispose();
  };
}
export {
  setup
};

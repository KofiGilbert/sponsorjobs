/* The Orb's own view (2026-11-26, owner approved): SponsorJobs' floating assistant.
 *
 * The in-app browser is a NATIVE view laid over the app page, so nothing the page draws can sit
 * above it. The Orb is therefore a small view of its own, transparent, added AFTER the pane (and
 * raised again whenever the pane is created), with tight bounds: the ball alone, growing only
 * while a bubble shows. Its page is the engine's /orb; it holds no data and is told what to show
 * by the app page (orb:set), and its clicks go back to the app page (orb:event).
 *
 * Where it sits: bottom right of its anchor, which the app page reports: the Browser pane while
 * that is showing (Autofill happens there), else the whole window. A quiet run's pane is out of
 * sight, so the page reports the window then. The person may drag it (a 4 px threshold tells a
 * click from a drag), the spot is kept per anchor, and its menu's "Put back in the corner" resets it
 * (2026-12-02: no double click on the Orb any more; one click opens the mini chat).
 *
 * (2026-12-03, Kofi) It never moves by itself: the bottom right of the WINDOW (one spot, whether the
 * Browser pane shows or not), or where the person dragged it (kept, and kept across restarts). It
 * no longer steps aside for the pointer, a field or a button: the person drags it if it is in the way.
 * The mini chat's panel may fold to one line over what the app reports it covers; the Orb stays.
 *
 * orbRect() is pure so tests can pin it (tests/test_orb_js.py). */
"use strict";

const BOX = 72;              // the ball's box in page pixels: 56 px ball plus its glow
const MARGIN = 16;           // default gap from the anchor's bottom right corner

function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }

// anchor: {x, y, width, height} in window points. offset: {r, b} points from the anchor's right
// and bottom edges to the ball's box. content: {w, h} the page's size in page pixels (ball and
// bubble). win: {width, height} the window's content size in points. zoom: the app's zoom.
// Returns the view's rect in points, where the bubble opens (side, vert) and the clamped offset.
function place({ anchor, offset, content, win, zoom }) {
  const z = num(zoom, 1) > 0 ? num(zoom, 1) : 1;
  const W = Math.max(0, num(win && win.width, 0)), H = Math.max(0, num(win && win.height, 0));
  const a = anchorOf(anchor, W, H);
  const s = BOX * z;
  const def = MARGIN * z;
  const r0 = offset && Number.isFinite(Number(offset.r)) ? Number(offset.r) : def;
  const b0 = offset && Number.isFinite(Number(offset.b)) ? Number(offset.b) : def;
  // the ball's box, kept inside the window
  const right = Math.min(Math.max(a.x + a.width - r0, s), Math.max(s, W));
  const bottom = Math.min(Math.max(a.y + a.height - b0, s), Math.max(s, H));
  const side = right - s / 2 > W / 2 ? "right" : "left";     // right: the bubble opens to the left
  const vert = bottom - s / 2 > H / 2 ? "up" : "down";       // up: the bubble opens above
  const cw = Math.max(s, num(content && content.w, BOX) * z);
  const ch = Math.max(s, num(content && content.h, BOX) * z);
  let x = side === "right" ? right - cw : right - s;
  let y = vert === "up" ? bottom - ch : bottom - s;
  x = Math.max(0, Math.min(x, Math.max(0, W - cw)));
  y = Math.max(0, Math.min(y, Math.max(0, H - ch)));
  const rect = { x: Math.round(x), y: Math.round(y), width: Math.round(Math.min(cw, W || cw)), height: Math.round(Math.min(ch, H || ch)) };
  const ball = { x: right - s, y: bottom - s, width: s, height: s };
  return { rect, ball, side, vert, offset: { r: a.x + a.width - right, b: a.y + a.height - bottom } };
}

function anchorOf(anchor, W, H) {
  return anchor && num(anchor.width, 0) > 0 && num(anchor.height, 0) > 0
    ? { x: num(anchor.x, 0), y: num(anchor.y, 0), width: num(anchor.width, 0), height: num(anchor.height, 0) }
    : { x: 0, y: 0, width: W, height: H };
}

const PAD = 8;               // points kept clear around what the Orb must not cover
const CHAT_SETTLE_MS = 1200; // the mini chat opens out again only after the full panel fits this long
function hits(rect, avoid) {
  return (avoid || []).some((v) => v && num(v.width, 0) > 0 && num(v.height, 0) > 0
    && rect.x < v.x + v.width + PAD && rect.x + rect.width > v.x - PAD
    && rect.y < v.y + v.height + PAD && rect.y + rect.height > v.y - PAD);
}

// (2026-12-03, Kofi: "stop shifting the orb around when typing or because you feel it is blocking
// something, we will keep it in the bottom corner ... if the user wants to move it because it is
// blocking something, the user can do that") The Orb's place never changes by itself: where the
// person put it, else the window's bottom right. Nothing it might cover moves it; only the bubble
// opens above or to the left of it to fit. (``avoid`` is accepted and ignored.)
function orbRect(args) {
  return Object.assign(place(args), { moved: false });
}

// (2026-12-02) The mouse pointer for the Orb's eyes: a point on the screen (screen.getCursorScreenPoint,
// in points), the window's content bounds on the screen, the view's bounds in the window (points) and
// the app's zoom. Returns the point in the Orb page's CSS pixels, from the view's top left (it may lie
// far outside the page: the eyes follow the pointer anywhere on the screen).
function cursorInView(point, contentBounds, viewBounds, zoom) {
  const z = num(zoom, 1) > 0 ? num(zoom, 1) : 1;
  const ox = num(contentBounds && contentBounds.x, 0) + num(viewBounds && viewBounds.x, 0);
  const oy = num(contentBounds && contentBounds.y, 0) + num(viewBounds && viewBounds.y, 0);
  return { x: Math.round((num(point && point.x, 0) - ox) / z), y: Math.round((num(point && point.y, 0) - oy) / z) };
}

// (2026-12-02, owner approved) The mini chat lives in this view, above (or below) the ball. It obeys
// what the app reports it must not cover (the chat's own input box): the Orb never moves for it
// (2026-12-03, Kofi); when the full panel would cover it, the panel folds to a single line.
// args: orbRect's arguments with the panel's current content; full: the full panel's size (page px).
function chatCompact(args, full) {
  const avoid = (args && args.avoid) || [];
  if (!avoid.length || !full) return false;
  const r = orbRect(Object.assign({}, args, { content: full }));
  return hits(r.rect, avoid);
}

// (2026-12-16) What the Orb's page is told after each resize: the view's bounds and the ball's box,
// in the page's CSS pixels (window points / zoom). The mini chat zooms out of Maud's centre and waits
// for the view to have its new size before it shows anything (ui/static/orb_chat.js).
function viewInfo(out, zoom) {
  const z = num(zoom, 1) > 0 ? num(zoom, 1) : 1;
  const px = (v) => Math.round(num(v, 0) / z * 100) / 100;
  const r = (out && out.rect) || {}, b = (out && out.ball) || {};
  return { x: px(r.x), y: px(r.y), w: px(r.width), h: px(r.height),
           ball: { x: px(b.x), y: px(b.y), w: px(b.width), h: px(b.height) }, side: out && out.side, vert: out && out.vert };
}

// Cmd+J (Mac) / Ctrl+J (elsewhere) as Electron's before-input-event reports it: opens or closes the
// mini chat from anywhere in the window, the job site in the pane included.
function isChatKey(input, platform) {
  const i = input || {};
  if (i.type && i.type !== "keyDown") return false;
  if (String(i.key || "").toLowerCase() !== "j" || i.shift || i.alt) return false;
  return platform === "darwin" ? !!i.meta && !i.control : !!i.control && !i.meta;
}

// A point in the Orb page's CSS pixels -> window points (the inverse of cursorInView's view part).
// A click on the view's clear part (around the panel or the bubble) is handed on to what is under it.
function windowPoint(viewBounds, pt, zoom) {
  const z = num(zoom, 1) > 0 ? num(zoom, 1) : 1;
  return { x: Math.round(num(viewBounds && viewBounds.x, 0) + num(pt && pt.x, 0) * z),
           y: Math.round(num(viewBounds && viewBounds.y, 0) + num(pt && pt.y, 0) * z) };
}

// The view itself. deps: { win, WebContentsView, server, preload, readPrefs, writePrefs }.
function createOrb(deps) {
  const { win, WebContentsView, server, preload, readPrefs, writePrefs } = deps;
  const onReady = deps.onReady || (() => {});   // tells the app page the Orb's page is up
  let view = null;
  let ready = false;
  let state = { visible: false, anchor: null, kind: "window" };
  let last = null;                    // the app's last payload, replayed when the page (re)loads
  let content = { w: BOX, h: BOX };
  let place = { side: "right", vert: "up" };
  let drag = null;                    // { kind, r, b } at the drag's start
  let avoid = [];                     // rects in window points the Orb must not cover (setAvoid)
  let shown = null;                   // the bounds set last, and the spot they came from
  let glideTimer = null;
  let idle = null;                    // the person's activity (setIdle), replayed when the page (re)loads
  let cursorKey = "";                 // the pointer's place last sent to the page (setCursor)
  let viewKey = "";                   // the view's bounds last sent to the page (orb:view)
  let appKey = "";                    // the same, last sent to the app page (orb:event kind "view")
  // the mini chat (2026-12-02): open, shrunk to one line, the full panel's last size, the focus asked for
  let chat = { open: false, compact: false, full: null, focus: 0, fitAt: 0, timer: null };
  const focusBack = deps.focusBack || (() => {});   // the window or the site, where the keys were before

  const zoom = () => { try { return win.webContents.getZoomFactor(); } catch (e) { return 1; } };
  const offsets = () => (readPrefs().orb || {});
  const SPOT = "window";              // the one saved spot (2026-12-03): the window's, whatever is docked
  const offsetFor = (kind) => offsets()[kind] || null;
  function saveOffset(kind, off) {
    const p = readPrefs();
    p.orb = Object.assign({}, p.orb || {}, { [kind]: off ? { r: Math.round(off.r), b: Math.round(off.b) } : undefined });
    if (!off) delete p.orb[kind];
    writePrefs(p);
  }

  function ensure() {
    if (view) return view;
    view = new WebContentsView({
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false,
                        transparent: true },
    });
    view.setBackgroundColor("#00000000");
    view.setVisible(false);
    const wc = view.webContents;
    // The Orb's page never leaves /orb and never opens anything.
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (e) => e.preventDefault());
    // transparent: set again once the page is up, or the page's first paint brings an opaque ground
    wc.on("dom-ready", () => { try { view.setBackgroundColor("#00000000"); } catch (e) { /* gone */ } });
    wc.on("did-finish-load", () => { ready = true; viewKey = ""; send(); sendIdle(); layout(); onReady(); });
    wc.on("render-process-gone", () => { ready = false; setTimeout(() => { try { if (view) wc.reload(); } catch (e) { /* gone */ } }, 1500); });
    win.contentView.addChildView(view);
    wc.setZoomFactor(zoom());
    wc.loadURL(server + "/orb");
    return view;
  }

  function send() {
    if (!view || !ready || !last) return;
    try { view.webContents.send("orb:update", Object.assign({}, last, { place: Object.assign({}, place, { compact: chat.open && chat.compact, room: room() }) })); } catch (e) { /* gone */ }
  }

  // the window's size in the Orb page's pixels: the mini chat's list never grows past it
  function room() {
    try { const b = win.getContentBounds(), z = zoom(); return { w: Math.round(b.width / z), h: Math.round(b.height / z) }; } catch (e) { return null; }
  }

  function sendIdle() {
    if (!view || !ready || !idle) return;
    try { view.webContents.send("orb:idle", idle); } catch (e) { /* gone */ }
  }

  // (2026-12-25) the app page hears where Maud and her chat sit (its CSS pixels; null: not shown), so
  // a pointer Maud asks for never lands on something her own panel covers (ui/static/maud_point.js)
  function tellApp(vi) {
    const msg = vi ? { kind: "view", x: vi.x, y: vi.y, w: vi.w, h: vi.h } : { kind: "view", w: 0, h: 0 };
    const k = JSON.stringify(msg);
    if (k === appKey) return;
    appKey = k;
    try { if (win && !win.isDestroyed()) win.webContents.send("orb:event", msg); } catch (e) { /* gone */ }
  }
  // a reloaded app page has forgotten it: the next layout tells it again
  try { win.webContents.on("did-finish-load", () => { appKey = ""; }); } catch (e) { /* no page yet */ }

  function layout() {
    if (!view) return;
    if (!state.visible) { view.setVisible(false); tellApp(null); return; }
    let size = { width: 0, height: 0 };
    try { const b = win.getContentBounds(); size = { width: b.width, height: b.height }; } catch (e) { return; }
    const z = zoom();
    try { if (view.webContents.getZoomFactor() !== z) view.webContents.setZoomFactor(z); } catch (e) { /* gone */ }
    // (2026-12-03, Kofi) one place: the window's bottom right, or where the person dragged it; never
    // the pane's or the column's corner, never stepping aside
    const anchor = null;
    const off = drag ? drag.now : offsetFor(SPOT);
    // while the person drags, it goes where their hand goes; else it steps aside when it must
    // the app's own controls the page reports (the chat's input box), and in the pane what the
    // page there shows (setAvoid)
    const own = (state.avoid || []).map((r) => ({ x: num(r.x, 0) * z, y: num(r.y, 0) * z, width: num(r.width, 0) * z, height: num(r.height, 0) * z }));
    const avoidAll = drag ? [] : own.concat(state.kind === "pane" ? avoid : []);
    const out = orbRect({ anchor, offset: off, content, win: size, zoom: z });
    // the mini chat: shrink to one line when the full panel fits nowhere free, back when it does
    // (at once to one line, so it never covers the form; back to full only once the full panel has
    // fitted for CHAT_SETTLE_MS, so it does not open and fold at every field the pointer passes)
    if (chat.open && !drag) {
      if (!chat.compact) chat.full = content;
      const small = chatCompact({ anchor, offset: off, win: size, zoom: z, avoid: avoidAll }, chat.full);
      clearTimeout(chat.timer);
      if (small) {
        chat.fitAt = 0;
        if (!chat.compact) { chat.compact = true; send(); }
      } else if (chat.compact) {
        const now = Date.now();
        if (!chat.fitAt) chat.fitAt = now;
        if (now - chat.fitAt >= CHAT_SETTLE_MS) { chat.compact = false; chat.fitAt = 0; send(); }
        else chat.timer = setTimeout(layout, CHAT_SETTLE_MS - (now - chat.fitAt) + 20);
      }
    }
    if (drag) drag.clamped = out.offset;
    const spot = Math.round(out.ball.x) + "," + Math.round(out.ball.y);
    // a new spot (stepping aside, or back): a short glide; a bubble growing in place: at once
    if (shown && shown.spot !== spot && !drag && shown.visible) glide(shown.rect, out.rect);
    else { clearInterval(glideTimer); glideTimer = null; view.setBounds(out.rect); }
    shown = { rect: out.rect, spot, visible: !!ready };
    view.setVisible(ready);
    // the page hears the view's new bounds right after they are set: the mini chat's zoom waits on them
    const vi = viewInfo(out, z), vk = JSON.stringify(vi);
    if (ready && vk !== viewKey) { viewKey = vk; try { view.webContents.send("orb:view", vi); } catch (e) { /* gone */ } }
    tellApp(ready ? vi : null);
    if (out.side !== place.side || out.vert !== place.vert) { place = { side: out.side, vert: out.vert }; send(); }
  }

  // About 180 ms in ten steps (setBounds has no animation of its own on a view).
  function glide(from, to) {
    clearInterval(glideTimer);
    let i = 0;
    const N = 10;
    glideTimer = setInterval(() => {
      i += 1;
      const t = i / N, e = 1 - Math.pow(1 - t, 3);
      const r = { x: Math.round(from.x + (to.x - from.x) * e), y: Math.round(from.y + (to.y - from.y) * e),
                  width: Math.round(to.width), height: Math.round(to.height) };
      try { if (view) view.setBounds(i >= N ? to : r); } catch (err) { /* gone */ }
      if (i >= N) { clearInterval(glideTimer); glideTimer = null; }
    }, 18);
  }

  return {
    // From the app page: { visible, anchor: {x,y,width,height} in page pixels, kind, ...what to show }.
    set(payload) {
      const p = payload || {};
      state = { visible: !!p.visible, anchor: p.anchor || null, kind: p.kind === "pane" ? "pane" : "window",
                avoid: Array.isArray(p.avoid) ? p.avoid.slice(0, 8) : [] };
      last = Object.assign({}, p);
      delete last.anchor; delete last.avoid;
      if (state.visible) ensure();
      // the mini chat: the person opened it (a click, the shortcut): the keys go to its box; closed
      // while its box had them: back where they were. Never on its own: only a new focus ask moves them.
      const c = p.chat || {};
      const wasOpen = chat.open;
      chat.open = !!(c.open && state.visible);
      if (!chat.open) { chat.compact = false; chat.fitAt = 0; clearTimeout(chat.timer); }
      if (chat.open && c.focus && c.focus !== chat.focus && view) {
        chat.focus = c.focus;
        try { view.webContents.focus(); } catch (e) { /* gone */ }
      }
      if (wasOpen && !chat.open && view) {
        let had = false;
        try { had = view.webContents.isFocused(); } catch (e) { had = false; }
        if (had) focusBack(c.back === "app");
      }
      // the app page (re)loaded and says hello: the Orb's page is already up, say so
      if (p.boot && ready) onReady();
      send();
      layout();
    },
    // From the Orb's page: its natural size in page pixels.
    size(s) {
      // (2026-12-18) wider only by the room the app asked between the bubble and Maud (last.shift)
      const w = Math.max(BOX, Math.min(num(s && s.w, BOX), 520 + Math.max(0, Math.min(1200, num(last && last.shift, 0))))), h = Math.max(BOX, Math.min(num(s && s.h, BOX), 1600));   // the window clamps it (place)
      if (w === content.w && h === content.h) return;
      content = { w, h };
      layout();
    },
    // A drag in screen points since it began. Saved when it ends.
    drag(dx, dy) {
      const z = zoom();
      if (!drag) {
        const cur = offsetFor(SPOT) || { r: MARGIN * z, b: MARGIN * z };
        drag = { kind: SPOT, start: cur, now: cur };
      }
      drag.now = { r: drag.start.r - num(dx, 0), b: drag.start.b - num(dy, 0) };
      layout();
    },
    dragEnd() {
      if (!drag) return;
      const d = drag;
      drag = null;
      saveOffset(d.kind, d.clamped || d.now);
      layout();
    },
    // Shift and the arrow keys: 10 points a press.
    move(dx, dy) {
      const z = zoom();
      const cur = offsetFor(SPOT) || { r: MARGIN * z, b: MARGIN * z };
      drag = { kind: SPOT, start: cur, now: { r: cur.r - num(dx, 0), b: cur.b - num(dy, 0) } };
      layout();
      this.dragEnd();
    },
    reset() { drag = null; saveOffset(SPOT, null); layout(); },
    // What the Orb must not cover in the Browser pane, in window points (main.js reads the page).
    setAvoid(list) {
      const next = (Array.isArray(list) ? list : []).slice(0, 16).map((r) => ({
        x: Math.round(num(r.x, 0)), y: Math.round(num(r.y, 0)), width: Math.round(num(r.width, 0)), height: Math.round(num(r.height, 0)) }));
      if (JSON.stringify(next) === JSON.stringify(avoid)) return;
      avoid = next;
      layout();
    },
    // (2026-12-02, Kofi) is the person at the computer? main.js reports each second: seconds since the
    // last keyboard or mouse input anywhere (powerMonitor) and whether the screen is locked. The
    // Orb's page sleeps only after 5 minutes without input (orb.js), never while they are there.
    setIdle(info) {
      const s = Math.max(0, Math.floor(num(info && info.idle, 0)));
      idle = { idle: s, locked: !!(info && info.locked) };
      sendIdle();
    },
    // (2026-12-02, Kofi) his eyes follow the mouse. main.js polls the pointer (about 12 times a second
    // while the Orb shows) and hands it here; the page hears it only when it moved.
    shownOnScreen() { return !!(view && ready && state.visible); },
    setCursor(point) {
      if (!view || !ready || !state.visible) return;
      let cb, vb;
      try { cb = win.getContentBounds(); vb = view.getBounds(); } catch (e) { return; }
      const p = cursorInView(point, cb, vb, zoom());
      const key = p.x + "," + p.y;
      if (key === cursorKey) return;
      cursorKey = key;
      try { view.webContents.send("orb:cursor", p); } catch (e) { /* gone */ }
    },
    dockedToPane() { return !!(view && state.visible && state.kind === "pane"); },
    // (2026-12-01, Kofi) Autofill waits for the Orb to be at work (typing at his computer) before its first
    // visible change. Resolves at once when the Orb is off, hidden or not loaded, and never later
    // than ms (a hidden page may stop playing).
    whenWriting(ms) {
      const cap = Math.max(0, Math.min(num(ms, 0), 10000));
      if (!view || !ready || !state.visible || !cap) return Promise.resolve(false);
      const ask = view.webContents.executeJavaScript(
        `(window.__orbWhenWorking || window.__orbWhenWriting) ? (window.__orbWhenWorking || window.__orbWhenWriting)(${cap}) : false`, true).catch(() => false);
      return Promise.race([ask, new Promise((res) => setTimeout(() => res(false), cap + 500))]);
    },
    // (2026-12-19) the tour's Tailor & apply: resolves when Maud's work is SEEN on screen (orb.js
    // __orbWorkShown: { shown, left, put }); { shown: false } at once when she is off, hidden or
    // not loaded, and never later than ms
    workShown(ms) {
      const cap = Math.max(0, Math.min(num(ms, 0), 10000));
      if (!view || !ready || !state.visible || !cap) return Promise.resolve({ shown: false });
      const ask = view.webContents.executeJavaScript(
        `window.__orbWorkShown ? window.__orbWorkShown(${cap}) : ({ shown: false })`, true).catch(() => ({ shown: false }));
      return Promise.race([ask, new Promise((res) => setTimeout(() => res({ shown: false }), cap + 500))]);
    },
    // (2026-12-19) the tour: resolves once Maud's computer is off screen (orb.js __orbComputerAway);
    // true at once when she is off, hidden or not loaded; never later than ms, or ms plus the rest of
    // a put away already playing then (at most 4 s more)
    computerAway(ms) {
      const cap = Math.max(0, Math.min(num(ms, 0), 10000));
      if (!view || !ready || !state.visible || !cap) return Promise.resolve(true);
      const ask = view.webContents.executeJavaScript(
        `window.__orbComputerAway ? window.__orbComputerAway(${cap}) : true`, true).catch(() => true);
      return Promise.race([ask, new Promise((res) => setTimeout(() => res(false), cap + 4500))]);
    },
    // A click (or a wheel turn) on the view's clear part, in the Orb page's pixels: where it lands in
    // the window, so main.js hands it to the site or the app under it.
    windowPoint(pt) {
      if (!view) return null;
      try { return windowPoint(view.getBounds(), pt, zoom()); } catch (e) { return null; }
    },
    chatOpen() { return !!(view && chat.open); },
    // (2026-12-23) the tour holds the app: Tab on the app page brings the keyboard to the bubble's
    // way on (Next, Done or Start the tour; orb.js onFocusBubble)
    focusBubble() {
      if (!view || !ready || !state.visible) return;
      try { view.webContents.focus(); view.webContents.send("orb:focus-bubble"); } catch (e) { /* gone */ }
    },
    // The pane was just created above us: come back on top.
    raise() { if (view) { try { win.contentView.addChildView(view); } catch (e) { /* window gone */ } } },
    layout,
    isOrb(wc) { return !!(view && wc === view.webContents); },
    destroy() {
      if (!view) return;
      try { win.contentView.removeChildView(view); } catch (e) { /* gone */ }
      try { view.webContents.close(); } catch (e) { /* gone */ }
      view = null; ready = false;
    },
  };
}

module.exports = { orbRect, cursorInView, chatCompact, isChatKey, windowPoint, viewInfo, createOrb, BOX, MARGIN };

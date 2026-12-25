// The visible pointer (2026-11-26): while Autofill or the agent works in the in-app browser pane, a
// drawn pointer moves to each field it fills or clicks, with a short label beside it ("Filling:
// First name", "Clicking: Next", "Uploading resume"). It is a picture over the page, never the
// real mouse: pointer-events none, in its own shadow root so the site's styles never reach it,
// placed just OUTSIDE the field (to its right, or under it when there is no room) so the field
// itself stays in view. Moves glide (about 0.3 s) unless the person asked for reduced motion,
// then they jump. Gone with hide(), and by itself after 10 s with nothing new.
//
// window.TailorPointer = { at(el, label, opts), point(rect, label, opts), hide(), state(), target(), coverOf(el), titleOf(modal), press(ms), release(), drag(x, y, opts), tip(), COLOR }
//
// (2026-11-26) One signature colour, ONE token (--sj-pointer): the arrow's fill and the label's
// background. The owner's pick (2026-11-26): violet, one shade deeper than #7C5CFF so the white label
// text passes 4.5:1 (4.58:1). 2026-12-16: blue #1E5BFF, the new logo colour, white label text 5.26:1. Moves take MOVE_MS; a fill that paces itself to the pointer (the engine's fillAsync
// with the pointer on) passes { now: true } so each field is filled as the pointer arrives.
(function () {
  "use strict";
  if (typeof window === "undefined") return;
  { const own = Object.getOwnPropertyDescriptor(window, "TailorPointer"); if (own && own.value) return; }   // its own object only
  const COLOR = "#1E5BFF";               // THE pointer token
  const MOVE_MS = 200;
  const IDLE_MS = 10000;
  const GAP = 10;                      // pointer tip to the field's edge
  const MIN_STEP_MS = 140;             // a burst of fills is shown one by one, this far apart
  const MAX_QUEUE = 6;                 // past this, the oldest moves are dropped (never lag behind)
  let host = null, root = null, wrap = null, tag = null, idle = null, timer = null;
  const queue = [];
  let lastAt = 0;
  let shown = null;                    // { x, y, label } now on screen
  // (2026-12-18, the owner: the tour's pointer "staggers instead of moving smoothly") a caller may
  // ask for one long glide (opts.glide, in ms): one transform transition with an ease-in-out
  // curve, and nothing snaps it (follow waits) until it lands. Autofill's own quick moves are as
  // before.
  let glideUntil = 0, glideEnd = null;

  const reduced = () => {
    try { return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches); } catch (e) { return false; }
  };
  const CSS = `
    :host { all: initial; --sj-pointer: ${COLOR}; }
    .p { position: fixed; left: 0; top: 0; display: flex; align-items: flex-start; gap: 6px;
         transform: translate(-200px, -200px); opacity: 0; will-change: transform;
         transition: transform ${MOVE_MS}ms cubic-bezier(.2,.7,.2,1), opacity 160ms ease; }
    .p.on { opacity: 1; }
    .p.still { transition: opacity 120ms ease; }
    svg { width: 34px; height: 42px; flex: none; filter: drop-shadow(0 2px 3px rgba(0,0,0,.35));
          transform-origin: 3px 3px; transition: transform 90ms ease; }
    .p.down svg { transform: scale(.84); }
    .t { margin-top: 24px; max-width: min(460px, calc(100vw - 60px)); padding: 4px 11px; border-radius: 999px;
         background: var(--sj-pointer); color: #ffffff; border: 1px solid rgba(255,255,255,.35);
         font: 600 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
         white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
         box-shadow: 0 2px 8px rgba(0,0,0,.25); }
  `;
  function ensure() {
    if (host && host.isConnected) return true;
    const parent = document.body || document.documentElement;
    if (!parent) return false;
    host = document.createElement("div");
    host.setAttribute("data-sj-pointer", "");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;z-index:2147483646;pointer-events:none;";
    root = host.attachShadow({ mode: "open" });
    const st = document.createElement("style");
    st.textContent = CSS;
    wrap = document.createElement("div");
    wrap.className = "p" + (reduced() ? " still" : "");
    wrap.innerHTML = '<svg viewBox="0 0 18 22" aria-hidden="true"><path d="M1.5 1.5 L1.5 17.5 L5.6 13.6 L8.6 20.2 L11.4 19 L8.5 12.5 L14.2 12.5 Z" fill="var(--sj-pointer)" stroke="#ffffff" stroke-width="1.4" stroke-linejoin="round"/></svg>';
    tag = document.createElement("span");
    tag.className = "t";
    wrap.appendChild(tag);
    root.append(st, wrap);
    parent.appendChild(host);
    return true;
  }
  // Where the tip goes for a field's box: right of it, centred on its height; under its left end
  // when the label would not fit on the right. Never inside the box.
  function spot(r, on) {
    const vw = window.innerWidth || 1200, vh = window.innerHeight || 800;
    if (on) {
      // (2026-11-26, the owner) the tip ON the button (its left centre); the label just past the
      // button's right edge when it fits, else under the button: never over it
      const x = Math.round(Math.max(4, r.left + Math.min(18, r.width / 4)));
      const y = Math.round(Math.max(4, Math.min(vh - 30, r.top + r.height / 2 - 4)));
      const right = vw - r.right - 12 >= 260;
      return { x, y, side: "on", shift: right ? Math.round(r.right - x + 12 - 40) : 0, drop: right ? 0 : Math.round(r.bottom - y + 6 - 24) };
    }
    const room = vw - r.right - GAP;
    if (room >= 330) return { x: Math.round(r.right + GAP), y: Math.round(Math.max(4, Math.min(vh - 30, r.top + r.height / 2 - 6))), side: "right" };
    // (2026-12-03) no room for the words on the right: the arrow alone (the words are on the bar),
    // right of the field when the arrow fits there, else on its lower edge near its left end, so
    // it plainly points at THIS field; the label never hangs over what the person reads
    if (room >= 44) return { x: Math.round(r.right + GAP), y: Math.round(Math.max(4, Math.min(vh - 30, r.top + r.height / 2 - 6))), side: "right", bare: true };
    return { x: Math.round(Math.max(4, Math.min(vw - 44, r.left + 10))), y: Math.round(Math.min(vh - 60, r.bottom - 8)), side: "below", bare: true };
  }
  // (2026-12-03, Tyson Foods: "Choose an answer" sat on "Afternoon 1pm-5pm CST", and Kofi could not
  // read the choice) What the person must be able to read around a field: the field itself and, for
  // a checkbox or radio group, every choice and its words (each label's TEXT, measured, never its
  // full-width box). The label goes to the right of all of it, or not at all.
  const GROUP_SEL = "fieldset, [role='radiogroup'], [role='group'], [data-automation-id^='formField']";
  const TOGGLE_SEL = "input[type='checkbox'], input[type='radio'], [role='checkbox'], [role='radio']";
  function textRect(n) {
    try {
      const rg = document.createRange();
      rg.selectNodeContents(n);
      const r = rg.getBoundingClientRect();
      return r && (r.width || r.height) ? r : null;
    } catch (e) { return null; }
  }
  function readingArea(el) {
    const own = el.getBoundingClientRect();
    let box = null;
    try {
      const toggle = el.matches && (el.matches(TOGGLE_SEL) || !!el.querySelector(TOGGLE_SEL));
      const g = el.closest && el.closest(GROUP_SEL);
      if (toggle && g && g.querySelectorAll(TOGGLE_SEL).length > 0) box = g;
    } catch (e) { box = null; }
    if (!box) return { rect: own, group: null };
    let l = own.left, t = own.top, r = own.right, b = own.bottom;
    const add = (x) => { if (!x || !(x.width || x.height)) return; l = Math.min(l, x.left); t = Math.min(t, x.top); r = Math.max(r, x.right); b = Math.max(b, x.bottom); };
    for (const n of box.querySelectorAll(TOGGLE_SEL)) add(n.getBoundingClientRect());
    for (const n of box.querySelectorAll("label, legend, [data-automation-id='promptOption']")) add(textRect(n));
    return { rect: { left: l, top: t, right: r, bottom: b, width: r - l, height: b - t }, group: box };
  }
  function visible(r) {
    const vw = window.innerWidth || 1200, vh = window.innerHeight || 800;
    return r && (r.width > 0 || r.height > 0) && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
  }
  // (2026-11-26, Lam: "Filling: Disability" sat on top of the site's Data Privacy Agreement
  // window) A field under a site's modal window is never labelled: the pointer goes to the window
  // itself ("Reading: <its title>"), and a pointer resting on a field goes away when a window opens
  // over it. Covered = an open dialog that does not hold the field and is modal (aria-modal, a
  // modal <dialog>) or lies over the field's box; or, the field in view, another fixed layer drawn
  // at its centre (a site's own overlay without dialog roles).
  const MODAL_SEL = "[role='dialog'], [role='alertdialog'], dialog[open], [aria-modal='true']";
  const ours = (n) => !!(n && n.closest && n.closest("[data-sj-pointer], [data-sj-glow]"));
  function openRect(d) {
    try {
      if (d.getAttribute("aria-hidden") === "true") return null;
      const g = window.getComputedStyle(d);
      if (g.display === "none" || g.visibility === "hidden" || Number(g.opacity) === 0) return null;
      const r = d.getBoundingClientRect(), vh = window.innerHeight || 800;
      return r.width > 40 && r.height > 40 && r.bottom > 0 && r.top < vh ? r : null;
    } catch (e) { return null; }
  }
  const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  function coverOf(el) {
    try {
      if (!el || !el.isConnected || el.ownerDocument !== document || ours(el)) return null;
      const er = el.getBoundingClientRect();
      for (const d of document.querySelectorAll(MODAL_SEL)) {
        if (d.contains(el) || el.contains(d) || ours(d)) continue;
        const r = openRect(d);
        if (!r) continue;
        let modal = d.getAttribute("aria-modal") === "true";
        try { modal = modal || (d.tagName === "DIALOG" && d.matches(":modal")); } catch (e) { /* old engine */ }
        if (modal || ((er.width || er.height) && overlaps(r, er))) return d;
      }
      const vw = window.innerWidth || 1200, vh = window.innerHeight || 800;
      const cx = er.left + er.width / 2, cy = er.top + er.height / 2;
      if (!(er.width || er.height) || cx < 0 || cy < 0 || cx > vw || cy > vh) return null;
      const hit = document.elementFromPoint(cx, cy);
      if (!hit || hit === el || el.contains(hit) || hit.contains(el) || ours(hit)) return null;
      for (let n = hit, i = 0; n && n !== document.body && i < 30; n = n.parentElement, i++) {
        if (n.contains(el)) return null;                  // the field's own wrapper, a label drawn over it
        const g = window.getComputedStyle(n);
        if (g.position === "fixed") {
          const r = n.getBoundingClientRect();
          return r.width * r.height >= 0.12 * vw * vh ? (n.querySelector(MODAL_SEL) || n) : null;
        }
      }
    } catch (e) { /* never in the page's way */ }
    return null;
  }
  // The site's own modal window open now (a privacy notice over the form), or null: an open dialog
  // that is modal (aria-modal, a modal <dialog>) or takes a large part of the view.
  function openModal() {
    try {
      const vw = window.innerWidth || 1200, vh = window.innerHeight || 800;
      for (const d of document.querySelectorAll(MODAL_SEL)) {
        if (ours(d)) continue;
        const r = openRect(d);
        if (!r) continue;
        let modal = d.getAttribute("aria-modal") === "true";
        try { modal = modal || (d.tagName === "DIALOG" && d.matches(":modal")); } catch (e) { /* old engine */ }
        if (!modal && chatPanel(d, r, vw, vh)) continue;
        if (modal || r.width * r.height >= 0.2 * vw * vh) return d;
      }
    } catch (e) { /* never in the page's way */ }
    return null;
  }
  // (2026-12-02, Chewy's "Scout") a chat widget's panel: not modal, pinned off the page's centre,
  // one or two boxes to type in and no file. It never blocks the page, so it is never "read".
  function chatPanel(d, r, vw, vh) {
    try {
      if (r.left <= vw / 2 && r.right >= vw / 2 && r.top <= vh / 2 && r.bottom >= vh / 2) return false;
      const boxes = [...d.querySelectorAll("input, textarea, [contenteditable='true']")].filter((x) => {
        const t = String(x.getAttribute("type") || "").toLowerCase();
        if (t === "file") return true;
        if (/^(hidden|submit|button|reset|image)$/.test(t)) return false;
        const b = x.getBoundingClientRect(); return b.width > 0 && b.height > 0;
      });
      return boxes.length >= 1 && boxes.length <= 2 && !boxes.some((x) => /^file$/i.test(x.getAttribute("type") || ""));
    } catch (e) { return false; }
  }
  function headOf(m) {
    try {
      const id = m.getAttribute("aria-labelledby");
      const byId = id && document.getElementById(id.split(/\s+/)[0]);
      const h = byId || m.querySelector("h1, h2, h3, h4, [role='heading']");
      return h && String(h.innerText || h.textContent || "").trim() ? h : null;
    } catch (e) { return null; }
  }
  function titleOf(m) {
    const h = headOf(m);
    const t = h ? (h.innerText || h.textContent) : (m.getAttribute("aria-label") || "");
    return String(t || "").replace(/\s+/g, " ").trim().slice(0, 48);
  }
  let stay = false;                    // a resting pointer (the end of a guided run) is never idled away
  // (2026-11-26) The pointer stays ON the element its label names: when the page scrolls or
  // resizes, it follows that element, and it goes away when the element leaves the view.
  let cur = null;                      // { el, label }
  function follow() {
    if (!cur || !shown || !wrap) return;
    if (Date.now() < glideUntil) return;               // mid-glide: it lands where it was sent
    if (!cur.el || !cur.el.isConnected) { hide(); return; }
    const ra = cur.on || cur.modal || cur.own ? { rect: cur.el.getBoundingClientRect() } : readingArea(cur.el);
    const r = ra.rect;
    if (!visible(r) || (!cur.modal && coverOf(cur.el))) { wrap.classList.remove("on"); return; }
    const m = spot(r, cur.on);
    tag.style.display = m.bare || !tag.textContent ? "none" : "";
    tag.style.visibility = cur.touched || hunt ? "hidden" : "";
    if (cur.fitted !== m.x + "," + m.y) {             // a new place: the label fitted again
      tag.style.marginLeft = m.shift ? Math.max(0, m.shift) + "px" : "";
      tag.style.marginTop = m.side === "on" ? (m.shift ? "-6px" : Math.max(24, 24 + (m.drop || 0)) + "px") : "";
      fit(m);
      cur.fitted = m.x + "," + m.y;
    }
    wrap.classList.add("still");                       // follow at once, no glide behind the page
    wrap.style.transform = "translate(" + m.x + "px, " + m.y + "px)";
    wrap.classList.add("on");
    shown.x = m.x; shown.y = m.y;
    requestAnimationFrame(() => { if (wrap) wrap.classList.toggle("still", reduced()); });
  }
  try { window.addEventListener("scroll", follow, true); window.addEventListener("resize", follow); } catch (e) { /* no window */ }
  // (2026-12-03) the person's own press inside the field the pointer names: its words step aside
  // (the arrow stays) until the pointer moves on
  try {
    document.addEventListener("pointerdown", (e) => {
      if (!e.isTrusted || !cur || !tag) return;
      const t = e.target;
      const inside = (n) => !!(n && t && (n === t || (n.contains && n.contains(t))));
      if (inside(cur.el) || inside(cur.group)) { cur.touched = true; tag.style.visibility = "hidden"; }
    }, true);
  } catch (e) { /* no document */ }
  // a window the site opens later (no scroll): looked for twice a second while a pointer is out
  // ...and the label's place looked at again (the page may have moved under it: a card sliding in)
  try { setInterval(() => { if (cur && shown) follow(); }, 500); } catch (e) { /* no timers */ }
  // (2026-12-18) and when the page itself changes under a resting label (cards drawn in, a panel
  // sliding open): looked at again at most every 250 ms, and once more after the last change
  const REFIT_MS = 250;
  let refitAt = 0, refitLater = null;
  function refit() {
    if (!cur || !shown || refitLater) return;
    const wait = Math.max(0, refitAt + REFIT_MS - Date.now());
    refitLater = setTimeout(() => {
      refitLater = null;
      if (!cur || !shown) return;
      refitAt = Date.now(); fitAt = 0;
      cur.fitted = ""; follow();
    }, wait);
  }
  try {
    new MutationObserver(refit).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    document.addEventListener("transitionend", refit, true);
    document.addEventListener("animationend", refit, true);
  } catch (e) { /* no document */ }
  // (2026-11-27, the owner: "Your turn: check and submit" read "Your turn: check and" at the
  // pane's right edge) The label always stays whole inside the page: when it would run past the
  // right edge it moves left, under the arrow; past the bottom, above it. Worked out from where
  // the pointer is going (the box is still gliding there), never from where it is now.
  const ARROW_W = 34, ARROW_H = 42, GAP_X = 6, EDGE = 6, NEAR_PX = 44;
  function fit(m) {
    const vw = window.innerWidth || 1200, vh = window.innerHeight || 800;
    tag.style.maxWidth = Math.max(120, Math.min(460, vw - 2 * EDGE)) + "px";
    const w = tag.offsetWidth || 0, h = tag.offsetHeight || 0;
    let ml = parseFloat(tag.style.marginLeft) || 0;
    let mt = tag.style.marginTop ? parseFloat(tag.style.marginTop) : 24;
    const left = m.x + ARROW_W + GAP_X + ml;
    if (left + w > vw - EDGE) {
      ml = Math.max(EDGE - m.x - ARROW_W - GAP_X, vw - EDGE - w - m.x - ARROW_W - GAP_X);
      mt = Math.max(mt, ARROW_H - 2);                // under the arrow, never over it
    }
    if (m.y + mt + h > vh - EDGE) mt = -(h + 4);     // no room below: above the tip
    // (2026-12-12, the owner: the label sat on Walmart's SMS text and its "Read more" link) the label
    // never covers something the person can press: the first of a few places (as above, under the
    // arrow, above, to the left) that covers none, else the one that covers least
    // the page's words are measured at most every 120 ms (a scroll moves the label many times a
    // second): in between it keeps its last clear place, and looks again once the page is still
    const now = Date.now();
    if (now - fitAt < 120 && fitBest) {
      // in between, the last place is kept while it is still clear of words where the label is now
      // (one place looked at, a fraction of a millisecond); on words, it is worked out again now
      const L = m.x + ARROW_W + GAP_X + fitBest.ml, T = m.y + fitBest.mt;
      let ok = true;
      try { ok = !prober()(L, T, w, h, true).wc && !offHits(L, T, w, h); } catch (e) { /* kept */ }
      if (ok) {
        stopHunt();
        tag.style.marginLeft = fitBest.ml + "px";
        tag.style.marginTop = fitBest.mt + "px";
        tag.style.visibility = Date.now() < glideUntil || (cur && cur.touched) ? "hidden" : "";
        clearTimeout(fitAgain);
        fitAgain = setTimeout(() => { fitAt = 0; if (cur && shown) { cur.fitted = ""; follow(); } }, 140);
        return;
      }
    }
    // (2026-12-18) the places are looked at in slices of at most SLICE_MS, so a big page never
    // stalls (Autofill types into it meanwhile); between slices the label is out of sight, never
    // on words, and it shows where the search ends
    const key = [m.x, m.y, w, h, ml, mt, vw, vh, keepOff ? keepOff.map((k) => k.left + ":" + k.top).join(";") : ""].join(",");
    if (hunt && hunt.key === key) { tag.style.visibility = "hidden"; return; }   // already looking for this very place
    stopHunt();
    huntOn(hunt = { gen: clearSpot(m, w, h, ml, mt, vw, vh), key, t: null });
  }
  let fitAt = 0, fitBest = null, fitAgain = null, hunt = null;
  // (2026-12-25) boxes the label keeps off as well (opts.avoid, one box or a list: Maud's chat when
  // she points from it, the app's left bar)
  let keepOff = null;
  const offHits = (L, T, w, h) => !!keepOff && keepOff.some((k) => L < k.right && k.left < L + w && T < k.bottom && k.top < T + h);
  const SLICE_MS = 1.2;
  function stopHunt() { if (hunt) { clearTimeout(hunt.t); hunt = null; } }
  function huntOn(hh) {
    if (hunt !== hh || !tag) return;
    const end = performance.now() + SLICE_MS;
    for (;;) {
      const r = hh.gen.next();
      if (r.done) { hunt = null; placeAt(r.value); return; }
      if (performance.now() >= end) break;
    }
    tag.style.visibility = "hidden";
    huntNext(hh);
  }
  // the next slice as soon as the page is free (a message, not a timer: timers in a window behind
  // others are slowed to once a second)
  let huntPort = null;
  function huntNext(hh) {
    try {
      if (!huntPort) {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => { if (hunt) huntOn(hunt); };
        huntPort = ch.port2;
      }
      huntPort.postMessage(0);
    } catch (e) { hh.t = setTimeout(() => huntOn(hh), 0); }
  }
  function placeAt(best) {
    fitAt = Date.now(); fitBest = best;
    tag.style.marginLeft = best.ml + "px";
    tag.style.marginTop = best.mt + "px";
    tag.style.visibility = Date.now() < glideUntil || (cur && cur.touched) ? "hidden" : "";
  }
  const PRESSABLE = "a[href], button, input:not([type='hidden']), select, textarea, label, summary, [role='button'], [role='link'], "
    + "[role='checkbox'], [role='radio'], [role='combobox'], [role='option'], [role='switch'], [role='tab'], [contenteditable='true']";
  // (2026-12-18, the owner: the tour's "Does it sponsor your visa?" sat on the job's Pay line) the
  // label sits on no words and no control the page really draws. Only the places it might take are
  // looked at, never the whole page (Autofill runs this on big Workday and iCIMS pages while it
  // types): a grid of points over each place, and at each point what the browser itself would hit
  // there (the top element; hidden, clipped or covered things are not hit) and whether a line of
  // text is under that very point.
  const PT_COLS = 4, PT_ROWS = 2;        // the grid of points looked at over each place
  function prober() {
    const it = cur && cur.el, hitAt = new Map(), boxes = new Map(), lines = new Map(), seenOk = new Map();
    const range = document.createRange();
    const hit = (x, y) => {                           // what the browser would hit there (our overlay never takes pointer events)
      const k = Math.round(x) + "," + Math.round(y);
      if (!hitAt.has(k)) { let e = null; try { e = document.elementFromPoint(x, y); } catch (err) { /* none */ } hitAt.set(k, e && !ours(e) ? e : null); }
      return hitAt.get(k);
    };
    const box = (e) => { if (!boxes.has(e)) boxes.set(e, e.getBoundingClientRect()); return boxes.get(e); };
    const textBoxes = (t) => {
      if (!lines.has(t)) { range.selectNodeContents(t); lines.set(t, [...range.getClientRects()]); }
      return lines.get(t);
    };
    // drawn: not display none, not hidden, not see-through (a page not open here is all three)
    const shown = (e) => {
      if (seenOk.has(e)) return seenOk.get(e);
      let v = true;
      try { if (e.checkVisibility) v = e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true }); } catch (err) { /* old browser */ }
      seenOk.set(e, v);
      return v;
    };
    const tileOfTarget = (p) => !!(it && p !== it && p.contains && p.contains(it));   // may sit on a tile holding the target, never on the target
    // is it really drawn at this part of the place (not scrolled out of its pane, not under a window)
    const there = (n, q, R) => {
      const x = (Math.max(q.left, R.l) + Math.min(q.right, R.r)) / 2, y = (Math.max(q.top, R.t) + Math.min(q.bottom, R.b)) / 2;
      const h = hit(x, y);
      return !!h && (h.contains(n) || (n.nodeType === 1 && n.contains(h)));
    };
    const meets = (q, R) => Math.min(q.right, R.r) - Math.max(q.left, R.l) >= 2 && Math.min(q.bottom, R.b) - Math.max(q.top, R.t) >= 2;
    // the words and controls over the place: { wc, pc }; with quick, it stops at the first word
    return (L, T, w, h, quick) => {
      const R = { l: L, t: T, r: L + w, b: T + h };
      let wc = 0, pc = 0;
      const roots = new Set(), pressed = new Set();
      for (let j = 0; j < PT_ROWS; j++) {
        for (let i = 0; i < PT_COLS; i++) {
          const e = hit(L + 2 + (w - 4) * i / (PT_COLS - 1), T + 2 + (h - 4) * j / (PT_ROWS - 1));
          if (!e) continue;
          const p = e.closest && e.closest(PRESSABLE);
          if (p && !tileOfTarget(p) && !pressed.has(p)) { pressed.add(p); pc++; }
          const up = e.parentElement;                 // its neighbours too: a short word between two points
          roots.add(up && up !== document.documentElement && up !== document.body ? up : e);
        }
      }
      // then down from there, through only what meets the place
      const all = [...roots], stack = all.filter((r) => !all.some((o) => o !== r && o.contains(r)));
      let budget = 400;
      while (stack.length && budget > 0) {
        const e = stack.pop();
        for (let c = e.firstChild; c && budget > 0; c = c.nextSibling) {
          budget--;
          if (c.nodeType === 3) {
            if (!/\S/.test(c.nodeValue || "")) continue;
            for (const q of textBoxes(c)) {
              if (meets(q, R) && there(c, q, R)) { wc++; if (quick) return { wc, pc }; break; }
            }
            continue;
          }
          if (c.nodeType !== 1 || ours(c) || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(c.tagName)) continue;
          const q = box(c);
          if (!meets(q, R) || !shown(c)) continue;
          if (!pressed.has(c) && c.matches && c.matches(PRESSABLE) && !tileOfTarget(c) && there(c, q, R)) { pressed.add(c); pc++; }
          stack.push(c);
        }
      }
      return { wc, pc };
    };
  }
  function* clearSpot(m, w, h, ml0, mt0, vw, vh) {
    const base = m.x + ARROW_W + GAP_X;
    const LEFT = -(w + ARROW_W + 2 * GAP_X), UP = -(h + 4);
    // where it is asked to go, then left of the arrow, above, below, right (each also nudged)
    const cands = [[ml0, mt0], [LEFT, 0], [LEFT, UP], [LEFT, ARROW_H - 8], [ml0, UP], [-(ARROW_W + GAP_X), UP],
      [-(ARROW_W + GAP_X), ARROW_H], [ml0, ARROW_H], [0, 0], [0, UP], [0, ARROW_H],
      [LEFT, -(2 * h + 8)], [-(ARROW_W + GAP_X), -(2 * h + 8)], [LEFT, 2 * h + 8], [-(ARROW_W + GAP_X), ARROW_H + h + 8]];
    // (2026-12-18, the owner: "Open a job" showed by the page's title while the pointer was on a
    // row) the words always sit next to the arrow: only places within NEAR_PX of its tip (and the
    // place it was asked to take); never one further off, however much text is around
    const tx = m.x + TIP, ty = m.y + TIP;
    const near = (ml, mt) => {
      const L = base + ml, T = m.y + mt;
      return Math.hypot(Math.max(L - tx, 0, tx - (L + w)), Math.max(T - ty, 0, ty - (T + h))) <= NEAR_PX;
    };
    const list = cands.filter(([ml, mt]) => near(ml, mt));
    if (!list.length) list.push([0, 0]);              // right of the arrow, level with its tip
    // never on words when a place next to the arrow avoids them; among those, the one over the
    // fewest controls; with words at every one, the one over the fewest words
    const probe = prober(), inside = (L, T) => !(L < EDGE || T < EDGE || L + w > vw - EDGE || T + h > vh - EDGE || offHits(L, T, w, h));
    let clear = null;
    for (const [ml, mt] of list) {
      const L = base + ml, T = m.y + mt;
      if (!inside(L, T)) continue;                    // whole inside the page
      const { wc, pc } = probe(L, T, w, h, true);
      yield;
      if (wc) continue;
      if (!pc) return { ml, mt };
      if (!clear || pc < clear.pc) clear = { ml, mt, pc };
    }
    if (clear) return clear;
    let best = null;
    for (const [ml, mt] of list) {
      const L = base + ml, T = m.y + mt;
      if (!inside(L, T)) continue;
      const { wc, pc } = probe(L, T, w, h, false);
      yield;
      if (!best || wc < best.wc || (wc === best.wc && pc < best.pc)) best = { ml, mt, wc, pc };
    }
    return best || { ml: ml0, mt: mt0 };
  }
  function show(m, glide) {
    if (!ensure()) return;
    wrap.classList.toggle("still", reduced());
    clearTimeout(glideEnd);
    const ms = glide && shown && !reduced() ? Math.max(120, Math.min(1500, Math.round(glide))) : 0;
    wrap.style.transition = ms ? `transform ${ms}ms cubic-bezier(.45,.05,.3,1), opacity 160ms ease` : "";
    glideUntil = ms ? Date.now() + ms : 0;
    if (ms) glideEnd = setTimeout(() => {
      glideUntil = 0;
      if (wrap) wrap.style.transition = "";
      if (tag) tag.style.visibility = (cur && cur.touched) || hunt ? "hidden" : "";
      follow();
    }, ms + 30);
    tag.textContent = String(m.label || "").slice(0, 100);
    tag.style.display = m.bare || !tag.textContent ? "none" : "";
    tag.style.visibility = "";
    // beside the button it points into (see spot), else the usual place
    tag.style.marginLeft = m.shift ? Math.max(0, m.shift) + "px" : "";
    tag.style.marginTop = m.side === "on" ? (m.shift ? "-6px" : Math.max(24, 24 + (m.drop || 0)) + "px") : "";
    fitAt = 0; fit(m);                                // a new target: its place is worked out afresh
    // a glide carries no words: the new label shows when the pointer lands on what it names
    if (glideUntil) tag.style.visibility = "hidden";
    wrap.style.transform = "translate(" + m.x + "px, " + m.y + "px)";
    wrap.classList.add("on");
    shown = { x: m.x, y: m.y, label: tag.textContent, side: m.side };
    lastAt = Date.now();
    clearTimeout(idle);
    if (!stay) idle = setTimeout(hide, IDLE_MS);
  }
  function drain() {
    timer = null;
    const m = queue.shift();
    if (!m) return;
    show(m);
    if (queue.length) timer = setTimeout(drain, MIN_STEP_MS);
  }
  function point(rect, label, opts) {
    if (!visible(rect)) return false;
    const m = Object.assign(spot(rect, !!(opts && opts.on)), { label });
    stay = !!(opts && opts.stay);
    const av = opts && opts.avoid ? [].concat(opts.avoid) : [];
    const boxes = av.filter((k) => k && k.right > k.left && k.bottom > k.top).map((k) => ({ left: +k.left, top: +k.top, right: +k.right, bottom: +k.bottom }));
    keepOff = boxes.length ? boxes : null;
    if (opts && opts.now) { queue.length = 0; clearTimeout(timer); timer = null; show(m, opts.glide); return true; }
    queue.push(m);
    while (queue.length > MAX_QUEUE) queue.shift();
    if (!timer) {
      const wait = Math.max(0, MIN_STEP_MS - (Date.now() - lastAt));
      timer = setTimeout(drain, wait);
    }
    return true;
  }
  function at(el, label, opts) {
    try {
      if (!el || !el.getBoundingClientRect) return false;
      const cov = coverOf(el);
      if (cov) {                                         // the site's window, never the field under it
        const h = headOf(cov) || cov, t = titleOf(cov);
        const ok = point(h.getBoundingClientRect(), t ? "Reading: " + t : "Reading the window on the page", opts);
        if (ok) cur = { el: h, label: t, modal: true };
        return ok;
      }
      // (2026-12-20) opts.own: the element itself, never its group (the tour names one checkbox of a
      // list; Autofill's reading area would park the arrow at the list's middle for each of them)
      const ra = opts && (opts.on || opts.own) ? { rect: el.getBoundingClientRect(), group: null } : readingArea(el);
      let r = ra.rect;
      // a box inside a same-origin frame: add the frame's own place on the page
      let w = el.ownerDocument && el.ownerDocument.defaultView;
      let dx = 0, dy = 0;
      for (let i = 0; w && w !== window && i < 6; i++) {
        const f = w.frameElement; if (!f) return false;
        const fb = f.getBoundingClientRect(); dx += fb.left; dy += fb.top;
        w = f.ownerDocument && f.ownerDocument.defaultView;
      }
      if (dx || dy) r = { left: r.left + dx, right: r.right + dx, top: r.top + dy, bottom: r.bottom + dy, width: r.width, height: r.height };
      const ok = point(r, label, opts);
      if (ok) cur = dx || dy ? null : { el, label, on: !!(opts && opts.on), own: !!(opts && opts.own), group: ra.group };      // a frame's element: placed once, not followed
      return ok;
    } catch (e) { return false; }
  }
  // (2026-12-18, the owner: a page must open because the pointer pressed, and a card must be
  // dragged like a person drags it) a press: the arrow dips at its tip, for ms (0: held until
  // release()). drag(x, y): the tip straight to (x, y) this frame, no glide and no follow, the
  // label riding along at its present place (or at ml/mt), so a card moved in the same frame
  // stays under it. The next at() or point() ends the drag.
  const TIP = 3;                       // the arrow's tip, from the box's top left
  let pressT = null;
  function press(ms) {
    if (!wrap) return false;
    clearTimeout(pressT);
    wrap.classList.add("down");
    if (ms) pressT = setTimeout(release, ms);
    return true;
  }
  function release() { clearTimeout(pressT); if (wrap) wrap.classList.remove("down"); return true; }
  function drag(x, y, opts) {
    if (!wrap || !shown) return false;
    cur = null;                                         // nothing to follow while it drags
    stopHunt();
    clearTimeout(glideEnd); glideUntil = 0;
    clearTimeout(idle);
    wrap.style.transition = "";
    wrap.classList.add("still");
    if (opts && opts.label != null) {
      tag.textContent = String(opts.label).slice(0, 100);
      tag.style.display = tag.textContent ? "" : "none";
      tag.style.visibility = "";
    }
    if (opts && opts.ml != null) tag.style.marginLeft = opts.ml + "px";
    if (opts && opts.mt != null) tag.style.marginTop = opts.mt + "px";
    const px = Math.round(x - TIP), py = Math.round(y - TIP);
    wrap.style.transform = "translate(" + px + "px, " + py + "px)";
    wrap.classList.add("on");
    shown.x = px; shown.y = py; shown.label = tag.textContent;
    return true;
  }
  // (2026-12-18) the words go while the page scrolls under the arrow (a label hunting a new place on
  // every scroll frame flickers); the next point brings the next words
  function quiet() {
    stopHunt();
    if (tag) { tag.textContent = ""; tag.style.display = "none"; }
    if (shown) shown.label = "";
    return true;
  }
  // where the tip is now (the arrow's point, not its box)
  const tip = () => (shown ? { x: shown.x + TIP, y: shown.y + TIP } : null);
  function hide() {
    stay = false;
    keepOff = null;
    stopHunt();
    clearTimeout(glideEnd); glideUntil = 0;
    cur = null;
    clearTimeout(idle); clearTimeout(timer); timer = null;
    queue.length = 0;
    shown = null;
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = root = wrap = tag = null;
    return true;
  }
  const state = () => (shown ? Object.assign({ queued: queue.length, reduced: reduced() }, shown) : null);
  // (2026-11-27) the box of the element the pointer names now, so the app's Orb never covers it
  const target = () => {
    try { return shown && cur && cur.el && cur.el.isConnected ? cur.el.getBoundingClientRect() : null; } catch (e) { return null; }
  };
  window.TailorPointer = { at, point, hide, state, target, coverOf, titleOf, openModal, headOf, press, release, drag, tip, quiet, COLOR, MOVE_MS };
})();

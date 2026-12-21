/* The Orb's mini chat, on the Orb's page (2026-12-02, owner approved). A small panel next to the Orb:
   the Orb's name and face, a close x, the last few messages of the SAME chat the
   person is on (the resume chat or the assistant), quick replies for what is happening, and an "Ask
   anything" box. Reference: Chewy's "Scout" widget and Intercom's launcher.

   Like orb.js, this page holds no data and decides nothing. The app page sends what to show (the
   chat's messages as plain text, the chips, the labels; window.orbShell.onUpdate, data.chat) and is
   told what the person did (window.orbShell.event, kind "chat"). Everything is built with
   createElement and textContent only, never markup, so a job site's words can never become code.

   Rules:
   * It never opens by itself: only a click on the Orb, a click on its bubble, or Cmd/Ctrl+J.
   * (2026-12-16) It zooms out of the Orb and back into it, and takes the Orb's spot while open: the
     Orb is hidden then and shows again, in the same place, once the panel has closed ("zoom in,
     zoom out" below). The Orb itself never moves or animates for it.
   * It takes the keyboard only when the person opened it (the app sends a new focus token then);
     new messages never move the focus, so typing on the site is never interrupted.
   * The Orb's bubble and the panel are one thing: while the panel is open the bubble is its last
     row (the same words and buttons, which keep working); a click on the bubble opens the panel
     at that row.
   * When the full panel would cover the form being filled, the view says so (place.compact) and
     it shrinks to a single line.
   * A click on the view's clear part (beside the panel or the bubble) is handed to what is under
     it (orbShell.through), so the panel never makes a dead patch on the site. */
(() => {
  "use strict";
  const S = window.orbShell;
  const $ = (s) => document.querySelector(s);
  const root = $("#orbRoot"), ball = $("#orb"), panel = $("#orbChat"), bubble = $("#orbBubble");
  if (!S || !root || !panel || !ball) return;
  const head = panel.querySelector(".oc-head"), list = $("#ocList"), chipsBox = $("#ocChips");
  const form = $("#ocAsk"), input = $("#ocIn"), sendBtn = $("#ocSend");
  const attach = $("#ocAttach"), fileIn = $("#ocFile");
  const MAX_FILE = 10 * 1024 * 1024;           // (2026-12-17) the most Maud reads (intake/doc_safety.py)
  const line = $("#ocLine"), lineT = $("#ocLineT");
  const mac = /Mac/i.test((navigator && (navigator.platform || navigator.userAgent)) || "");

  let data = {};
  let isOpen = false;
  let focusSeen = 0, atSeen = 0, draftSeen = 0;
  let msgKey = "", chipKey = "", statusKey = "";
  // (2026-12-17) what the person sends or presses in the chat brings it to the latest line, where
  // its answer shows ("Connect me to an agent" at the top of a long chat: the reply came below the fold)
  const ev = (op, extra) => {
    if (op === "send" || op === "chip" || op === "btn") pinned = true;
    return S.event(Object.assign({ kind: "chat", op }, extra || {}));
  };
  const L = (k, f) => { const c = data.chat || {}; return (c.labels && c.labels[k]) || f; };

  // ---------------------------------------------------------------- the status row (the bubble's copy)
  const TAGS = new Set(["span", "div", "button", "ol", "ul", "li", "input", "strong", "em", "b", "i", "p", "small"]);
  const ATTRS = ["title", "aria-label", "aria-pressed", "aria-expanded", "placeholder"];
  function build(node, path) {
    if (!node) return null;
    if (typeof node.t === "string") return document.createTextNode(node.t);
    if (!TAGS.has(node.tag)) return null;
    const el = document.createElement(node.tag);
    if (node.cls) el.className = String(node.cls);
    el.dataset.p = path.join(".");
    for (const a of ATTRS) if (node.a && typeof node.a[a] === "string") el.setAttribute(a, node.a[a]);
    if (node.hidden) el.hidden = true;
    if (node.disabled) el.disabled = true;
    if (node.tag === "button") el.type = "button";
    if (node.tag === "input") { el.type = "text"; el.value = node.value || ""; }
    (node.c || []).forEach((ch, i) => { const k = build(ch, path.concat(i)); if (k) el.appendChild(k); });
    return el;
  }
  const pathOf = (el) => (el && el.dataset && el.dataset.p != null ? el.dataset.p.split(".").filter(Boolean).map(Number) : null);
  function treeText(node) {
    if (!node) return "";
    if (typeof node.t === "string") return node.t;
    if (node.hidden || node.tag === "button" || node.tag === "input") return "";
    return (node.c || []).map(treeText).join("");
  }

  // ---------------------------------------------------------------- talk to a person (2026-12-16)
  // The "How did we do?" stars are drawn here from the main chat's own row (orb_chat_core.js rate).
  // What the person does in them stays on this page until they press a button: the stars picked,
  // the note typed. (2026-12-17) "Connect me to an agent" and its Cancel are plain message buttons.
  const rateDraft = new Map();          // k -> {stars, note}
  function rateEl(m, li) {
    const r = m.rate;
    const box = document.createElement("div");
    box.className = "oc-card oc-rate";
    const t = document.createElement("div"); t.className = "oc-card-t"; t.textContent = r.title; box.appendChild(t);
    if (r.done) {
      const d = document.createElement("div"); d.className = "oc-card-done"; d.textContent = r.done; box.appendChild(d);
      li.appendChild(box); return;
    }
    const st = rateDraft.get(m.k) || { stars: r.picked || 0, note: "" };
    rateDraft.set(m.k, st);
    const row = document.createElement("div"); row.className = "oc-stars"; row.setAttribute("role", "group"); row.setAttribute("aria-label", r.title);
    const paint = () => row.querySelectorAll(".oc-star").forEach((b, i) => {
      b.classList.toggle("is-on", i + 1 === st.stars); b.setAttribute("aria-pressed", i < st.stars ? "true" : "false");
    });
    for (let i = 0; i < (r.n || 5); i++) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "oc-star"; b.textContent = String(i + 1);
      b.setAttribute("aria-label", (r.labels && r.labels[i]) || String(i + 1));
      b.addEventListener("click", () => { st.stars = i + 1; paint(); send.disabled = false; });
      row.appendChild(b);
    }
    box.appendChild(row);
    const note = document.createElement("input");
    note.type = "text"; note.className = "oc-rate-note"; note.maxLength = 500; note.placeholder = r.note || "";
    note.setAttribute("aria-label", r.note || ""); note.dataset.k = m.k; note.value = st.note;
    note.addEventListener("input", () => { st.note = note.value; });
    note.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); if (!send.disabled) send.click(); } });
    box.appendChild(note);
    li.appendChild(box);
    const acts = document.createElement("div"); acts.className = "oc-btns is-many";
    const send = document.createElement("button");
    send.type = "button"; send.className = "oc-btn is-primary"; send.textContent = r.send; send.disabled = !st.stars;
    send.addEventListener("click", () => ev("rate", { k: m.k, stars: st.stars, note: st.note.slice(0, 500) }));
    acts.appendChild(send);
    if (r.skip) {
      const skip = document.createElement("button");
      skip.type = "button"; skip.className = "oc-btn"; skip.textContent = r.skip;
      skip.addEventListener("click", () => ev("rate", { k: m.k, skip: true }));
      acts.appendChild(skip);
    }
    li.appendChild(acts);
    paint();
  }

  // ---------------------------------------------------------------- was this helpful? (2026-12-17)
  // Two small line thumbs under a help answer, drawn from the main chat's own row (orb_chat_core.js
  // fb). A press goes to the app page, which picks it in the main chat; once picked, its Thanks line.
  const SVG = "http://www.w3.org/2000/svg";
  const THUMB = "M7 11v9H4v-9zM7 11l3.6-7.2c1.5 0 2.6 1.3 2.3 2.8L12.4 10H18a2 2 0 0 1 2 2.3l-1.1 6A2 2 0 0 1 16.9 20H7";
  function thumb(down) {
    const svg = document.createElementNS(SVG, "svg");
    for (const [k, v] of [["viewBox", "0 0 24 24"], ["width", "14"], ["height", "14"], ["aria-hidden", "true"], ["fill", "none"],
                          ["stroke", "currentColor"], ["stroke-width", "1.6"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"]]) svg.setAttribute(k, v);
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", THUMB);
    if (down) path.setAttribute("transform", "rotate(180 12 12)");
    svg.appendChild(path);
    return svg;
  }
  function fbEl(m) {
    const f = m.fb;
    const row = document.createElement("span");
    row.className = "oc-fb"; row.dataset.state = f.state || "open";
    if ((f.state || "open") === "open") {
      for (const r of ["up", "down"]) {
        const b = document.createElement("button");
        b.type = "button"; b.className = "oc-fb-btn"; b.dataset.r = r;
        const label = (r === "up" ? f.up : f.down) || (r === "up" ? "Helpful" : "Not helpful");
        b.setAttribute("aria-label", label); b.title = label;
        b.appendChild(thumb(r === "down"));
        b.addEventListener("click", () => ev("fb", { k: m.k, rating: r }));
        row.appendChild(b);
      }
    } else {
      const d = document.createElement("span");
      d.className = "oc-fb-done"; d.textContent = f.done || "";
      row.appendChild(d);
    }
    return row;
  }

  // ---------------------------------------------------------------- drawing
  // (2026-12-17) Maud's words in their shape (OrbChatCore.blocks): paragraphs with a gap between
  // them, numbered steps as a real list (the number hanging), bulleted lines as a list. One line of
  // words stays a plain line. Everything is textContent: no HTML from a message is ever read.
  function flowInto(t, text) {
    const C = window.OrbChatCore;
    const bs = C && C.blocks ? C.blocks(text) : [];
    if (bs.length < 2 && !(bs[0] && bs[0].type !== "p")) { t.textContent = text || ""; return; }
    t.classList.add("is-flow");
    const lines = (host, ls) => ls.forEach((l, i) => {
      if (i) host.appendChild(document.createElement("br"));
      host.appendChild(document.createTextNode(l));
    });
    for (const b of bs) {
      if (b.type === "p") { const p = document.createElement("p"); lines(p, b.lines); t.appendChild(p); continue; }
      const list = document.createElement(b.type);
      if (b.type === "ol" && b.start > 1) list.setAttribute("start", String(b.start));
      for (const it of b.items) { const li = document.createElement("li"); lines(li, it); list.appendChild(li); }
      t.appendChild(list);
    }
  }

  function msgEl(m) {
    const li = document.createElement("li");
    li.className = "oc-msg is-" + (m.role === "user" ? "user" : m.role === "working" ? "working" : m.role === "sep" ? "sep" : "agent");
    li.dataset.k = m.k;
    if (m.role === "sep") {               // "Talking with our team · SJ-4821" over the case's messages
      const t = document.createElement("div");
      t.className = "oc-sep"; t.textContent = m.text || "";
      li.appendChild(t);
      return li;
    }
    if (m.by) {                            // a team reply: who wrote it, one quiet line above it
      const b = document.createElement("div");
      b.className = "oc-by"; b.textContent = m.by;
      li.appendChild(b);
    }
    if (m.rate) { rateEl(m, li); return li; }
    // A message of buttons only (the chat's suggestions) has no words: no text bubble, or it
    // draws as an empty pill above the buttons.
    if (m.role === "working" || (m.text || "").trim()) {
      const t = document.createElement("div");
      t.className = "oc-text";
      if (m.role === "working") {
        const sp = document.createElement("span"); sp.className = "oc-spin"; sp.setAttribute("aria-hidden", "true");
        t.appendChild(sp);
        t.appendChild(document.createTextNode(m.text || L("thinking", "Thinking...")));
      } else if (m.role === "user") t.textContent = m.text;
      else flowInto(t, m.text);
      li.appendChild(t);
    }
    if (m.fb) {                            // a help answer: "Helpful" / "Not helpful" under it
      const foot = document.createElement("div");
      foot.className = "oc-foot";
      foot.appendChild(fbEl(m));
      li.appendChild(foot);
    }
    if (Array.isArray(m.btns) && m.btns.length) {
      let row = document.createElement("div");
      row.className = "oc-btns" + (m.btns.length > 4 ? " is-many" : "");
      let g = null;
      for (const b of m.btns) {
        // (2026-12-17) a file review: each field's items under its own heading, then Save and Cancel
        if ((b.g || null) !== g) {
          if (row.childNodes.length) li.appendChild(row);
          g = b.g || null;
          if (g) {
            const h = document.createElement("div");
            h.className = "oc-grp-h"; h.textContent = g;
            li.appendChild(h);
          }
          row = document.createElement("div");
          row.className = "oc-btns is-many";
        }
        const x = document.createElement("button");
        x.type = "button"; x.className = "oc-btn" + (b.primary ? " is-primary" : "") + (b.on ? " is-on" : "") + (b.link ? " is-link" : "");
        if (b.on) x.setAttribute("aria-pressed", "true");
        if (b.g) { x.classList.add("is-item"); x.setAttribute("aria-pressed", b.on ? "true" : "false"); }
        if (b.tick) { x.classList.add("is-tick"); x.setAttribute("aria-pressed", b.on ? "true" : "false"); }
        x.textContent = b.label;
        x.addEventListener("click", () => ev("btn", { k: m.k, i: b.i, label: b.label }));
        row.appendChild(x);
      }
      li.appendChild(row);
    }
    return li;
  }

  function nearBottom() { return list.scrollHeight - list.scrollTop - list.clientHeight < 40; }
  function toBottom() { list.scrollTop = list.scrollHeight; }
  // (2026-12-17) at the latest line while the person is there, also when the list changes size under
  // it (the chips, the team line and the address line come and go after it is drawn: the reply under
  // "Connect me to an agent" stayed below the fold). A person who scrolled up stays where they are.
  let pinned = true;
  list.addEventListener("scroll", () => { pinned = nearBottom(); }, { passive: true });
  if (typeof ResizeObserver === "function") new ResizeObserver(() => { if (pinned && !list.hidden && !atKey) toBottom(); }).observe(list);
  // (2026-12-16, "All questions" in Maud's bubble) opened at one message: that message at the top
  let atKey = "";
  function atMsg() { return atKey ? list.querySelector(`.oc-msg[data-k="${CSS.escape(atKey)}"]`) : null; }
  function toPlace() {
    const m = atMsg();
    if (!m) { toBottom(); return; }
    list.scrollTop = Math.max(0, m.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop - 12);
  }

  function drawList(c) {
    const msgs = Array.isArray(c.msgs) ? c.msgs : [];
    const tree = data.bubble || null;
    const mk = JSON.stringify([msgs, (c.chips || []).map((x) => x.id)]), sk = tree ? JSON.stringify(tree) : "";
    if (mk === msgKey && sk === statusKey) return false;
    const stay = pinned || nearBottom();
    // keep the person's place in the status row's answer box (its words, caret and focus)
    const act = document.activeElement;
    const keep = act && list.contains(act) && act.dataset && act.tagName === "INPUT"
      ? { p: act.dataset.p, k: act.dataset.k, v: act.value, s: act.selectionStart, e: act.selectionEnd } : null;
    msgKey = mk; statusKey = sk;
    list.textContent = "";
    for (const m of msgs) list.appendChild(msgEl(m));
    if (keep && keep.k) {                 // the rating's note keeps its caret
      const again = list.querySelector(`.oc-rate-note[data-k="${CSS.escape(keep.k)}"]`);
      if (again) { again.focus(); try { again.setSelectionRange(keep.s, keep.e); } catch { /* fine */ } }
    }
    if (tree) {
      const li = document.createElement("li");
      li.className = "oc-status orb-bubble";
      const el = build(tree, []);
      // one control per action: with the Pause chip showing, the run's own Stop is that chip
      if (el && (c.chips || []).some((x) => x.id === "pause")) el.querySelectorAll(".bb-stop, .bb-tr-stop").forEach((b) => b.remove());
      if (el) li.appendChild(el);
      list.appendChild(li);
      if (keep && keep.p != null) {
        const again = li.querySelector(`[data-p="${CSS.escape(keep.p)}"]`);
        if (again && again.tagName === "INPUT") {
          again.value = keep.v; again.focus();
          try { again.setSelectionRange(keep.s, keep.e); } catch { /* fine */ }
        }
      }
    }
    list.hidden = !list.childNodes.length;
    if (stay) toBottom();
    return true;
  }

  // (2026-12-17, after Annalisa) which chips show also follows the box: none while there are words
  // in it, and the starter questions go while the person is in it (a click or a tap there; the focus
  // the panel takes when it opens is not theirs) and once they sent something (orb_chat_core.js
  // chipsShown). sent holds until the app page's next chips arrive.
  let inBox = false, sent = false, sentFor = "", autoFocusing = false, tabAt = 0;
  const Core = window.OrbChatCore;
  function shownChips(chips) {
    const box = { text: input.value, focused: inBox, sent };
    if (Core && Core.chipsShown) return Core.chipsShown(chips, box);
    if (String(box.text || "").length) return [];
    return chips.filter((ch) => !(ch && ch.starter && (box.focused || box.sent)));
  }
  function drawChips(c) {
    const all = Array.isArray(c.chips) ? c.chips : [];
    const allKey = JSON.stringify(all);
    if (sent && allKey !== sentFor) sent = false;     // the app page has answered the send
    const chips = shownChips(all);
    const key = JSON.stringify(chips);
    if (key === chipKey) return;
    chipKey = key;
    chipsBox.textContent = "";
    for (const ch of chips) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "oc-chip"; b.textContent = ch.label;
      b.addEventListener("click", () => {
        if (ch.starter && !(data.chat && data.chat.busy)) markSent();
        ev("chip", { id: ch.id, label: ch.label });
      });
      chipsBox.appendChild(b);
    }
    chipsBox.hidden = !chips.length;
  }
  function markSent() {
    sent = true;
    sentFor = JSON.stringify(((data.chat || {}).chips) || []);
    redrawChips();
  }
  function redrawChips() {
    if (!isOpen || panel.classList.contains("is-compact")) return;
    drawChips(data.chat || {});
  }
  input.addEventListener("input", redrawChips);
  input.addEventListener("pointerdown", () => { inBox = true; redrawChips(); });
  window.addEventListener("keydown", (e) => { if (e.key === "Tab") tabAt = Date.now(); }, true);
  input.addEventListener("focus", () => {
    if (autoFocusing || Date.now() - tabAt > 600) return;   // only a Tab into it, not the panel's own focus
    inBox = true; redrawChips();
  });
  input.addEventListener("blur", () => { if (!inBox) return; inBox = false; redrawChips(); });

  function latestLine(c) {
    const t = treeText(data.bubble).replace(/\s+/g, " ").trim();
    if (t) return t;
    const msgs = Array.isArray(c.msgs) ? c.msgs : [];
    const m = msgs[msgs.length - 1];
    return m ? String(m.text || "").split("\n")[0] : L("ask", "Type your question");
  }

  // Scout's height: from 19 px under the window's top down to Maud's spot. (2026-12-16) The panel
  // takes Maud's place while it is open (Maud is hidden then), so nothing sits under it any more.
  function fitHeight(compact) {
    if (compact) { panel.style.removeProperty("--oc-h"); return; }
    const room = data.place && data.place.room;
    if (!room || !(room.h > 0)) return;
    // above the panel 19 px, under it 12 px, and the view's 16 px margin from the window's edge
    // (2026-12-17, Kofi: "too long, all the way to the top") a set height like other help widgets
    // (Intercom at most 704, Annalisa 520): 600 px, shorter only when the window has less room
    const h = Math.round(Math.min(600, Math.max(380, room.h - 19 - 12 - 16)));
    panel.style.setProperty("--oc-h", h + "px");
    panel.dataset.fit = room.h + "," + h;   // for the e2e: what it measured
  }

  // ---------------------------------------------------------------- zoom in, zoom out (2026-12-16)
  // Kofi, after OJO's Glim: a click on Maud zooms the chat out of Maud, and Maud disappears into it;
  // closing zooms it back into Maud, who shows again, at once and in the same place. Maud itself is
  // never drawn or moved here: it is hidden while the chat is open, that is all.
  //
  // The view is a native rectangle sized to what this page shows (orb_view.js), and a resize lands
  // on its own time. So nothing shows while it changes size:
  //   open:  hide Maud (in place, so nothing moves) -> lay the panel out unseen (the view takes its
  //          size) -> once the page fills the new view, set the zoom's origin (Maud's centre) and play
  //   close: play the zoom out -> hide the panel and lay Maud out unseen (the view shrinks) -> once
  //          the page fills the new view, show Maud
  // Phases, on the root's data-chat for tests and the e2e: closed, hiding, sizing, opening, open,
  // closing, returning. Under prefers-reduced-motion the same steps run without the zoom.
  const ZOOM_IN_MS = 390, ZOOM_OUT_MS = 310, LAND_FRAMES = 40;
  let phase = "closed", token = 0, wantFocus = false, zoomTimer = 0;
  let view = null;                     // the view's bounds and Maud's box, in this page's pixels (orb_view.js)
  if (S.onView) S.onView((v) => { view = v || null; });
  const reduced = () => !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const setPhase = (p) => { phase = p; root.dataset.chat = p; };
  setPhase("closed");
  function frames(n, fn) { if (n <= 0) fn(); else requestAnimationFrame(() => frames(n - 1, fn)); }
  // the native view has the size this page asks for (a shell that does not report its view: at once)
  function landed() {
    if (!S.onView) return true;
    const r = root.getBoundingClientRect();
    const w = window.innerWidth, h = window.innerHeight;
    const near = (a, b) => Math.abs(a - b) <= 2;
    return near(w, Math.ceil(r.width)) && near(h, Math.ceil(r.height)) && !!view && near(view.w, w) && near(view.h, h);
  }
  function whenLanded(my, fn) {
    let n = 0;
    const tick = () => {
      if (my !== token) return;
      if (landed() || ++n >= LAND_FRAMES) fn(); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  // Maud's centre, from the panel's top left: where the zoom starts and ends. Maud's box comes from
  // the shell; the clip sits in its right (or left) and bottom (or top) corner, as the root lays it out.
  function setOrigin() {
    const p = panel.getBoundingClientRect();
    const bw = ball.offsetWidth || 72, bh = ball.offsetHeight || 72;
    const side = root.dataset.side === "left" ? "left" : "right", vert = root.dataset.vert === "down" ? "down" : "up";
    let cx, cy;
    if (view && view.ball) {
      cx = (side === "left" ? view.ball.x + bw / 2 : view.ball.x + view.ball.w - bw / 2) - view.x;
      cy = (vert === "down" ? view.ball.y + bh / 2 : view.ball.y + view.ball.h - bh / 2) - view.y;
    } else {                            // no shell: the root's corner, where Maud sits
      const r = root.getBoundingClientRect();
      cx = side === "left" ? r.left + bw / 2 : r.right - bw / 2;
      cy = vert === "down" ? r.top + bh / 2 : r.bottom - bh / 2;
    }
    panel.style.setProperty("--oc-ox", Math.round(cx - p.left) + "px");
    panel.style.setProperty("--oc-oy", Math.round(cy - p.top) + "px");
  }
  function takeFocus(tries) {
    if (!wantFocus || panel.hidden || panel.classList.contains("is-compact")) return;
    autoFocusing = true;
    try { input.focus({ preventScroll: true }); } catch { input.focus(); } finally { autoFocusing = false; }
    // a box still unseen this frame cannot take the keys: try again on the next ones
    if (document.activeElement === input || (tries || 0) >= 5) { wantFocus = false; return; }
    requestAnimationFrame(() => takeFocus((tries || 0) + 1));
  }
  function clearZoom() {
    clearTimeout(zoomTimer);
    panel.classList.remove("oc-zoom-in", "oc-zoom-out", "oc-prep");
  }
  function startOpen() {
    const my = ++token;
    if (phase === "closing" || phase === "opening" || phase === "open") {
      // opened again mid-close: zoom out of Maud again from here, the view is still the panel's
      clearZoom(); setOrigin(); reveal(my); return;
    }
    setPhase("hiding");
    root.classList.add("oc-away");      // Maud and the bubble hidden in place: the view's size stays
    // one frame later (the hidden frame is on screen), the panel is laid out and the view may resize
    frames(1, () => {
      if (my !== token) return;
      setPhase("sizing");
      clearZoom();
      panel.classList.add("oc-prep");   // laid out, unseen: the view grows to the panel
      panel.hidden = false;
      root.classList.add("chat-open");
      toPlace();
      whenLanded(my, () => { setOrigin(); reveal(my); });
    });
  }
  function reveal(my) {
    panel.classList.remove("oc-prep");
    if (reduced()) { setPhase("open"); }
    else {
      setPhase("opening");
      void panel.offsetWidth;
      panel.classList.add("oc-zoom-in");
      zoomTimer = setTimeout(() => { if (my === token && phase === "opening") { clearZoom(); setPhase("open"); } }, ZOOM_IN_MS + 150);
    }
    toPlace();
    takeFocus(0);
  }
  function startClose() {
    const my = ++token;
    wantFocus = false;
    if (phase === "hiding" || phase === "sizing" || reduced() || panel.hidden) { finishClose(my); return; }
    setPhase("closing");
    clearZoom();
    setOrigin();
    void panel.offsetWidth;
    panel.classList.add("oc-zoom-out");
    zoomTimer = setTimeout(() => finishClose(my), ZOOM_OUT_MS + 150);
  }
  function finishClose(my) {
    if (my !== token || phase === "returning" || phase === "closed") return;
    setPhase("returning");
    clearZoom();
    panel.hidden = true;
    root.classList.remove("chat-open"); // Maud back in the flow, still hidden: the view shrinks to it
    whenLanded(my, () => { root.classList.remove("oc-away"); setPhase("closed"); });
  }
  panel.addEventListener("animationend", (e) => {
    if (e.target !== panel) return;
    if (e.animationName === "oc-expand" && phase === "opening") { clearZoom(); setPhase("open"); }
    else if (e.animationName === "oc-contract" && phase === "closing") finishClose(token);
  });

  // "Talking with our team · SJ-4821" and "Back to Maud": one quiet line at the top while a case is open
  const team = $("#ocTeam"), teamT = $("#ocTeamT"), teamBack = $("#ocTeamBack");
  if (teamBack) teamBack.addEventListener("click", () => ev("team_back"));
  function drawTeam(c) {
    if (!team) return;
    const t = c.team || null;
    team.hidden = !t;
    if (!t) return;
    teamT.textContent = t.text || "";
    teamBack.textContent = t.back || "";
  }

  // (2026-12-17) help mode: "Or email support@sponsorjobs.ai" and Copy, under the box
  const mail = $("#ocMail"), mailCopy = $("#ocMailCopy");
  let mailCopied = 0;
  function drawMail(c) {
    if (!mail) return;
    const h = c.help || null;
    mail.hidden = !h;
    if (!h) return;
    $("#ocMailOr").textContent = h.or || "";
    $("#ocMailAddr").textContent = h.email || "";
    mailCopy.textContent = Date.now() - mailCopied < 1600 ? (h.copied || "") : (h.copy || "");
  }
  if (mailCopy) mailCopy.addEventListener("click", async () => {
    const h = (data.chat || {}).help || {};
    let ok = false;
    try { await navigator.clipboard.writeText(String(h.email || "")); ok = true; } catch { /* select it below */ }
    if (!ok) {                          // no clipboard: select the address so Cmd+C works
      const r = document.createRange(); r.selectNodeContents($("#ocMailAddr"));
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      try { ok = document.execCommand("copy"); } catch { /* the selection stays */ }
    }
    if (!ok) return;
    mailCopied = Date.now();
    mailCopy.textContent = h.copied || "";
    setTimeout(() => drawMail(data.chat || {}), 1650);
  });

  function render(d) {
    data = d || {};
    const c = data.chat || {};
    const was = isOpen;
    isOpen = !!c.open;
    ball.setAttribute("aria-expanded", isOpen ? "true" : "false");
    ball.setAttribute("aria-keyshortcuts", mac ? "Meta+J" : "Control+J");
    if (!isOpen) {
      if (phase !== "closed" && phase !== "returning") startClose();
      msgKey = ""; statusKey = ""; chipKey = ""; atKey = ""; sent = false; inBox = false; return;
    }
    if (!was || phase === "closed" || phase === "closing" || phase === "returning") startOpen();
    const compact = !!(data.place && data.place.compact);
    panel.classList.toggle("is-compact", compact);
    head.hidden = compact; form.hidden = compact; line.hidden = !compact;
    const room = data.place && data.place.room;
    if (room && room.h > 0) panel.style.setProperty("--oc-room", Math.round(room.h) + "px");
    $("#ocName").textContent = L("name", "Maud");
    const sub = $("#ocSub");
    sub.textContent = c.title || ""; sub.hidden = !c.title;
    for (const id of ["#ocClose", "#ocLineClose"]) { $(id).setAttribute("aria-label", L("close", "Close")); $(id).title = L("close", "Close"); }
    input.placeholder = L("ask", "Type your question"); input.setAttribute("aria-label", L("ask", "Type your question"));
    sendBtn.setAttribute("aria-label", L("send", "Send")); sendBtn.title = L("send", "Send");
    sendBtn.disabled = !!c.busy;
    if (attach) { attach.disabled = !!c.busy; attach.setAttribute("aria-label", L("attach", "Attach a file")); attach.title = L("attach", "Attach a file"); }
    // words the app page hands over to start from (the editor's "Write a new line"): put in the
    // box once, never over what the person is typing
    if (c.draft && c.draft.at && c.draft.at !== draftSeen) { draftSeen = c.draft.at; if (!input.value) input.value = String(c.draft.text || "").slice(0, 2000); }
    panel.setAttribute("aria-label", L("name", "Maud"));
    fitHeight(compact);
    // the team line and the address line first: they take room from the list, which then scrolls
    // to its last message (drawn after them, the reply under "Talking with our team" was cut off)
    drawTeam(compact ? {} : c);
    drawMail(compact ? {} : c);
    if (compact) { list.hidden = true; chipsBox.hidden = true; lineT.textContent = latestLine(c); msgKey = ""; statusKey = ""; chipKey = ""; }
    else { drawList(c); drawChips(c); }
    // opened, or opened again from the bubble: at the latest line
    if (!was || (c.at && c.at !== atSeen)) {
      atKey = c.at && c.at !== atSeen ? String(c.atKey || "") : "";
      if (c.at && c.at !== atSeen) {
        const st = atMsg() || list.querySelector(".oc-status") || list.lastElementChild;
        if (st) { st.classList.remove("is-flash"); void st.offsetWidth; st.classList.add("is-flash"); }
      }
      atSeen = c.at || atSeen;
      requestAnimationFrame(toPlace);
    }
    // the keys come here only when the person asked for the panel (a click on the Orb, the shortcut)
    if (c.focus && c.focus !== focusSeen) {
      focusSeen = c.focus;
      // the box takes the keys once the panel shows (an unseen box cannot take them)
      wantFocus = !compact;
      if (phase === "opening" || phase === "open") requestAnimationFrame(() => takeFocus(0));
    }
  }
  S.onUpdate(render);

  // ---------------------------------------------------------------- what the person does
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = String(input.value || "").trim();
    if (!text || sendBtn.disabled) return;
    ev("send", { text: text.slice(0, 2000) });
    input.value = "";
    markSent();
  });
  for (const id of ["#ocClose", "#ocLineClose"]) $(id).addEventListener("click", () => ev("close"));
  // ---------------------------------------------------------------- attach a file (any file; Maud asks what it is for)
  // The file is picked here (the person's own click; a picker can't be opened from another page)
  // and handed to the app page as data, which sends it to the same upload route as before.
  // (2026-12-17) words typed in the box go with the file: they say what it is for (ui/uploads.py)
  function sendFile(f) {
    if (!f) return;
    if (f.size > MAX_FILE) { ev("upload", { name: f.name, tooBig: true }); return; }
    const note = String(input.value || "").trim().slice(0, 1000);
    const r = new FileReader();
    r.onload = () => { if (note) input.value = ""; ev("upload", { name: f.name, type: f.type || "", data: String(r.result || ""), note }); };
    r.onerror = () => ev("upload", { name: f.name, failed: true });
    r.readAsDataURL(f);
  }
  if (attach && fileIn) {
    attach.addEventListener("click", () => { if (!attach.disabled) fileIn.click(); });
    fileIn.addEventListener("change", () => { const f = fileIn.files && fileIn.files[0]; fileIn.value = ""; sendFile(f); });
    // a file dropped on the panel goes the same way
    panel.addEventListener("dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { e.preventDefault(); panel.classList.add("is-drop"); } });
    panel.addEventListener("dragleave", (e) => { if (!panel.contains(e.relatedTarget)) panel.classList.remove("is-drop"); });
    panel.addEventListener("drop", (e) => {
      panel.classList.remove("is-drop");
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      e.preventDefault();
      if (!attach.disabled) sendFile(f);
    });
  }
  panel.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); ev("close"); }
  });
  // the status row: its buttons and its answer box act on the original, like the bubble's
  list.addEventListener("click", (e) => {
    const t = e.target.closest && e.target.closest(".oc-status button");
    if (!t || t.disabled) return;
    S.event({ kind: "act", op: "click", p: pathOf(t), label: t.textContent || "" });
  });
  list.addEventListener("input", (e) => {
    const t = e.target;
    if (t && t.tagName === "INPUT" && t.closest(".oc-status")) S.event({ kind: "act", op: "input", p: pathOf(t), value: t.value });
  });
  list.addEventListener("keydown", (e) => {
    const t = e.target;
    if (t && t.tagName === "INPUT" && e.key === "Enter" && t.closest(".oc-status")) {
      e.preventDefault(); S.event({ kind: "act", op: "key", key: "Enter", p: pathOf(t) });
    }
  });
  // a click on the bubble's words (not its buttons or its box) opens the panel at that line
  if (bubble) bubble.addEventListener("click", (e) => {
    if (e.target.closest && e.target.closest("button, input, a, .bb-details-box")) return;
    const sel = window.getSelection && window.getSelection();
    if (sel && String(sel).trim()) return;                       // they were selecting its words
    ev("open", { at: "latest" });
  });
  // Cmd/Ctrl+J here too (the app page and the site in the pane have their own)
  window.addEventListener("keydown", (e) => {
    if (String(e.key || "").toLowerCase() !== "j" || e.shiftKey || e.altKey) return;
    if (mac ? !(e.metaKey && !e.ctrlKey) : !(e.ctrlKey && !e.metaKey)) return;
    e.preventDefault();
    ev("toggle", { how: "key" });
  }, true);

  // ---------------------------------------------------------------- the clear part of the view
  // The view is a rectangle; around the panel, the bubble and the ball it is see-through. A press
  // there goes on to the site (or the app) under it, as if the view were not there.
  const clear = (t) => t === document.documentElement || t === document.body || t === root;
  if (S.through) {
    window.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !clear(e.target)) return;
      e.preventDefault();
      S.through({ type: "down", x: e.clientX, y: e.clientY });
    }, true);
    window.addEventListener("pointerup", (e) => {
      if (e.button !== 0 || !clear(e.target)) return;
      S.through({ type: "up", x: e.clientX, y: e.clientY });
    }, true);
    window.addEventListener("wheel", (e) => {
      if (!clear(e.target)) return;
      S.through({ type: "wheel", x: e.clientX, y: e.clientY, dx: e.deltaX, dy: e.deltaY });
    }, { capture: true, passive: true });
  }
})();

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
  const MAX_FILE = 25 * 1024 * 1024;           // the engine takes 32 MB a request; base64 adds a third
  const line = $("#ocLine"), lineT = $("#ocLineT");
  const mac = /Mac/i.test((navigator && (navigator.platform || navigator.userAgent)) || "");

  let data = {};
  let isOpen = false;
  let focusSeen = 0, atSeen = 0, draftSeen = 0;
  let msgKey = "", chipKey = "", statusKey = "";
  const ev = (op, extra) => S.event(Object.assign({ kind: "chat", op }, extra || {}));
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

  // ---------------------------------------------------------------- drawing
  function msgEl(m) {
    const li = document.createElement("li");
    li.className = "oc-msg is-" + (m.role === "user" ? "user" : m.role === "working" ? "working" : "agent");
    li.dataset.k = m.k;
    // A message of buttons only (the chat's suggestions) has no words: no text bubble, or it
    // draws as an empty pill above the buttons.
    if (m.role === "working" || (m.text || "").trim()) {
      const t = document.createElement("div");
      t.className = "oc-text";
      if (m.role === "working") {
        const sp = document.createElement("span"); sp.className = "oc-spin"; sp.setAttribute("aria-hidden", "true");
        t.appendChild(sp);
        t.appendChild(document.createTextNode(m.text || L("thinking", "Thinking...")));
      } else t.textContent = m.text;
      li.appendChild(t);
    }
    if (Array.isArray(m.btns) && m.btns.length) {
      const row = document.createElement("div");
      row.className = "oc-btns" + (m.btns.length > 4 ? " is-many" : "");
      for (const b of m.btns) {
        const x = document.createElement("button");
        x.type = "button"; x.className = "oc-btn" + (b.primary ? " is-primary" : "") + (b.on ? " is-on" : "");
        if (b.on) x.setAttribute("aria-pressed", "true");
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

  function drawList(c) {
    const msgs = Array.isArray(c.msgs) ? c.msgs : [];
    const tree = data.bubble || null;
    const mk = JSON.stringify([msgs, (c.chips || []).map((x) => x.id)]), sk = tree ? JSON.stringify(tree) : "";
    if (mk === msgKey && sk === statusKey) return false;
    const stay = nearBottom();
    // keep the person's place in the status row's answer box (its words, caret and focus)
    const act = document.activeElement;
    const keep = act && list.contains(act) && act.dataset && act.tagName === "INPUT"
      ? { p: act.dataset.p, v: act.value, s: act.selectionStart, e: act.selectionEnd } : null;
    msgKey = mk; statusKey = sk;
    list.textContent = "";
    for (const m of msgs) list.appendChild(msgEl(m));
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

  function drawChips(c) {
    const chips = Array.isArray(c.chips) ? c.chips : [];
    const key = JSON.stringify(chips);
    if (key === chipKey) return;
    chipKey = key;
    chipsBox.textContent = "";
    for (const ch of chips) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "oc-chip"; b.textContent = ch.label;
      b.addEventListener("click", () => ev("chip", { id: ch.id, label: ch.label }));
      chipsBox.appendChild(b);
    }
    chipsBox.hidden = !chips.length;
  }

  function latestLine(c) {
    const t = treeText(data.bubble).replace(/\s+/g, " ").trim();
    if (t) return t;
    const msgs = Array.isArray(c.msgs) ? c.msgs : [];
    const m = msgs[msgs.length - 1];
    return m ? String(m.text || "").split("\n")[0] : L("ask", "Ask anything");
  }

  // Scout's height: from 19 px under the window's top down to the ball (what sits under the panel in
  // this view, the ball and the gap, is measured, so a bigger ball still fits)
  function fitHeight(compact) {
    if (compact) { panel.style.removeProperty("--oc-h"); return; }
    const room = data.place && data.place.room;
    if (!room || !(room.h > 0)) return;
    // above the panel 19 px, under it 12 px, the root's 4 px gap, the ball, and the view's 16 px margin
    const ballH = Math.ceil(ball.getBoundingClientRect().height) || 72;
    const h = Math.round(Math.min(760, Math.max(380, room.h - 19 - 12 - 4 - ballH - 16)));
    panel.style.setProperty("--oc-h", h + "px");
    panel.dataset.fit = room.h + "," + ballH + "," + h;   // for the e2e: what it measured
  }

  function render(d) {
    data = d || {};
    const c = data.chat || {};
    const was = isOpen;
    isOpen = !!c.open;
    root.classList.toggle("chat-open", isOpen);
    panel.hidden = !isOpen;
    ball.setAttribute("aria-expanded", isOpen ? "true" : "false");
    ball.setAttribute("aria-keyshortcuts", mac ? "Meta+J" : "Control+J");
    if (!isOpen) { msgKey = ""; statusKey = ""; chipKey = ""; return; }
    const compact = !!(data.place && data.place.compact);
    panel.classList.toggle("is-compact", compact);
    head.hidden = compact; form.hidden = compact; line.hidden = !compact;
    const room = data.place && data.place.room;
    if (room && room.h > 0) panel.style.setProperty("--oc-room", Math.round(room.h) + "px");
    $("#ocName").textContent = L("name", "Maud");
    const sub = $("#ocSub");
    sub.textContent = c.title || ""; sub.hidden = !c.title;
    for (const id of ["#ocClose", "#ocLineClose"]) { $(id).setAttribute("aria-label", L("close", "Close")); $(id).title = L("close", "Close"); }
    input.placeholder = L("ask", "Ask anything"); input.setAttribute("aria-label", L("ask", "Ask anything"));
    sendBtn.setAttribute("aria-label", L("send", "Send")); sendBtn.title = L("send", "Send");
    sendBtn.disabled = !!c.busy;
    if (attach) { attach.disabled = !!c.busy; attach.setAttribute("aria-label", L("attach", "Upload a resume, transcript or certificate")); attach.title = L("attach", "Upload a resume, transcript or certificate"); }
    // words the app page hands over to start from (the editor's "Write a new line"): put in the
    // box once, never over what the person is typing
    if (c.draft && c.draft.at && c.draft.at !== draftSeen) { draftSeen = c.draft.at; if (!input.value) input.value = String(c.draft.text || "").slice(0, 2000); }
    panel.setAttribute("aria-label", L("name", "Maud"));
    fitHeight(compact);
    if (compact) { list.hidden = true; chipsBox.hidden = true; lineT.textContent = latestLine(c); msgKey = ""; statusKey = ""; chipKey = ""; }
    else { drawList(c); drawChips(c); }
    // opened, or opened again from the bubble: at the latest line
    if (!was || (c.at && c.at !== atSeen)) {
      if (c.at && c.at !== atSeen) {
        const st = list.querySelector(".oc-status") || list.lastElementChild;
        if (st) { st.classList.remove("is-flash"); void st.offsetWidth; st.classList.add("is-flash"); }
      }
      atSeen = c.at || atSeen;
      requestAnimationFrame(toBottom);
    }
    // the keys come here only when the person asked for the panel (a click on the Orb, the shortcut)
    if (c.focus && c.focus !== focusSeen) {
      focusSeen = c.focus;
      if (!compact) requestAnimationFrame(() => { try { input.focus({ preventScroll: true }); } catch { input.focus(); } });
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
  });
  for (const id of ["#ocClose", "#ocLineClose"]) $(id).addEventListener("click", () => ev("close"));
  // ---------------------------------------------------------------- upload (a resume, a transcript, a certificate)
  // The file is picked here (the person's own click; a picker can't be opened from another page)
  // and handed to the app page as data, which sends it to the same upload route as before.
  function sendFile(f) {
    if (!f) return;
    if (f.size > MAX_FILE) { ev("upload", { name: f.name, tooBig: true }); return; }
    const r = new FileReader();
    r.onload = () => ev("upload", { name: f.name, type: f.type || "", data: String(r.result || "") });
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

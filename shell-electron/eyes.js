// Maud's eyes (2026-12-24, the owner: "if we build this eye feature well and take screenshots and
// fill sections it has been failing in the past, autofill will be close to perfect").
//
// During the FIRST fill only, when ONE box would not take its answer the normal way (the walk's two
// tries both failed: a choice that does not stick, a typeahead that never picks, Yes/No drawn as
// tick boxes, a long, virtualized or nested list whose "Other" is out of view), Maud looks at that
// box once, the way a person would:
//
//   1. a picture of that box only (the question, its control and any list it opened), never the page;
//   2. the box's question, the answer the engine ALREADY decided (and, for the how-did-you-hear
//      question, the rule's fallback rows: the list's "Other", else a general job-board choice) and
//      the picture go to the model (POST /api/autoapply/look, autoapply/eyes.py), which says the ONE
//      next step: a point to click, words to type into the list's own search, a point to scroll at;
//   3. the step is done with real input (the debugger's mouse and keys), after the page's own checks:
//      never a Submit / Next / link, never outside the box's picture, focus checked before EVERY key;
//   4. a row on screen that says the target is clicked at once, with no model call (a fresh picture
//      after each scroll or click is only sent when the screen does not show it);
//   5. the box is read back with the engine's own readAnswer / answerMatches after each step. It
//      holds the answer: done. It does not, at the end of the look: the box is left empty, the walk
//      hands it to the person as before, named by its question.
//
// The hard limits (the owner, 2026-12-24; never relaxed here):
//   * one look per box (by its question), at most LOOKS_PER_APP looks per application;
//   * each look ends by LOOK_MS (picture + model + click/type + read back), whatever it is doing;
//   * never on a sign-in, verification code, captcha or human-check page; never a captcha solved;
//   * never Submit; never an answer the engine did not decide (the type step types only the answer,
//     its fallback rows or the start of one of those, checked here and on the server);
//   * NO review pass: the walk calls this once, at the box's hand-over, and never again for it.
//
// Pure (the page and the debugger come in as ``ops``), so tests/js/test_eyes.js runs it in headless
// Chromium without Electron. main.js builds the ops for the pane (cdpOps below).
"use strict";

const LOOK_MS = 10000;
const LOOKS_PER_APP = 3;
const MAX_STEPS = 5;            // model calls in one look (the ten seconds usually end it first)
const MIN_CALL_MS = 1500;       // a model call is not started with less than this left
const SETTLE_MS = 300;          // after a click, a key run or a scroll, before the read back
const CONFIRM_MS = 900;         // kept at the end of a look for its last read back

const SELF_ID_RE = /\b(gender|sex\b|race|racial|ethnic\w*|hispanic|latin[oax]|veteran|disabilit\w*|sexual orientation|transgender|pronouns?)\b/i;
const HEARD_OTHER_RE = /^\W*(others?\b|sponsor ?jobs\b)/i;

const clean = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n || 200);
const keyOf = (q) => clean(q, 200).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// What a type step may type: the answer, a part of its path ("Job Board > Other"), a fallback row,
// or the start of one of those (3 characters at least). The server checks the same (eyes.py).
function allowedTexts(answer, fallback) {
  const out = [];
  const a = clean(answer);
  if (a) { out.push(a); for (const p of a.split(/\s+>\s+/)) if (p.trim()) out.push(p.trim()); }
  for (const f of fallback || []) if (clean(f, 80)) out.push(clean(f, 80));
  return [...new Set(out.map((x) => x.toLowerCase()))];
}
function mayType(text, answer, fallback) {
  const t = clean(text).toLowerCase();
  if (!t) return false;
  return allowedTexts(answer, fallback).some((o) => t === o || (t.length >= 3 && o.startsWith(t)));
}

// The rows the source rule takes when the list does not name the answer (autofill_core.js
// heardChoices / otherSources / genericSources): for SponsorJobs (or "Other") the list's own Other,
// else a job-board or online choice; for a board or the web, a generic board choice, then Other.
function fallbackFor(question, answer, heard) {
  if (!heard) return [];
  if (HEARD_OTHER_RE.test(String(answer || ""))) return ["Other", "Other job board", "Job board", "Online"];
  return ["Job board", "Online", "Internet", "Other"];
}

// ------------------------------------------------------------------ the page's side
// Defined once in the engine's own world (window.TailorEyes), next to window.TailorAutofill, whose
// read-back and rules it uses. Every point is in the page's viewport, CSS pixels.
const PAGE_JS = `(() => { if (window.TailorEyes && window.TailorEyes.v === 1) return true;
  const T = () => window.TailorAutofill;
  const words = (el) => String((el && (el.innerText || el.textContent || el.value)) || "").replace(/\\s+/g, " ").trim();
  const canon = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const shown = (el) => { if (!el || !el.getBoundingClientRect) return false; const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false; const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity || 1) > 0.05; };
  const deepAt = (x, y) => { let e = document.elementFromPoint(x, y);
    for (let i = 0; e && e.shadowRoot && i < 8; i++) { const n = e.shadowRoot.elementFromPoint(x, y); if (!n || n === e) break; e = n; }
    return e; };
  const deepActive = () => { let a = document.activeElement;
    for (let i = 0; a && a.shadowRoot && a.shadowRoot.activeElement && i < 8; i++) a = a.shadowRoot.activeElement;
    return a; };
  const up = (el) => (el && (el.parentElement || (el.getRootNode && el.getRootNode().host))) || null;
  const closestDeep = (el, sel) => { for (let n = el, i = 0; n && i < 40; n = up(n), i++) if (n.matches && n.matches(sel)) return n; return null; };
  const POP_SEL = "[role=listbox], [role=menu], [role=tree], [role=grid], .select__menu, [data-automation-id='activeListContainer'], [class*='dropdown-menu'], [class*='menu-list'], [class*='options-list'], [class*='popover']";
  const pops = () => [...document.querySelectorAll(POP_SEL)].filter(shown);
  const inPop = (el) => !!closestDeep(el, POP_SEL);
  // the question's own box: the closest ancestor that still looks like one question
  const boxOf = (el) => {
    let best = el, n = el;
    for (let i = 0; i < 7 && n; i++) {
      n = up(n); if (!n || n === document.body || !n.getBoundingClientRect) break;
      const r = n.getBoundingClientRect();
      if (r.height > 460 || r.width > 1100) break;
      best = n;
      if (n.matches && n.matches("fieldset, [role=group], [role=radiogroup], .field, .application-question, [data-automation-id^='formField'], .form-group")) break;
    }
    return best;
  };
  const SEND_RE = /^(submit|apply|send|next|continue|save|finish|review|back|previous|cancel|close|sign ?in|log ?in|sign ?up|register|create account|delete|remove)\\b/i;
  function blocked() {
    const t = T(); if (!t) return "no engine";
    const b = t.pageBlocker ? t.pageBlocker() : "";
    if (b === "auth" || b === "captcha") return b;
    try { const c = t.codeStep && t.codeStep(); if (c && c.ref) return "code"; } catch (e) {}
    try { const m = t.emailStep && t.emailStep(); if (m && m.ref) return "email"; } catch (e) {}
    if ([...document.querySelectorAll("input[type=password]")].some(shown)) return "sign-in";
    return "";
  }
  // the picture's place: the box, any list open near it, and room below it for a list to open
  function frame(ref, o) {
    o = o || {};
    const t = T(); const el = t && t.findRef(ref); if (!el) return null;
    if (o.scroll) { try { el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); } catch (e) { try { el.scrollIntoView(); } catch (e2) {} } }
    const b = boxOf(el).getBoundingClientRect();
    let L = b.left, Tp = b.top, R = b.right, B = b.bottom;
    for (const p of pops()) {
      const r = p.getBoundingClientRect();
      if (r.bottom < Tp - 500 || r.top > B + 700 || r.right < L - 400 || r.left > R + 400) continue;
      L = Math.min(L, r.left); Tp = Math.min(Tp, r.top); R = Math.max(R, r.right); B = Math.max(B, r.bottom);
    }
    if (o.list) B = Math.max(B, b.bottom + 340);
    const m = 16, vw = innerWidth, vh = innerHeight;
    let x = Math.max(0, Math.floor(L - m)), y = Math.max(0, Math.floor(Tp - m));
    let x2 = Math.min(vw, Math.ceil(R + m)), y2 = Math.min(vh, Math.ceil(B + m));
    if (x2 - x < 360) x2 = Math.min(vw, x + 360);
    if (x2 - x > 1000) x2 = x + 1000;
    if (y2 - y > 900) y2 = y + 900;
    if (x2 - x < 8 || y2 - y < 8) return null;
    return { x, y, w: x2 - x, h: y2 - y, sx: scrollX, sy: scrollY, dpr: devicePixelRatio || 1 };
  }
  // the point to press for a step: the model's, or the row on screen that says its words when the
  // model's point is off it; refused for anything that sends or leaves the form
  function target(x, y, row, crop) {
    const inCrop = (px, py) => crop && px >= crop.x - 4 && py >= crop.y - 4 && px <= crop.x + crop.w + 4 && py <= crop.y + crop.h + 4;
    if (!inCrop(x, y)) return { ok: false, why: "outside the box" };
    let el = deepAt(x, y), px = x, py = y;
    const want = canon(row);
    if (want && !(el && canon(words(el)).includes(want))) {
      let best = null, bd = 1e9;
      const all = document.querySelectorAll("[role=option], [role=menuitem], [role=treeitem], li, label, button, [role=button], [role=radio], [role=checkbox], div, span, p");
      for (const n of all) {
        if (n.children.length > 3) continue;
        const w = canon(words(n)); if (!w || w.length > 120) continue;
        if (!(w === want || w.startsWith(want) || want.startsWith(w) && w.length >= 3)) continue;
        if (!shown(n)) continue;
        const r = n.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        if (!inCrop(cx, cy) || r.height > 90) continue;
        const d = Math.hypot(cx - x, cy - y);
        if (d < bd) { bd = d; best = { n, cx, cy }; }
      }
      if (best && bd < 260) { el = deepAt(best.cx, best.cy) || best.n; px = best.cx; py = best.cy; }
    }
    if (!el) return { ok: false, why: "nothing there" };
    const t = T();
    const ctl = closestDeep(el, "button, [role=button], a[href], input, [role=link]");
    if (ctl) {
      const kind = String(ctl.type || "").toLowerCase();
      if (/^(submit|image|reset|file|password)$/.test(kind)) return { ok: false, why: "a " + kind + " control" };
      if (t && t.submitLike && t.submitLike(ctl)) return { ok: false, why: "a button that sends the form" };
      const lab = words(ctl) || String(ctl.getAttribute("aria-label") || ctl.value || "");
      if ((ctl.tagName === "BUTTON" || ctl.getAttribute("role") === "button") && SEND_RE.test(lab) && !inPop(ctl)) return { ok: false, why: "a button that sends or leaves the form" };
      if (ctl.tagName === "A") { const h = String(ctl.getAttribute("href") || ""); if (h && !/^(#|javascript:)/i.test(h) && !inPop(ctl)) return { ok: false, why: "a link" }; }
    }
    if (closestDeep(el, "iframe")) return { ok: false, why: "a frame" };
    return { ok: true, x: px, y: py, what: words(el).slice(0, 60) };
  }
  // a row of an open list that says one of the targets (best first), or null
  function findRow(targets, crop) {
    const t = T(); if (!t) return null;
    const rows = [];
    for (const p of pops()) for (const n of p.querySelectorAll("[role=option], [role=menuitem], [role=treeitem], li, [class*='option'], [data-automation-id='promptOption'], div, span")) {
      if (n.children.length > 4 || !shown(n)) continue;
      const w = words(n); if (!w || w.length > 120) continue;
      const r = n.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      if (crop && (cx < crop.x || cy < crop.y || cx > crop.x + crop.w || cy > crop.y + crop.h)) continue;
      if (deepAt(cx, cy) && !n.contains(deepAt(cx, cy)) && !deepAt(cx, cy).contains(n)) continue;   // covered
      rows.push({ w, cx, cy, h: r.height });
    }
    for (const want of targets || []) {
      const c = canon(want); if (!c) continue;
      const eq = rows.filter((r) => canon(r.w) === c);
      const hit = eq.length ? eq : rows.filter((r) => t.sameMeaning(r.w, want) && canon(r.w).split(" ").length <= c.split(" ").length + 3);
      if (hit.length) { hit.sort((a, b) => a.h - b.h); return { x: hit[0].cx, y: hit[0].cy, row: hit[0].w.slice(0, 60) }; }
    }
    return null;
  }
  // focus checked before EVERY key: a box that takes typing (never a password), inside the box's
  // picture or an open list
  function focusOk(crop) {
    const a = deepActive(); if (!a || a === document.body) return false;
    const tag = a.tagName, ty = String(a.type || "text").toLowerCase();
    const editable = (tag === "INPUT" && !/^(password|file|checkbox|radio|hidden|submit|button|image|reset)$/.test(ty)) || tag === "TEXTAREA" || a.isContentEditable;
    if (!editable) return false;
    const r = a.getBoundingClientRect();
    const near = crop && r.right >= crop.x - 40 && r.left <= crop.x + crop.w + 40 && r.bottom >= crop.y - 40 && r.top <= crop.y + crop.h + 40;
    return !!(near || inPop(a));
  }
  const holdsText = () => { const a = deepActive(); return !!(a && "value" in a && String(a.value || "").length); };
  // the engine's own read back: the answer, a fallback row, or (the source question) a row its rule takes
  function holds(ref, answer, fallback, question, kind) {
    const t = T(); if (!t || !t.findRef(ref)) return { ok: false, actual: "", gone: true };
    const actual = String(t.readAnswer(ref) || "");
    // a box whose suggestions are still open has not taken anything yet (typed is not picked)
    const el = t.findRef(ref);
    if (el && el.getAttribute("aria-expanded") === "true" && (el.getAttribute("aria-autocomplete") || el.tagName === "INPUT" && !el.readOnly)) return { ok: false, actual, open: true };
    const m = t.answerMatches(ref, answer);
    if (m && m.ok) {
      if (kind === "text" && t.siteAccepts && !t.siteAccepts(ref)) return { ok: false, actual };
      return { ok: true, actual };
    }
    if (actual) {
      for (const f of fallback || []) if (t.sameMeaning(actual, f)) return { ok: true, actual, fallback: true };
      if (t.isHeardLabel && t.isHeardLabel(question) && (t.heardChoices(answer, [actual]) || []).length) return { ok: true, actual, fallback: true };
    }
    return { ok: false, actual };
  }
  // the box is left the way a person leaves it (a site that keeps only a picked suggestion empties
  // a typed one now), so the read back after it is the one that counts
  function leave(ref) {
    const t = T(); const el = t && t.findRef(ref); if (!el) return false;
    const a = deepActive();
    if (a && (a === el || el.contains(a) || (boxOf(el).contains && boxOf(el).contains(a)))) { try { a.blur(); } catch (e) {} }
    return true;
  }
  // what an open list in the picture shows now (its rows' words): the same after a scroll is its end
  function rowsSig(crop) {
    const out = [];
    for (const p of pops()) {
      const r = p.getBoundingClientRect();
      if (crop && (r.right < crop.x || r.left > crop.x + crop.w || r.bottom < crop.y || r.top > crop.y + crop.h)) continue;
      out.push(String(p.scrollTop || 0) + ":" + words(p).slice(0, 400));
    }
    return out.join("|");
  }
  window.TailorEyes = { v: 1, rowsSig, blocked, frame, target, findRow, focusOk, holdsText, holds, leave };
  return true; })()`;

// ------------------------------------------------------------------ the look
// o: { post(path, body) -> reply, debug?(line), now?(), limits?: { lookMs, perApp, steps }, url?() }
function createEyes(o) {
  o = o || {};
  const now = o.now || Date.now;
  const L = Object.assign({ lookMs: LOOK_MS, perApp: LOOKS_PER_APP, steps: MAX_STEPS }, o.limits || {});
  const apps = new Map();            // application key -> { looks, boxes: Set of question keys }
  const log = [];                    // every look, for the run's report and the live measurement
  let off = "";                      // the model cannot see (an old broker): no look is tried again
  const dbg = (line) => { if (o.debug) { try { o.debug(line); } catch (e) { /* never in the way */ } } };
  const stateOf = (app) => {
    const k = String(app == null ? "" : app);
    if (!apps.has(k)) { apps.set(k, { looks: 0, boxes: new Set() }); while (apps.size > 60) apps.delete(apps.keys().next().value); }
    return apps.get(k);
  };

  // May this box get its look? "" when yes, else why not (nothing is counted for a no).
  function why(box) {
    if (off) return off;
    if (!box || !box.ref) return "no box";
    if (!clean(box.answer)) return "no answer decided";
    if (SELF_ID_RE.test(String(box.question || ""))) return "self-identification";
    const st = stateOf(box.app);
    if (st.boxes.has(keyOf(box.question || box.ref))) return "looked at already";
    if (st.looks >= L.perApp) return "no looks left for this application";
    return "";
  }

  // box: { app, ref, question, answer, kind: "list" | "text" | "tick" | "choice", heard?, url? }
  // ops: { js(expr, ms), shot(crop) -> {data, w, h} | null, click(x, y), wheel(x, y, dy), key(ch),
  //        selectAll(), alive?() }
  async function look(ops, box) {
    const t0 = now();
    const no = why(box);
    if (no) return { ok: false, why: no, ms: 0, steps: 0, looked: false };
    const st = stateOf(box.app);
    st.looks++;                                       // a look that fails is still one of the three
    st.boxes.add(keyOf(box.question || box.ref));
    // the steps stop CONFIRM_MS before the limit: the last read back (the box left, read again)
    // fits inside the ten seconds
    const hardEnd = t0 + L.lookMs;
    const deadline = hardEnd - Math.min(CONFIRM_MS, Math.floor(L.lookMs / 5));
    const tail = async (expr, ms) => { const room = hardEnd - now(); if (room <= 50) return null; try { return await ops.js(expr, Math.min(ms, room)); } catch (e) { return null; } };
    const left = () => deadline - now();
    const alive = () => !ops.alive || ops.alive();
    const fallback = box.fallback || fallbackFor(box.question, box.answer, box.heard);
    // the rows pressed on sight: the answer itself and the list's own Other; the looser fallback
    // rows (a job-board or online choice) only when the list has no Other (its end reached)
    const strong = [clean(box.answer).split(/\s+>\s+/).pop()].concat(fallback.filter((f) => /^other\b/i.test(f)));
    const targets = strong.concat(fallback.filter((f) => !/^other\b/i.test(f)));
    const q = JSON.stringify;
    const list = box.kind === "list" || box.kind === "choice";
    const rec = { question: clean(box.question, 80), kind: box.kind || "", ok: false, why: "", ms: 0, steps: 0, calls: 0, cost: 0, how: "" };
    const did = [];
    const page = async (expr, ms) => { if (!alive() || left() <= 0) return null; try { return await ops.js(expr, Math.max(200, Math.min(ms || 2000, left()))); } catch (e) { return null; } };
    const settle = (ms) => new Promise((r) => setTimeout(r, Math.max(0, Math.min(ms, left()))));
    const holds = () => page(`window.TailorEyes.holds(${q(box.ref)}, ${q(box.answer)}, ${q(fallback)}, ${q(box.question || "")}, ${q(box.kind || "")})`, 2000);
    const end = async (ok, whyNot) => {
      if (ok) {
        // left the way a person leaves it, then read back once more: that read is the one that counts
        await tail(`window.TailorEyes.leave(${q(box.ref)})`, 500);
        await new Promise((r) => setTimeout(r, Math.max(0, Math.min(250, hardEnd - now() - 200))));
        const h = await tail(`window.TailorEyes.holds(${q(box.ref)}, ${q(box.answer)}, ${q(fallback)}, ${q(box.question || "")}, ${q(box.kind || "")})`, 2000);
        if (!(h && h.ok)) { ok = false; whyNot = "the box let go of it when left"; }
        else rec.actual = h.actual;
      }
      rec.ok = !!ok; rec.why = ok ? "" : String(whyNot || "");
      rec.ms = now() - t0;
      if (!ok) await tail("window.TailorAutofill.tidyMenus && window.TailorAutofill.tidyMenus()", 800);
      log.push(rec); while (log.length > 200) log.shift();
      dbg("look at “" + rec.question.slice(0, 50) + "” (" + rec.kind + "): " + (ok ? "took" : "left, " + rec.why) + ", "
          + rec.steps + " steps, " + rec.calls + " pictures, " + rec.ms + "ms" + (rec.how ? " (" + rec.how + ")" : ""));
      return { ok: !!ok, why: rec.why, ms: rec.ms, steps: rec.steps, calls: rec.calls, cost: rec.cost, looked: true, actual: rec.actual || "" };
    };
    // a press on a row the screen shows (no model call), then the read back
    const pressRow = async (crop, all) => {
      const r = await page(`window.TailorEyes.findRow(${q(all ? targets : strong)}, ${q(crop)})`, 2000);
      if (!r || !alive()) return null;
      const tg = await page(`window.TailorEyes.target(${r.x}, ${r.y}, ${q(r.row)}, ${q(crop)})`, 2000);
      if (!tg || !tg.ok) return null;
      await ops.click(tg.x, tg.y);
      rec.steps++; did.push("clicked the row “" + r.row + "” it shows");
      await settle(SETTLE_MS);
      return holds();
    };

    if (!(await page(PAGE_JS, 2000))) return end(false, "the page did not answer");
    const blocked = await page("window.TailorEyes.blocked()", 2000);
    if (blocked) return end(false, "a " + blocked + " page");
    await page("window.TailorPointer && window.TailorPointer.hide()", 1000);
    let crop = await page(`window.TailorEyes.frame(${q(box.ref)}, ${q({ scroll: true, list })})`, 2000);
    if (!crop) return end(false, "the box is gone");
    await settle(150);
    { const h = await holds(); if (h && h.ok) { rec.actual = h.actual; rec.how = "already held"; return end(true); } }
    // an open list that already shows the target: pressed at once
    { const h = await pressRow(crop); if (h && h.ok) { rec.actual = h.actual; rec.how = "the row on screen"; return end(true); } }

    for (let step = 1; step <= L.steps; step++) {
      if (!alive()) return end(false, "the walk moved on");
      if (left() < MIN_CALL_MS) return end(false, "out of time");
      crop = (await page(`window.TailorEyes.frame(${q(box.ref)}, ${q({ list })})`, 2000)) || crop;
      const pic = await Promise.resolve(ops.shot(crop)).catch(() => null);
      if (!pic || !pic.data || !pic.w || !pic.h) return end(false, "no picture");
      rec.calls++;
      const call = o.post("/api/autoapply/look", {
        url: o.url ? o.url() : (box.url || ""), question: box.question || "", answer: box.answer, fallback, kind: box.kind || "",
        step, did: did.slice(-5), image: pic.data, w: pic.w, h: pic.h, box: { x: crop.x, y: crop.y, w: crop.w, h: crop.h },
      });
      let r = null;
      const timer = new Promise((res) => setTimeout(() => res({ ok: false, why: "out of time" }), Math.max(1, left() - 400)));
      try { r = await Promise.race([Promise.resolve(call).catch(() => null), timer]); } catch (e) { r = null; }
      if (r && Number(r.cost)) rec.cost += Number(r.cost);
      if (!r || !r.ok) {
        const w2 = (r && r.why) || "no reply";
        if (w2 === "no-eyes") off = "the AI cannot see pictures here";
        return end(false, w2);
      }
      if (!["click", "scroll", "type", "done", "stop"].includes(r.do)) return end(false, "no usable step");
      if (r.do === "done" || r.do === "stop") {
        const h = await holds();
        if (h && h.ok) { rec.actual = h.actual; return end(true); }
        return end(false, r.do === "stop" ? "it could not find the answer" + (r.note ? ": " + clean(r.note, 60) : "") : "it read as done, the box does not hold it");
      }
      // the model's point in the picture, in the page's viewport
      const sx = crop.w / pic.w, sy = crop.h / pic.h;
      const px = Math.round(crop.x + (Number(r.x) + 0.5) * sx), py = Math.round(crop.y + (Number(r.y) + 0.5) * sy);
      rec.steps++;
      if (r.do === "click") {
        const tg = await page(`window.TailorEyes.target(${px}, ${py}, ${q(r.row || "")}, ${q(crop)})`, 2000);
        if (!tg || !tg.ok) { did.push("did not click there: " + ((tg && tg.why) || "?")); continue; }
        await ops.click(tg.x, tg.y);
        did.push("clicked “" + clean(r.row || tg.what, 40) + "”");
      } else if (r.do === "scroll") {
        // the model showed where the list is and which way: the list is scrolled there until a row
        // that says the target is in view (pressed at once, no picture needed), the list stops
        // moving (its end: a fresh picture decides), or the time runs out
        const dy = Number(r.dy) || 300;
        let last = await page(`window.TailorEyes.rowsSig(${q(crop)})`, 1500), moved = 0;
        for (let k = 0; k < 40 && alive() && left() > MIN_CALL_MS / 2; k++) {
          await ops.wheel(px, py, dy);
          await settle(140);
          const sig = await page(`window.TailorEyes.rowsSig(${q(crop)})`, 1500);
          if (!sig || sig === last) {
            // the list's end: no Other on it, so a job-board or online row it shows
            if (moved) { const h3 = await pressRow(crop, true); if (h3 && h3.ok) { rec.actual = h3.actual; rec.how = "a fallback row at the end"; return end(true); } }
            break;
          }
          last = sig; moved++;
          const h2 = await pressRow(crop);
          if (h2 && h2.ok) { rec.actual = h2.actual; rec.how = "scrolled to the row"; did.push("scrolled " + (dy > 0 ? "down" : "up")); return end(true); }
        }
        did.push("scrolled " + (dy > 0 ? "down" : "up") + (moved ? " to the end of the list" : ", the list did not move"));
      } else if (r.do === "type") {
        if (!mayType(r.text, box.answer, fallback)) { did.push("did not type: not the answer"); continue; }
        // the box to type in is the focused one; a press there first when the model gave a point
        if (!(await page(`window.TailorEyes.focusOk(${q(crop)})`, 1500))) {
          const tg = await page(`window.TailorEyes.target(${px}, ${py}, "", ${q(crop)})`, 2000);
          if (tg && tg.ok) { await ops.click(tg.x, tg.y); await settle(150); }
        }
        let typed = 0;
        if (await page(`window.TailorEyes.focusOk(${q(crop)})`, 1500)) {
          if (await page("window.TailorEyes.holdsText()", 1500)) await ops.selectAll();
          for (const ch of Array.from(String(r.text))) {
            if (!alive() || left() <= 300) break;
            // focus checked before every key: a key never lands outside the box or its list
            if (!(await page(`window.TailorEyes.focusOk(${q(crop)})`, 1500))) break;
            await ops.key(ch);
            typed++;
          }
        }
        did.push(typed ? "typed “" + clean(r.text, 40) + "”" : "could not type: no box to type in");
      }
      await settle(r.do === "type" ? SETTLE_MS + 300 : SETTLE_MS);
      let h = await holds();
      if (h && h.ok) { rec.actual = h.actual; return end(true); }
      // what the screen now shows: a row that says the target is pressed with no model call
      crop = (await page(`window.TailorEyes.frame(${q(box.ref)}, ${q({ list })})`, 2000)) || crop;
      h = await pressRow(crop);
      if (h && h.ok) { rec.actual = h.actual; rec.how = "the row on screen"; return end(true); }
    }
    return end(false, "out of steps");
  }

  return {
    look, why, log: () => log.slice(),
    // an application's looks start again (a new job in the pane); never within one application
    forget: (app) => { apps.delete(String(app == null ? "" : app)); },
    off: () => off,
  };
}

// ------------------------------------------------------------------ the pane's ops (Electron)
// wc: the pane's webContents; acquire(wc) -> release | null (main.js acquireDebugger).
// The picture is the debugger's own capture of the box's place (Page.captureScreenshot with a
// clip in the page's coordinates), at the page's CSS size.
function cdpOps(wc, acquire, o) {
  o = o || {};
  const { capped, TIMED_OUT } = require("./fill_keys");
  const send = (m, p) => wc.debugger.sendCommand(m, p || {});
  const { ownPoint, ownFocus } = require("./own_target");
  const io = { js: (e) => wc.executeJavaScript(e, true), send };
  const withDbg = async (fn) => {
    const rel = acquire ? acquire(wc) : null;
    if (acquire && !rel) return null;
    try { return await fn(); } catch (e) { return null; } finally { if (rel) rel(); }
  };
  const mod = process.platform === "darwin" ? 4 : 2;
  return {
    js: async (expr, ms) => { const v = await capped(wc.executeJavaScript(expr, true), ms || 2000); return v === TIMED_OUT ? null : v; },
    shot: (crop) => withDbg(async () => {
      // at the page's CSS size (a 2x screen would send four times the pixels for nothing)
      const scale = Math.max(0.5, Math.min(1, 1 / (Number(crop.dpr) || 1)));
      const r = await capped(send("Page.captureScreenshot", { format: "png",
        clip: { x: crop.x + (crop.sx || 0), y: crop.y + (crop.sy || 0), width: crop.w, height: crop.h, scale } }), 3000);
      if (!r || r === TIMED_OUT || !r.data) return null;
      const buf = Buffer.from(r.data, "base64");
      // the PNG's own size (its header), so a point in it maps back whatever the screen's scale
      const w = buf.length > 24 ? buf.readUInt32BE(16) : 0, h = buf.length > 24 ? buf.readUInt32BE(20) : 0;
      return { data: r.data, w, h };
    }),
    click: (x, y) => withDbg(async () => {
      if (!(await ownPoint(io, x, y))) return false;
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      return true;
    }),
    wheel: (x, y, dy) => withDbg(async () => {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: Math.max(-900, Math.min(900, Number(dy) || 0)) });
      return true;
    }),
    key: (ch) => withDbg(async () => {
      if (!(await ownFocus(io.js))) return false;
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch, unmodifiedText: ch });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
      return true;
    }),
    selectAll: () => withDbg(async () => {
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: mod, commands: ["selectAll"] });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: mod });
      return true;
    }),
    alive: o.alive || (() => !wc.isDestroyed()),
  };
}

module.exports = { createEyes, cdpOps, PAGE_JS, LOOK_MS, LOOKS_PER_APP, MAX_STEPS, mayType, allowedTexts, fallbackFor, SELF_ID_RE };

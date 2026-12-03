// Workday's own controls, driven the way a person drives them (2026-12-03, Tyson Foods' My
// Experience, live).
//
// typeDate: a From / To date is ONE answer. Every month had come out "02": the walk typed each
// segment as a text box, and in the empty Year its select-all and Backspace stepped back into the
// Month and erased it; the year's "2026" then went into the Month ("2" is no month's first digit,
// so Workday wrote "02" and moved on), and the Year's own second try put "2026" right. Now: a
// real press on the segment, Backspace only while THAT segment holds digits, its two (four)
// digits as real keys (Workday moves on to the next segment by itself), and the WHOLE date read
// back, month and year.
//
// fillWorkdayPrompt: a Workday prompt (multiSelectContainer) or select button
// (button[aria-haspopup=listbox]) answered deterministically, never by guessing an index or by
// typed text and Enter (Enter and Tab take the list's FIRST row: "job board" became Career
// Builder). Open it with a real press; take only the list tied to THIS field (its rows carry the
// field's data-uxi-multiselect-id; a select button's is the list its press opened); read a level
// until two reads agree, scrolling a long one to collect every row; choose ONE label that is on
// the screen (the saved or planned path, the rules, the label by meaning, else the model picks
// one of the labels shown and code refuses any other); press it only when it stands still and is
// the thing under the pointer; a category must open its level, an answer must show as the
// field's pill and stay there with no error. Fallbacks: back to the categories for the next best,
// the list's own search for an exact name, the category's "Other". Never the first row blindly.
//
// The page is reached through a driver, so the same code runs in the shell (main.js: the pane's
// debugger) and in the tests (Playwright on headless Chromium):
//   drv.js(expr) -> value       evaluate in the page (awaits a promise)
//   drv.click(x, y)             a real press and release at a point of the page
//   drv.key(name)               a real key: "0".."9", "Backspace", "Enter", "Tab"
//   drv.insert(text)            real typed text (no single keys)
//   drv.alive() -> bool         false once a newer run has the page
//   drv.log(line)               the shell's debug line (never a value the person typed)
"use strict";

const q = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const canon = (s) => String(s == null ? "" : s).toLowerCase().replace(/[‘’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const same = (a, b) => !!canon(a) && canon(a) === canon(b);
const HEARD_Q = /how (did|do) you (hear|find|learn)|hear about|source of (your )?application|how were you referred|where did you (find|see|hear)|referral source|^source$/i;
const BOARDISH = /job ?boards?|job ?sites?|online|internet|web ?sites?|career ?sites?|social media|job posting/i;
const OTHER = /^other\b/i;

// ---------------------------------------------------------------------------------- dates
async function typeDate(drv, ref, when, o) {
  o = o || {};
  const log = drv.log || (() => {});
  const want = { m: Number(when && when.m) || 0, d: Number(when && when.d) || 0, y: Number(when && when.y) || 0 };
  const info = await drv.js(`window.TailorAutofill.dateInfo(${q(ref)})`);
  if (!info || !info.ok) return { ok: false, why: "no date here", segs: [] };
  const order = info.segs.filter((s) => want[s.part]).map((s) => s.part);
  if (!order.length) return { ok: false, why: "nothing to type", segs: [] };
  const seg = async (part) => {
    const i = await drv.js(`window.TailorAutofill.dateInfo(${q(ref)}, { still: true })`);
    return i && i.ok ? (i.segs || []).find((x) => x.part === part) || null : null;
  };
  for (const part of order) {
    if (drv.alive && !drv.alive()) return { ok: false, why: "stopped", segs: [] };
    const digits = String(want[part]).padStart(part === "y" ? 4 : 2, "0");
    let s = await seg(part);
    if (!s) return { ok: false, why: "the date was drawn anew", segs: [] };
    if (s.have && Number(s.have) === want[part]) continue;              // holds it already
    if (!s.focused) { await drv.click(s.x, s.y); await sleep(70); s = await seg(part); }
    // Backspace only while this segment itself holds digits: in an empty one it steps back into
    // the segment before it and erases that (how every month became "02")
    for (let k = 0; k < 5 && s && s.focused && s.have; k++) {
      await drv.key("Backspace");
      await sleep(45);
      s = await seg(part);
    }
    if (!s || !s.focused) {                                              // the caret went elsewhere
      s = s || (await seg(part));
      if (!s) return { ok: false, why: "the date was drawn anew", segs: [] };
      await drv.click(s.x, s.y); await sleep(70);
      s = await seg(part);
      if (!s || !s.focused) return { ok: false, why: "the " + part + " box would not take the caret", segs: [] };
      if (s.have) return { ok: false, why: "the " + part + " box would not empty", segs: [] };
    }
    for (const ch of digits) { await drv.key(ch); await sleep(o.perKey || 45); }
    await sleep(110);
  }
  await sleep(120);
  // the WHOLE date read back: a later segment's keys never undo an earlier one unseen
  const chk = await drv.js(`window.TailorAutofill.dateCheck(${q(ref)}, ${q(want)})`);
  const segs = (chk && chk.segs) || [];
  const said = segs.map((x) => x.part + " " + (x.have || "empty") + (x.ok ? "" : " (want " + x.want + ")")).join(", ");
  log("date " + (info.label || ref) + ": " + said + (chk && chk.err ? "; the page says: " + chk.err : ""));
  return { ok: !!(chk && chk.ok), segs, err: (chk && chk.err) || "", why: chk && chk.ok ? "" : "it holds " + (said || "nothing") };
}

// ------------------------------------------------------------------------- Workday prompts
// intent: {want: "Job Boards > LinkedIn" | "MBA - Business Analytics (STEM)", path: [labels] (a
//          saved path), question, kind: "heard" | "degree" | "school" | "field" | ""}
// o:      {pick(question, labels, {sofar, want}) -> one of labels or "" (the model), budgetMs,
//          second (the other way in: its search, its own button), allowOther}
// -> {ok, picked: [pill texts], path: [labels pressed], how, why, review, labels (on a miss)}
async function fillWorkdayPrompt(drv, ref, intent, o) {
  o = o || {};
  intent = intent || {};
  const log = drv.log || (() => {});
  const t0 = Date.now();
  const budget = Math.max(3000, Number(o.budgetMs) || 20000);
  const left = () => budget - (Date.now() - t0);
  const alive = () => !drv.alive || drv.alive();
  const R = q(ref);
  const question = String(intent.question || "");
  const want = String(intent.want || "").trim();
  const path = (intent.path && intent.path.length ? intent.path : want.split(/\s+>\s+/)).map((x) => String(x).trim()).filter(Boolean);
  const last = path.length ? path[path.length - 1] : want;
  const heard = intent.kind === "heard" || HEARD_Q.test(question);
  const pressed = [];
  const tag = (question || ref).slice(0, 40);
  const say = (why, extra) => { log("prompt " + tag + ": " + why); return Object.assign({ ok: false, why, path: pressed.slice(), picked: [] }, extra || {}); };
  const pillsNow = async () => (await drv.js(`window.TailorAutofill.wdPicked(${R})`)) || [];
  const holds = (pills, label) => pills.some((x) => same(x, label) || canon(x).endsWith(" " + canon(label)));

  const info = await drv.js(`window.TailorAutofill.wdInfo(${R})`);
  if (!info || !info.ok) return say("not a Workday list");
  // the field's own mark before anything is pressed: a "required" error already there says nothing
  // about the pick (the site may clear it only later); one that comes WITH the pick does
  const accepts = async () => (await drv.js(`window.TailorAutofill.siteAccepts ? window.TailorAutofill.siteAccepts(${R}) : true`)) !== false;
  const accepted0 = await accepts();
  const pills0 = await pillsNow();
  if (pills0.length && last && (holds(pills0, last) || (path.length === 1 && holds(pills0, want)))) {
    return { ok: true, picked: pills0, path: [], how: "held" };
  }
  // another list open on the page: closed with a press on a neutral spot (never Escape)
  if (info.others) {
    const n = await drv.js(`window.TailorAutofill.wdNeutral(${R})`);
    if (n && n.ok) { await drv.click(n.x, n.y); await sleep(250); }
  }
  // ---- open it with a real press: the list must be THIS field's
  const open = async (altFirst) => {
    const i2 = await drv.js(`window.TailorAutofill.wdInfo(${R})`);
    if (!i2 || !i2.ok) return null;
    const ways = altFirst && i2.alt ? [i2.alt, i2] : [i2, i2.alt];
    for (const at of ways.filter(Boolean)) {
      await drv.js(`window.TailorAutofill.wdMark(${R})`);                // the lists open before the press
      await drv.click(at.x, at.y);
      for (let k = 0; k < 15; k++) {
        await sleep(100);
        const r = await drv.js(`window.TailorAutofill.wdRows(${R})`);
        if (r && r.ok) return r;
        if (r && r.why === "two lists") return null;                       // whose list is it? stop
      }
    }
    return null;
  };
  // a level read until two reads agree
  const settle = async () => {
    let a = null;
    for (let k = 0; k < 10; k++) {
      const r = await drv.js(`window.TailorAutofill.wdRows(${R})`);
      if (r && r.ok && a && a.key === r.key) return r;
      a = r && r.ok ? r : null;
      await sleep(110);
    }
    return a;
  };
  // every row of a level: a level drawn a window at a time (Workday draws 9 of 16) is scrolled and
  // merged; a longer one (a school list) is searched instead
  const readAll = async (lv) => {
    const rows = lv.rows.slice();
    const seen = new Set(rows.map((r) => r.label));
    if (lv.setsize > rows.length && lv.setsize <= 60) {
      for (let k = 0; k < 20 && seen.size < lv.setsize && left() > 1500; k++) {
        const s = await drv.js(`window.TailorAutofill.wdScroll(${R})`);
        await sleep(140);
        const r = await settle();
        for (const x of (r && r.rows) || []) if (!seen.has(x.label)) { seen.add(x.label); rows.push(x); }
        if (!s || s.atEnd) break;
      }
      await drv.js(`window.TailorAutofill.wdScroll(${R}, true)`);
      await sleep(120);
    }
    rows.sort((x, y) => (x.pos || 0) - (y.pos || 0));
    return rows;
  };
  const long = (lv, rows) => lv.setsize > 60 || rows.length > 60;
  // a row brought into sight, pressed only when it stands still and nothing is drawn over it
  const press = async (label) => {
    for (let k = 0; k < 10 && alive(); k++) {
      const a = await drv.js(`window.TailorAutofill.wdRowAt(${R}, ${q(label)})`);
      if (!a || !a.ok) {
        // not drawn now (a long list draws a window of it): from the top, down until it is
        await drv.js(`window.TailorAutofill.wdScroll(${R}, ${k === 0 ? "true" : "false"})`);
        await sleep(140);
        continue;
      }
      await sleep(90);
      const b = await drv.js(`window.TailorAutofill.wdRowAt(${R}, ${q(label)})`);
      if (!b || !b.ok || Math.abs(b.x - a.x) > 0.5 || Math.abs(b.y - a.y) > 0.5 || !b.hit) { await sleep(120); continue; }
      await drv.click(b.x, b.y);
      return true;
    }
    return false;
  };
  const changed = async (key) => {
    for (let k = 0; k < 16; k++) {
      await sleep(100);
      const r = await drv.js(`window.TailorAutofill.wdRows(${R})`);
      if (!r || !r.ok) return null;                                       // the list closed
      if (r.key !== key) { const s2 = await settle(); return s2 || r; }
    }
    return false;                                                         // nothing happened
  };
  // an answer pressed: it must show as the field's pill, still be there half a second later, and
  // the field must carry no error
  const tookLeaf = async (label) => {
    for (let k = 0; k < 10; k++) {
      await sleep(100);
      if (holds(await pillsNow(), label)) {
        await sleep(500);
        const p2 = await pillsNow();
        const fine = (await accepts()) || !accepted0;
        return { ok: holds(p2, label), fine, picked: p2 };
      }
    }
    return { ok: false, fine: true, picked: await pillsNow() };
  };
  // ONE label of this level: never one that is not on the screen
  const pickBy = async (rows, depth, tried) => {
    const free = rows.filter((r) => !tried.has(r.label));
    const labels = free.map((r) => r.label);
    if (!labels.length) return null;
    const hit = (t) => (t ? labels.find((l) => same(l, t)) || "" : "");
    // 1. the saved or planned path: this level's step, else its last step (a flat list)
    const step = hit(path[depth]) || hit(last);
    if (step) return { label: step, how: "path" };
    // 2. the rule: how they heard is a job board (the board the job came from where listed, else
    //    the category's Other: the plan's path names the board when it knew it)
    if (heard && depth === 0) {
      const cat = free.find((r) => r.cat && BOARDISH.test(r.label)) || free.find((r) => BOARDISH.test(r.label));
      if (cat) return { label: cat.label, how: "rule" };
    }
    // 3. the label that means the answer (its own words, a degree's level, whole inside a label);
    //    under a category only the answer's own last words, never the category's name again
    const targets = [...new Set(depth === 0 ? [path[0], last, want] : path.length > depth ? [path[depth], want] : [])].filter(Boolean);
    for (const t of targets) {
      const m = await drv.js(`window.TailorAutofill.wdChoose(${q(labels)}, ${q(t)}, ${q({ other: false })})`);
      if (m && labels.includes(m)) return { label: m, how: "meaning" };
    }
    // 4. the model: ONE of the labels shown, refused otherwise
    if (o.pick && left() > 2500) {
      let p = "";
      try { p = String((await o.pick(question, labels, { sofar: pressed.slice(), want })) || ""); } catch (e) { p = ""; }
      if (p && labels.includes(p)) return { label: p, how: "model" };
      if (p) log("prompt " + tag + ": the model named a choice that is not shown; refused");
    }
    // 5. inside a category: its "Other" (how they heard; or when the caller allows it)
    if (depth > 0 && (heard || o.allowOther)) {
      const oth = labels.find((l) => OTHER.test(l));
      if (oth) return { label: oth, how: "other", review: !heard };
    }
    return null;
  };
  // the list's own search for the answer's exact words; its results picked like any level
  const bySearch = async () => {
    const found = await searchIn(drv, R, last || want, log);
    if (!found) return null;
    if (found.picked) {
      // the site took a result by itself (one result): kept only when it IS the answer (its words,
      // the same way a row is chosen)
      const means = holds(found.picked, last) || holds(found.picked, want)
        || !!(await drv.js(`window.TailorAutofill.wdChoose(${q(found.picked)}, ${q(last || want)}, ${q({ other: false })})`));
      if (means) { await closeList(drv, R); return { ok: true, picked: found.picked, path: [found.picked[0]], how: "search" }; }
      const u = await drv.js(`window.TailorAutofill.undoAnswer ? window.TailorAutofill.undoAnswer(${R}, ${q(last || want)}) : null`);
      return say("the search took “" + found.picked.join(", ").slice(0, 60) + "” by itself" + (u && u.state === "cleared" ? ", taken back off" : ""));
    }
    const rows = await readAll(found);
    const choice = await pickBy(rows, path.length > 1 ? path.length - 1 : 0, new Set());
    if (!choice) { await closeList(drv, R); return say("the search found no choice that means the answer", { labels: rows.map((r) => r.label).slice(0, 12) }); }
    if (!(await press(choice.label))) { await closeList(drv, R); return say("could not reach the choice “" + choice.label + "”"); }
    pressed.push(choice.label);
    const took = await tookLeaf(choice.label);
    await closeList(drv, R);
    if (took.ok && took.fine) return { ok: true, picked: took.picked, path: pressed.slice(), how: "search+" + choice.how, review: !!choice.review };
    return say(took.ok ? "the site marks the choice wrong" : "the choice did not show in the field", { picked: took.picked });
  };

  let lv = await open(!!o.second);
  if (!lv) {
    // a searchable prompt may open on an empty list ("No Items."): its own search
    if (info.searchable && left() > 2000) { const r = await bySearch(); if (r) return r; }
    return say("the list did not open, or another list claimed it");
  }
  let review = false, backs = 0;
  const tried = [new Set(), new Set(), new Set(), new Set()];
  for (let depth = 0; depth < 4 && alive() && left() > 800; ) {
    const rows = await readAll(lv);
    // a long flat list with a search box (School or University): its own search, unless the
    // answer is right there; the second way searches first
    if (depth === 0 && info.searchable && rows.length && !rows.some((r) => r.cat) && (long(lv, rows) || o.second) && !rows.some((r) => same(r.label, last))) {
      const r = await bySearch();
      if (r) return r;
    }
    const choice = await pickBy(rows, depth, tried[depth]);
    if (!choice) {
      // back to the categories for the next best one, once
      if (depth > 0 && lv.back && backs < 1) {
        backs++;
        await drv.click(lv.back.x, lv.back.y);
        const up = await changed(lv.key);
        if (up) { lv = up; depth--; pressed.pop(); continue; }
      }
      if (depth === 0 && info.searchable && left() > 2000) { const r = await bySearch(); if (r) return r; }
      await closeList(drv, R);
      return say("no choice on this list means the answer", { labels: rows.map((r) => r.label).slice(0, 12) });
    }
    tried[depth].add(choice.label);
    const row = rows.find((r) => r.label === choice.label) || {};
    if (!(await press(choice.label))) { await closeList(drv, R); return say("could not reach the choice “" + choice.label + "”"); }
    pressed.push(choice.label);
    review = review || !!choice.review;
    log("prompt " + tag + ": level " + (depth + 1) + " “" + choice.label + "” (" + choice.how + (row.cat ? ", a category" : "") + ")");
    if (row.cat) {
      const next = await changed(lv.key);
      if (!next) { await closeList(drv, R); return say(next === null ? "the list closed on a category" : "the category did not open"); }
      lv = next; depth++;
      continue;
    }
    const took = await tookLeaf(choice.label);
    await closeList(drv, R);
    if (took.ok && took.fine) return { ok: true, picked: took.picked, path: pressed.slice(), how: choice.how, review };
    return say(took.ok ? "the site marks the choice wrong" : "the choice did not show in the field", { picked: took.picked });
  }
  await closeList(drv, R);
  return say(alive() ? "too deep or too slow" : "stopped");
}

// The list's own search: the exact words typed (real typed text, never single keys a list may
// take as a choice), then the list must show its results by itself, or after the list's own
// search button. Enter only as the search itself, when neither showed anything; what it did is
// read back by the caller (a result the site took by itself is kept only when it is the answer).
// -> {rows...} (a level, as wdRows) | {picked: [pills]} | null
async function searchIn(drv, R, text, log) {
  if (!text) return null;
  const box = await drv.js(`window.TailorAutofill.wdSearchBox(${R})`);
  if (!box || !box.ok) return null;
  const before = await drv.js(`window.TailorAutofill.wdRows(${R})`);
  const key0 = before && before.ok ? before.key : "";
  const pills0 = ((await drv.js(`window.TailorAutofill.wdPicked(${R})`)) || []).join("|");
  await drv.insert(String(text));
  const waitList = async (ms) => {
    for (let k = 0; k < ms / 120; k++) {
      await sleep(120);
      const p = (await drv.js(`window.TailorAutofill.wdPicked(${R})`)) || [];
      if (p.join("|") !== pills0 && p.length) return { picked: p };
      const r = await drv.js(`window.TailorAutofill.wdRows(${R})`);
      if (r && r.ok && r.key !== key0) return r;
    }
    return null;
  };
  let r = await waitList(2400);
  if (!r) {
    const i = await drv.js(`window.TailorAutofill.wdInfo(${R})`);
    if (i && i.search) { await drv.click(i.search.x, i.search.y); r = await waitList(2400); }
  }
  if (!r) {
    const again = await drv.js(`window.TailorAutofill.wdSearchBox(${R}, true)`);
    if (again && again.ok) {
      if (log) log("prompt search: Enter as the search itself");
      await drv.key("Enter");
      r = await waitList(3000);
    }
  }
  return r;
}

// The field's list closed (when it is still open) with a press on a neutral spot, never Escape.
async function closeList(drv, R) {
  const r = await drv.js(`window.TailorAutofill.wdRows(${R})`);
  if (!r || !r.ok) return;
  const n = await drv.js(`window.TailorAutofill.wdNeutral(${R})`);
  if (n && n.ok) { await drv.click(n.x, n.y); await sleep(200); }
}

// A driver over an Electron webContents' debugger (the caller holds it attached).
function cdpDriver(wc, o) {
  o = o || {};
  const send = (m, p) => wc.debugger.sendCommand(m, p);
  const KEYS = {
    Backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 },
    Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" },
    Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 },
  };
  return {
    js: (expr) => wc.executeJavaScript(`(async () => (${expr}))()`, true),
    click: async (x, y) => {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    },
    key: async (k) => {
      const ev = /^\d$/.test(k) ? { key: k, code: "Digit" + k, windowsVirtualKeyCode: 48 + Number(k), nativeVirtualKeyCode: 48 + Number(k), text: k, unmodifiedText: k }
        : KEYS[k] || { key: k, text: k, unmodifiedText: k };
      await send("Input.dispatchKeyEvent", Object.assign({ type: "keyDown" }, ev));
      const up = Object.assign({}, ev); delete up.text; delete up.unmodifiedText;
      await send("Input.dispatchKeyEvent", Object.assign({ type: "keyUp" }, up));
    },
    insert: (text) => send("Input.insertText", { text: String(text) }),
    alive: () => !wc.isDestroyed() && (!o.alive || o.alive()),
    log: o.log || (() => {}),
  };
}

module.exports = { typeDate, fillWorkdayPrompt, cdpDriver, HEARD_Q };

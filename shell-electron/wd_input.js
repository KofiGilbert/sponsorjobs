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
// (button[aria-haspopup=listbox]) answered deterministically, never by guessing an index (Enter
// and Tab in a list's box take its FIRST row: "job board" became Career Builder; Enter is only
// ever the search of a searchable list, and what it took is read back). Open it with a real press; take only the list tied to THIS field (its rows carry the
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
//   drv.key(name)               a real key: a character, "Backspace", "Enter", "Tab"
//   drv.insert(text)            real typed text (no single keys)
//   drv.alive() -> bool         false once a newer run has the page
//   drv.log(line)               the shell's debug line (never a value the person typed)
"use strict";

const q = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const canon = (s) => String(s == null ? "" : s).toLowerCase().replace(/[‘’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const same = (a, b) => !!canon(a) && canon(a) === canon(b);
const HEARD_Q = /how (did|do) you (hear|find|learn)|hear about|source of (your )?application|how were you referred|where did you (find|see|hear)|referral source|^source$/i;
// How they heard, by common sense (someone applying through a job app found it on a job board): the
// job-board category first ("Job Board/Job Posting"), then an online one ("Social Media/Internet");
// the employer's own site ("Gartner Website", 2026-12-03 live: picked for a job found on a board)
// only when no board row is there (2026-12-14, Primerica: the application is made on that site).
// (2026-12-14, C.H. Robinson, live) a plain "Social Media" is not where the person found the job: its
// Other would say they heard of it there. It counts only as "Social Media/Internet" (online words).
const JOB_BOARDISH = /\bjob ?boards?\b|\bjob ?postings?\b|\bjob ?sites?\b|\bjob ?search\b|\bjob ?listings?\b|\bonline job\b|\bjob ads?\b|\bjob portals?\b/i;
const ONLINEISH = /\bonline\b|\binternet\b|\bweb\b(?!\s*site)/i;
const OWN_SITE = /\b(web ?site|careers? (site|page|portal)|company site)\b/i;
// a level's own "Other" row, however it is worded: "Other", "Others", "Other Job Board", "Other
// (please specify)", "Job Board - Other" (the page's OTHER_ROW_RE, autofill_core.js)
const OTHER = /^\W*others?\b|[-\u2013\u2014:/(]\s*others?\W*$/i;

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
  // (2026-12-03, Gartner: the From right after "I currently work here" lost its month: the tick
  // draws the date section anew, the To date goes) the section must stand still before a key goes
  const still = async () => {
    let prev = "";
    for (let k = 0; k < 14; k++) {
      const i = await drv.js(`window.TailorAutofill.dateInfo(${q(ref)}, { still: true })`);
      const now = i && i.ok ? (i.segs || []).map((x) => x.part + x.x + "," + x.y).join("|") : "";
      if (now && now === prev) return true;
      prev = now;
      await sleep(120);
    }
    return false;
  };
  await still();
  for (let tryPart = 0, idx = 0; idx < order.length; ) {
    const part = order[idx];
    if (drv.alive && !drv.alive()) return { ok: false, why: "stopped", segs: [] };
    const digits = String(want[part]).padStart(part === "y" ? 4 : 2, "0");
    let s = await seg(part);
    if (!s) return { ok: false, why: "the date was drawn anew", segs: [] };
    if (s.have && Number(s.have) === want[part]) { idx++; tryPart = 0; continue; }   // holds it already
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
    // each segment read back before the next (the month before the year): once more if it was lost
    if (part !== order[order.length - 1]) {
      const got = await seg(part);
      if (!(got && got.have && Number(got.have) === want[part]) && tryPart < 1) {
        tryPart++;
        log("date " + (info.label || ref) + ": the " + part + " did not hold, typed again");
        await still();
        continue;
      }
    }
    tryPart = 0;
    idx++;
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
// o:      {pick(question, labels, {sofar, want}) -> one of labels or "" (the model), or {pick: "",
//          suggest} (no row is true; the row the model would suggest to the person), budgetMs,
//          second (the other way in: its search, its own button), allowOther, keyGap (ms between
//          a search's keys)}
// -> {ok, picked: [pill texts], path: [labels pressed], how, why, review, labels (on a miss)}
//
// (2026-12-03, Tyson Foods' education, live; the coordinator's hand method, which worked first time
// on every field) Every press is where the thing IS: centred once, read every 120 ms until two
// reads agree, the point must hit it (the Degree list moved under a quicker press: "MBA" was meant
// and "Certificate/ Diploma" went in). A searchable list (School, Field of Study) is searched the
// way a person types: a press on its box, the old text out with Backspace, ONE key at a time
// about 300 ms apart (Workday draws the box anew after a key and the caret can leave it: it is
// pressed again), the text checked, then Enter as the search. One result is taken by the site
// itself (read back as the pill); several are chosen from by meaning. A wrong value read back is
// put right (the list opened again, the answer pressed again) or taken back off: never left.
const GENERIC = new Set(["university", "college", "institute", "institution", "school", "academy", "the", "of", "and",
                         "at", "in", "for", "a", "an", "&", "de", "la", "le"]);
// The words to search a list with: a school's most distinctive run of words ("DePaul" of "DePaul
// University", "Cape Coast" of "University of Cape Coast"), a field of study's head words
// ("Economics" of "Economics and Sociology"); then the whole answer.
function searchTerms(text, kind) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return [];
  const runs = [];
  let cur = [];
  for (const w of t.split(" ")) {
    const bare = w.toLowerCase().replace(/[^a-z0-9&]/g, "");
    if (!bare || GENERIC.has(bare)) { if (cur.length) runs.push(cur.join(" ")); cur = []; }
    else cur.push(w.replace(/[(),;:]/g, ""));
  }
  if (cur.length) runs.push(cur.join(" "));
  const first = kind === "field" ? runs[0] : runs.slice().sort((a, b) => b.length - a.length)[0];
  return [...new Set([first, t].filter(Boolean))];
}
// The label sharing the most words with the answer and its context (a degree's abbreviation read
// as its words: an MBA is in business administration); one clear best only, else "".
const ABBR_WORDS = { mba: "business administration", bba: "business administration", emba: "business administration",
                     mpa: "public administration", mph: "public health", bsn: "nursing", msn: "nursing", llb: "law", llm: "law", jd: "law" };
function closestByWords(labels, want, context) {
  const NOISE = new Set(["and", "the", "for", "with", "stem", "studies", "general", "other"]);
  const words = (t) => canon(t).split(" ").map((w) => ABBR_WORDS[w] || w).join(" ").split(" ")
    .filter((w) => w.length >= 3 && !NOISE.has(w) && !GENERIC.has(w));
  // a label made only of the answer's own words ("Analytics" of "Business Analytics") first
  const own = new Set(words(want));
  const inside = (labels || []).filter((l) => words(l).length && words(l).every((w) => own.has(w)));
  if (inside.length === 1) return inside[0];
  const target = new Set(words(want + " " + (context || "")));
  let best = "", top = 0, tie = false;
  for (const l of labels || []) {
    const n = new Set(words(l).filter((w) => target.has(w))).size;
    if (n > top) { best = l; top = n; tie = false; } else if (n === top && n > 0) tie = true;
  }
  return top >= 1 && !tie ? best : "";
}
const KIND_OF = [[/school|university|college|institution/i, "school"], [/field of study|major|discipline|area of study/i, "field"],
                 [/degree|level of education/i, "degree"]];

// (2026-12-03, Capital One) What a run searched in vain, per field: the driver's ``memo`` (main.js keeps
// one per application, shared by the walk and the agent); none, nothing is remembered.
function memoFor(drv, question, context, ref) {
  const m = drv && drv.memo;
  if (!m) return new Set();
  if (!m.failed) m.failed = new Map();
  const k = [String(question || "").toLowerCase(), String(context || "").toLowerCase(), String(ref || "")].join("|");
  if (!m.failed.has(k)) m.failed.set(k, new Set());
  return m.failed.get(k);
}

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
  const kind = intent.kind || (KIND_OF.find(([re]) => re.test(question)) || [])[1] || "";
  const gap = Number(o.keyGap) > 0 ? Number(o.keyGap) : 300;
  const pressed = [];
  // (2026-12-14, Primerica) the row the engine would suggest to the person when no row of the list
  // is true: said with the hand-back, never pressed
  let suggested = "";
  const askPick = async (labels, ctx) => {
    let r = "";
    try { r = await o.pick(question, labels, ctx); } catch (e) { r = ""; }
    if (r && typeof r === "object") {
      if (r.suggest && labels.includes(String(r.suggest))) suggested = String(r.suggest);
      return String(r.pick || "");
    }
    return String(r || "");
  };
  const tag = (question || ref).slice(0, 40);
  const say = (why, extra) => { log("prompt " + tag + ": " + why); return Object.assign({ ok: false, why, path: pressed.slice(), picked: [] }, extra || {}); };
  const pillsNow = async () => (await drv.js(`window.TailorAutofill.wdPicked(${R})`)) || [];
  // (2026-12-03, Kofi) this field took its "Other" earlier in the run because the answer is not on the
  // list: it stands (never searched for again, by the walk or the agent)
  {
    const mem = memoFor(drv, question, intent.context, ref);
    // the walk found it missing with no Other at all: handed over, never searched again (the agent too)
    if (mem.has("@not-listed")) { log("prompt " + tag + ": “" + last + "” is not on their list (found before): not searched again"); return { ok: false, why: last + " isn't on their list", path: [], picked: [], why_code: "list", not_listed: true, held: true }; }
    if (mem.has("@other-taken")) {
      const now = await pillsNow();
      if (now.some((x) => /^other\b/i.test(String(x)))) { log("prompt " + tag + ": “" + last + "” is not on their list; its Other stands"); return { ok: true, picked: now, path: [now[now.length - 1]], how: "other", other: true, held: true }; }
    }
  }
  const holds = (pills, label) => pills.some((x) => same(x, label) || canon(x).endsWith(" " + canon(label)));
  // does what the field shows mean the answer? (its own words, or the routine's meaning rules)
  const means = async (pills) => {
    if (!pills.length) return false;
    if (holds(pills, last) || holds(pills, want)) return true;
    for (const t of [last, want].filter(Boolean)) {
      if (await drv.js(`window.TailorAutofill.wdChoose(${q(pills)}, ${q(t)}, ${q({ other: false })})`)) return true;
    }
    return false;
  };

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
  // ---- open it with a still, real press: the list must be THIS field's
  const open = async (altFirst) => {
    for (const alt of altFirst ? [true, false] : [false, true]) {
      const at = await drv.js(`window.TailorAutofill.wdOpenAt(${R}, ${alt ? "true" : "false"})`);
      if (!at || !at.ok) continue;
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
  // merged; a longer one (a school list) is searched instead.
  // (2026-12-14, C.H. Robinson, live: "Job Board" held more boards than 60 and its "Other" was never
  // seen; the walk went on to "State Job Board" and "Social Media" and handed it over) a CATEGORY's
  // level has no search of its own: a long one is read whole inside the page (wdScanLevel), quickly
  const readAll = async (lv, depth) => {
    // (2026-12-14) a first level with no search of its own too (a select button's 61 states)
    if ((depth > 0 || !info.searchable) && lv.setsize > 60 && lv.rows.length < lv.setsize && left() > 1500) {
      const sc = await drv.js(`window.TailorAutofill.wdScanLevel ? window.TailorAutofill.wdScanLevel(${R}, ${Math.max(300, Math.min(4000, left() - 1500))}) : null`);
      if (sc && sc.ok && sc.rows.length > lv.rows.length) {
        if (!sc.complete) log("prompt " + tag + ": read " + sc.rows.length + " of its " + lv.setsize + " rows in the time there was");
        return sc.rows;
      }
    }
    const rows = lv.rows.slice();
    const seen = new Set(rows.map((r) => r.label));
    if (lv.setsize > rows.length && lv.setsize <= 60) {
      // (Gartner, live: a level first drawn with 2 of its 17 rows) a pass that ends short of the
      // level's size is made once more from the top, once the list has had time to draw itself
      for (let pass = 0; pass < 2 && seen.size < lv.setsize && left() > 1500; pass++) {
        if (pass) {
          await drv.js(`window.TailorAutofill.wdScroll(${R}, true)`);
          await sleep(400);
          const r0 = await settle();
          for (const x of (r0 && r0.rows) || []) if (!seen.has(x.label)) { seen.add(x.label); rows.push(x); }
        }
        for (let k = 0; k < 20 && seen.size < lv.setsize && left() > 1500; k++) {
          const s2 = await drv.js(`window.TailorAutofill.wdScroll(${R})`);
          await sleep(140);
          const r = await settle();
          for (const x of (r && r.rows) || []) if (!seen.has(x.label)) { seen.add(x.label); rows.push(x); }
          if (!s2 || s2.atEnd) break;
        }
      }
      await drv.js(`window.TailorAutofill.wdScroll(${R}, true)`);
      await sleep(120);
    }
    rows.sort((x, y) => (x.pos || 0) - (y.pos || 0));
    return rows;
  };
  const long = (lv, rows) => lv.setsize > 60 || rows.length > 60;
  // a row pressed only where it IS: centred, still (two reads 120 ms apart agree), under the point
  const press = async (label) => {
    // (2026-12-03, the bench: Gartner's "Economics" sat some 60 rows down a list drawn 9 rows at a
    // time: "could not reach the choice") down the whole list until it is drawn or the list ends
    let notDrawn = 0, atEnd = false, moved = 0;
    for (let k = 0; k < 60 && alive(); k++) {
      const at = await drv.js(`window.TailorAutofill.wdRowStable(${R}, ${q(label)})`);
      if (at && at.ok) {
        const how = await pressRow(label, at);
        if (how === "ok") return true;
        // the list moved under the press: let go off the list (nothing taken), the row found again
        if (++moved >= 3) return false;
        continue;
      }
      if (at && at.why === "not drawn") {
        if (atEnd) break;
        // (2026-12-14) far down a long level (a category's Other past its 60th row): drawn by the
        // page itself, a window at a time, then pressed where it is
        if (notDrawn === 0 && left() > 1000) {
          const rv = await drv.js(`window.TailorAutofill.wdReveal ? window.TailorAutofill.wdReveal(${R}, ${q(label)}, ${Math.max(200, Math.min(3000, left() - 800))}) : null`);
          if (rv && rv.ok) { notDrawn = 1; continue; }
        }
        // not drawn now (a long list draws a window of it): from the top, down until it is
        const s2 = await drv.js(`window.TailorAutofill.wdScroll(${R}, ${notDrawn === 0 ? "true" : "false"})`);
        notDrawn++;
        atEnd = notDrawn > 1 && !!(s2 && s2.atEnd);
        await sleep(140);
      } else if (k >= 8) break;
    }
    return false;
  };
  // (2026-12-14, The Home Depot's State, live: "Illinois" was pressed where it stood, the list moved
  // as the press came down, and "American Samoa" was taken, on the second try too) a row is let go
  // only while the field's own row under the pointer IS the answer: read once the pointer is over it
  // and again with the button down. A list that moved is let go off the list, where nothing is taken.
  // A driver with no separate down and up (a test's) presses at once, as before.
  const under = async (x, y) => String((await drv.js(`window.TailorAutofill.wdRowUnder ? window.TailorAutofill.wdRowUnder(${R}, ${x}, ${y}) : ""`)) || "");
  const pressRow = async (label, at) => {
    if (!drv.down || !drv.up || !drv.move) { await drv.click(at.x, at.y); return "ok"; }
    await drv.move(at.x, at.y);
    await sleep(80);
    const was = await under(at.x, at.y);
    if (was !== label) { log("prompt " + tag + ": the list moved under the pointer (“" + (was || "nothing").slice(0, 40) + "”, not “" + label + "”): found again"); return "moved"; }
    await drv.down(at.x, at.y);
    await sleep(80);
    const now = await under(at.x, at.y);
    if (now === label) { await drv.up(at.x, at.y); return "ok"; }
    const n = await drv.js(`window.TailorAutofill.wdNeutral(${R})`);
    const off = n && n.ok ? n : { x: 2, y: 2 };
    await drv.move(off.x, off.y, true);
    await drv.up(off.x, off.y);
    await sleep(150);
    log("prompt " + tag + ": the list moved as the press came down (“" + (now || "nothing").slice(0, 40) + "”, not “" + label + "”): let go off the list");
    return "moved";
  };
  // after a category's press: its level, once drawn (2026-12-03, Gartner, live: the list is drawn
  // anew for a moment, then shows two rows, then all of them; "closed on a category" was said too
  // soon). Up to 2.5 s; only then is the list taken for closed (null) or unchanged (false).
  const changed = async (key) => {
    let gone = 0;
    for (let k = 0; k < 25; k++) {
      await sleep(100);
      const r = await drv.js(`window.TailorAutofill.wdRows(${R})`);
      if (!r || !r.ok) { gone++; continue; }                              // drawn anew: wait
      if (r.key !== key) { await sleep(150); const s2 = await settle(); return s2 || r; }
    }
    return gone >= 20 ? null : false;
  };
  // an answer pressed: it must show as the field's pill (the select button's words), still be
  // there half a second later, and the field must carry no new error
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
  // a wrong value taken back off (never left): a pill the routine added goes with its own delete
  // (a still, real press); a select button goes back to its "Select One"
  const clearWrong = async (label) => {
    const now = await pillsNow();
    if (!now.length || holds(now, label)) return;
    if (info.kind === "button") {
      const lv2 = await open(false);
      if (lv2) {
        const blank = lv2.rows.find((r) => /^select\b/i.test(r.label) || /^(--|none|choose)/i.test(r.label));
        if (blank && (await press(blank.label))) { await sleep(300); log("prompt " + tag + ": the wrong “" + now.join(", ").slice(0, 40) + "” taken back off"); }
        else await closeList(drv, R);
      }
      return;
    }
    for (let k = 0; k < 4; k++) {
      const d = await drv.js(`window.TailorAutofill.wdPillDel(${R}, ${q(label)}, ${q(pills0)})`);
      if (!d || !d.ok) break;
      await drv.click(d.x, d.y);
      await sleep(350);
      log("prompt " + tag + ": the wrong “" + String(d.label).slice(0, 40) + "” taken back off");
    }
  };
  // a leaf pressed: read back; a wrong value put right once (the list opened again, the same
  // levels, the answer pressed again), else taken back off
  const finishLeaf = async (label, how, review, cats) => {
    let took = await tookLeaf(label);
    if (!(took.ok && took.fine) && !took.ok && left() > 2500) {
      log("prompt " + tag + ": it shows “" + took.picked.join(", ").slice(0, 40) + "”, not “" + label + "”: once more");
      await closeList(drv, R);
      let lv2 = await open(false);
      for (const c of cats) {
        if (!lv2) break;
        if (!(await press(c))) { lv2 = null; break; }
        const nx = await changed(lv2.key);
        lv2 = nx || null;
      }
      if (lv2 && (await press(label))) took = await tookLeaf(label);
    }
    await closeList(drv, R);
    if (took.ok && took.fine) return { ok: true, picked: took.picked, path: pressed.slice(), how, review: !!review };
    if (!took.ok) await clearWrong(label);
    return say(took.ok ? "the site marks the choice wrong" : "the choice did not show in the field", { picked: await pillsNow() });
  };
  // ONE label of this level: never one that is not on the screen
  const pickBy = async (rows, depth, tried, po) => {
    po = po || {};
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
      // (2026-12-03, Mass General Brigham) the engine's plan first: it knows where the job was found
      // (the employer's own career site is "Our Web Site", a board's job is "Job Board")
      if (o.pick && !tried.size && left() > 2500) {
        const p0 = await askPick(labels, { sofar: [], want });
        if (p0 && labels.includes(p0)) return { label: p0, how: "plan" };
      }
      const by = (re) => free.find((r) => r.cat && re.test(r.label) && !OWN_SITE.test(r.label)) || free.find((r) => re.test(r.label) && !OWN_SITE.test(r.label));
      // (2026-12-14, Primerica's flat list: "Corporate Website" was passed over and the field handed
      // back) the application is made on the employer's own careers site, so its own-site row is
      // true: next after a job board, before a general online one. Never a blind last row.
      const own = free.find((r) => r.cat && OWN_SITE.test(r.label) && !OTHER.test(r.label)) || free.find((r) => OWN_SITE.test(r.label) && !OTHER.test(r.label));
      const cat = by(JOB_BOARDISH) || own || by(ONLINEISH);
      if (cat) return { label: cat.label, how: "rule" };
    }
    // 3. the label that means the answer (its own words, a degree's abbreviation or level, whole
    //    inside a label); under a category only the answer's own last words
    const targets = [...new Set(depth === 0 ? [path[0], last, want] : path.length > depth ? [path[depth], want] : [])].filter(Boolean);
    for (const t of targets) {
      const m = await drv.js(`window.TailorAutofill.wdChoose(${q(labels)}, ${q(t)}, ${q({ other: false })})`);
      if (m && labels.includes(m)) return { label: m, how: "meaning" };
    }
    // 4. the model: ONE of the labels shown, refused otherwise
    // (2026-12-03, Mass General Brigham: a Bachelor of Arts got "Master's Degree" from the plan, which
    // answers a "Degree" question with the person's HIGHEST degree) an entry's own degree is never
    // the plan's to pick, and no pick may change a degree's level
    const wantLevel = await drv.js(`window.TailorAutofill.degreeLevelOf(${q(want)})`);
    if (o.pick && !po.noModel && kind !== "degree" && left() > 2500) {
      let p = await askPick(labels, { sofar: pressed.slice(), want, context: po.context || intent.context || "" });
      if (p && labels.includes(p) && wantLevel && (await drv.js(`window.TailorAutofill.degreeLevelOf(${q(p)})`)) !== wantLevel) {
        log("prompt " + tag + ": the plan's “" + p + "” is another degree level; refused"); p = "";
      }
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
  // the list's own search, typed the way a person types, then Enter; its result read back, or its
  // results chosen from by meaning.
  // (2026-12-03, Gartner's Field of Study, 326 items, no "Business Analytics": Enter on a search with
  // no match shows the WHOLE list again, and its first rows were read as "11 results") A list that
  // comes back unfiltered (its full size, or no row holding a word searched) found nothing. Then
  // each word of the answer is searched alone, the rows that hold it gathered, and the closest in
  // meaning to the whole entry chosen (the model's one label, else the most shared words with the
  // answer and its degree: "Business Analytics" of an MBA is "Business Administration/Management").
  // Never the first row.
  let fullSize = 0;
  const bySearch = async () => {
    const target = last || want;
    const words = [...new Set(String(target).split(/\s+/).map((w) => w.replace(/[^A-Za-z0-9&+.-]/g, "")).filter((w) => w.length >= 3 && !GENERIC.has(w.toLowerCase())))];
    const terms = searchTerms(target, kind);
    const pool = new Map();                                               // label -> the search that shows it
    const holds1 = (label, t) => canon(t).split(" ").filter((w) => w.length >= 3).some((w) => canon(label).split(" ").includes(w) || canon(label).includes(w));
    const pressFrom = async (choice, term, how) => {
      if (!(await press(choice.label))) { await closeList(drv, R); return say("could not reach the choice “" + choice.label + "”"); }
      pressed.push(choice.label);
      log("prompt " + tag + ": searched “" + term + "”, pressed “" + choice.label + "” (" + how + ")");
      return finishLeaf(choice.label, "search+" + how, choice.review, []);
    };
    const decide = async (labels) => {
      const rows = labels.map((label) => ({ label, cat: false }));
      const c = await pickBy(rows, path.length > 1 ? path.length - 1 : 0, new Set(), { context: intent.context || "" });
      if (c) return c;
      const best = closestByWords(labels, target, intent.context || "");
      return best ? { label: best, how: "closest" } : null;
    };
    let order = terms.concat(words.filter((w) => !terms.some((t) => canon(t) === canon(w))));
    // (2026-12-03, Kofi: "you don't have to do it multiple times to realize you need to stop and type
    // other") a school, field or degree: ONE search with the best term; nothing that means the answer
    // and it is the list's "Other" at once
    const eduKind = /^(school|field|degree)$/.test(kind);
    // (a field of study keeps its words searched alone, each once: Gartner's list had no "Business
    // Analytics" but "Analytics" found its true meaning; a school is a name, not a meaning)
    if (kind === "school") order = order.slice(0, 1);
    // (2026-12-03, the coordinator's call) a field of study: TWO searches at most, the whole term once,
    // then its main word once ("Business" of "Business Analytics"), then "Other"
    if (kind === "field") order = [...new Set([order[0], words[0]].filter(Boolean).map(String))].filter((t, i, a) => a.findIndex((x) => canon(x) === canon(t)) === i).slice(0, 2);
    // (2026-12-03, Capital One: "Cape Coast", "University of Cape Coast", again and again, by the walk
    // and the agent) a term that found nothing on this field is never searched there again in the run
    const failed = memoFor(drv, question, intent.context, ref);
    const miss = (term) => { failed.add(canon(term)); };
    for (const term of order) {
      if (left() < 2500 || !alive()) break;
      if (failed.has(canon(term))) { log("prompt " + tag + ": “" + term + "” found nothing here before: not searched again"); continue; }
      const single = words.some((w) => canon(w) === canon(term)) && !terms.some((t) => canon(t) === canon(term));
      const found = await searchIn(drv, R, term, { log, gap, alive, fullSize, mode: searchMode });
      if (!found) { miss(term); continue; }
      if (found.none) { log("prompt " + tag + ": searched “" + term + "”: No Items"); miss(term); continue; }
      if (found.picked) {
        // the site took its one result by itself: kept only when it IS the answer (or, from one word
        // searched alone, a choice made only of the answer's own words: "Analytics" of "Business Analytics")
        const inside = (x) => canon(x).split(" ").filter(Boolean).every((w) => canon(target).split(" ").includes(w));
        if ((!single && (await means(found.picked))) || (single && found.picked.length === 1 && inside(found.picked[0]))) {
          await closeList(drv, R);
          log("prompt " + tag + ": searched “" + term + "”, the site took “" + found.picked.join(", ").slice(0, 50) + "”");
          return { ok: true, picked: found.picked, path: [found.picked[found.picked.length - 1]], how: "search" };
        }
        log("prompt " + tag + ": searched “" + term + "”, the site took “" + found.picked.join(", ").slice(0, 50) + "” by itself, not the answer");
        for (const p of found.picked) if (holds1(p, term)) pool.set(p, term);
        await clearWrong(target);
        miss(term);
        continue;
      }
      // an unfiltered list: nothing found
      const matched = found.rows.filter((r) => holds1(r.label, term));
      if (found.unfiltered || !matched.length) {
        log("prompt " + tag + ": searched “" + term + "”: the whole list came back, no match");
        miss(term);
        continue;
      }
      const rows = found.setsize > matched.length && found.setsize <= 60 ? (await readAll(found)).filter((r) => holds1(r.label, term)) : matched;
      for (const r of rows) if (!pool.has(r.label)) pool.set(r.label, term);
      // the whole answer searched: its own words or meaning among what it found
      if (!single) {
        const c = await pickBy(rows, path.length > 1 ? path.length - 1 : 0, new Set(), { noModel: true });
        if (c) return pressFrom(c, term, c.how);
        continue;
      }
      // a word alone: decided as soon as one row is clearly closest; the list shows it now
      const c = await decide([...pool.keys()]);
      if (c) {
        if (pool.get(c.label) !== term) {
          const again = await searchIn(drv, R, pool.get(c.label), { log, gap, alive });
          if (!again || again.picked) continue;
        }
        return pressFrom(c, pool.get(c.label), c.how);
      }
    }
    // (2026-12-03, Kofi: "If the university is not available in the dropdown, typing it over and over
    // will not change the results: just type Other and move forward; the resume we attach will have
    // the university name.") A school, field or degree the list does not have: its "Other", once
    const oth = await otherFallback(failed);
    if (oth) return oth;
    await closeList(drv, R);
    // the words last searched never stay in the box (the walk read "Other" back as the answer)
    for (let k = 0; k < 30; k++) {
      const st0 = await drv.js(`window.TailorAutofill.wdInputState(${R})`);
      if (!st0 || !st0.value) break;
      if (!st0.focused) { const at = await drv.js(`window.TailorAutofill.wdOpenAt(${R}, false)`); if (!at || !at.ok) break; await drv.click(at.x, at.y); await sleep(150); }
      await drv.key("Backspace");
      await sleep(50);
    }
    await closeList(drv, R);
    if (eduKind) failed.add("@not-listed");
    return say(target + " isn't on their list", { labels: [...pool.keys()].slice(0, 12), why_code: "list", suggest: "Other", not_listed: true });
  };
  const searchMode = drv.memo ? (drv.memo.mode = drv.memo.mode || {}) : {};
  // "Other" for an education answer the list does not have: searched once (the list may take its one
  // "Other" by itself), or its "Other ..." row pressed. -> the result, or null (no Other at all)
  const OTHER_RE = /^other\b/i;
  const otherFallback = async (failed) => {
    if (!/^(school|field|degree)$/.test(kind) || !alive()) return null;
    const take = async (label, how) => {
      if (!(await press(label))) return null;
      pressed.push(label);
      log("prompt " + tag + ": “" + last + "” is not on their list: “" + label + "” (" + how + ")");
      const r = await finishLeaf(label, how, false, []);
      if (r && r.ok && failed) failed.add("@other-taken");
      return r && r.ok ? Object.assign(r, { other: true }) : null;
    };
    // a row already shown
    const shown = await drv.js(`window.TailorAutofill.wdRows(${R})`);
    const row = shown && shown.ok ? shown.rows.find((x) => OTHER_RE.test(String(x.label || ""))) : null;
    if (row) return take(row.label, "other");
    if (!info.searchable || (failed && failed.has("other"))) return null;
    const found = await searchIn(drv, R, "Other", { log, gap, alive, fullSize, mode: { insert: !!drv.insert || !!searchMode.insert } });
    if (!found || found.none) { if (failed) failed.add("other"); return null; }
    if (found.picked) {
      if (found.picked.some((x) => OTHER_RE.test(String(x)))) {
        await closeList(drv, R);
        log("prompt " + tag + ": “" + last + "” is not on their list: the site took “" + found.picked.join(", ").slice(0, 40) + "”");
        if (failed) failed.add("@other-taken");
        return { ok: true, picked: found.picked, path: [found.picked[found.picked.length - 1]], how: "other", other: true };
      }
      await clearWrong(target);
      return null;
    }
    const hit = (found.rows || []).find((x) => OTHER_RE.test(String(x.label || "")));
    if (hit) return take(hit.label, "other");
    if (failed) failed.add("other");
    return null;
  };

  let lv = await open(!!o.second);
  if (lv) fullSize = Number(lv.setsize) || lv.rows.length;
  if (!lv) {
    // a searchable prompt may open on an empty list ("No Items."): its own search
    if (info.searchable && left() > 2000) return bySearch();
    return say("the list did not open, or another list claimed it");
  }
  let review = false, backs = 0;
  const tried = [new Set(), new Set(), new Set(), new Set()];
  for (let depth = 0; depth < 4 && alive() && left() > 800; ) {
    const rows = await readAll(lv, depth);
    // a long flat list with a search box (School or University, Field of Study): its own search,
    // unless the answer is right there; the second way searches first
    if (depth === 0 && info.searchable && rows.length && !rows.some((r) => r.cat) && (long(lv, rows) || o.second) && !rows.some((r) => same(r.label, last))) {
      return bySearch();
    }
    const choice = await pickBy(rows, depth, tried[depth]);
    if (!choice) {
      // back to the categories for the next best one, once
      // (2026-12-03, Mass General Brigham: "Job Board" had no board the job was on and no Other) back
      // to the categories for the next sensible one: by the list's back arrow, else the list opened
      // again from the top
      if (depth > 0 && backs < 2) {
        backs++;
        let up = null;
        if (lv.back) { await drv.click(lv.back.x, lv.back.y); up = await changed(lv.key); }
        if (!up) { await closeList(drv, R); await sleep(200); up = await open(false); if (up && up.key === lv.key) up = null; }
        if (up) { lv = up; depth = 0; pressed.length = 0; continue; }
      }
      if (depth === 0 && info.searchable && left() > 2000) return bySearch();
      // a field or degree the list does not have: its "Other" (Kofi, 2026-12-03)
      { const oth = await otherFallback(memoFor(drv, question, intent.context, ref)); if (oth) return oth; }
      await closeList(drv, R);
      return say("no choice on this list means the answer" + (suggested ? " (closest: “" + suggested + "”)" : ""),
                 Object.assign({ labels: rows.map((r) => r.label).slice(0, 12) }, suggested ? { suggest: suggested } : {}));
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
    return finishLeaf(choice.label, choice.how, review, pressed.slice(0, -1));
  }
  await closeList(drv, R);
  return say(alive() ? "too deep or too slow" : "stopped");
}

// The list's own search, the way a person types it (Tyson's School and Field of Study, live: a
// quick typing left "D" in the box, Workday draws the box anew after a key and the caret leaves):
// a still press on its box, the old text out with Backspace, one key at a time `gap` ms apart, the
// caret checked before each key (the box pressed again when it left), the text checked, then Enter
// as the search. -> {picked: [pills]} (the site took its one result) | {rows...} (a level, as
// wdRows) | null
async function searchIn(drv, R, text, o) {
  o = o || {};
  // (2026-12-03, Mass General Brigham: "DePaul" found 4 rows, read as "the whole list came back")
  // results have arrived only when the list differs from the unsearched one: another size, or a row
  // holding a word searched; the list is drawn anew 1 to 3 s after Enter, so up to 4 s is waited
  const words = String(text).toLowerCase().split(/\s+/).filter((w) => w.length >= 3);
  const arrived = (r) => r && r.ok && ((o.fullSize && r.setsize && r.setsize !== o.fullSize)
    || r.rows.some((x) => words.some((w) => String(x.label).toLowerCase().includes(w))));
  const log = o.log || (() => {});
  const gap = o.gap || 300;
  if (!text) return null;
  const state = () => drv.js(`window.TailorAutofill.wdInputState(${R})`);
  const focus = async () => {
    for (let k = 0; k < 3; k++) {
      const at = await drv.js(`window.TailorAutofill.wdOpenAt(${R}, false)`);
      if (!at || !at.ok) return false;
      await drv.click(at.x, at.y);
      await sleep(200);
      const s = await state();
      if (s && s.focused) return true;
    }
    return false;
  };
  const pills0 = ((await drv.js(`window.TailorAutofill.wdPicked(${R})`)) || []).join("|");
  const rows0 = await drv.js(`window.TailorAutofill.wdRows(${R})`);
  const key0 = rows0 && rows0.ok ? rows0.key : "";
  // (2026-12-03, Capital One's School box kept only the LAST key: typed a key at a time it ended as
  // "t", and "C" found nothing, over and over) the box is read back after the first keys; one that
  // does not hold what was typed gets the whole term at once (Input.insertText), for the rest of the
  // run too (o.mode.insert)
  const mode = o.mode || {};
  const clearBox = async () => {
    for (let k = 0; k < 80; k++) {
      const s = await state();
      if (!s || !s.value) return true;
      if (!s.focused && !(await focus())) return false;
      await drv.key("Backspace");
      await sleep(60);
    }
    return true;
  };
  const insertIt = async () => {
    if (!drv.insert) return false;
    let s = await state();
    if (!s || !s.ok) return false;
    if (!s.focused && !(await focus())) return false;
    if (!(await clearBox())) return false;
    s = await state();
    if (!s || !s.focused) { if (!(await focus())) return false; }
    await drv.insert(String(text));
    await sleep(gap);
    s = await state();
    return !!(s && s.value === String(text));
  };
  const typeIt = async () => {
    if (mode.insert) return insertIt();
    let s = await state();
    if (!s || !s.ok) return false;
    if (!s.focused && !(await focus())) return false;
    // the old text out, a key at a time
    if (!(await clearBox())) return false;
    let n = 0;
    for (const ch of String(text)) {
      if (o.alive && !o.alive()) return false;
      s = await state();
      if (!s || !s.focused) { if (!(await focus())) return false; }
      await drv.key(ch);
      await sleep(gap);
      n++;
      if (n === Math.min(3, String(text).length) && drv.insert) {
        const r = await state();
        const want = String(text).slice(0, n);
        if (r && String(r.value || "") !== want) {
          log("prompt search: the box kept “" + String(r.value || "").slice(0, 20) + "” of “" + want + "”: the whole term at once");
          mode.insert = true;
          return insertIt();
        }
      }
    }
    s = await state();
    return !!(s && s.value === String(text));
  };
  let typed = await typeIt();
  if (!typed) { log("prompt search: the box held “" + String(((await state()) || {}).value || "").slice(0, 30) + "”, typed again"); typed = await typeIt(); }
  if (!typed) { log("prompt search: the box would not take “" + text + "”"); return null; }
  // a list that searches as it is typed shows its results by itself: chosen from, no Enter (in
  // such a list Enter takes the first row)
  for (let k = 0; k < 5; k++) {
    await sleep(120);
    const r = await drv.js(`window.TailorAutofill.wdRows(${R})`);
    if (r && r.ok && r.key !== key0 && arrived(r)) {
      await sleep(150);
      const r2 = await drv.js(`window.TailorAutofill.wdRows(${R})`);
      if (r2 && r2.ok && r2.key === r.key) return r2;
    }
  }
  // (2026-12-03, the bench: Capital One's "Other" was read as "No Items" from the search before it,
  // still on the screen) a "No Items" already showing before this search says nothing about it: it
  // counts only once the list has had time to answer this search
  const stale0 = !!(await drv.js(`window.TailorAutofill.wdNoItems ? window.TailorAutofill.wdNoItems(${R}) : false`));
  const tEnter = Date.now();
  await drv.key("Enter");                                              // the search itself
  let lastRows = null, none = 0;
  for (let k = 0; k < 34; k++) {
    await sleep(120);
    // the list says it has nothing for it ("No matches found", "No Items."): the answer, at once
    if (await drv.js(`window.TailorAutofill.wdNoItems ? window.TailorAutofill.wdNoItems(${R}) : false`)) {
      if (stale0 && Date.now() - tEnter < 1500) continue;
      if (++none >= (stale0 ? 3 : 2)) { log("prompt search: “" + text + "” showed No Items"); return { ok: true, none: true, rows: [] }; }
      continue;
    }
    none = 0;
    const p = (await drv.js(`window.TailorAutofill.wdPicked(${R})`)) || [];
    if (p.length && p.join("|") !== pills0) { await sleep(300); return { picked: (await drv.js(`window.TailorAutofill.wdPicked(${R})`)) || p }; }
    const r = await drv.js(`window.TailorAutofill.wdRows(${R})`);
    if (r && r.ok) lastRows = r;
    if (arrived(r)) {
      await sleep(150);
      const r2 = await drv.js(`window.TailorAutofill.wdRows(${R})`);
      if (arrived(r2) && r2.key === r.key) return r2;                    // two reads agree
    }
  }
  if (lastRows) return Object.assign({}, lastRows, { unfiltered: true });   // only the unsearched list
  log("prompt search: “" + text + "” showed nothing");
  return null;
}

// The field's list closed (when it is still open) with a press on a neutral spot, never Escape.
async function closeList(drv, R) {
  const r = await drv.js(`window.TailorAutofill.wdRows(${R})`);
  if (!r || !r.ok) return;
  const n = await drv.js(`window.TailorAutofill.wdNeutral(${R})`);
  if (n && n.ok) { await drv.click(n.x, n.y); await sleep(200); }
}

// ------------------------------------------------------------------------------- checkboxes
// (2026-12-03, Tyson Foods: "Ticking full-time" did not stick) A checkbox or radio pressed for real
// where the person sees it (its label or its drawn box when the input itself is hidden), still and
// under the point, then its state read back. -> {ok, how, why}
async function tickReal(drv, ref, want) {
  const R = q(ref);
  const at = await drv.js(`window.TailorAutofill.tickPoint(${R})`);
  if (!at || at.on === null || at.on === undefined) return { ok: false, why: "no box" };
  if (at.on === !!want) return { ok: true, how: "held" };
  if (!at.ok) return { ok: false, why: at.why || "not reachable" };
  await drv.click(at.x, at.y);
  for (let k = 0; k < 6; k++) {
    await sleep(100);
    if ((await drv.js(`window.TailorAutofill.tickOn(${R})`)) === !!want) {
      await sleep(300);                                                   // and still so
      const on = await drv.js(`window.TailorAutofill.tickOn(${R})`);
      return { ok: on === !!want, how: "real press", why: on === !!want ? "" : "it changed back" };
    }
  }
  return { ok: false, how: "real press", why: "it did not change" };
}

// A driver over an Electron webContents' debugger (the caller holds it attached).
function cdpDriver(wc, o) {
  o = o || {};
  const send = (m, p) => wc.debugger.sendCommand(m, p);
  // only to the page's own controls (own_target.js): anything else is not pressed or typed, and
  // the routine's own read-back then says the box did not take it
  const { ownPoint, ownFocus } = require("./own_target");
  const io = { js: (e) => wc.executeJavaScript(e, true), send };
  let isDown = false;
  const KEYS = {
    Backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 },
    Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" },
    Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 },
  };
  return {
    js: (expr) => wc.executeJavaScript(`(async () => (${expr}))()`, true),
    click: async (x, y) => {
      if (!(await ownPoint(io, x, y))) return;
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    },
    // a press in its parts, each read between (pressRow): over it, down, up; ``held`` moves with
    // the button down
    move: (x, y, held) => send("Input.dispatchMouseEvent", Object.assign({ type: "mouseMoved", x, y }, held ? { button: "left", buttons: 1 } : {})),
    down: async (x, y) => {
      isDown = await ownPoint(io, x, y);
      if (isDown) await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    },
    up: async (x, y) => {
      if (isDown) await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
      isDown = false;
    },
    key: async (k) => {
      if (!(await ownFocus(io.js))) return;
      const up1 = String(k).toUpperCase();
      const ev = /^\d$/.test(k) ? { key: k, code: "Digit" + k, windowsVirtualKeyCode: 48 + Number(k), nativeVirtualKeyCode: 48 + Number(k), text: k, unmodifiedText: k }
        : /^[a-z]$/i.test(k) ? { key: k, code: "Key" + up1, windowsVirtualKeyCode: up1.charCodeAt(0), nativeVirtualKeyCode: up1.charCodeAt(0), text: k, unmodifiedText: k.toLowerCase(),
                                  modifiers: k !== k.toLowerCase() ? 8 : 0 }
        : k === " " ? { key: " ", code: "Space", windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32, text: " ", unmodifiedText: " " }
        : KEYS[k] || { key: k, text: k, unmodifiedText: k };
      await send("Input.dispatchKeyEvent", Object.assign({ type: "keyDown" }, ev));
      const up = Object.assign({}, ev); delete up.text; delete up.unmodifiedText;
      await send("Input.dispatchKeyEvent", Object.assign({ type: "keyUp" }, up));
    },
    insert: async (text) => { if (await ownFocus(io.js)) await send("Input.insertText", { text: String(text) }); },
    alive: () => !wc.isDestroyed() && (!o.alive || o.alive()),
    log: o.log || (() => {}),
    memo: o.memo || null,
  };
}

// The routine's pick when no path, rule or meaning decides (main.js): the engine's plan
// (/api/autoapply/plan, through ``plan(fields)``: the person's saved answers and rules first, the
// model last) picks ONE of the labels shown at this level; a level under a category is offered as
// "Category > Choice" so the rules that know two levels apply. Anything that is not one of the
// labels is refused. A list the plan leaves for the person with a suggestion (no row is true:
// autoapply/closest.py) gives {pick: "", suggest} so the hand-back can name it.
function planPicker(plan) {
  return async (question, labels, ctx) => {
    const pre = ((ctx && ctx.sofar) || []).join(" > ");
    const options = (pre ? [pre].concat(labels.map((l) => pre + " > " + l)) : labels.slice()).slice(0, 40);
    const res = await plan([{ ref: "wdpick", label: String(question || ""), type: "select", options, required: true }]);
    const ok = res && res.ok !== false;
    const op = ok ? (res.ops || []).find((x) => x && x.ref === "wdpick") : null;
    const leaf = (v) => String(v == null ? "" : v).split(/\s+>\s+/).pop().trim();
    const v = op ? leaf(op.text != null ? op.text : op.value || "") : "";
    if (labels.includes(v)) return v;
    const lf = res && Array.isArray(res.left) ? res.left.find((x) => x && x.ref === "wdpick" && x.suggest) : null;
    const sg = lf ? leaf(lf.suggest) : "";
    return sg && labels.includes(sg) ? { pick: "", suggest: sg } : "";
  };
}

module.exports = { typeDate, fillWorkdayPrompt, tickReal, cdpDriver, searchTerms, closestByWords, HEARD_Q, planPicker };

// Guided fill (2026-11-26, the owner: "a human watching must be able to follow it with their
// eyes"). Kept apart from main.js so it is tested in a real page without Electron
// (tests/js/test_guided_walk.js).
//
// The decisions come first: the form's empty fields are read with their choices and the plan
// decides every one (the engine's own /api/autoapply/plan). Then the walk, strictly in page order,
// top to bottom, one field after another, with the drawn pointer (extension/pointer_overlay.js):
//   the page scrolls to the field ("Scrolling"), the pointer moves to it ("Clicking: <field>"),
//   text is typed a few characters at a time, a choice is picked and its list closed ("Filling:
//   <field>"), a file goes in ("Uploading resume"); a field the person must answer gets a short
//   pause and an outline ("Needs you: <field>"). About 0.6 to 1.2 s a field. Reduced motion: no
//   glide (the overlay and the scroll jump), still in order. Nothing is ever submitted here.
"use strict";

const num = (v, d) => (Number(v) >= 0 && v !== "" && v != null ? Number(v) : d);
const TIMING = {
  min: num(process.env.SJ_WALK_MIN_MS, 650),        // a field takes at least this long
  move: num(process.env.SJ_WALK_MOVE_MS, 200),      // the pointer's move to it
  scroll: num(process.env.SJ_WALK_SCROLL_MS, 380),  // the page's scroll to it
  needs: num(process.env.SJ_WALK_NEEDS_MS, 550),    // the pause on a field that needs the person
  perChar: num(process.env.SJ_WALK_CHAR_MS, 40),    // typing, a character
  burst: 14,                                        // typed one by one, then the rest at once
  field: num(process.env.SJ_WALK_FIELD_MS, 10000),  // a field's two tries together, at most about this
  first: 6000,                                      // the first try's own budget inside it
};

const q = (v) => JSON.stringify(v);

// deps: { js(expr, ms), plan(fields) -> {ok, ops, left, cost}, upload(refs, pathOf) -> {n, seen},
//         say?(info), alive?(), done?(Set of refs filled on this page), asked?(Set of refs left for
//         the person), notePlanned?(fields),
//         walked?(Set of field keys an earlier walk of this page filled), tries?(Map field key ->
//         failed tries on this page): both kept by the caller per page, across reloads,
//         notes?(Map field key -> {why, why_code, suggest}: a handed-over field's note, kept the same way),
//         page?(the page's number in the application, for the trail), debug?(line): the walk's
//         timings, a line per field (main.js debugLine), wait?(ms), timing? }
//
// (2026-12-01, an NVIDIA application on Workday) The page was filled again and again: the agent
// kept failing one nested list ("How Did You Hear About Us?"), its recovery reloaded the page, a
// reload wipes ``done``, and every walk after it emptied and refilled every box. Now:
//   * a box an earlier walk of the page filled (``walked``, by the field's words) and that still
//     holds an answer is left alone by every later walk (the agent's next step, after a reload,
//     a second Autofill): never emptied, never filled again. One the site emptied is filled;
//   * a box whose answer did not take is tried at most MAX_TRIES times on the page (``tries``,
//     kept by the field's words, so a reload does not reset it); then it is the person's: the
//     outline and "Needs you", never another try.
//
// (2026-12-02, the owner) The retry policy, the same everywhere a page is filled (this walk, the
// page after Next, the finishing agent's fills): a box that holds an answer is never emptied, and
// one field that fails never refills the page. A field gets at most MAX_TRIES tries, each a
// DIFFERENT way, inside about ``timing.field`` ms, and the second is quiet (no clearing, no flash):
//   1. the plan's way: typed visibly, or the list's pick (applyOpsAsync);
//   2. another way: a text box's value set directly; a list searched with the choice's own words,
//      or walked with the keyboard (TailorAutofill.pickAnotherWay).
// Then it is the person's: outlined on the needs list with a short WHY and, when the plan had an
// answer, a SUGGESTION (TailorAutofill.noteNeeds; the needs line reads them: "This list is
// I couldn't work this list. Please pick Job Board → LinkedIn here"). out.notes lists them.
//
// (2026-12-02, the owner) The trail: deps.say also hears the walk SECTION by section (never field
// by field), as { trail: { op: "step" | "done", kind: "read" | "section" | "check", name, filled,
// left } }: "Read the page", then each of the form's sections ("Contact details: 6 filled"), then
// "Checking your answers". The app paces them in the Orb's bubble (ui/static/fill_trail.js).
//
// (2026-11-26, the owner, after Lam) Nothing is ever filled out of sight:
//   * a site window (a privacy notice) open over the page stops the walk before anything is
//     touched (out.modal = its title); the caller reads it and acknowledges it visibly, then walks
//     again, carrying on where it stopped (``done``);
//   * every box is filled the same way, top to bottom, whether or not the site already put
//     something in it (its parse, a saved draft): those boxes are emptied first in one quick
//     reset, then the pointer goes to each, the box glows, our value is typed or picked
//     ("Filling: <field>"), once;
//   * a window that opens while walking (Lam's notice comes up when the resume goes in) stops the
//     walk at once, the same way.
//
// (2026-11-26) Forms inside frames another origin serves (iCIMS and similar): ``deps.frames`` is
// one context per such frame, { prefix, js(expr, ms) } (shell-electron/frames.js walkContexts),
// the engine already loaded in it and its refs carrying the frame's prefix. Their fields join the
// same walk: read and planned with the top page's, walked in ONE top-to-bottom order (a frame's
// fields sit where the frame sits on the page), each filled in its own frame with the same steps,
// glow and needs-you outline; the ONE pointer is drawn on the top page, placed through the frame's
// own place there (TailorAutofill.frameBox / pointFrom). A frame's field below the top page's fold
// is scrolled into the person's sight first. Same-origin frames are reached by the top page's own
// engine (its searchRoots). Nothing is ever submitted or filled out of sight.
const MAX_TRIES = 2;
// The plan's origins that are the person's own material (a value from them may correct a choice).
// Only a FACT from the person's own profile may correct an answer already in a choice (a saved
// answer to another application's question, or common sense, never overrides their draft).
const GROUNDED = /^(profile|history|resume|workauth|derived|tracker)$/;
// A field's key for ``tries``: its words and kind (a ref does not survive a reload).
const fieldKey = (f) => String((f && f.label) || "").replace(/\s+/g, " ").trim().toLowerCase() + "|" + String((f && f.type) || "");

// (2026-12-02, U.S. Bank: a superseded walk's dropped calls came back empty, so it "handed over"
// every field and those hand-overs reached the next page) A walk that is no longer the page's one
// stops at once and records NOTHING more: its next page call throws SUPERSEDED, which ends it here.
const SUPERSEDED = { superseded: true };
async function walk(deps) {
  try { return await walkRun(deps); }
  catch (e) {
    if (e === SUPERSEDED) return { filled: 0, uploaded: 0, needs: [], notes: [], cost: 0, files: [], walked: 0, order: [], modal: "", superseded: true };
    throw e;
  }
}
async function walkRun(deps) {
  const t = Object.assign({}, TIMING, deps.timing || {});
  const walked = deps.walked || new Set();
  const tries = deps.tries || new Map();
  const notes = deps.notes || new Map();
  const tw0 = Date.now();
  const dbg = (line) => { if (deps.debug && live()) { try { deps.debug("walk +" + (Date.now() - tw0) + "ms " + line); } catch (e) { /* never in the way */ } } };
  const trail = (op, kind, more) => {
    if (!deps.say) return;
    const tr = Object.assign({ op, kind }, more || {});
    try { deps.say({ trail: tr, message: trailWords(tr) }); } catch (e) { /* the trail never stops the walk */ }
  };
  const wait = deps.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
  // (2026-12-02, U.S. Bank: two walks at once truncated the address and the phone) a walk that is
  // no longer the page's one (deps.alive false: a new Autofill, the next run) never touches the
  // page again: every call it would make is dropped
  const live = () => !deps.alive || deps.alive();
  const js = (e, ms) => (live() ? deps.js(e, ms) : Promise.reject(SUPERSEDED));
  const top = { prefix: "", js, top: true };
  const frames = (deps.frames || []).filter((f) => f && f.prefix && typeof f.js === "function")
    .map((f) => Object.assign({}, f, { js: (e, ms) => (live() ? f.js(e, ms) : Promise.reject(SUPERSEDED)) }));
  const ctxs = [top, ...frames];
  const ctxOf = (ref) => frames.find((f) => String(ref || "").startsWith(f.prefix)) || top;
  const done = deps.done || new Set();
  // the boxes left for the person: not walked again on this page, unless the caller asks for them
  // again (a rule may answer one now: the agent, before it stops on a notice, 2026-11-26)
  const asked = deps.asked || new Set();
  // the fields a plan on this page gave no answer (their signature: words, kind, choices)
  const planLeft = deps.planLeft || null;
  const sigOf = deps.sigOf || ((f) => String((f && f.label) || "") + "~" + String((f && f.type) || ""));
  const out = { filled: 0, uploaded: 0, needs: [], notes: [], cost: 0, files: [], walked: 0, order: [], modal: "" };
  // the trail: the section being filled now, and what it has filled / left so far
  // (2026-12-02, U.S. Bank's Workday: "1 of 5My Information… / Address… / 1 of 5My Information… /
  // Phone…") Each section is said ONCE, in page order: a field with no heading of its own belongs
  // to the section above it; a section is announced at its first filled field (one with nothing
  // filled is never a line); coming back to a section (a later round) adds to it quietly.
  const secs = new Map();
  let sec = null, readDone = !!deps.inside;   // (a card inside the page: read already)
  let lastLand = 0;                                  // when the last field began to fill (t.gap)
  const pg = Number(deps.page) || 0;
  const secEnd = () => {
    if (sec && sec.shown && !sec.ended) { sec.ended = true; trail("done", "section", { name: sec.name, page: pg, filled: sec.filled, left: sec.left, yours: sec.yours.slice(0, 6) }); }
    sec = null;
  };
  // the section a field belongs to ("" = no heading of its own: the one above it, else the page's)
  const secAt = (name, fallback) => {
    const n = name || (sec ? sec.name : fallback || "");
    if (sec && sec.name === n) return sec;
    secEnd();
    let s2 = secs.get(n);
    if (!s2) { s2 = { name: n, filled: 0, left: 0, yours: [], shown: false, ended: false }; secs.set(n, s2); }
    sec = s2;
    return sec;
  };
  // a field filled in it: the section's first line, once
  const secFilled = (s2) => {
    s2.filled++;
    if (!s2.shown && !s2.ended) { s2.shown = true; trail("step", "section", { name: s2.name, page: pg }); }
  };
  // (2026-12-12, Walmart's "Add work experience") a site window that is a piece of the form is
  // filled, inside it only; any other window (a notice, a sign-in) stops the walk as before
  let formWin = "";
  const modalNow = async () => {
    for (const c of ctxs) {
      const m = await c.js("window.TailorAutofill.siteModal()", 3000);
      if (m && m.title && m.form && c.top) { if (formWin !== m.title) dbg("the site's window \u201c" + String(m.title).slice(0, 40) + "\u201d is a piece of the form: filled inside it only"); formWin = m.title; return ""; }
      if (m && m.title) return m.title;
    }
    formWin = "";
    return "";
  };
  const stopFor = async (title) => { out.modal = title; return out; };
  { const m = await modalNow(); if (m) return stopFor(m); }
  for (const c of ctxs) await c.js("window.TailorAutofill.armSubmitGuard()", 2000);   // no key or script ever sends the form
  // the needs watch never moves the caret while this walk works (renewed at every field)
  const busy = (ms) => Promise.all(ctxs.map((c) => c.js(`window.TailorAutofill.fillBusy && window.TailorAutofill.fillBusy(${ms})`, 1500).catch(() => null)));
  await busy(30000);
  const upload = async (op, uploadPath, c) => {
    const rep = await c.js(`window.TailorAutofill.applyOpsAsync(${q([op])}, { budgetMs: 8000 })`, 10000);
    if (rep && (rep.uploads || []).length && deps.upload) {
      const u = await deps.upload(rep.uploads, (r) => uploadPath.get(r) || "", c.top ? null : c);
      let n = (u && u.n) || 0;
      let seen = (u && u.seen) || [];
      // (2026-12-14, Turo on Workday) attached only when the page shows the file: its box holds it,
      // or its area lists it (Workday uploads, empties the input and lists the file). A file the page
      // never shows is not claimed; the box stays the person's (the final check names it).
      if (n) {
        let shows = false;
        for (let k = 0; k < 10 && !shows; k++) {
          shows = (await c.js(`window.TailorAutofill.fileHeldRef ? window.TailorAutofill.fileHeldRef(${q(op.ref)}) : true`, 2000)) !== false;
          if (!shows) await wait(400);
        }
        if (!shows) {
          dbg("upload \u201c" + String(op.label || op.ref).slice(0, 40) + "\u201d: the page does not show the file, not claimed");
          n = 0;
          seen = seen.filter((x) => x.ref !== op.ref);
        }
      }
      out.uploaded += n;
      for (const x of seen) out.files.push({ kind: op.from === "letter" ? "cover_letter" : "resume", path: x.path, how: x.how, earlier: !!x.earlier });
    }
  };
  let i = 0;
  // Round 1: every box on the page (but the ones an earlier walk filled and that still hold it);
  // then only boxes that came up empty since (a question that opens on an answer), at most twice more.
  for (let round = 0; round < 3; round++) {
    if (deps.alive && !deps.alive()) break;
    // a later round only when a box came up empty that this walk has not seen yet: the quick read
    // first (no list is opened), so a page with nothing new ends at once
    if (round > 0) {
      let fresh = 0;
      for (const c of ctxs) {
        const g = await c.js("window.TailorAutofill.extractForm({ onlyEmpty: true })", 4000);
        if (Array.isArray(g)) fresh += g.filter((f) => f && f.ref && !done.has(f.ref) && !asked.has(f.ref)).length;
      }
      if (!fresh) break;
    }
    const tr0 = Date.now();
    let got = [];
    for (const c of ctxs) {
      const g = await c.js(`window.TailorAutofill.extractFormAsync(${q({ onlyEmpty: round > 0, budgetMs: 15000 })})`, 20000);
      if (Array.isArray(g)) got = got.concat(g);
    }
    let fields = got.filter((f) => f && f.ref && !done.has(f.ref) && !asked.has(f.ref));
    if (formWin) {
      // only the boxes inside the site's form window: what is behind it waits until it closes
      const inside = new Set((await js(`window.TailorAutofill.refsInModal(${q(fields.map((f) => f.ref))})`, 3000)) || []);
      fields = fields.filter((f) => inside.has(f.ref));
    }
    // (2026-12-31) a folded card is open: its boxes only (KO draws them again as they are answered)
    let cardIn = null;
    if (deps.inside) {
      cardIn = new Set((await js("window.TailorAutofill.cardRefs()", 4000)) || []);
      fields = fields.filter((f) => cardIn.has(f.ref));
    }
    if (round === 0 && walked.size) {
      const keep = [];
      for (const f of fields) {
        if (walked.has(fieldKey(f)) && (await ctxOf(f.ref).js(`window.TailorAutofill.refHolds(${q(f.ref)})`, 2000)) === true) { done.add(f.ref); continue; }
        keep.push(f);
      }
      fields = keep;
    }
    // a field already tried MAX_TRIES times on this page is the person's: never planned again
    const spent = fields.filter((f) => (tries.get(fieldKey(f)) || 0) >= MAX_TRIES);
    fields = fields.filter((f) => !spent.includes(f));
    // (2026-12-12, Walmart: "Select country code" planned again on 8 agent steps, ~1.5 s of model
    // each, nothing new) a field an earlier plan on this page gave no answer is not planned again
    // on the agent's later walks; the person's own Autofill plans everything again
    if (planLeft && deps.skipLeft) {
      const before = fields.length;
      fields = fields.filter((f) => !planLeft.has(sigOf(f)));
      if (fields.length < before) dbg("round " + round + ": " + (before - fields.length) + " the plan already left on this page, not planned again");
    }
    if (!fields.length && !spent.length) break;
    dbg("round " + round + ": read " + got.length + " fields in " + (Date.now() - tr0) + "ms");
    const tp0 = Date.now();
    let plan = fields.length ? await deps.plan(fields) : { ok: true, ops: [], left: [] };
    dbg("round " + round + ": planned " + fields.length + " in " + (Date.now() - tp0) + "ms"
        + (plan && plan.ok === false ? " (the plan said: " + String(plan.reason || "no plan").slice(0, 80) + ")" : ""));
    // (2026-12-02, Tyson Foods) the work history and education sections, from the person's own
    // profile, for every box the plan did not answer
    if (deps.extraPlan) {
      try {
        let extra = await deps.extraPlan();
        if (cardIn && Array.isArray(extra)) extra = extra.filter((o) => o && cardIn.has(o.ref));
        if (Array.isArray(extra) && extra.length) {
          const base = plan && plan.ok ? plan : { ok: true, ops: [], left: [], cost: (plan && plan.cost) || 0 };
          const have = new Set((base.ops || []).map((o) => o.ref));
          // a date from the profile is never one the plan answered: its segments' plan ops go
          // (and a correction of a wrong value in a section surely this job: the profile's, over the plan's)
          const add = extra.filter((o) => o && o.ref && !done.has(o.ref) && (o.op === "date" || o.fix || !have.has(o.ref)));
          const taken = new Set(add.filter((o) => o.op === "date" || o.fix).flatMap((o) => [o.ref].concat(o.parts || [])));
          base.ops = (base.ops || []).filter((o) => !taken.has(o.ref)).concat(add);
          base.left = (base.left || []).filter((l) => !add.some((o) => o.ref === l.ref) && !taken.has(l.ref));
          plan = base;
          dbg("round " + round + ": the profile's history answers " + add.length + " more");
        }
      } catch (e) { /* the plan stands */ }
    }
    // (2026-12-03, Tyson Foods: every From / To month came out "02") a date is ONE answer: the
    // plan's answers for its Month / Year boxes (a model's guess, made without knowing which job
    // the box is under) and the profile's own date become one "date" op per date, the profile's
    // winning, typed together and read back together (deps.typeDate). A plan value that is no
    // month (a year typed into the Month box is how "2026" became "02") or no year is dropped.
    if (plan && plan.ok) {
      const all = new Set((plan.ops || []).map((o) => o.ref).concat((plan.left || []).map((l) => l.ref)).concat(fields.map((f) => f.ref)));
      const segs = {};
      for (const c of ctxs) {
        const mine = [...all].filter((r) => r && ctxOf(r) === c);
        if (!mine.length) continue;
        const got = await c.js(`window.TailorAutofill.dateSegs ? window.TailorAutofill.dateSegs(${q(mine)}) : {}`, 3000);
        if (got && typeof got === "object") Object.assign(segs, got);
      }
      if (Object.keys(segs).length || (plan.ops || []).some((o) => o && o.op === "date")) {
        const dates = new Map();
        for (const o of plan.ops || []) if (o && o.op === "date" && !done.has(o.ref)) dates.set(o.ref, o);
        for (const o of plan.ops || []) {
          const si = o && segs[o.ref];
          if (!si || o.op === "date" || done.has(o.ref)) continue;
          const have = dates.get(si.key);
          if (have && have.from === "history") continue;                  // the profile's date wins
          // a date is a fact about the person: never a model's guess (the plan's fact gate says so too)
          if (/^(ai|model|guess)$/i.test(String(o.from || ""))) { dbg("a guessed date for \u201c" + String(si.label || "a date").slice(0, 30) + "\u201d: not typed"); continue; }
          // (2026-12-14, Primerica's start date: "March" gave a month and no day or year) the plan's
          // whole date for a date box when it has one ("YYYY-MM-DD"), else its words
          const v = segValue(si.part, String(o.when || (o.text != null ? o.text : o.value != null ? o.value : "")));
          if (!v) { dbg("the plan's answer for \u201c" + String(si.label || "a date").slice(0, 30) + "\u201d is no " + ({ m: "month", y: "year", d: "day" }[si.part] || "date") + ": not typed"); continue; }
          const d = have || { ref: si.key, op: "date", when: {}, parts: [], from: o.from || "plan", label: si.label };
          d.when[si.part] = v;
          if (!d.parts.includes(o.ref)) d.parts.push(o.ref);
          dates.set(si.key, d);
        }
        // (2026-12-14, Primerica's "What is your desired start date?": the plan's "March" typed only the
        // Month, and the finish typed into it three times) a date the plan gives only part of, for
        // boxes of the page's own (a Day and a Year it has no number for), is never half typed: it is
        // the person's, named, with what the plan meant. A profile date is as before.
        const partsOf = {};
        for (const si of Object.values(segs)) (partsOf[si.key] = partsOf[si.key] || new Set()).add(si.part);
        for (const [k, d] of [...dates]) {
          if (d.from === "history" || (plan.ops || []).includes(d) || !partsOf[k]) continue;
          if ([...partsOf[k]].every((p) => d.when[p])) continue;
          dates.delete(k);
          dbg("the plan's answer for “" + String(d.label || "a date").slice(0, 30) + "” is part of a date: the person's");
          plan.left = (plan.left || []).concat([{ ref: d.parts[0], label: d.label, hold: true,
            why: "I need the whole date here", suggest: dateWords(d.when) }]);
        }
        plan.ops = (plan.ops || []).filter((o) => o && !segs[o.ref] && o.op !== "date").concat([...dates.values()]);
        const covered = new Set([...dates.values()].flatMap((d) => [d.ref].concat(d.parts || [])));
        plan.left = (plan.left || []).filter((l) => !covered.has(l.ref));
        if (dates.size) dbg("round " + round + ": " + dates.size + " date" + (dates.size === 1 ? "" : "s") + " typed whole (" + [...dates.values()].map((d) => d.from).join(", ") + ")");
      }
    }
    {
      const leftWords = ((plan && plan.left) || []).map((l) => String(l.label || (fields.find((f) => f.ref === l.ref) || {}).label || l.ref).slice(0, 40));
      if (leftWords.length) dbg("round " + round + ": the plan left " + leftWords.length + ": " + leftWords.join("; ").slice(0, 300));
    }
    if (deps.notePlanned) deps.notePlanned(fields);
    out.cost += (plan && Number(plan.cost)) || 0;
    const ops = plan && plan.ok ? (plan.ops || []) : [];
    // (2026-12-17) why each field the plan leaves is the person's (autoapply/left_reason.py), kept on
    // the page so Maud's needs list says it beside the field's name
    for (const [ref, why] of Object.entries((plan && plan.reasons) || {})) {
      if (ref && why) await ctxOf(ref).js(`window.TailorAutofill.noteReason && window.TailorAutofill.noteReason(${q(ref)}, ${q(String(why))})`, 1500);
    }
    if (planLeft) {
      const answered = new Set(ops.map((o) => o && o.ref));
      for (const f of fields) if (!answered.has(f.ref)) planLeft.add(sigOf(f));
    }
    // only a REQUIRED box the plan could not answer is the person's (Meriton, 2026-11-26: an
    // optional "Preferred First Name" was flagged "Needs you"); an optional one is left empty
    const required = new Set(fields.filter((f) => f.required).map((f) => f.ref));
    for (const f of spent) required.add(f.ref);
    const left = ((plan && plan.left) || []).map((l) => l.ref).filter((r) => r && required.has(r))
      .concat(spent.map((f) => f.ref));
    const keyOf = new Map(fields.concat(spent).map((f) => [f.ref, fieldKey(f)]));
    const suggest = new Map(((plan && plan.left) || []).filter((l) => l && l.ref && l.suggest).map((l) => [l.ref, String(l.suggest)]));
    // (2026-12-03, Mass General Brigham) a field the plan HOLDS for the person (where they live, named
    // in the question): handed over with a note, so the finishing agent never answers it either
    const holdLeft = new Set(((plan && plan.left) || []).filter((l) => l && l.ref && l.hold).map((l) => l.ref));
    // (2026-12-11, the owner) a question only a saved answer may answer, nothing saved: the plan
    // names it ("No saved answer for Pronouns. Pick it here.")
    const whyLeft = new Map(((plan && plan.left) || []).filter((l) => l && l.ref && l.why).map((l) => [l.ref, String(l.why)]));
    const uploadPath = new Map(ops.filter((o) => o.op === "upload" && o.path).map((o) => [o.ref, o.path]));
    const byRef = new Map();
    for (const o of ops) if (!byRef.has(o.ref) && !done.has(o.ref)) byRef.set(o.ref, o);
    // the boxes the plan ticks: a group's read-back keeps these and unticks any other box the app's
    // own press ticked (2026-12-11, Lever's "Select all that apply" ethnicity, two ticked)
    // (a box's op may be a check or a plain answer: only boxes of the press's own group are compared)
    const planTicks = ops.filter((o) => o && o.op !== "upload" && !/^(no|false|off|unchecked|0|)$/i.test(String(o.text || "").trim())).map((o) => o.ref);
    // (2026-12-02, U.S. Bank's "Continue Application": the draft held the person's own answers) A
    // CHOICE that already holds an answer (a list, a radio group, a select: the person's, or their
    // saved draft's) is theirs: left as it is, unless the plan's answer comes from their own
    // material (the profile, the resume, a saved answer, the work authorization) and says otherwise
    // (the wrong "Yes" on "worked here before?"); then it is corrected, read back like any try.
    // (2026-12-03, Amazon) a pre-filled answer the site kept from an earlier application, which the
    // profile contradicts but cannot answer itself ("Address line 2: APT 1735B", not in the saved
    // address): never filled, named to the person with why, and marked until it changes
    const staleOne = async (r, o) => {
      byRef.delete(r); done.add(r); asked.add(r);
      const k = fieldKey({ label: o.label || "", type: "text" });
      const note = { why: "The site kept an old answer: \u201c" + String(o.stale || "").slice(0, 40) + "\u201d is not in your profile", why_code: "stale", suggest: "" };
      notes.set(k, note);
      await ctxOf(r).js(`window.TailorAutofill.noteNeeds(${q(r)}, ${q(note)})`, 2000);
      if (await ctxOf(r).js(`window.TailorAutofill.markNeeds(${q(r)}, "", ${q(String(o.stale || ""))})`, 3000)) {
        out.needs.push(String(o.label || ""));
        out.notes.push(Object.assign({ label: o.label || "" }, note));
        out.order.push(r);
      }
      dbg("pre-filled \u201c" + String(o.label || r).slice(0, 50) + "\u201d holds \u201c" + String(o.stale || "").slice(0, 30) + "\u201d, not in the profile: named to the person");
    };
    for (const [r, o] of [...byRef]) if (o.op === "stale") await staleOne(r, o);
    // (2026-12-03, the bench: U.S. Bank's Middle Name kept "Avery Quinn") a box the profile says must be
    // empty (a middle name the person does not have): emptied the page's own way, read back; one that
    // will not empty is named to the person
    for (const [r, o] of [...byRef]) {
      if (o.op !== "clear") continue;
      byRef.delete(r); done.add(r);
      const c = ctxOf(r);
      await c.js(`window.TailorAutofill.setText(${q(r)}, "")`, 3000);
      const now = String((await c.js(`window.TailorAutofill.readAnswer ? window.TailorAutofill.readAnswer(${q(r)}) : ""`, 2000)) || "");
      if (!now) { dbg("pre-filled \u201c" + String(o.label || r).slice(0, 50) + "\u201d held \u201c" + String(o.stale || "").slice(0, 30) + "\u201d, the profile has none: emptied"); continue; }
      await staleOne(r, Object.assign({}, o, { op: "stale" }));
    }
    const keep = new Set();
    for (const [r, o] of [...byRef]) {
      if (o.op === "upload" || o.op === "fill" || o.op === "date") continue;
      const now = String((await ctxOf(r).js(`window.TailorAutofill.readAnswer ? window.TailorAutofill.readAnswer(${q(r)}) : ""`, 2000)) || "");
      if (!now) continue;
      const m = await ctxOf(r).js(`window.TailorAutofill.answerMatches(${q(r)}, ${q(String(o.text != null ? o.text : o.value || ""))})`, 2000);
      const lab = "\u201c" + String((fields.find((f) => f.ref === r) || {}).label || r).slice(0, 50) + "\u201d";
      // a correction only with an answer this list can hold: one of its choices (in meaning), or a
      // plain Yes / No when its choices were not read; never a phone number into a code list
      const want = String(o.text != null ? o.text : o.value || "");
      const fopts = ((fields.find((f) => f.ref === r) || {}).options || []).map(String);
      let fits = /^(yes|no)$/i.test(want.trim());
      if (fopts.length) {
        fits = false;
        for (const x of fopts) { if ((await ctxOf(r).js(`window.TailorAutofill.sameMeaning(${q(x)}, ${q(want)})`, 1500)) === true) { fits = true; break; } }
      }
      const grounded = GROUNDED.test(String(o.from || "")) && fits;
      // a stale answer the profile's own answer cannot replace here (not one of the list's choices):
      // named to the person, never kept in silence
      if (o.stale && !(m && m.ok) && !grounded) { await staleOne(r, o); continue; }
      // (2026-12-14, Capital One's Workday: the person had applied there before, so "How Did You Hear
      // About Us?" held "Capital One Event", and it was kept because the plan's answer is on no row;
      // the application went out with a false source) a pre-fill is kept only when it says the
      // plan's answer, or the plan has none. When the plan has an answer (not a model's guess) that
      // is on no row read, the list's own routine reads it for the answer's row, else the closest
      // TRUE row (wd_input.js, the engine's pick); with no true row it is the person's, named with
      // why (the hand-back below), never the stale value kept in silence.
      if (!(m && m.ok) && !fits && want.trim() && !/^(ai|model|guess)$/i.test(String(o.from || "")) && ctxOf(r).top && deps.prompt
          && ((await ctxOf(r).js(`window.TailorAutofill.wdInfo ? window.TailorAutofill.wdInfo(${q(r)}) : null`, 2000)) || {}).ok) {
        keep.add(r);
        dbg("pre-filled " + lab + " holds \u201c" + now.slice(0, 30) + "\u201d, not the plan's answer, which is on no row read: its list is read for the closest true row");
        continue;
      }
      if ((m && m.ok) || !grounded) {
        byRef.delete(r); done.add(r);
        dbg("pre-filled " + lab + " holds \u201c" + now.slice(0, 30) + "\u201d: kept (" + (m && m.ok ? "it matches the plan" : !fits ? "the plan's answer is not one of its choices" : "the plan's answer is from " + (o.from || "?") + ", not a profile fact") + ")");
      } else { keep.add(r); dbg("pre-filled " + lab + " holds \u201c" + now.slice(0, 30) + "\u201d, the profile (" + o.from + ") says otherwise: correcting"); }
    }
    const refs = await orderAll(js, ctxs, ctxOf, [...byRef.keys(), ...left.filter((r) => !byRef.has(r) && !done.has(r))]);
    if (!refs.length) break;
    // the trail starts only when there is something to fill (an agent step's fill with nothing to
    // do says nothing at all)
    if (!readDone) { readDone = true; trail("step", "read"); trail("done", "read"); }
    // each field's section on the form (its heading or fieldset), else the page's own name
    const secOf = {};
    for (const c of ctxs) {
      const mine = refs.filter((r) => ctxOf(r) === c);
      if (!mine.length) continue;
      const got = await c.js(`window.TailorAutofill.formSections ? window.TailorAutofill.formSections(${q(mine)}) : {}`, 3000);
      if (got && typeof got === "object") Object.assign(secOf, got);
    }
    let pageName = "";
    { const n = await js("window.TailorAutofill.pageName ? window.TailorAutofill.pageName() : ''", 2000); pageName = typeof n === "string" ? n : ""; }
    // "" when the form has no sections and no step name: the trail says "Page N" (in the app's language)
    const secName = (ref) => String(secOf[ref] || "");
    // what the site already put in the boxes we fill goes in one quick reset: the form looks empty,
    // then each box is filled once, in order (never a visible delete then type). A box an earlier
    // walk filled is not among them (left alone above, or empty).
    if (round === 0) {
      // (2026-12-01, Kofi) the Orb is the one filling: the first visible change waits until his pen
      // is on the board (deps.ready, capped by the caller); the page was read and planned meanwhile
      if (deps.ready) { const t1 = Date.now(); try { await deps.ready(); } catch (e) { /* never in the fill's way */ } dbg("waited " + (Date.now() - t1) + "ms for the Orb"); }
      for (const c of ctxs) {
        const mine = [...byRef.keys()].filter((r) => byRef.get(r).op !== "upload" && byRef.get(r).op !== "date" && !keep.has(r) && ctxOf(r) === c);
        if (mine.length) await c.js(`window.TailorAutofill.resetBoxes(${q(mine)})`, 4000);
      }
    }
    for (const ref of refs) {
      if (deps.alive && !deps.alive()) break;
      { const m = await modalNow(); if (m) return stopFor(m); }
      const t0 = Date.now();
      await busy(30000);
      const c = ctxOf(ref);
      const cjs = c.js;
      if (!c.top) await syncSight(js, c);               // what of the frame the person sees now
      let w = await cjs(`window.TailorAutofill.walkTo(${q(ref)})`, 3000);
      if (!w || !w.ok) { done.add(ref); continue; }
      if (w.covered) return stopFor(w.covered);
      // (the end check still names it when it is required and empty: a skipped box is never "done")
      if (w.unseen) { dbg("“" + String(w.label || (byRef.get(ref) || {}).label || "a box").slice(0, 40) + "” is out of the person's sight" + (w.why ? " (" + w.why + ")" : "") + ": left alone"); done.add(ref); continue; }
      if (!c.top) {
        // a frame cannot tell whether its field is in the person's sight (the top page may be
        // scrolled away from the frame): measured from the top page, scrolled there when it is not
        // the frame's own scroll moved the top page smoothly: the pointer waits until it is still
        if (w.scrolled) await settledFrame(js, c);
        const sight = await frameSight(js, c, ref);
        if (sight === false) {
          const w2 = await cjs(`window.TailorAutofill.walkTo(${q(ref)}, { force: true })`, 3000);
          if (w2 && w2.ok) w = Object.assign({}, w, { scrolled: true });
          await settledFrame(js, c);
        }
      }
      const name = w.label || "this field";
      // (2026-12-08) a field reached is progress; a run stuck on one names it (fill_run.js)
      if (deps.field) { try { deps.field(name, ref, !!c.top); } catch (e) { /* never in the walk's way */ } }
      const pt = c.top ? (label) => js(`window.TailorAutofill.pointAt(${q(ref)}, ${q(label)})`, 3000)
                       : async (label) => {
                         const r = await cjs(`window.TailorAutofill.refRect(${q(ref)})`, 2000);
                         return js(`window.TailorAutofill.pointFrom(${q(c.prefix)}, ${q(r)}, ${q(label)}, { now: true })`, 3000);
                       };
      const op = byRef.get(ref);
      // (2026-12-24, the owner: "since sponsorjobs is not on the dropdown list, the app struggles to
      // select Other or even know where to find it") the how-did-you-hear list the plan left because
      // its Other was out of sight (a long, scrolled or virtualized list): the source rule's answer
      // (the saved one, else SponsorJobs, whose row is the list's Other) gets ONE look. A box the
      // site already filled is left alone.
      if (!op && deps.eyes && deps.heard && c.top && !notes.has(keyOf.get(ref) || "")
          && (await cjs(`window.TailorAutofill.isHeardLabel(${q(name)}) && !window.TailorAutofill.readAnswer(${q(ref)})`, 2000)) === true) {
        if (deps.field) { try { deps.field(name, ref, true); } catch (e) { /* never in the walk's way */ } }
        if (w.scrolled) { await pt("Scrolling"); await wait(t.scroll); }
        await pt("Filling: " + name);
        let ey = null;
        try { ey = await deps.eyes(ref, { question: name, answer: deps.heard, kind: "list", heard: true }); } catch (e) { if (e === SUPERSEDED) throw e; ey = null; }
        if (ey && ey.looked) {
          dbg("field \u201c" + String(name).slice(0, 40) + "\u201d the plan left: Maud looked (" + (ey.ms || 0) + "ms), " + (ey.ok ? "took" : "left, " + (ey.why || "?")));
          out.eyes = (out.eyes || []).concat([{ label: name, ms: ey.ms || 0, ok: !!ey.ok }]);
        }
        if (ey && ey.ok) {
          out.looks = (out.looks || 0) + 1;
          out.order.push(ref);
          out.filled++; out.walked++;
          secFilled(secAt(secName(ref), pageName));
          done.add(ref);
          if (keyOf.has(ref)) walked.add(keyOf.get(ref));
          continue;
        }
      }
      if (!op) {
        // the person's: only when it is still empty (a box the site filled is left as it is)
        asked.add(ref);
        // (2026-12-02, the owner: "don't leave similar questions to me by type, even if it's something
        // the agent can answer") a field the plan left is NOT handed over: the finish after Autofill
        // may still answer it. Only a field whose two tries failed carries a hand-over note.
        let note = keyOf.has(ref) ? notes.get(keyOf.get(ref)) : null;
        if (!note && holdLeft.has(ref) && keyOf.has(ref)) {
          note = { why: whyLeft.get(ref) || "", why_code: "theirs", suggest: suggest.get(ref) || "" };      // the bar: "Please pick Yes here"
          notes.set(keyOf.get(ref), note);
        }
        if (note) await cjs(`window.TailorAutofill.noteNeeds(${q(ref)}, ${q(note)})`, 2000);
        if (!(await cjs(`window.TailorAutofill.markNeeds(${q(ref)}, ${q(suggest.get(ref) || (note && note.why_code === "list" ? note.suggest : "") || "")})`, 3000))) continue;
        { const s3 = secAt(secName(ref), pageName); s3.left++; s3.yours.push(String(w.label || name)); }
        // a field an earlier walk handed over: still the person's, with its note (the finish leaves it alone)
        if (note) out.notes.push(Object.assign({ label: w.label || "" }, note));
        if (w.scrolled) { await pt("Scrolling"); await wait(t.scroll); }
        await pt("Needs you: " + name);
        out.needs.push(name);
        out.order.push(ref);
        await wait(t.needs);
        continue;
      }
      if (w.scrolled) { await pt("Scrolling"); await wait(t.scroll); }
      out.order.push(ref);
      let missed = false;
      i++;
      const here = secAt(secName(ref), pageName);
      await cjs(`window.TailorAutofill.flash(${q(ref)}, true)`, 2000);
      if (op.op === "upload") {
        await pt(op.from === "letter" ? "Uploading cover letter" : "Uploading resume");
        const u0 = out.uploaded;
        await upload(op, uploadPath, c);
        if (out.uploaded > u0) secFilled(here);
        // (2026-12-17) the site did not take the file: if the box stays empty, Maud says so
        else await cjs(`window.TailorAutofill.noteReason && window.TailorAutofill.noteReason(${q(ref)}, "file_refused")`, 1500);
      } else if (op.op === "date") {
        // (2026-12-03, Tyson Foods) a date: its month and year typed together with real keys
        // (deps.typeDate: a press on the segment, Backspace only in a segment that holds digits,
        // the digits), the WHOLE date read back; the second way is the page's own commit, quietly;
        // then it is the person's, with the date meant
        const label = String(op.label || name);
        await pt("Clicking: " + label);
        await wait(t.move);
        await pt("Filling: " + label);
        const tf0 = Date.now();
        const k = keyOf.get(ref) || "date:" + ref;
        // a date no longer in view (a current job's To, hidden by "I currently work here"): nothing
        // to type and nothing for the person
        const vis = await cjs(`(() => { const i = window.TailorAutofill.dateInfo(${q(ref)}, { still: true }); return !!(i && i.ok); })()`, 2000);
        if (vis === false) {
          for (const p of op.parts || []) done.add(p);
          dbg("date \u201c" + label.slice(0, 30) + "\u201d: no longer shown, left alone");
          await cjs(`window.TailorAutofill.flash(${q(ref)}, false)`, 2000);
          done.add(ref);
          continue;
        }
        let r = null, how = "";
        if (c.top && deps.typeDate) {
          try { r = await deps.typeDate(ref, op.when); how = "real keys"; } catch (e) { r = null; }
        }
        let took = !!(r && r.ok), why = r ? String(r.why || "") : "";
        if (!took) {
          let n = (tries.get(k) || 0) + 1;
          tries.set(k, n);
          if (n < MAX_TRIES) {
            const r2 = await cjs(`window.TailorAutofill.setDate ? window.TailorAutofill.setDate(${q(ref)}, ${q(op.when)}) : null`, 6000);
            took = !!(r2 && r2.ok);
            how += (how ? ", then " : "") + "the page's own way";
            if (!took) {
              tries.set(k, n + 1);
              if (r2 && Array.isArray(r2.segs)) why = "it holds " + r2.segs.map((x) => x.part + " " + (x.have || "empty")).join(", ");
            }
          }
        }
        for (const p of op.parts || []) done.add(p);
        if (!took) {
          missed = true;
          const note = { why: "I couldn't fill this date", why_code: "box", suggest: dateWords(op.when) };
          notes.set(k, note);
          await cjs(`window.TailorAutofill.flash(${q(ref)}, false)`, 2000);
          done.add(ref);
          asked.add(ref);
          await cjs(`window.TailorAutofill.noteNeeds(${q(ref)}, ${q(note)})`, 2000);
          if (await cjs(`window.TailorAutofill.markNeeds(${q(ref)}, "", "", false)`, 3000)) {
            await pt("Needs you: " + label);
            out.needs.push(label);
            out.notes.push(Object.assign({ label }, note));
            here.left++; here.yours.push(label);
            await wait(t.needs);
          }
          dbg("date \u201c" + label.slice(0, 30) + "\u201d " + dateWords(op.when) + " (" + (op.from || "?") + "): " + (how || "no way") + ", handed over (" + (why || "?") + "), " + (Date.now() - t0) + "ms in all");
          continue;
        }
        out.filled++;
        secFilled(here);
        dbg("date \u201c" + label.slice(0, 30) + "\u201d " + dateWords(op.when) + " (" + (op.from || "?") + (op.fix ? ", corrected" : "") + "): took by " + how + ", " + (Date.now() - tf0) + "ms");
      } else {
        await pt("Clicking: " + name);
        await wait(t.move);
        await pt("Filling: " + name);
        // (2026-12-19, the tour's practice form) at least t.gap after the last field began to fill,
        // so two quick choices in a row (two Yes/No questions) each land in sight; no gap unless asked
        if (t.gap && lastLand) { const g = lastLand + t.gap - Date.now(); if (g > 0) await wait(g); }
        lastLand = Date.now();
        const tf0 = Date.now();
        let t1ms = 0, t2ms = 0;
        const answer = String(op.text != null ? op.text : op.value != null ? op.value : "");
        // try 1: the plan's own way (typed visibly, or, for a list or a box that takes no typing,
        // the engine's own pick: a list's choice clicked, level by level)
        const choice = (await cjs(`(() => { const T = window.TailorAutofill; const el = T.findRef ? T.findRef(${q(ref)}) : null; return !!el && T.needsKind(el) === "choice"; })()`, 2000)) === true;
        let took = false, usedOps = false, wrong = "", lastCheck = "", siteRefused = false;
        // (2026-12-03, Tyson Foods) a Workday prompt or select button goes to the shell's
        // deterministic routine (wd_input.js fillWorkdayPrompt): opened with a real press, its own
        // list only, levels walked by their labels, read back as the field's pill. Never an index
        // into its list, never typed text with Enter (Enter takes the list's first row).
        let wd = false, wdr = null;
        // a saved route only to the same answer, and never for a repeating section's own entry
        // (Education 2's Degree is not Education 1's)
        // (and never for a question whose answer depends on where the person lives)
        const perEntry = op.from === "history" || /\b(live|living|reside|residing|resident|located|based|relocat\w*)\b/i.test(name);
        const saved = deps.savedPath && !perEntry && !op.meant ? deps.savedPath(name, answer) : null;
        // (2026-12-03, Gartner and Tyson) a self-identification answer: the person's own saved words,
        // mapped to the list's own choices by meaning (wdChoose), never the planned label followed
        // blindly, and never a saved route (a route to another answer)
        const meant = String(op.meant || "").trim();
        const intent = meant ? { want: meant, question: name, kind: "selfid", context: "" }
                             : { want: answer, question: name, kind: op.kind || "", path: saved || undefined, context: op.context || "" };
        // a list searched the way a person types it (a key every 300 ms) gets the time it needs
        let wdBudget = Math.min(t.first + 2000, Math.max(3000, t.field - 2000));
        if ((choice || op.op === "select") && c.top && deps.prompt) {
          const wi = await cjs(`window.TailorAutofill.wdInfo ? window.TailorAutofill.wdInfo(${q(ref)}) : null`, 2000);
          wd = !!(wi && wi.ok);
          if (wd && wi.searchable) wdBudget = Math.max(wdBudget, 28000);   // a searched list: two searches and its Other (2026-12-03)
        }
        let wdMeant = "";
        const wdTry = async (ms, second) => {
          try { wdr = await deps.prompt(ref, intent, { budgetMs: ms, second: !!second }); } catch (e) { wdr = null; }
          if (wdr && !wdr.ok) lastCheck = "the list: " + String(wdr.why || "?");
          // the list's own words for the answer it meant ("Illinois" for "IL"), for the hand-back
          if (wdr && Array.isArray(wdr.path) && wdr.path.length) wdMeant = String(wdr.path[wdr.path.length - 1] || "");
          if (wdr && wdr.ok && keep.has(ref) && wdr.picked && wdr.picked.length > 1) {
            await cjs(`window.TailorAutofill.wdKeepOnly ? window.TailorAutofill.wdKeepOnly(${q(ref)}, ${q((wdr.path || []).slice(-1)[0] || "")}) : 0`, 4000);
          }
          return !!(wdr && wdr.ok);
        };
        // was the box already marked invalid (or carrying an error or a hint that reads like one)?
        const invalid0 = op.op === "fill" && !choice
          ? (await cjs(`window.TailorAutofill.siteAccepts ? !window.TailorAutofill.siteAccepts(${q(ref)}) : false`, 2000)) === true : false;
        // what it held before the tries: a value that was already there is never undone by them
        const pre = op.op === "fill" && !choice ? "" : String((await cjs(`window.TailorAutofill.readAnswer ? window.TailorAutofill.readAnswer(${q(ref)}) : ""`, 2000)) || "");
        // (2026-12-02, U.S. Bank: "previously worked here" was left on Yes while the log said "took")
        // the READ-BACK after every try: a choice counts only when the field shows the answer meant;
        // anything else it shows is undone at once (the meant one picked, else the field cleared)
        const verify = async () => {
          // a text box: ALL of the answer, never a part of it
          // ... and the SITE took it: once the box was left, the site must not NEWLY call it invalid
          // or required (U.S. Bank's Workday showed the text while its own state said "required and
          // must have a value"). A mark that was there before the try says nothing: many forms only
          // check again when they are sent, and a correct value is never thrown away for it.
          if (op.op === "fill" && !choice) {
            // a suggestion the box offered and the walk pressed: the box holds the site's own words
            if (sgValue && (await cjs(`window.TailorAutofill.textMatches(${q(ref)}, ${q(sgValue)})`, 2000)) === true) return true;
            const chk = await cjs(`(async () => { const T = window.TailorAutofill;
              await new Promise((r) => setTimeout(r, 120));          // the site draws the box again after it is left
              return T.textCheck ? T.textCheck(${q(ref)}, ${q(answer)}, ${invalid0 ? "true" : "false"}) : { ok: T.textMatches(${q(ref)}, ${q(answer)}) }; })()`, 3000);
            if (chk && chk.ok) return true;
            siteRefused = !!(chk && chk.holds && chk.accepted === false);
            // which check failed, and what it compared (never a password)
            lastCheck = chk && chk.found === false ? chk.why : chk ? (chk.why || "?") + ": it holds \u201c" + chk.have + "\u201d, the answer is \u201c" + chk.want + "\u201d" : "no answer from the page";
            return false;
          }
          const m = await cjs(`window.TailorAutofill.answerMatches(${q(ref)}, ${q(answer)})`, 2000);
          if (m && m.ok) return true;
          // undone only when the try put a DIFFERENT answer there (never the value it found)
          if (m && m.actual && m.actual !== pre) {
            const u = await cjs(`window.TailorAutofill.undoAnswer(${q(ref)}, ${q(answer)})`, 6000);
            dbg("field \u201c" + String(name).slice(0, 40) + "\u201d: it showed \u201c" + String(m.actual).slice(0, 30) + "\u201d, not the answer: " + ((u && u.state) || "?"));
            if (u && u.state === "fixed") return true;
            wrong = u && u.state === "stuck" ? String(u.actual || m.actual) : "";
          }
          return false;
        };
        // a checkbox's group as it stood before the press (its read-back unticks only the app's own extra)
        const tickedBefore = !(op.op === "fill" && op.text && !choice) ? await cjs(`window.TailorAutofill.groupTicked ? window.TailorAutofill.groupTicked(${q(ref)}) : null`, 2000) : null;
        const undoExtra = async () => {
          if (!Array.isArray(tickedBefore)) return;
          const gone = await cjs(`window.TailorAutofill.untickExtra(${q(ref)}, ${q(tickedBefore)}, ${q(planTicks)})`, 4000);
          if (Array.isArray(gone) && gone.length) dbg("field \u201c" + String(name).slice(0, 40) + "\u201d: unticked the app's own extra tick: " + gone.join(", ").slice(0, 80));
        };
        // a text box: real keys the site's framework hears (deps.type: the shell's, the top page
        // only), else the page's own typing (a frame, a test)
        let real = null;
        if (op.op === "fill" && op.text && !choice && c.top && deps.type) {
          try { real = await deps.type(ref, String(op.text), { perChar: t.perChar, burst: t.burst }); } catch (e) { real = null; }
          took = real === true;
        }
        if (real === null && op.op === "fill" && op.text && !choice) {
          took = (await cjs(`window.TailorAutofill.typeVisibly(${q(ref)}, ${q(String(op.text))}, ${q({ perChar: t.perChar, burst: t.burst })})`, 8000)) === true;
        }
        // (2026-12-11, Lever's "Current location": emptied when left unless a suggestion was picked)
        // a box that offers suggestions as it is typed into: the one that says the answer, pressed
        let sgValue = "";
        // (2026-12-24, Smarsh on Lever: the list came only on the second try, its pick "Chicago, IL,
        // USA" was read back against the typed "Chicago, IL", and the box was emptied) the suggestion
        // pressed on EITHER try is what the box should hold: read after each one
        const readSuggest = async () => {
          if (!(op.op === "fill" && op.text && !choice)) return;
          const sg = await cjs(`window.TailorAutofill.suggestedFor ? window.TailorAutofill.suggestedFor(${q(ref)}) : null`, 2000);
          if (sg && sg.list) {
            if (sg.ok) sgValue = String(sg.value || "");
            else lastCheck = "its suggestion list: " + String(sg.why || "?");
            dbg("field \u201c" + String(name).slice(0, 40) + "\u201d: suggestion list, " + (sg.ok ? "picked \u201c" + String(sg.picked || "").slice(0, 40) + "\u201d" : String(sg.why || "?")));
          }
        };
        await readSuggest();
        if (op.op === "fill" && !choice && op.text) {
          usedOps = false;                               // a text box: its second way is the direct set
        } else if (wd) {
          took = await wdTry(wdBudget, false);
          usedOps = true;
        } else if (op.op === "check" && c.top && deps.tick && !keep.has(ref)) {
          // (2026-12-03, Tyson Foods) a checkbox pressed for real, its state read back; the page's
          // own tick is the second way
          let tr = null;
          // (2026-12-12, Walmart's SMS consent) an empty answer is a decline: left unticked, never pressed
          try { tr = await deps.tick(ref, !/^(no|false|off|unchecked|0|)$/i.test(answer.trim())); } catch (e) { tr = null; }
          took = !!(tr && tr.ok);
          if (tr && !tr.ok) lastCheck = "the box: " + String(tr.why || "?");
          usedOps = true;
        } else if (keep.has(ref)) {
          // a wrong answer already in it, the person's own material says otherwise: changed the way a
          // person changes it (the engine's own pick leaves a list that holds a value alone)
          await cjs(`window.TailorAutofill.correctChoice(${q(ref)}, ${q(answer)}, { budgetMs: ${Math.round(t.first)} })`, t.first + 2000);
          usedOps = true;
        } else if (!took && (op.op !== "fill" || choice || !(await cjs(`window.TailorAutofill.refHolds(${q(ref)})`, 2000)))) {
          await cjs(`window.TailorAutofill.applyOpsAsync(${q([op])}, { budgetMs: ${Math.round(t.first)} })`, t.first + 2000);
          usedOps = true;
        }
        await cjs("window.TailorAutofill.tidyMenus()", 4000);    // its list closed before the next field
        // the routine read its own pick back (the pill, still there, no error); else the read-back
        took = wd && took ? true : await verify();
        await undoExtra();
        t1ms = Date.now() - tf0;
        // (2026-12-03, Mass General Brigham: a Job Title the plan never read, in a section the walk
        // added, logged "did not take" after one try and the wrong parsed title reached Review) a
        // field the plan did not read gets its own key: its second try and its hand-over, never silence
        if (!took && !keyOf.has(ref)) keyOf.set(ref, String(name || "").replace(/\s+/g, " ").trim().toLowerCase() + "|" + ref);
        if (!took && keyOf.has(ref)) {
          const k = keyOf.get(ref);
          let n = (tries.get(k) || 0) + 1;
          tries.set(k, n);
          // try 2, inside the field's time and only once on the page: ANOTHER way, quietly (the
          // box is never emptied first, nothing flashes): a list's search or the keyboard; a radio's
          // option by its own words; a text box's value set directly when the first try only typed
          const room = t.field - (Date.now() - tf0);
          const second = op.op !== "fill" || choice ? "another" : "ops";
          // (2026-12-03, Capital One) the answer is not on the list, and the list has no "Other": a second
          // way would only search the same words again; the person's at once, with why
          const notListed = !!(wd && wdr && !wdr.ok && wdr.not_listed);
          if (notListed && n < MAX_TRIES) { n = MAX_TRIES; tries.set(k, n); }
          // (2026-12-14, The Home Depot's State: "American Samoa" taken for Illinois and it would not
          // come off; try 2 never ran, 0 ms) a Workday list's wrong pick is REPLACED by the second
          // try (the answer picked over it), with time of its own
          const replace = !!(wrong && wd);
          if (n < MAX_TRIES && (room >= 800 || replace) && second && (!wrong || replace)) {
            const ms = Math.round(replace ? Math.max(4000, Math.min(room, 8000)) : Math.min(room, 4000));
            // a text box: its whole value at once, still as real input the site hears (typed text,
            // not keys), else the page's own way; a typing that was cut is finished, never left
            let wd2 = false;
            if (second === "ops") {
              let whole = null;
              if (c.top && deps.type) { try { whole = await deps.type(ref, answer, { whole: true }); } catch (e) { whole = null; } }
              if (whole === null) await cjs(`window.TailorAutofill.setText(${q(ref)}, ${q(answer)})`, 3000);
              await readSuggest();
            }
            else if (wd) wd2 = await wdTry(Math.max(3000, ms), true);    // the other way in: its search, its own button
            else await cjs(`window.TailorAutofill.pickAnotherWay(${q(ref)}, ${q(answer)}, { budgetMs: ${ms} })`, ms + 2000);
            await cjs("window.TailorAutofill.tidyMenus()", 4000);
            took = wd2 ? true : await verify();
            await undoExtra();
            t2ms = Date.now() - tf0 - t1ms;
            if (!took) { n++; tries.set(k, n); }
          } else if (n < MAX_TRIES) { n = MAX_TRIES; tries.set(k, n); }   // no other way left (or a wrong pick that stuck): theirs
          // (2026-12-24, the owner) Maud's eyes: both tries failed, so ONE look at this box, at this
          // first fill only (eyes.js: a picture of the box, the answer the plan decided, a click or
          // the list's own search, read back). Never a second look, never a review pass after.
          if (!took && n >= MAX_TRIES && deps.eyes && c.top && !meant && !keep.has(ref)) {
            if (deps.field) { try { deps.field(name, ref, true); } catch (e) { /* never in the walk's way */ } }
            const ek = op.op === "check" ? "tick" : op.op === "fill" && !choice ? "text" : "list";
            let ey = null;
            try { ey = await deps.eyes(ref, { question: name, answer: wdMeant || answer, kind: ek }); } catch (e) { if (e === SUPERSEDED) throw e; ey = null; }
            if (ey && ey.looked) {
              took = !!ey.ok && (await verify());
              dbg("field \u201c" + String(name).slice(0, 40) + "\u201d: Maud looked (" + (ey.ms || 0) + "ms), " + (took ? "took" : "left, " + (ey.why || "?")));
              if (took) { out.looks = (out.looks || 0) + 1; out.eyes = (out.eyes || []).concat([{ label: name, ms: ey.ms || 0, ok: true }]); }
              else out.eyes = (out.eyes || []).concat([{ label: name, ms: ey.ms || 0, ok: false }]);
            }
          }
          if (!took) {
            missed = true;
            if (n >= MAX_TRIES) {
              // the person's now: outlined, with why and what the plan would have picked
              const note = handNote(op, answer);
              if (notListed) Object.assign(note, { why: String(wdr.why || "It isn't on their list") + ": pick the closest", why_code: "list", suggest: "", reason: "not_listed" });
              // (2026-12-03, Mass General Brigham: "Please pick Other Job Board here", and there was no
              // such choice) a Workday list's note suggests only a choice the list really showed
              if (wd && note.suggest) {
                const lastWords = String(answer).split(/\s+>\s+/).pop().trim().toLowerCase();
                const seen = ((wdr && wdr.labels) || []).map((x) => String(x).trim().toLowerCase());
                if (!seen.includes(lastWords)) note.suggest = "";
              }
              // (2026-12-14, Primerica) no row of the list is true: the row the engine would pick, named
              if (wd && wdr && !wdr.ok && wdr.suggest) note.suggest = String(wdr.suggest);
              // a text box that would not take the whole answer: no PART of it is left behind (a box
              // that holds the answer is never emptied, whatever the site's marks say)
              if (op.op === "fill" && !choice) {
                const holds = (await cjs(`window.TailorAutofill.textMatches(${q(ref)}, ${q(answer)})`, 2000)) === true;
                const any = String((await cjs(`window.TailorAutofill.readAnswer(${q(ref)})`, 2000)) || "");
                if (!holds && any) {
                  let cleared = null;
                  if (c.top && deps.type) { try { cleared = await deps.type(ref, "", {}); } catch (e) { cleared = null; } }
                  if (cleared === null) await cjs(`window.TailorAutofill.setText(${q(ref)}, "")`, 2000);
                }
              }
              // a wrong answer that could not be undone: said so, and it stays on the needs list until
              // the person changes it
              // (2026-12-14) it names the answer it meant: "I couldn't pick Illinois. Pick it here"
              if (wrong) {
                const meant = wdMeant || String(answer).split(/\s+>\s+/).pop().trim();
                Object.assign(note, meant && meant.length <= 60 ? { why: "I couldn't pick " + meant + ". Pick it here", why_code: "wrong", suggest: meant }
                                                              : { why: "I couldn't pick the right choice. Pick it here", why_code: "wrong", suggest: "" });
              }
              // an answer already in it that the person's material contradicts, and it would not change
              else if (keep.has(ref) && pre) { dbg("pre-filled \u201c" + String(name).slice(0, 50) + "\u201d: could not be corrected"); wrong = pre; Object.assign(note, { why: "This answer doesn't match your profile and I couldn't change it", why_code: "fix" }); }
              notes.set(k, note);
              await cjs(`window.TailorAutofill.flash(${q(ref)}, false)`, 2000);
              done.add(ref);
              asked.add(ref);
              await cjs(`window.TailorAutofill.noteNeeds(${q(ref)}, ${q(note)})`, 2000);
              // a box that shows the answer the site did not take stays on the list while the site marks it
              if (await cjs(`window.TailorAutofill.markNeeds(${q(ref)}, ${q(note.why_code === "list" ? note.suggest : "")}, ${q(wrong || "")}, ${siteRefused ? "true" : "false"})`, 3000)) {
                await pt("Needs you: " + name);
                out.needs.push(name);
                out.notes.push(Object.assign({ label: name }, note));
                here.left++; here.yours.push(name);
                await wait(t.needs);
              }
              dbg("field \u201c" + String(name).slice(0, 40) + "\u201d " + op.op + (op.op === "fill" && !choice ? (real !== null ? " (real keys)" : " (the page's own typing)") : "")
                  + ": try 1 " + t1ms + "ms, try 2 " + t2ms + "ms, handed over" + (lastCheck ? " (" + lastCheck + ")" : "") + ", " + (Date.now() - t0) + "ms in all");
              continue;
            }
          }
        }
        if (took) { out.filled++; secFilled(here); }
        // (2026-12-03) the way through a Workday list that worked, kept for this employer's site
        if (took && wd && !perEntry && wdr && wdr.ok && Array.isArray(wdr.path) && wdr.path.length && deps.savePath) {
          try { deps.savePath(name, wdr.path, intent.want); } catch (e) { /* never in the walk's way */ }
        }
        dbg("field \u201c" + String(name).slice(0, 40) + "\u201d " + op.op + (wd ? " (the Workday list" + (wdr && wdr.path && wdr.path.length ? ": " + wdr.path.join(" > ") + ", " + (wdr.how || "") : "") + ")" : "") + (op.op === "fill" && !choice ? (real !== null ? " (real keys)" : " (the page's own typing)") : "")
            + ": try 1 " + t1ms + "ms" + (t2ms ? ", try 2 " + t2ms + "ms" : "")
            + (took ? ", took" : missed ? ", handed over" : ", did not take") + ", " + (Date.now() - t0) + "ms in all");
      }
      await cjs(`window.TailorAutofill.flash(${q(ref)}, false)`, 2000);
      done.add(ref);
      if (keyOf.has(ref) && !missed) {
        walked.add(keyOf.get(ref));
        // what the walk left in it, so a later correction can tell its own value from the person's
        if (deps.values) { const v = await cjs(`window.TailorAutofill.readAnswer ? window.TailorAutofill.readAnswer(${q(ref)}) : ""`, 2000); if (typeof v === "string" && v) deps.values.set(keyOf.get(ref), v); }
      }
      out.walked++;
      const spent = Date.now() - t0;
      if (spent < t.min) await wait(t.min - spent);
    }
    // between rounds (the page read again, the plan) no field is in hand
    if (deps.field) { try { deps.field(null); } catch (e) { /* never in the walk's way */ } }
  }
  // (2026-12-31, JPMorgan on Oracle) the page's folded cards that miss a box (nextCard): each is
  // opened, filled from the profile's own entry like any other box, and saved with its own Save. One
  // that still misses a required box stays open: the end check names that box, and only one opens at a time.
  if (!deps.inside && live()) {
    const skip = [];
    const next = () => js(`window.TailorAutofill.nextCard ? window.TailorAutofill.nextCard(${q(deps.entries || {})}, ${q(skip)}) : null`, 4000);
    for (let n = 0; n < 12 && live(); n++) {
      let c = await next();
      // a section with no card yet: the site may still be reading the resume into it
      if (c && c.add && !c.k) { await deps.wait(2500); c = await next(); }
      if (!c || !c.ref) break;
      skip.push(c.key);
      const w = await js(`window.TailorAutofill.walkTo(${q(c.ref)})`, 3000);
      if (w && w.covered) return stopFor(w.covered);
      if (deps.field) { try { deps.field(c.label, c.ref, true); } catch (e) { /* never in the walk's way */ } }
      await js(`window.TailorAutofill.pointAt(${q(c.ref)}, ${q(c.label)})`, 3000);
      const o = await js(`window.TailorAutofill.openCard(${q(c.ref)}, ${q({ add: !!c.add, k: c.k })})`, 10000);
      if (!o || !o.ok) { dbg("card “" + String(c.label).slice(0, 50) + "”: " + ((o && o.why) || "it did not open")); continue; }
      const sub = await walkRun(Object.assign({}, deps, { inside: true, walked: new Set(), tries: new Map(), planLeft: new Set(), skipLeft: false }));
      out.filled += sub.filled; out.uploaded += sub.uploaded; out.cost += sub.cost; out.walked += sub.walked; out.looks = (out.looks || 0) + (sub.looks || 0);
      for (const k of ["needs", "notes", "files", "order"]) out[k] = out[k].concat(sub[k]);
      if (sub.eyes) out.eyes = (out.eyes || []).concat(sub.eyes);
      if (sub.modal) { out.modal = sub.modal; return out; }
      const sv = await js("window.TailorAutofill.saveCard()", 14000);
      dbg("card “" + String(c.label).slice(0, 50) + "”: " + (c.add ? "added, " : "") + "filled " + sub.filled + ", " + (sv && sv.ok ? "saved" : "not saved (" + ((sv && sv.why) || "no answer") + (sv && sv.left && sv.left.length ? ": " + sv.left.join(", ").slice(0, 80) : "") + ")"));
      if (!sv || !sv.ok) { if ((await js("window.TailorAutofill.cardRefs()", 3000) || []).length) break; }
    }
  }
  // a window the last field opened (the resume going in): the caller deals with it
  { const m = await modalNow(); if (m) return stopFor(m); }
  // the trail's last section ends. (2026-12-07, the owner: "checking your answers" is not useful,
  // and it hung for 8 hours on Google Careers) no "Checking your answers" step: the run's end line
  // (guideEnd, read-only) is what comes next, naming what is left for the person
  secEnd();
  // the walk is over: the pointer goes (a pointer left behind sits over the wrong field once the
  // page moves); the run's end puts it where the person acts (guideEnd)
  await js("window.TailorPointer && window.TailorPointer.hide()", 2000);
  await busy(0);
  out.frames = frames.length;
  if (!live()) out.superseded = true;
  return out;
}

// A plan's answer for one segment of a date, as that segment's number: a month 1-12 ("03",
// "March", "03/2026", "2026-03"), a year 1900-2099 (anywhere in the answer), a day 1-31. 0 when
// the answer is no such thing (a year planned into the Month box: "2026" would type "02").
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function segValue(part, text) {
  const t = String(text == null ? "" : text).trim();
  if (!t) return 0;
  const inRange = (n, lo, hi) => (n >= lo && n <= hi ? n : 0);
  if (part === "y") { const m = t.match(/\b(?:19|20)\d{2}\b/); return m ? Number(m[0]) : 0; }
  if (part === "d") {
    // (2026-12-03, the bench: CC-305's Date is today split Month / Day / Year; the plan says "12/03/2026")
    if (/^\d{1,2}$/.test(t)) return inRange(Number(t), 1, 31);
    let m = t.match(/^(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(?:19|20)\d{2}$/);          // MM/DD/YYYY
    if (m) return inRange(Number(m[2]), 1, 31);
    m = t.match(/^(?:19|20)\d{2}\s*[/.-]\s*\d{1,2}\s*[/.-]\s*(\d{1,2})$/);                 // YYYY-MM-DD
    if (m) return inRange(Number(m[1]), 1, 31);
    m = t.match(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i);  // March 3, 2026
    if (m) return inRange(Number(m[1]), 1, 31);
    return 0;
  }
  if (part !== "m") return 0;
  if (/^\d{1,2}$/.test(t)) return inRange(Number(t), 1, 12);
  const name = t.toLowerCase().match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?=\s|$|\d|,)/);
  if (name) return MONTHS.indexOf(name[1]) + 1;
  let m = t.match(/^(\d{1,2})\s*[/.-]\s*(?:\d{1,2}\s*[/.-]\s*)?(?:19|20)\d{2}$/);
  if (m) return inRange(Number(m[1]), 1, 12);
  m = t.match(/^(?:19|20)\d{2}\s*[/.-]\s*(\d{1,2})\b/);
  if (m) return inRange(Number(m[1]), 1, 12);
  return 0;
}
const dateWords = (w) => [w && w.m ? String(w.m).padStart(2, "0") : "", w && w.d ? String(w.d).padStart(2, "0") : "", w && w.y ? String(w.y) : ""].filter(Boolean).join("/");

// A handed-over field's note: why, in a few words, and the answer the plan would have given (a
// "Category > Choice" path said with an arrow), when there was one and it is short.
function handNote(op, answer) {
  const list = op.op !== "fill";
  const pretty = String(answer || "").split(/\s+>\s+/).map((x) => x.trim()).filter(Boolean).join(" \u2192 ");
  return { why: list ? "I couldn't work this list" : "I couldn't fill this box", why_code: list ? "list" : "box",
           suggest: pretty && pretty.length <= 60 ? pretty : "" };
}
// The trail's words in English (the app says them in the person's language: fill_trail.js).
function trailWords(tr) {
  if (tr.kind === "read") return tr.op === "done" ? "Read the page" : "Reading the page";
  if (tr.kind === "check") return tr.op === "done" ? "Checked your answers" : "Checking your answers";
  const name = String(tr.name || "") || (tr.page ? "Page " + tr.page : "This page");
  if (tr.op !== "done") return name;
  // (2026-12-03, the owner: never a bare count) which ones are the person's, by name
  const yours = (tr.yours || []).filter(Boolean);
  const bits = [];
  if (tr.filled) bits.push(tr.filled + " filled");
  if (yours.length) bits.push("yours: " + yours.join(", "));
  else if (tr.left) bits.push(tr.left + " for you");
  return name + (bits.length ? ": " + bits.join("; ") : "");
}

// ONE top-to-bottom order over the top page and its frames: a top-page field by its place on the
// page, a frame's field by the frame's place on the page plus the field's place in the frame. A
// frame the top page cannot place (not tagged) comes after the page, in its own order.
async function orderAll(js, ctxs, ctxOf, refs) {
  const keyed = [];
  for (const c of ctxs) {
    const mine = refs.filter((r) => ctxOf(r) === c);
    if (!mine.length) continue;
    const places = await c.js(`window.TailorAutofill.refPlaces(${q(mine)})`, 4000);
    let base = 0;
    if (!c.top) {
      const b = await js(`window.TailorAutofill.frameBox(${q(c.prefix)})`, 2000);
      base = b && Number.isFinite(b.abs) ? b.abs : 1e7;
    }
    for (const p of Array.isArray(places) ? places : []) keyed.push({ ref: p.ref, y: base + p.top, x: p.left || 0 });
  }
  keyed.sort((a, b) => (Math.abs(a.y - b.y) > 4 ? a.y - b.y : a.x - b.x));
  return keyed.map((k) => k.ref);
}

// Is a frame's field in the person's sight on the top page? true / false, or null when it cannot
// be told (the frame is not placed on the top page).
async function frameSight(js, c, ref) {
  const b = await js(`window.TailorAutofill.frameBox(${q(c.prefix)})`, 2000);
  const r = await c.js(`window.TailorAutofill.refRect(${q(ref)})`, 2000);
  if (!b || !r) return null;
  const top = b.top + r.top, bottom = b.top + r.bottom;
  return top >= 60 && bottom <= b.vh - 60 && r.top >= 0 && r.bottom <= b.height;
}
// Tell a frame which part of it the person sees on the top page (in the frame's own view), so its
// own "in view" (the walk, the needs-you Enter flow, Next / Previous) scrolls to a field the top
// page has scrolled away from. false when the frame cannot be placed on the top page.
async function syncSight(js, c) {
  const b = await js(`window.TailorAutofill.frameBox(${q(c.prefix)})`, 2000);
  if (!b) { await c.js("window.TailorAutofill.setSight(null)", 1500); return false; }
  const sight = { top: Math.max(0, -b.top), bottom: Math.max(0, Math.min(b.height, b.vh - b.top)) };
  await c.js(`window.TailorAutofill.setSight(${q(sight)})`, 1500);
  return true;
}
// A frame's field the person must see now (Next / Previous, the end of a run): when the top page
// has it out of sight, the top page scrolls so the field sits in the middle of the window.
async function bringIntoSight(js, c, ref) {
  if (!ref) return false;
  if ((await frameSight(js, c, ref)) !== false) return false;
  const b = await js(`window.TailorAutofill.frameBox(${q(c.prefix)})`, 2000);
  const r = await c.js(`window.TailorAutofill.refRect(${q(ref)})`, 2000);
  if (!b || !r) return false;
  const dy = Math.round(b.top + (r.top + r.bottom) / 2 - b.vh / 2);
  await js(`(window.scrollBy({ top: ${dy}, behavior: "instant" }), true)`, 2000);
  await syncSight(js, c);
  return true;
}
// Wait until the top page stops moving under a frame (a smooth scroll), 1.5 s at most.
async function settledFrame(js, c) {
  let last = null;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const b = await js(`window.TailorAutofill.frameBox(${q(c.prefix)})`, 2000);
    const tp = b ? Math.round(b.top) : null;
    if (last !== null && tp === last) return;
    last = tp;
  }
}

module.exports = {
  segValue, walk, TIMING, MAX_TRIES, fieldKey, handNote, trailWords, orderAll, syncSight, bringIntoSight, frameSight };

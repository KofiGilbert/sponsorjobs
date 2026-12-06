// Workday's nested list ("How Did You Hear About Us?": categories first, the choice under one of
// them) and the guided walk's retry rules, in a real headless Chromium on
// tests/fixtures/forms/workday_source_nested.html (an NVIDIA application, 2026-12-01). Run by
// tests/test_nested_prompt.py.
//   1. the form read gives the categories AND "Category > Choice" for two of them (the one the
//      saved answer points to first, and the one that holds it);
//   2. the engine's fill, the plan's op (a path or a choice's own name) and the brain's own pick
//      end on a choice under its category: "1 item selected", the list closed; the brain's pick
//      of a category alone is no answer and gives back that category's choices as paths;
//   3. the walk: a list whose pick never takes is tried at most twice on the page, then it is the
//      person's ("Needs you", outlined); a later walk of the page (memory wiped as by a reload)
//      never empties or refills the boxes an earlier walk filled.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", "..");
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}
const { chromium } = findPlaywright();
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const AGENT = fs.readFileSync(path.join(ROOT, "extension", "agent_view.js"), "utf8");
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const FIX = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "workday_source_nested.html");
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), (m || "") + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
const HEAR = /How Did You Hear/;

let browser;
async function open(query) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await page.goto(FIX + (query || ""));
  await page.evaluate(CORE);
  await page.evaluate(AGENT);
  return page;
}
const state = (p) => p.evaluate("({ value: fxValue(), said: fxSelectedText(), open: fxOpen(), opened: fxOpened() })");
async function sourceIndex(page) {
  const v = await page.evaluate("window.TailorAgent.view()");
  const ln = v.text.split("\n").find((l) => /<combobox\b/.test(l) && HEAR.test(l));
  assert(ln, v.text);
  return Number(/\[(\d+)\]/.exec(ln)[1]);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("the form read lists the categories and 'Category > Choice' for two of them", async () => {
  // nothing saved: the plan's default ("Job board") points to Job Board, read first
  let p = await open();
  let f = (await p.evaluate(() => window.TailorAutofill.extractFormAsync({ onlyEmpty: true }))).find((x) => HEAR.test(x.label));
  for (const c of ["Associations", "Event/Conference", "Job Board", "Social Media", "University", "Website"]) assert(f.options.includes(c), c + " " + JSON.stringify(f.options));
  assert(f.options.includes("Job Board > LinkedIn") && f.options.includes("Job Board > Other Job Board"), JSON.stringify(f.options));
  const cats = new Set(f.options.filter((o) => o.includes(" > ")).map((o) => o.split(" > ")[0]));
  assert(cats.size === 2, "two categories read " + JSON.stringify([...cats]));
  eq((await state(p)).open, false, "the list is closed after the read");
  eq((await state(p)).value, [], "the read picks nothing");
  await p.close();
  // a saved answer that sits under another category ("LinkedIn" under Social Media only): that one is read
  const cats2 = { "Associations": ["Professional Association"], "Job Board": ["Indeed", "Other Job Board"], "Social Media": ["Facebook", "LinkedIn"], "Website": ["Careers Site"] };
  p = await open("?cats=" + encodeURIComponent(JSON.stringify(cats2)));
  await p.evaluate(() => window.TailorAutofill.setHints({ hear_about_us: "LinkedIn" }));
  f = (await p.evaluate(() => window.TailorAutofill.extractFormAsync({ onlyEmpty: true }))).find((x) => HEAR.test(x.label));
  assert(f.options.includes("Social Media > LinkedIn"), JSON.stringify(f.options));
  assert(f.options.filter((o) => o.includes(" > ")).every((o) => /^(Social Media|Job Board|Associations) > /.test(o)), JSON.stringify(f.options));
  await p.close();
});

test("the engine's fill and the plan's ops end on a choice under its category: 1 item selected", async () => {
  // the engine's own fill, a saved answer that names a choice ("LinkedIn")
  let p = await open();
  let out = await p.evaluate(() => window.TailorAutofill.fillWidgets({ answers: { hear_about_us: "LinkedIn" } }));
  eq(out.filled, 1, "filled");
  let s = await state(p);
  eq(s.value, ["LinkedIn"]); eq(s.said, "1 item selected"); eq(s.open, false, "closed");
  await p.close();
  // a saved answer that names a category ("Job board"): that category's most generic choice
  p = await open();
  out = await p.evaluate(() => window.TailorAutofill.fillWidgets({ answers: { hear_about_us: "Job board" } }));
  s = await state(p);
  eq(s.value, ["Other Job Board"]); eq(s.said, "1 item selected"); eq(s.opened, ["Job Board"], "only its category opened");
  await p.close();
  // the plan's op: a path from the form read, and a choice's own name
  for (const text of ["Job Board > LinkedIn", "LinkedIn", "Social Media > YouTube"]) {
    p = await open();
    const f = (await p.evaluate(() => window.TailorAutofill.extractFormAsync({ onlyEmpty: true }))).find((x) => HEAR.test(x.label));
    const rep = await p.evaluate(([ref, t]) => window.TailorAutofill.applyOpsAsync([{ ref, op: "select", text: t, from: "library" }]), [f.ref, text]);
    eq(rep.filled, 1, text);
    s = await state(p);
    eq(s.value, [text.split(" > ").pop()], text); eq(s.said, "1 item selected", text); eq(s.open, false, text + " closed");
    await p.close();
  }
});

test("any nested list (not only how-did-you-hear): its paths are read and a path op takes", async () => {
  const p = await open("?label=" + encodeURIComponent("Which event did you meet us at?"));
  const f = (await p.evaluate(() => window.TailorAutofill.extractFormAsync({ onlyEmpty: true }))).find((x) => /Which event/.test(x.label));
  assert(f.options.includes("Associations > Professional Association") && f.options.includes("Event/Conference > GTC"), "the first two categories " + JSON.stringify(f.options));
  const rep = await p.evaluate((ref) => window.TailorAutofill.applyOpsAsync([{ ref, op: "select", text: "Event/Conference > GTC", from: "ai" }]), f.ref);
  eq(rep.filled, 1, JSON.stringify(rep));
  const s = await state(p);
  eq(s.value, ["GTC"]); eq(s.said, "1 item selected"); eq(s.open, false);
  eq(await p.evaluate(() => window.TailorAutofill.heardStats().picks), 0, "the how-did-you-hear pick never ran");
  await p.close();
});

test("the brain's pick: a category alone gives back its choices as paths; a path takes", async () => {
  const p = await open();
  const i = await sourceIndex(p);
  let r = await p.evaluate(`window.TailorAgent.act({op: "select", index: ${i}, option: "Job Board"})`);
  eq(r.ok, false, "a category is no answer");
  assert(/Job Board > LinkedIn/.test(r.note) && /Job Board > Other Job Board/.test(r.note), r.note);
  let s = await state(p);
  eq(s.value, []); eq(s.open, false, "the list is closed again (never left open on the category)");
  r = await p.evaluate(`window.TailorAgent.act({op: "select", index: ${i}, option: "Job Board > LinkedIn"})`);
  eq(r.ok, true, JSON.stringify(r));
  s = await state(p);
  eq(s.value, ["LinkedIn"]); eq(s.said, "1 item selected"); eq(s.open, false);
  await p.close();
  // the brain naming the choice itself, and the saved-answer route
  for (const ans of [false, true]) {
    const q = await open();
    const k = await sourceIndex(q);
    const rr = await q.evaluate(`window.TailorAgent.act({op: "select", index: ${k}, option: "Glassdoor", answer: ${ans}})`);
    eq(rr.ok, true, "answer=" + ans + " " + JSON.stringify(rr));
    eq((await state(q)).value, ["Glassdoor"]);
    await q.close();
  }
});

// ---- the walk ----------------------------------------------------------------------------------
async function walkOnce(page, mem, plans, source, said, listRe) {
  const js = (e) => page.evaluate(`(async () => (${e}))()`);
  return guided.walk({
    say: said ? (x) => said.push(x) : undefined,
    js, done: mem.done, asked: mem.asked, walked: mem.walked, tries: mem.tries, notes: mem.notes,
    plan: async (fields) => {
      plans.push(fields.map((f) => f.label));
      const want = { "First Name": "Avery", "Last Name": "Example" };
      const ops = [], left = [];
      for (const f of fields) {
        const lab = String(f.label || "").replace(/\s*\*\s*$/, "");
        if (want[lab]) ops.push({ ref: f.ref, op: "fill", text: want[lab] });
        else if ((listRe || HEAR).test(lab)) ops.push({ ref: f.ref, op: "select", text: source });
        else left.push({ ref: f.ref, label: f.label });
      }
      return { ok: true, ops, left, cost: 0 };
    },
    upload: async () => ({ n: 0, seen: [] }),
    wait: () => Promise.resolve(),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
}
const freshMem = (m) => ({ done: new Set(), asked: new Set(), walked: m ? m.walked : new Set(), tries: m ? m.tries : new Map(), notes: m ? m.notes : new Map() });

test("the walk picks the choice under its category", async () => {
  const p = await open();
  await p.evaluate(POINTER);
  const out = await walkOnce(p, freshMem(), [], "Job Board > LinkedIn");
  eq(await p.evaluate("fxNames()"), ["Avery", "Example"]);
  const s = await state(p);
  eq(s.value, ["LinkedIn"]); eq(s.said, "1 item selected"); eq(s.open, false);
  eq(out.needs, [], "nothing left for the person");
  await p.close();
});

// (a list that is not how-did-you-hear, answered by one choice's own name: its search is the second
// way; how-did-you-hear and any "Category > Choice" path never use the search, test_readback.js)
test("the walk: the first way fails, the second (the list's search) takes it; nothing emptied, the page not refilled", async () => {
  const p = await open("?browsedead=1&label=" + encodeURIComponent("Which event did you meet us at?"));
  await p.evaluate(POINTER);
  const plans = [], said = [];
  const mem = freshMem();
  const t0 = Date.now();
  const out = await walkOnce(p, mem, plans, "GTC", said, /Which event/);
  const s = await state(p);
  eq(s.value, ["GTC"], "picked by the second way"); eq(s.said, "1 item selected"); eq(s.open, false, "closed");
  assert((await p.evaluate("fxSearches()")) >= 1, "the second way searched the list");
  eq(await p.evaluate("fxNames()"), ["Avery", "Example"], "the names stand");
  eq(await p.evaluate("fxClears()"), 0, "no box was ever emptied");
  eq(plans.length, 1, "the page was planned (and filled) once, never again for one field");
  eq(out.needs, [], "nothing left for the person"); eq(out.notes, []);
  eq(out.filled, 3, "three filled " + JSON.stringify(out));
  eq(mem.tries.get(guided.fieldKey({ label: "Which event did you meet us at?", type: "select" })), 1, "one failed try counted");
  assert(Date.now() - t0 < 25000, "inside the walk's time");
  // the trail: read, the page's section, check; never a line per field
  const tr = said.filter((x) => x.trail).map((x) => x.trail.op + " " + x.trail.kind + (x.trail.name ? " " + x.trail.name : ""));
  // the page's one heading over every field is its name, not a section: the trail says the page
  eq(tr, ["step read", "done read", "step section", "done section", "step check"], "the trail");
  const done = said.find((x) => x.trail && x.trail.op === "done" && x.trail.kind === "section");
  eq([done.trail.filled, done.trail.left, done.message], [3, 0, "This page: 3 filled"]);
  assert(!said.some((x) => x.guide), "no per-field lines");
  await p.close();
});

test("the walk: both ways fail inside about 10 s, then it is the person's with why and a suggestion; nothing else touched", async () => {
  const p = await open("?dead=1");
  await p.evaluate(POINTER);
  const plans = [];
  let mem = freshMem();
  const t0 = Date.now();
  let out = await walkOnce(p, mem, plans, "Job Board > LinkedIn");
  const took = Date.now() - t0;
  eq(await p.evaluate("fxNames()"), ["Avery", "Example"]);
  const edits1 = await p.evaluate("fxEdits()");
  eq(await p.evaluate("fxClears()"), 0, "no box emptied");
  eq(await p.evaluate("fxSearchText()"), "", "the second way's search words were taken out again");
  const clicks1 = (await p.evaluate("fxLeafClicks()")).length;
  assert(clicks1 >= 2, "both ways tried a pick " + clicks1);
  assert(took < 16000, "the list's two tries stay near 10 s (" + took + " ms for the whole page)");
  eq(plans.length, 1, "never a refill of the page");
  eq(out.needs.length, 1, "the person's now " + JSON.stringify(out));
  assert(HEAR.test(out.needs[0]), out.needs[0]);
  eq(out.notes.map((n) => [n.why, n.why_code, n.suggest]), [["I couldn't work this list", "list", "Job Board \u2192 LinkedIn"]]);
  eq(mem.tries.get(guided.fieldKey({ label: "How Did You Hear About Us?", type: "select" })), 2, "two tries counted");
  // the needs list carries the note (the needs line reads it)
  const needs = await p.evaluate("window.TailorAutofill.needsList()");
  eq(needs.length, 1, "outlined " + JSON.stringify(needs));
  const end = await p.evaluate("window.TailorAutofill.guideEnd()");
  eq([end.where, end.why, end.why_code, end.suggest], ["needs", "I couldn't work this list", "list", "Job Board \u2192 LinkedIn"], JSON.stringify(end));
  eq(await p.evaluate("fxValue()"), [], "never picked for them");
  // a later walk of the page (memory wiped as a reload wipes it): nothing tried, nothing touched,
  // and the note is still on the needs item
  await p.evaluate("window.TailorAutofill.clearNeeds()");
  mem = freshMem(mem);
  out = await walkOnce(p, mem, plans, "Job Board > LinkedIn");
  eq((await p.evaluate("fxLeafClicks()")).length, clicks1, "no third try");
  eq(await p.evaluate("fxEdits()"), edits1, "the names untouched");
  assert(!plans[1] || !plans[1].some((l) => /First Name|Last Name/.test(l)), "filled boxes not planned again " + JSON.stringify(plans[1]));
  eq(out.walked, 0, "nothing walked");
  eq(out.needs.length, 1, "still the person's");
  const end2 = await p.evaluate("window.TailorAutofill.guideEnd()");
  eq([end2.why, end2.suggest], ["I couldn't work this list", "Job Board \u2192 LinkedIn"], "the note again");
  eq((await state(p)).open, false, "no list left open");
  await p.close();
});

test("after a real reload the emptied boxes are filled again (once), the failed list is not tried a third time", async () => {
  const p = await open("?dead=1");
  await p.evaluate(POINTER);
  let mem = freshMem();
  await walkOnce(p, mem, [], "Job Board > LinkedIn");                     // both tries: the person's
  await p.reload();
  await p.evaluate(CORE); await p.evaluate(AGENT); await p.evaluate(POINTER);
  mem = freshMem(mem);
  const out = await walkOnce(p, mem, [], "Job Board > LinkedIn");
  eq(await p.evaluate("fxNames()"), ["Avery", "Example"], "the site's emptied boxes are filled");
  eq(await p.evaluate("fxLeafClicks()"), [], "the list was not tried again after the reload");
  eq(out.needs.length, 1, "it is outlined for the person " + JSON.stringify(out.needs));
  const end = await p.evaluate("window.TailorAutofill.guideEnd()");
  eq(end.suggest, "Job Board \u2192 LinkedIn", "the note survives the reload " + JSON.stringify(end));
  await p.close();
});

// The plan has no answer for the list (it leaves it); the person's saved how-did-you-hear may.
async function walkPlanLeaves(page, mem, hint) {
  await page.evaluate((h) => window.TailorAutofill.setHints({ hear_about_us: h }), hint || "");
  const js = (e) => page.evaluate(`(async () => (${e}))()`);
  return guided.walk({
    js, done: mem.done, asked: mem.asked, walked: mem.walked, tries: mem.tries, notes: mem.notes,
    plan: async (fields) => {
      const ops = [], left = [];
      for (const f of fields) {
        const lab = String(f.label || "").replace(/\s*\*\s*$/, "");
        if (lab === "First Name") ops.push({ ref: f.ref, op: "fill", text: "Avery" });
        else if (lab === "Last Name") ops.push({ ref: f.ref, op: "fill", text: "Example" });
        else left.push({ ref: f.ref, label: f.label });
      }
      return { ok: true, ops, left, cost: 0 };
    },
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
}

// U.S. Bank's prompt, as seen live (2026-12-02): nine first-level choices, the list opens only from
// the field's own promptSearchButton. The categories here are single choices (the second level
// was not captured); "Job Boards" is what the plan's common sense gives (autoapply/planner.py).
const USB = { "Campus Recruiting": null, "Conference/Recruiting Event/Webinar": null, "Contact By U.S. Bank Recruiter": null,
              "Contractors": null, "Internal": null, "Job Boards": null, "Print/Broadcast": null,
              "Professional Networking Group": null, "Referral": null };
const usb = (extra) => "?btnonly=1&cats=" + encodeURIComponent(JSON.stringify(USB)) + (extra || "");

test("U.S. Bank's prompt: the form read opens it from its own search button and reads its nine choices", async () => {
  const p = await open(usb());
  const f = (await p.evaluate(() => window.TailorAutofill.extractFormAsync({ onlyEmpty: true }))).find((x) => HEAR.test(x.label));
  for (const c of Object.keys(USB)) assert(f.options.includes(c), c + " " + JSON.stringify(f.options));
  eq((await state(p)).open, false, "closed after the read");
  await p.close();
});

test("U.S. Bank's prompt: the plan's common-sense answer takes on the first try (filled, not handed over)", async () => {
  const p = await open(usb());
  await p.evaluate(POINTER);
  const mem = freshMem();
  const out = await walkOnce(p, mem, [], "Job Boards");
  const s = await state(p);
  eq(s.value, ["Job Boards"]); eq(s.said, "1 item selected"); eq(s.open, false);
  eq(out.needs, [], "nothing for the person"); eq(out.notes, [], "not handed over");
  await p.close();
});

test("U.S. Bank's prompt that refuses both tries: handed over with the honest note naming the answer", async () => {
  const p = await open(usb("&dead=1"));
  await p.evaluate(POINTER);
  const mem = freshMem();
  const out = await walkOnce(p, mem, [], "Job Boards");
  eq(mem.tries.get(guided.fieldKey({ label: "How Did You Hear About Us?", type: "select" })), 2, "two tries");
  assert((await p.evaluate("fxLeafClicks()")).length >= 1, "it really tried");
  eq(out.notes.map((n) => [n.why, n.why_code, n.suggest]), [["I couldn't work this list", "list", "Job Boards"]], JSON.stringify(out.notes));
  const end = await p.evaluate("window.TailorAutofill.guideEnd()");
  eq([end.where, end.why, end.suggest], ["needs", "I couldn't work this list", "Job Boards"], JSON.stringify(end));
  eq(await p.evaluate("fxNames()"), ["Avery", "Example"], "the rest stands");
  await p.close();
});

test("a list the plan left is never handed over by its type: outlined, no note (the finish may still answer it)", async () => {
  const p = await open();
  await p.evaluate(POINTER);
  const mem = freshMem();
  const out = await walkPlanLeaves(p, mem, "");
  eq(await p.evaluate("fxLeafClicks()"), [], "the walk did not try it (no answer)");
  eq(out.notes, [], "no hand-over note");
  eq(out.needs.length, 1, "outlined for now");
  await p.close();
});

test("the keyboard way: a list whose clicks never take is answered with the arrow keys and Enter", async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  await page.setContent(`<label for="c">Preferred office</label>
    <input id="c" role="combobox" aria-expanded="false" aria-controls="lb" aria-autocomplete="none" readonly>
    <ul id="lb" role="listbox" hidden><li role="option" id="o1">Austin</li><li role="option" id="o2">Boston</li><li role="option" id="o3">Chicago</li></ul>
    <script>
      const c = document.getElementById("c"), lb = document.getElementById("lb"); let at = -1;
      const opts = () => [...lb.querySelectorAll("[role=option]")];
      const open = () => { lb.hidden = false; c.setAttribute("aria-expanded", "true"); };
      c.addEventListener("click", open);
      c.addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown") { open(); at = Math.min(at + 1, opts().length - 1); c.setAttribute("aria-activedescendant", opts()[at].id); }
        if (e.key === "Enter" && at >= 0) { c.value = opts()[at].textContent; lb.hidden = true; c.setAttribute("aria-expanded", "false"); }
        if (e.key === "Escape") { lb.hidden = true; c.setAttribute("aria-expanded", "false"); }
      });
      // a mouse pick never takes on this list
    </script>`);
  await page.evaluate(CORE);
  const f = (await page.evaluate(() => window.TailorAutofill.extractForm({}))).find((x) => /Preferred office/.test(x.label));
  assert(f, "the field is read");
  const r = await page.evaluate((ref) => window.TailorAutofill.pickAnotherWay(ref, "Boston", { budgetMs: 4000 }), f.ref);
  eq(r.ok, true, JSON.stringify(r));
  eq(await page.evaluate("document.getElementById('c').value"), "Boston");
  // a box that holds an answer is never touched again
  const r2 = await page.evaluate((ref) => window.TailorAutofill.pickAnotherWay(ref, "Chicago", { budgetMs: 2000 }), f.ref);
  eq([r2.ok, r2.how], [true, "held"]);
  eq(await page.evaluate("document.getElementById('c').value"), "Boston", "left as it was");
  await page.close();
});

(async () => {
  browser = await chromium.launch();
  let passed = 0, failed = 0;
  const only = process.argv[2];
  try {
    for (const t of tests) {
      if (only && !t.name.includes(only)) continue;
      try { await t.fn(); passed++; console.log("ok   " + t.name); }
      catch (e) { failed++; console.log("FAIL " + t.name + "\n     " + String(e && e.stack || e).split("\n").slice(0, 6).join("\n     ")); }
    }
  } finally { await browser.close(); }
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

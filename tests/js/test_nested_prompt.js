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
async function walkOnce(page, mem, plans, source) {
  const js = (e) => page.evaluate(`(async () => (${e}))()`);
  return guided.walk({
    js, done: mem.done, asked: mem.asked, walked: mem.walked, tries: mem.tries,
    plan: async (fields) => {
      plans.push(fields.map((f) => f.label));
      const want = { "First Name": "Avery", "Last Name": "Example" };
      const ops = [], left = [];
      for (const f of fields) {
        const lab = String(f.label || "").replace(/\s*\*\s*$/, "");
        if (want[lab]) ops.push({ ref: f.ref, op: "fill", text: want[lab] });
        else if (HEAR.test(lab)) ops.push({ ref: f.ref, op: "select", text: source });
        else left.push({ ref: f.ref, label: f.label });
      }
      return { ok: true, ops, left, cost: 0 };
    },
    upload: async () => ({ n: 0, seen: [] }),
    wait: () => Promise.resolve(),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
}
const freshMem = (m) => ({ done: new Set(), asked: new Set(), walked: m ? m.walked : new Set(), tries: m ? m.tries : new Map() });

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

test("the walk: a pick that never takes is tried at most twice, then it is the person's; filled boxes are never reset", async () => {
  const p = await open("?dead=1");
  await p.evaluate(POINTER);
  const plans = [];
  // walk 1: the names are typed, the list's pick does not take (try 1 of 2): not yet the person's
  let mem = freshMem();
  let out = await walkOnce(p, mem, plans, "Job Board > LinkedIn");
  eq(await p.evaluate("fxNames()"), ["Avery", "Example"]);
  const edits1 = await p.evaluate("fxEdits()");
  const clicks1 = (await p.evaluate("fxLeafClicks()")).length;
  assert(clicks1 >= 1, "the pick was tried");
  eq(out.needs, [], "one failed try is not yet the person's");
  eq(mem.tries.get(guided.fieldKey({ label: "How Did You Hear About Us?", type: "select" })), 1, "one try counted");
  // walk 2, the page's memory wiped as a reload wipes it (done, asked), what the walks did kept:
  // the names are left exactly as they are (not planned again, not emptied, not retyped), the
  // list gets its second and last try and becomes the person's
  mem = freshMem(mem);
  out = await walkOnce(p, mem, plans, "Job Board > LinkedIn");
  eq(await p.evaluate("fxNames()"), ["Avery", "Example"], "the names are still there");
  eq(await p.evaluate("fxEdits()"), edits1, "no box was emptied or typed into again");
  assert(!plans[1].some((l) => /First Name|Last Name/.test(l)), "the filled boxes were not planned again " + JSON.stringify(plans[1]));
  eq(out.needs.length, 1, "the list is the person's now " + JSON.stringify(out));
  assert(HEAR.test(out.needs[0]), out.needs[0]);
  const needs = await p.evaluate("window.TailorAutofill.needsList()");
  eq(needs.length, 1, "outlined for the person " + JSON.stringify(needs));
  // walk 3 (the agent's next step): nothing is tried again, nothing is touched
  const clicks2 = (await p.evaluate("fxLeafClicks()")).length;
  mem = freshMem(mem);
  out = await walkOnce(p, mem, plans, "Job Board > LinkedIn");
  eq((await p.evaluate("fxLeafClicks()")).length, clicks2, "no third try");
  eq(await p.evaluate("fxEdits()"), edits1, "still untouched");
  eq(out.walked, 0, "nothing walked");
  eq((await state(p)).open, false, "no list left open");
  await p.close();
});

test("after a real reload the emptied boxes are filled again (once), the failed list is not tried a third time", async () => {
  const p = await open("?dead=1");
  await p.evaluate(POINTER);
  let mem = freshMem();
  await walkOnce(p, mem, [], "Job Board > LinkedIn");
  await walkOnce(p, freshMem(mem), [], "Job Board > LinkedIn");            // the second try: the person's
  await p.reload();
  await p.evaluate(CORE); await p.evaluate(AGENT); await p.evaluate(POINTER);
  mem = freshMem(mem);
  const out = await walkOnce(p, mem, [], "Job Board > LinkedIn");
  eq(await p.evaluate("fxNames()"), ["Avery", "Example"], "the site's emptied boxes are filled");
  eq(await p.evaluate("fxLeafClicks()"), [], "the list was not tried again after the reload");
  eq(out.needs.length, 1, "it is outlined for the person " + JSON.stringify(out.needs));
  await p.close();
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

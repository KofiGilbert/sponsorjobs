// The read-back (2026-12-02, U.S. Bank's Workday, live: the walk left "Yes" on "Have you previously
// worked ... for U.S. Bank?" while its log said "took"; the person never worked there). After every
// try the field's answer is read back as the person sees it and compared with the answer meant; a
// wrong one is undone (the meant one picked, else cleared), never left. Real headless Chromium on
// tests/fixtures/forms/workday_radio.html and workday_source_nested.html. Run by tests/test_readback.py.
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
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const RADIO = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "workday_radio.html");
const NESTED = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "workday_source_nested.html");
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), (m || "") + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
const PREV = /previously worked/i, HEAR = /How Did You Hear/;

let browser;
async function open(url) {
  const p = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await p.goto(url);
  await p.evaluate(CORE);
  await p.evaluate(POINTER);
  return p;
}
const mem = () => ({ done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() });
function walk(p, m, answers, from) {
  const js = (e) => p.evaluate(`(async () => (${e}))()`);
  return guided.walk({
    js, done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
    plan: async (fields) => {
      const ops = [], left = [];
      for (const f of fields) {
        const hit = Object.entries(answers).find(([re]) => new RegExp(re, "i").test(f.label));
        if (hit) ops.push({ ref: f.ref, op: f.type === "text" ? "fill" : "select", text: hit[1], from: from || "profile" });
        else left.push({ ref: f.ref, label: f.label });
      }
      return { ok: true, ops, left, cost: 0 };
    },
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test("a Workday radio: the script's flip does not take, the option's own words do; Yes is never set", async () => {
  const p = await open(RADIO);
  const m = mem();
  const out = await walk(p, m, { "previously worked": "No", "^City$": "Austin" });
  eq(await p.evaluate("fxState()"), "No", "the answer meant");
  eq(await p.evaluate("fxHistory()"), ["No"], "never Yes, not even for a moment");
  eq(out.needs, [], "nothing for the person");
  assert([...m.values.values()].some((v) => /^no$/i.test(v)), "the walk's own value is kept for later corrections " + JSON.stringify([...m.values]));
  await p.close();
});

test("a radio whose 'No' words pick 'Yes' (a naive try's wrong answer): read back, undone, handed over honestly", async () => {
  const p = await open(RADIO + "?mislabel=1");
  const m = mem();
  const out = await walk(p, m, { "previously worked": "No" });
  eq(await p.evaluate("fxState()"), null, "the wrong Yes was taken back off the form");
  assert((await p.evaluate("fxHistory()")).includes("Yes"), "the wrong pick did happen (and was undone)");
  eq(out.notes.map((n) => [n.why_code, n.suggest]), [["list", "No"]], "handed over with the answer meant " + JSON.stringify(out.notes));
  eq(out.needs.length, 1, "outlined for the person");
  await p.close();
});

test("a wrong answer that cannot be undone: said so, and the field stays on the needs list though it is filled", async () => {
  const p = await open(RADIO + "?mislabel=1&stuck=1");
  const m = mem();
  const out = await walk(p, m, { "previously worked": "No" });
  eq(await p.evaluate("fxState()"), "Yes", "the page would not let it go");
  eq(out.notes.map((n) => [n.why_code, n.suggest]), [["wrong", "No"]], JSON.stringify(out.notes));
  eq((await p.evaluate("window.TailorAutofill.needsList()")).length, 1, "still on the needs list");
  const end = await p.evaluate("window.TailorAutofill.guideEnd()");
  eq([end.where, end.why_code, end.suggest], ["needs", "wrong", "No"], JSON.stringify(end));
  // the person picks No themselves: it leaves the list
  await p.evaluate("fxSet('No')");
  eq((await p.evaluate("window.TailorAutofill.needsList()")).length, 0, "answered by the person");
  await p.close();
});

test("the read-back itself: a radio's chosen words, compared with the answer meant", async () => {
  const p = await open(RADIO);
  const f = (await p.evaluate(() => window.TailorAutofill.extractForm({}))).find((x) => PREV.test(x.label));
  await p.evaluate("fxSet('Yes')");
  eq(await p.evaluate((r) => window.TailorAutofill.answerMatches(r, "No"), f.ref), { ok: false, actual: "yes" });
  const u = await p.evaluate((r) => window.TailorAutofill.undoAnswer(r, "No"), f.ref);
  eq(u.state, "fixed", JSON.stringify(u));
  eq(await p.evaluate("fxState()"), "No");
  await p.close();
});

test("a saved draft's answer: kept when the plan only guesses, corrected when the person's own material says otherwise", async () => {
  // the draft says Yes; common sense alone never changes it
  let p = await open(RADIO);
  await p.evaluate("fxSet('Yes')");
  await walk(p, mem(), { "previously worked": "No" }, "common_sense");
  eq(await p.evaluate("fxState()"), "Yes", "left as the draft has it");
  await p.close();
  // the profile says No: the draft's Yes is corrected, read back
  p = await open(RADIO);
  await p.evaluate("fxSet('Yes')");
  const out = await walk(p, mem(), { "previously worked": "No" }, "profile");
  eq(await p.evaluate("fxState()"), "No", "corrected from the person's own material");
  eq(out.needs, [], "nothing for the person");
  await p.close();
});

// ---- Workday's how-did-you-hear prompt, two levels (U.S. Bank: Job Boards -> the kind of board) ----
const USB = { "Campus Recruiting": null, "Internal": null, "Job Boards": ["LinkedIn", "Indeed", "Glassdoor", "ZipRecruiter", "Other"],
              "Referral": null };
const usb = (extra) => NESTED + "?btnonly=1&cats=" + encodeURIComponent(JSON.stringify(USB)) + (extra || "");
const state = (p) => p.evaluate("({ value: fxValue(), said: fxSelectedText(), open: fxOpen() })");

for (const [answer, want] of [["Job Boards > Other", "Other"], ["Job Boards > LinkedIn", "LinkedIn"], ["Job Boards", "Other"]]) {
  test(`the prompt: "${answer}" ends on the pill "${want}" and the read-back accepts it`, async () => {
    const p = await open(usb());
    const m = mem();
    const out = await walk(p, m, { "how did you hear": answer, "^First Name$": "Avery", "^Last Name$": "Example" });
    const s = await state(p);
    eq(s.value, [want], answer); eq(s.said, "1 item selected"); eq(s.open, false);
    eq(out.needs, [], "nothing for the person"); eq(out.notes, [], "not handed over");
    await p.close();
  });
}

test("the person's draft pick on the prompt ('Career Builder') is never replaced by a common-sense guess", async () => {
  const cats = Object.assign({}, USB, { "Career Builder": null });
  const p = await open(NESTED + "?btnonly=1&cats=" + encodeURIComponent(JSON.stringify(cats)));
  const f = (await p.evaluate(() => window.TailorAutofill.extractFormAsync({ onlyEmpty: true }))).find((x) => HEAR.test(x.label));
  await p.evaluate((r) => window.TailorAutofill.applyOpsAsync([{ ref: r, op: "select", text: "Career Builder" }]), f.ref);
  eq((await state(p)).value, ["Career Builder"], "the draft's pick");
  const clicks = (await p.evaluate("fxLeafClicks()")).length;
  await walk(p, mem(), { "how did you hear": "Job Boards > Other" }, "common_sense");
  eq((await state(p)).value, ["Career Builder"], "kept");
  eq((await p.evaluate("fxLeafClicks()")).length, clicks, "never touched");
  await p.close();
});

test("a prompt pick that lands on the wrong pill is taken out again with its own delete", async () => {
  const p = await open(usb());
  const f = (await p.evaluate(() => window.TailorAutofill.extractFormAsync({ onlyEmpty: true }))).find((x) => HEAR.test(x.label));
  // the wrong choice in it ("Indeed" when LinkedIn was meant)
  await p.evaluate((r) => window.TailorAutofill.applyOpsAsync([{ ref: r, op: "select", text: "Job Boards > Indeed" }]), f.ref);
  eq((await state(p)).value, ["Indeed"]);
  eq((await p.evaluate((r) => window.TailorAutofill.answerMatches(r, "Job Boards > LinkedIn"), f.ref)).ok, false);
  const u = await p.evaluate((r) => window.TailorAutofill.undoAnswer(r, "Job Boards > LinkedIn"), f.ref);
  eq(u.state, "cleared", JSON.stringify(u));
  eq((await state(p)).value, [], "the wrong pill is gone");
  await p.close();
});

test("a pick that never takes on the prompt: no wrong pill is ever left, and it is handed over", async () => {
  const p = await open(usb("&dead=1"));
  const m = mem();
  const out = await walk(p, m, { "how did you hear": "Job Boards > Other" });
  eq((await state(p)).value, [], "nothing left on it");
  eq(out.notes.map((n) => [n.why, n.suggest]), [["I couldn't work this list", "Job Boards → Other"]], JSON.stringify(out.notes));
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

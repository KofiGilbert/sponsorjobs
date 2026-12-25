// (2026-12-24, SmartRecruiters' screening page, Allegis) A question whose words are SLOTTED into its
// label (tests/fixtures/forms/sr_screening.html): the engine reads the question, the plan can answer
// it, and the list's choice is picked. Before, the label read as an aria-hidden "*" only and the three
// questions (work authorization, sponsorship, how did you hear) were never seen by the walk.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", "..");
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found");
}
const { chromium } = findPlaywright();
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };
(async () => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage();
    await p.goto("file://" + path.join(ROOT, "tests", "fixtures", "forms", "sr_screening.html"));
    await p.evaluate(CORE);
    const f = await p.evaluate("window.TailorAutofill.extractFormAsync({})");
    const labels = f.map((x) => x.label);
    assert(labels.includes("Are you legally authorized to work in the United States?"), "work authorization read: " + JSON.stringify(labels));
    assert(labels.includes("How did you hear about the job opportunity?"), "the source question read: " + JSON.stringify(labels));
    assert(f.filter((x) => !/specify/.test(x.label)).every((x) => x.required), "required from aria-required");
    // (2026-12-24) each "please specify" box sits right after the question above it on the page,
    // though the plain boxes are read before the lists
    const at = (re) => labels.findIndex((l) => re.test(l));
    const spec = f.map((x, i) => [x, i]).filter(([x]) => /specify/.test(x.label)).map(([, i]) => i);
    assert(spec.length === 2 && spec[0] === at(/legally authorized/) + 1 && spec[1] === at(/hear about/) + 1,
           "specify boxes after their questions: " + JSON.stringify(labels));
    const src = f.find((x) => /hear about/.test(x.label));
    assert(src.options.includes("Other") && src.options.length === 11, "its choices read: " + JSON.stringify(src.options));
    assert(await p.evaluate("window.TailorAutofill.isHeardLabel('How did you hear about the job opportunity?')"), "a how-did-you-hear question");
    const ops = [{ ref: f[0].ref, op: "select", text: "Yes" }, { ref: src.ref, op: "select", text: "Other" }];
    await p.evaluate(`window.TailorAutofill.applyOpsAsync(${JSON.stringify(ops)})`);
    await p.waitForTimeout(300);
    const v = await p.evaluate("window.fxValues()");
    assert(v.q1 === "Yes" && v.q3 === "Other", "picked: " + JSON.stringify(v));
    // a plain label with no slot reads as before
    await p.setContent(`<form><label for=a>First name <span aria-hidden="true">*</span></label><input id=a></form>`);
    await p.evaluate(CORE);
    const g = await p.evaluate("window.TailorAutofill.extractForm({})");
    assert(g.length === 1 && g[0].label === "First name", "plain label: " + JSON.stringify(g));
    console.log(JSON.stringify({ ok: true, labels }));
  } finally { await b.close(); }
})().catch((e) => { console.error(e.message || e); process.exit(1); });

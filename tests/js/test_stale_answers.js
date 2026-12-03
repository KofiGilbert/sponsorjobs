// What the site kept from earlier applications (2026-12-03, Amazon's applicant flow, live): the form
// came pre-filled from Kofi's earlier Amazon applications and the run kept, unflagged, "Address line
// 2: APT 1735B" (an old address), "Are you currently a student? Yes" (his last school ended Dec
// 2025), and "Area(s) of study: N/A" (his profile: Business Analytics). Real headless Chromium,
// the real engine and the real walk (shell-electron/guided.js). Run by tests/test_stale_answers.py.
//   1. TailorAutofill.staleAnswers: a pre-filled answer the profile contradicts is corrected from
//      the profile when it clearly answers it, else named to the person; nothing when they agree;
//   2. the walk: the student answer and the area of study corrected and read back, the unit number
//      left as it is and handed to the person with why ("the site kept an old answer").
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
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };

const FORM = `<!doctype html><html><body><form>
  <h2>Contact information</h2>
  <label for="a1">Address line 1</label><input id="a1" name="a1" value="5035 S East End Ave">
  <label for="a2">Address line 2</label><input id="a2" name="a2" value="APT 1735B">
  <h2>Education</h2>
  <fieldset><legend>Are you currently a student?</legend>
    <label><input type="radio" name="stu" value="Yes" checked> Yes</label>
    <label><input type="radio" name="stu" value="No"> No</label></fieldset>
  <label for="st">Area(s) of study</label><input id="st" name="st" value="N/A">
  <label for="gpa">GPA</label><input id="gpa" name="gpa" value="3.8">
  <button type="button">Save and continue</button>
</form></body></html>`;
const FACTS = {
  education: [{ school: "DePaul University", degree: "MBA - Business Analytics (STEM)", field: "Business Analytics", end: { m: 12, y: 2025 }, current: false }],
  fields: { street: "5035 S East End Ave", address: "5035 S East End Ave, Chicago, IL 60615" },
  today: "2026-12-03",
};

(async () => {
  const browser = await chromium.launch({ headless: true });
  const open = async () => { const p = await browser.newPage({ viewport: { width: 1000, height: 900 } }); await p.setContent(FORM); await p.evaluate(CORE); return p; };
  try {
    // ---- 1. the engine's reading -----------------------------------------------------------------
    {
      const p = await open();
      const got = await p.evaluate((f) => window.TailorAutofill.staleAnswers(f), FACTS);
      const by = (re) => got.find((o) => re.test(o.label));
      const stu = by(/currently a student/i), study = by(/area\(s\) of study/i), unit = by(/address line 2/i);
      assert(stu && stu.op === "select" && stu.text === "No" && stu.fix && stu.from === "profile", "the student answer corrected to No " + JSON.stringify(got));
      assert(study && study.op === "fill" && study.text === "Business Analytics" && study.fix, "N/A becomes the profile's field " + JSON.stringify(got));
      assert(unit && unit.op === "clear" && unit.stale === "APT 1735B", "the whole saved address has no unit: emptied " + JSON.stringify(got));
      // only a street saved: the profile does not say, so it is named to the person
      const part = await p.evaluate((f) => window.TailorAutofill.staleAnswers(f), Object.assign({}, FACTS, { fields: { street: "5035 S East End Ave" } }));
      const u2 = part.find((o) => /address line 2/i.test(o.label));
      assert(u2 && u2.op === "stale", "named when the profile does not say " + JSON.stringify(part));
      assert(!by(/address line 1/i) && !by(/gpa/i), "what agrees, or what the profile does not speak to, is left alone " + JSON.stringify(got));
      // still a student (the school ends next year), the unit in the saved address: nothing
      const agree = await p.evaluate((f) => window.TailorAutofill.staleAnswers(f), Object.assign({}, FACTS, {
        education: [{ school: "DePaul University", field: "Business Analytics", end: { m: 6, y: 2027 } }],
        fields: { street: "5035 S East End Ave", address: "5035 S East End Ave Apt 1735B, Chicago" } }));
      assert(!agree.some((o) => /student|address line 2/i.test(o.label)), "nothing stale when the profile agrees " + JSON.stringify(agree));
      // no schools in the profile: the student answer is not the app's to change
      const none = await p.evaluate((f) => window.TailorAutofill.staleAnswers(f), Object.assign({}, FACTS, { education: [] }));
      assert(!none.some((o) => /student|study/i.test(o.label)), "no profile answer, no correction " + JSON.stringify(none));
      await p.close();
    }
    // ---- 2. the walk ---------------------------------------------------------------------------------
    {
      const p = await open();
      const logs = [];
      const m = { done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() };
      const out = await guided.walk({
        js: (e) => p.evaluate(`(async () => (${e}))()`), done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
        plan: async (fields) => ({ ok: true, ops: [], left: fields.map((f) => ({ ref: f.ref, label: f.label })), cost: 0 }),
        extraPlan: async () => p.evaluate(`window.TailorAutofill.historyPlan(${JSON.stringify(Object.assign({ history: [] }, FACTS))})`),
        upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(),
        debug: (l) => logs.push(l),
        timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
      });
      const why = "\n" + logs.join("\n");
      const st = await p.evaluate(() => ({ a2: document.getElementById("a2").value, st: document.getElementById("st").value,
        stu: (document.querySelector("input[name=stu]:checked") || {}).value || "" }));
      assert(st.stu === "No", "the student answer corrected: " + JSON.stringify(st) + why);
      assert(st.st === "Business Analytics", "the area of study from the profile: " + JSON.stringify(st) + why);
      assert(st.a2 === "", "the old unit number emptied (the whole saved address has none): " + JSON.stringify(st) + why);
      assert(!out.needs.some((n) => /address line 2/i.test(n)), "and not handed over " + JSON.stringify(out.needs) + why);
      await p.close();
    }
  } finally { await browser.close(); }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });

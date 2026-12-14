// Thermo Fisher's questionnaire on Phenom (live 2026-12-12): one <fieldset> around the whole questionnaire,
// its <legend> the form's internal name ("REC_Thermo Fisher_US_External_Application_Questionnaire"),
// and a group of boxes with no name whose question is the row's own control-label. Every box was read
// as "REC_..._Questionnaire: Cuba", so the citizenship rule never saw the question. Real headless
// Chromium. Run by tests/test_group_question_row.py.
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
const assert = (c, m) => { if (!c) throw new Error(m); };
const ID = "jsqData.REC_Thermo Fisher_US_External_Application_Questionnaire";
const box = (o, i) => `<div class="checkbox"><label><span><input type="checkbox" class="checkbox-control" id="${ID}.e_${i}" aria-label="${o}" value="Q-6-${i}"></span>${o}</label></div>`;
const deepRadio = (g, v, t) => `<div class="relative mb-3"><div class="relative z-10"><div class="flex flex-col"><label for="${g}-${v}"><div class="w-[20px]"><input id="${g}-${v}" class="opacity-0" type="radio" value="${v}" name="${g}"></div><span>${t}</span></label></div></div></div>`;
// Walmart (live 2026-12-13): a role=radiogroup named by aria-labelledby, each option seven boxes deep
const WALMART = `<div class="question-container"><div><div class="flex flex-col gap-4" role="radiogroup" aria-labelledby="q1-group-label" aria-required="true">
  <div id="q1-group-label"><div><div class="font-bold"><span>Have you ever worked for Walmart or Sam's Club?</span><span>*</span></div><div><div><span></span></div></div></div></div>
  <div class="flex flex-col">${deepRadio("q1", "a", "No")}${deepRadio("q1", "b", "Yes, I'm a current associate")}</div></div></div></div>`;
const PAGE = `<!doctype html><body>${WALMART}<form><fieldset id="jsqData" aria-labelledby="jsqData__title">
 <fieldset id="${ID}" aria-labelledby="${ID}__title"><legend id="${ID}__title" role="heading">REC_Thermo Fisher_US_External_Application_Questionnaire</legend>
  <div class="row form-group field"><label class="control-label" for="${ID}.a">Are you at least 18 years of age?*</label>
   <select id="${ID}.a"><option>Please Select</option><option>Yes</option><option>No</option></select></div>
  <div class="row form-group field"><label class="col-md-5 control-label" for="${ID}.e">Please indicate which, if any, where you are a citizen.*</label>
   <div class="checkboxes" id="${ID}.e">${["Cuba", "Syria", "North Korea", "Iran", "Sudan", "None of these"].map(box).join("")}</div></div>
  <div class="row form-group field"><label class="control-label" for="${ID}.f">Are you subject to any agreement that may limit your ability to work for us?*</label>
   <select id="${ID}.f"><option>Please Select</option><option>Yes</option><option>No</option></select></div>
 </fieldset></fieldset></form>
 <fieldset><legend>Please check one of the boxes below:</legend>
  <label><input type="checkbox" name="dis" value="1"> Yes, I have a disability</label>
  <label><input type="checkbox" name="dis" value="2"> No, I do not have a disability</label>
  <label><input type="checkbox" name="dis" value="3"> I do not want to answer</label></fieldset>
 <fieldset><legend>Work authorization</legend><label><input type="radio" name="wa" value="y"> Yes</label><label><input type="radio" name="wa" value="n"> No</label>
  <label>If no, please explain <input type="text" name="wa_x"></label></fieldset>
</body>`;

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    await page.addScriptTag({ content: CORE });
    const labels = await page.evaluate(() => window.TailorAutofill.extractForm({}).map((f) => f.label));
    const cit = labels.filter((l) => /citizen/.test(l));
    assert(cit.length === 6, "all six boxes under the row's own question: " + JSON.stringify(labels));
    assert(cit.every((l) => /^Please indicate which, if any, where you are a citizen\.\*?: /.test(l)), "the question, not the form's name: " + JSON.stringify(cit));
    assert(!labels.some((l) => /REC_Thermo/.test(l)), "the questionnaire's legend names no field: " + JSON.stringify(labels));
    // a legend that asks only this group's question still names it (CC-305, a radio group with an Other box)
    assert(labels.some((l) => /^Please check one of the boxes below:: I do not want to answer/.test(l)), "CC-305 keeps its legend: " + JSON.stringify(labels));
    assert(labels.some((l) => /^Work authorization/.test(l)), "a radio group with its explain box keeps its legend: " + JSON.stringify(labels));
    assert(labels.some((l) => /^Have you ever worked for Walmart or Sam's Club\?/.test(l)), "a radiogroup's aria-labelledby names the question: " + JSON.stringify(labels));
    console.log("ok");
  } finally { await browser.close(); }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

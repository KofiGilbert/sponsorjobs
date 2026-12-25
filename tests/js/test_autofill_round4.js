// Autofill round 4 (2026-12-25, the 30-job re-run). Run by tests/test_autofill_round4.py.
//   1. PayPal (Eightfold): an invisible reCAPTCHA (a 0 x 0 frame, its [data-sitekey] holder, the
//      corner badge) is no wall; a visible "I'm not a robot" box still is (wall_check.js).
//   2. Ashby's Yes/No buttons and city box, Workable's dropdowns: required the way their pages say
//      it (a CSS-module "_required_" class, a "*" in its own span, a hidden <input required>), so an
//      empty one is named in the hand-back; the city box is named by its question, not its help line.
//   3. PayPal's "Data Privacy Agreement" window: pressed under the standing yes to a site's
//      required terms (agent.js acceptStandingTerms), never without it, and never asked about.
//   4. LiveRamp (Ashby): a place that is not the person's city is never their address.
//   6. Outreach (Lever) / BioMarin (Jobvite): a press the app itself made is never the person's
//      Submit, so a filled, unsent form is never marked Applied.
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
const ROOT = path.join(__dirname, "..", "..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-r4-"));
process.env.TMPDIR = TMP;
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}
const { chromium } = findPlaywright();
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const VIEW = fs.readFileSync(path.join(ROOT, "extension", "agent_view.js"), "utf8");
const { WALL_JS } = require(path.join(ROOT, "shell-electron", "wall_check.js"));
const sentDetect = require(path.join(ROOT, "shell-electron", "sent_detect.js"));
const { sentVerdict } = require(path.join(ROOT, "shell-electron", "sent_watch.js"));
const { createAgent } = require(path.join(ROOT, "shell-electron", "agent.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };

async function wallTests(browser) {
  const p = await browser.newPage();
  // PayPal's page: the invisible kind only (a 0 x 0 frame, the holder, the badge)
  await p.setContent(`<form><label for="fn">First Name*</label><input id="fn" required>
    <div class="recaptcha-holder" data-sitekey="6Lc-x" data-size="invisible" style="width:0;height:0"></div>
    <iframe src="https://www.google.com/recaptcha/enterprise/anchor?k=x&size=invisible" style="width:0;height:0;border:0"></iframe>
    <iframe src="https://www.google.com/recaptcha/api2/bframe?k=x" style="position:absolute;top:-10000px;width:400px;height:580px"></iframe>
    <div class="grecaptcha-badge" style="width:256px;height:60px;position:fixed;bottom:14px;right:0">
      <iframe src="https://www.google.com/recaptcha/api2/anchor?k=x&size=invisible" style="width:256px;height:60px"></iframe></div>
  </form>`);
  const inv = await p.evaluate(WALL_JS);
  assert(inv === "", "an invisible reCAPTCHA is no wall: " + JSON.stringify(inv));
  // a real "I'm not a robot" box (304 x 78)
  await p.setContent(`<form><label for="fn">First Name*</label><input id="fn" required>
    <div class="g-recaptcha" data-sitekey="6Lc-y"><div style="width:304px;height:78px">
      <iframe src="https://www.google.com/recaptcha/api2/anchor?k=y&size=normal" style="width:304px;height:78px;border:0"></iframe></div></div></form>`);
  assert((await p.evaluate(WALL_JS)) === "captcha", "a visible captcha is still a wall");
  // a sign-in gate still is
  await p.setContent(`<form><h2>Sign in</h2><input type="email"><input type="password"></form>`);
  assert((await p.evaluate(WALL_JS)) === "login", "a sign-in page is still a wall");
  await p.close();
}

// The real pages' markup (jobs.ashbyhq.com, apply.workable.com, read 2026-12-25), trimmed.
const ASHBY = `<form>
  <div class="_fieldEntry_1jxsh_28 ashby-application-form-field-entry">
    <label class="_heading_f7cvd_52 _required_f7cvd_91 _label_1jxsh_42 ashby-application-form-question-title" for="c1">What city are you currently located in? (MANDATORY)</label>
    <div class="_description_1jxsh_48 ashby-application-form-question-description"><p>If you do not provide the city you are currently based in, your application may be automatically rejected.</p></div>
    <div class="_inputContainer_6x934_28"><input id="city" class="_input_6x934_28 ashby-application-form-input-autocomplete" placeholder="Start typing..." aria-autocomplete="list" aria-expanded="false" aria-haspopup="listbox" role="combobox" value=""><button type="button">v</button></div>
  </div>
  <div class="_fieldEntry_1jxsh_28 ashby-application-form-field-entry">
    <label class="_heading_f7cvd_52 _required_f7cvd_91 _label_1jxsh_42 ashby-application-form-question-title" for="y1">4 days in office expectation</label>
    <div class="_description_1jxsh_48 ashby-application-form-question-description"><p>This is a hybrid role, working out of our Boston, MA office 4 days per week.</p></div>
    <div role="group" id="office" class="_container_1svni_28 _yesno_1jxsh_149 ashby-application-form-input-yesno">
      <button class="_option_1svni_32 ashby-application-form-input-yesno-option" type="button" aria-pressed="false" data-option="yes">Yes</button>
      <button class="_option_1svni_32 ashby-application-form-input-yesno-option" type="button" aria-pressed="false" data-option="no">No</button>
      <input type="checkbox" class="_input_1svni_78" tabindex="-1" name="y1" style="display:none"></div>
  </div>
  <div class="_fieldEntry_1jxsh_28 ashby-application-form-field-entry">
    <label class="_heading_f7cvd_52 _label_1jxsh_42 ashby-application-form-question-title" for="y2">Were you referred?</label>
    <div role="group" id="referred" class="_container_1svni_28 _yesno_1jxsh_149 ashby-application-form-input-yesno">
      <button class="_option_1svni_32" type="button" aria-pressed="false">Yes</button>
      <button class="_option_1svni_32" type="button" aria-pressed="false">No</button>
      <input type="checkbox" tabindex="-1" name="y2" style="position:absolute;opacity:0;width:1px;height:1px"></div>
  </div>
</form>`;
const WORKABLE = `<form>
  <div class="styles--3IYUq"><div class="styles--3aPac"><span class="styles--1-9tY"><span class="styles--33eUF"><strong class="styles--2kqW6">*</strong></span>
    <span><span class="styles--QTMDv" id="CA_26353_label"><strong>Do you have any relatives currently working for TMEIC Corporation?</strong></span></span></span>
    <div data-ui="CA_26353" data-input-type="select"><label class="styles--2bW8g"><div data-role="illustrated-input"><div>
      <input id="input_CA_26353_input" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="CA_26353_label" placeholder="Select an option…" type="text" value="" readonly="true"></div></div></label>
      <input name="CA_26353" required="" tabindex="-1" aria-hidden="true" value="" style="position:absolute;opacity:0;width:1px;height:1px"></div></div></div>
  <div class="styles--3IYUq"><label class="styles--3aPac"><span><span id="CA_26354_label"><strong>Relative Details</strong></span><span> (Optional)</span></span>
    <div data-role="illustrated-input"><div><textarea aria-required="false" id="CA_26354" name="CA_26354" aria-labelledby="CA_26354_label"></textarea></div></div></label></div>
  <div class="styles--3IYUq"><div class="styles--3aPac"><span><span id="CA_9_label"><strong>Preferred office</strong></span><span> (Optional)</span></span>
    <div data-ui="CA_9" data-input-type="select"><label><div><input id="input_CA_9_input" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="CA_9_label" type="text" value="" readonly="true"></div></label>
      <input name="CA_9" tabindex="-1" aria-hidden="true" value="" style="position:absolute;opacity:0;width:1px;height:1px"></div></div></div>
</form>`;

async function requiredTests(browser) {
  const p = await browser.newPage();
  await p.setContent(ASHBY);
  await p.evaluate(CORE);
  const a = await p.evaluate(() => window.TailorAutofill.extractForm().filter((f) => f.widget).map((f) => ({ label: f.label, required: !!f.required, type: f.type })));
  const city = a.find((f) => /city/i.test(f.label));
  assert(city && /^What city are you currently located in/.test(city.label), "the city box is named by its question: " + JSON.stringify(a));
  assert(city.required, "Ashby's city box is required: " + JSON.stringify(city));
  const office = a.find((f) => /4 days in office/.test(f.label));
  assert(office && office.required && office.type === "radio", "Ashby's Yes/No is required: " + JSON.stringify(a));
  const ref = a.find((f) => /referred/i.test(f.label));
  assert(ref && !ref.required, "an Ashby Yes/No with no required mark stays optional: " + JSON.stringify(ref));
  // the hidden checkbox Ashby keeps beside its Yes/No buttons is not a second field; the buttons
  // are a choice, read back by the one pressed
  const all = await p.evaluate(() => window.TailorAutofill.extractForm().map((f) => ({ label: f.label, type: f.type, ref: f.ref })));
  assert(!all.some((f) => f.type === "checkbox" && /4 days in office/.test(f.label)), "no mirror checkbox: " + JSON.stringify(all));
  const g = all.find((f) => f.type === "radio" && /4 days in office/.test(f.label));
  const kind = await p.evaluate((ref) => { const T = window.TailorAutofill; return T.needsKind(T.findRef(ref)); }, g.ref);
  assert(kind === "choice", "the Yes/No group is a choice, not a text line: " + kind);
  // the end check names the empty required Yes/No, and not once it is pressed
  const before = await p.evaluate(() => window.TailorAutofill.verifyAndMark().items);
  assert(before.some((x) => /4 days in office/.test(x)), "the end check names the empty required Yes/No: " + JSON.stringify(before));
  await p.evaluate(() => { document.querySelector("#office button").setAttribute("aria-pressed", "true"); });
  const after = await p.evaluate(() => window.TailorAutofill.verifyAndMark().items);
  assert(!after.some((x) => /4 days in office/.test(x)), "a pressed Yes is not named at the end: " + JSON.stringify(after));
  assert(await p.evaluate((ref) => window.TailorAutofill.refHolds(ref), g.ref), "the pressed Yes reads back as held");
  assert(await p.evaluate((ref) => { const T = window.TailorAutofill; return T.filledNow(T.findRef(ref)); }, g.ref), "a pressed Yes is not named as the person's");
  await p.setContent(WORKABLE);
  await p.evaluate(CORE);
  const w = await p.evaluate(() => window.TailorAutofill.extractForm().map((f) => ({ label: f.label, required: !!f.required, widget: f.widget || "" })));
  const rel = w.find((f) => /relatives/i.test(f.label) && f.widget);
  assert(rel && rel.required, "Workable's dropdown with its '*' and hidden required box is required: " + JSON.stringify(w));
  const off = w.find((f) => /Preferred office/.test(f.label));
  assert(off && !off.required, "Workable's optional dropdown stays optional: " + JSON.stringify(off));
  const det = w.find((f) => /Relative Details/.test(f.label));
  assert(det && !det.required, "the optional box beside it stays optional: " + JSON.stringify(det));
  // the end check names it too: its box is read-only by design, never "not for a person"
  const end = await p.evaluate(() => window.TailorAutofill.verifyAndMark().items);
  assert(end.some((x) => /relatives/i.test(x)), "the end check names Workable's empty required dropdown: " + JSON.stringify(end));
  assert(!end.some((x) => /Preferred office/.test(x)), "never the optional one: " + JSON.stringify(end));
  await p.close();
}

async function placeTests(browser) {
  const p = await browser.newPage();
  await p.setContent(`<form>
    <label for="ad">Address</label><select id="ad"><option></option><option>East End, Cayman Islands</option><option>Chicago, Illinois, United States</option></select>
    <label for="lo">Current location</label><select id="lo"><option></option><option>Chicago, IL, USA</option><option>East Chicago, IN, USA</option></select>
  </form>`);
  await p.evaluate(CORE);
  const r = await p.evaluate(() => {
    const T = window.TailorAutofill;
    const fs = T.extractForm();
    const ref = (l) => fs.find((f) => f.label === l).ref;
    const pick = (id, i) => { const s = document.getElementById(id); s.selectedIndex = i; };
    const want = "5035 S East End Ave, Chicago, IL 60615";
    pick("ad", 1); const cayman = T.answerMatches(ref("Address"), want).ok;
    pick("ad", 2); const chicago = T.answerMatches(ref("Address"), want).ok;
    pick("lo", 1); const loc = T.answerMatches(ref("Current location"), "Chicago, IL").ok;
    return { cayman, chicago, loc };
  });
  assert(r.cayman === false, "East End, Cayman Islands is never 5035 S East End Ave, Chicago");
  assert(r.loc === true, "Chicago, IL, USA is still Chicago, IL: " + JSON.stringify(r));
  await p.close();
}

function sentTests() {
  let t = 1_000_000;
  const now = () => t;
  sentDetect.resetDriving();
  const fired = [];
  const d = sentDetect.createDetector({ now, onFire: (x) => fired.push(x), appPress: sentDetect.drivenAt });
  d.arm({ recordId: 7, startUrl: "https://jobs.lever.co/outreach/abc", fillUrl: "https://jobs.lever.co/outreach/abc/apply" });
  // the walk presses "APPLY FOR THIS JOB" through the DevTools protocol (main.js notes each Input
  // command as a span); the page notes that press as trusted
  const end1 = sentDetect.appInput(t + 2000);
  end1(t + 2080);
  t += 2040;
  d.signal({ kind: "probe", url: "https://jobs.lever.co/outreach/abc/apply", clickAt: t, filledAtClick: 0, filledNow: 9, fieldsNow: 12 });
  t += 3500;
  // a thank-you marker (a hidden success line) and a post: nothing fires, nothing is Applied
  d.signal({ kind: "page", how: "marker", pageUrl: "https://jobs.lever.co/outreach/abc/apply" });
  d.signal({ kind: "network", method: "POST", url: "https://jobs.lever.co/outreach/abc/apply", status: 200, type: "XHR" });
  assert(!fired.length && !d.state().clicked, "a press the app made is never the person's Submit: " + JSON.stringify(d.state()));
  // the person's own press (no Input command of the app's around it): the same signals now fire,
  // even while the app is still at work elsewhere on the page a few seconds earlier
  t += 10_000;
  d.signal({ kind: "probe", url: "https://jobs.lever.co/outreach/abc/apply", clickAt: t, filledAtClick: 9, filledNow: 9, fieldsNow: 12 });
  t += 1000;
  d.signal({ kind: "page", how: "marker", pageUrl: "https://jobs.lever.co/outreach/abc/thanks" });
  assert(fired.length === 1, "the person's own Submit and the thank-you page still mark it sent");
  // the spans: a press inside one, or a moment around it, is the app's; one still running counts
  sentDetect.resetDriving();
  sentDetect.appInput(6400)(6450);
  assert(sentDetect.drivenAt(6430) && sentDetect.drivenAt(6600), "inside the app's press, or a moment after");
  assert(!sentDetect.drivenAt(9000) && !sentDetect.drivenAt(5000), "well apart from it, the person's");
  sentDetect.appInput(20000);
  assert(sentDetect.drivenAt(20500), "a command not answered yet still counts");
  assert(!sentDetect.drivenAt(40000), "but not forever");
  sentDetect.resetDriving();
  sentDetect.appInput(6400)(6450);
  // the Ready to send watch (sent_watch.js): the same rule
  const probe = { url: "https://jobs.lever.co/outreach/abc/apply", success: true, clickedAt: 6500 };
  assert(sentVerdict(probe, { host: "jobs.lever.co", since: 5000, now: 8000, appPress: sentDetect.drivenAt }) === null,
    "the Ready to send watch never counts the app's own press");
  assert(sentVerdict(Object.assign({}, probe, { clickedAt: 9500 }), { host: "jobs.lever.co", since: 5000, now: 10000, appPress: sentDetect.drivenAt }),
    "and still counts the person's");
  sentDetect.resetDriving();
}

// PayPal's window: Eightfold's "Data Privacy Agreement" with Cancel and I Agree.
const PAYPAL = `<form><label for="fn">First Name*</label><input id="fn" required></form>
  <div role="dialog" aria-modal="true" aria-labelledby="dpa-t" style="position:fixed;top:80px;left:80px;width:520px;height:240px;background:#fff;border:1px solid #888">
    <h2 id="dpa-t">Data Privacy Agreement</h2>
    <p>I have read the PayPal Privacy Statement and acknowledge the terms and conditions</p>
    <button type="button" id="cancel" onclick="window.__cancel=1">Cancel</button>
    <button type="button" id="agree" onclick="window.__agreed=1;this.closest('[role=dialog]').remove()">I Agree</button>
  </div>`;
async function termsTests(browser) {
  const runWith = async (decision) => {
    const p = await browser.newPage();
    await p.setContent(PAYPAL);
    const posts = [];
    const wc = {
      getURL: () => "https://paypal.eightfold.ai/careers/apply?pid=1",
      isDestroyed: () => false, on: () => {}, removeListener: () => {}, session: null,
      executeJavaScript: (expr) => p.evaluate(expr),
    };
    const agent = createAgent({
      noPolling: true, getPane: () => ({ webContents: wc }), openInPane: () => {}, waitPaneLoad: async () => {},
      autofillCore: () => CORE, agentViewSource: () => VIEW, pointerSource: () => "", sendProgress: () => {},
      acquireDebugger: () => null, frames: {}, runAutoApplyOnPane: async () => ({ ok: true }),
      applyDecision: async () => ({ fill: true }), isNewPage: () => false, attachResume: async () => false,
      getApp: async () => ({ hosts: [] }),
      postApp: async (path, body) => {
        posts.push({ path, body });
        if (path === "/api/autoapply/agent/terms") return body && body.check_only ? { ok: true, decision, via: "always" } : { ok: true, decision: "accept", via: "once" };
        return { ok: true };
      },
    });
    const r = await agent.acceptStandingTerms(wc, 26, "PayPal");
    const page = await p.evaluate(() => ({ agreed: !!window.__agreed, cancel: !!window.__cancel, up: !!document.querySelector("[role=dialog]") }));
    await p.close();
    return { r, page, posts };
  };
  const yes = await runWith("accept");
  assert(yes.r && yes.r.accepted === 1 && yes.page.agreed && !yes.page.cancel && !yes.page.up,
    "under the standing yes the window's own I Agree is pressed: " + JSON.stringify({ r: yes.r, page: yes.page }));
  assert(yes.posts.some((x) => x.path === "/api/autoapply/agent/terms/accepted"), "and the acceptance is recorded");
  const no = await runWith("ask");
  assert(no.r && !no.r.accepted && !no.page.agreed && no.page.up, "without it nothing is pressed: " + JSON.stringify({ r: no.r, page: no.page }));
  assert(no.posts.filter((x) => x.path === "/api/autoapply/agent/terms").every((x) => x.body && x.body.check_only),
    "and nothing is asked from Autofill: " + JSON.stringify(no.posts.map((x) => x.path)));
}

(async () => {
  const browser = await chromium.launch();
  try {
    await wallTests(browser);
    await requiredTests(browser);
    await placeTests(browser);
    sentTests();
    await termsTests(browser);
  } finally { await browser.close(); }
  console.log("ok");
})().catch((e) => { console.error(e); process.exit(1); });

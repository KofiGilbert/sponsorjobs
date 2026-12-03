// The page's side of the person's turn (2026-12-03, Mass General Brigham on Workday), in real
// headless Chromium with real keys and presses (Playwright's, as trusted as the person's):
//   personActive: the person's own keys or presses in the last 5 s, or the caret in a box they put
//     it in; the app's own presses (their times passed in) never count as the person's;
//   stepNumber / pageProbe: Workday's "current step 3 of 5", the confirmation page;
//   reviewReadOnly: a Review step with no box to answer is read only; a step with boxes is not.
// Run by tests/test_person_turn.py.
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
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), (m || "") + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));

const STEP = (n, name) => `<ol><li data-automation-id="progressBarActiveStep"><span>current step ${n} of 5</span><span data-automation-id="progressBarStepLabel">${name}</span></li></ol>`;
const EXPERIENCE = `<!doctype html><html><body>${STEP(3, "My Experience")}
  <h2>My Experience</h2>
  <div data-automation-id="formField-jobTitle"><label for="t">Job Title</label><input id="t" value="Product and Operations Analyst"></div>
  <div data-automation-id="formField-company"><label for="c">Company</label><input id="c" value="Viva Technologies Ghana"></div>
  <p id="txt">Some words to click on</p>
  <button data-automation-id="pageFooterNextButton">Save and Continue</button></body></html>`;
const REVIEW = `<!doctype html><html><body>${STEP(5, "Review")}
  <h2>Review</h2><h3>My Experience</h3><div>Job Title</div><div>Product and Operations Analyst</div>
  <button data-automation-id="pageFooterNextButton">Submit</button></body></html>`;
const DONE = `<!doctype html><html><body><h1>Application Submitted</h1><p>Thank you for applying. We have received your application.</p></body></html>`;

let browser;
async function open(html) {
  const p = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await p.setContent(html);
  await p.evaluate(CORE);
  return p;
}
const center = async (p, sel) => { const b = await p.locator(sel).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
const active = (p, app, o) => p.evaluate(([a, oo]) => window.TailorAutofill.personActive(a, oo), [app || [], o || {}]);

(async () => {
  browser = await chromium.launch({ headless: true });
  try {
    // ---- personActive -----------------------------------------------------------------------------
    {
      const p = await open(EXPERIENCE);
      let a = await active(p);
      assert(!a.active, "nobody yet " + JSON.stringify(a));
      // the app's own press (its time passed in, as the shell's debugger marks it): never the person's
      const t0 = await p.evaluate(() => Date.now());
      const at = await center(p, "#txt");
      await p.mouse.click(at.x, at.y);
      const t1 = await p.evaluate(() => Date.now());
      a = await active(p, [t0, t1]);
      assert(!a.active, "the app's own press is not the person " + JSON.stringify(a));
      // the person's press on the page: theirs for the next 5 s
      a = await active(p, []);
      assert(a.active && a.why === "pressing", "the person's press " + JSON.stringify(a));
      a = await active(p, [], { recentMs: 1 });
      await new Promise((r) => setTimeout(r, 5));
      a = await active(p, [], { recentMs: 1 });
      assert(!a.active, "a press long ago, the caret in no box: not working on it " + JSON.stringify(a));
      // they click into the title box and type: typing; then, after a pause, the caret in their box still counts
      const tb = await center(p, "#t");
      await p.mouse.click(tb.x, tb.y);
      await p.keyboard.type("x");
      a = await active(p, []);
      assert(a.active && a.why === "typing", "typing " + JSON.stringify(a));
      await new Promise((r) => setTimeout(r, 5));
      a = await active(p, [], { recentMs: 1 });
      assert(a.active && a.why === "in-box", "the caret in the box they put it in " + JSON.stringify(a));
      // the app put the caret in a box (its own press): not the person's box
      const p2 = await open(EXPERIENCE);
      const s0 = await p2.evaluate(() => Date.now());
      const cb = await center(p2, "#c");
      await p2.mouse.click(cb.x, cb.y);
      await p2.keyboard.type("y");
      const s1 = await p2.evaluate(() => Date.now());
      await new Promise((r) => setTimeout(r, 5));
      a = await active(p2, [s0, s1], { recentMs: 1 });
      assert(!a.active, "a box the app typed in is not the person's " + JSON.stringify(a));
      // stepNumber / reviewReadOnly / pageProbe on a step with boxes
      assert(await p.evaluate(() => window.TailorAutofill.stepNumber()) === 3, "step 3");
      const rv = await p.evaluate(() => window.TailorAutofill.reviewReadOnly());
      assert(!rv.review && rv.boxes >= 2, "My Experience is not read only " + JSON.stringify(rv));
      const pr = await p.evaluate(() => window.TailorAutofill.pageProbe());
      assert(pr.step === 3 && !pr.success, "the probe " + JSON.stringify(pr));
      await p.close(); await p2.close();
    }
    // ---- Review: read only ------------------------------------------------------------------------
    {
      const p = await open(REVIEW);
      const t0 = Date.now();
      const rv = await p.evaluate(() => window.TailorAutofill.reviewReadOnly());
      assert(rv.review && rv.boxes === 0, "Review is read only " + JSON.stringify(rv));
      assert(Date.now() - t0 < 2000, "read in under 2 s");
      assert(await p.evaluate(() => window.TailorAutofill.stepNumber()) === 5, "step 5");
      await p.close();
    }
    // ---- Amazon's "Review & submit" (no progress bar): read only, its own Submit named ---------------
    {
      const p = await open(`<!doctype html><html><body><h1>Review &amp; submit</h1><h2>Contact information</h2>
        <div>Phone</div><div>3125550100</div><button>Edit</button><button type="submit">Submit application</button></body></html>`);
      const rv = await p.evaluate(() => window.TailorAutofill.reviewReadOnly());
      assert(rv.review && /review/i.test(rv.name), "Amazon's Review & submit is read only " + JSON.stringify(rv));
      assert(/submit application/i.test(rv.button), "its own Submit, in its own words " + JSON.stringify(rv));
      await p.close();
    }
    // ---- a section's name is its heading's first line, never glued to the note under it (Amazon) ----
    {
      const p = await open(`<!doctype html><html><body><form>
        <div role="heading" aria-level="2"><span>Work Eligibility</span><div>Progress will be saved when you continue.</div></div>
        <label>Are you legally authorized to work in the country? <select name="a"><option></option><option>Yes</option></select></label>
        <label>Will you require sponsorship? <select name="b"><option></option><option>No</option></select></label>
        <div role="heading" aria-level="2"><span>Education</span><div>Your most recent school.</div></div>
        <label>School <input name="c"></label><label>Area of study <input name="d"></label>
      </form></body></html>`);
      const names = await p.evaluate(() => {
        const T = window.TailorAutofill;
        const refs = T.extractForm({}).map((f) => f.ref);
        return Object.values(T.formSections(refs));
      });
      assert(names.includes("Work Eligibility") && names.includes("Education"), "the sections by their names " + JSON.stringify(names));
      assert(!names.some((n) => /Progress|recent/.test(n)), "never the note under the heading " + JSON.stringify(names));
      await p.close();
    }
    // ---- a JOB PAGE is never a review step: its Apply starts the application (Capital One) -----------
    {
      for (const btn of [`<a href="#apply" class="btn">Apply</a>`, `<button type="button">Apply Now</button>`, `<a href="#a">Apply for this job</a>`]) {
        const p = await open(`<!doctype html><html><body><main>
          <h1>Business Analysis Manager - SBB Deposits Strategy</h1><p>McLean, VA</p>
          <h2>Basic Qualifications</h2><ul><li>Bachelor's degree</li><li>At least 4 years of experience in analysis</li></ul>
          ${btn}</main></body></html>`);
        const rv = await p.evaluate(() => window.TailorAutofill.reviewReadOnly());
        assert(!rv.review, "a job page's Apply is no review step's Submit " + btn + " " + JSON.stringify(rv));
        await p.close();
      }
    }
    // ---- a survey dialog over the job page is closed; a consent dialog never (Capital One) -----------
    {
      const p = await open(`<!doctype html><html><body><main><h1>Business Analysis Manager</h1><a href="#apply" id="apply">Apply</a></main>
        <dialog id="survale-survey-dialog" aria-label="Candidate Experience Survey" open><p>How was your experience?</p>
          <button id="survale-survey-dialog-close" aria-label="Close survey" onclick="this.closest('dialog').close()">\u00d7</button></dialog>
        <div role="dialog" aria-modal="true" aria-label="Privacy Notice and Consent"><p>Please accept</p><button>Close</button></div></body></html>`);
      const shut = await p.evaluate(() => window.TailorAutofill.dismissSideOverlays());
      assert(shut.length === 1 && /survey/i.test(shut[0]), "the survey closed " + JSON.stringify(shut));
      const st = await p.evaluate(() => ({ survey: document.getElementById("survale-survey-dialog").open,
        consent: !!document.querySelector("[aria-label='Privacy Notice and Consent']").offsetParent }));
      assert(!st.survey && st.consent, "the survey is gone, the consent dialog is the person's " + JSON.stringify(st));
      await p.close();
    }
    // ---- Cloudflare's "Security Check" on Workday: a human check, seen without the engine --------------
    {
      const { HUMAN_CHECK_JS } = require(path.join(ROOT, "shell-electron", "agent.js"));
      const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
      await page.setContent(`<!doctype html><html><head><title>Security Check</title></head><body>
        <h1>capitalone.wd12.myworkdayjobs.com</h1><h2>Security Check</h2><p>Verify you are human by completing the action below.</p>
        <div class="cf-turnstile" data-sitekey="0x4AAAAAAA"><iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/abc" style="width:300px;height:65px;border:0"></iframe></div>
        <p>Support ID: 8e9f0a1b2c3d Client IP: 203.0.113.7</p></body></html>`);
      const h = await page.evaluate(HUMAN_CHECK_JS);
      assert(h.captcha && h.x > 0 && h.y > 0, "the human check and where its box is " + JSON.stringify(h));
      await page.evaluate(CORE);
      eq(await page.evaluate(() => window.TailorAutofill.pageBlocker()), "captcha", "the engine says so too");
      // (Intuit) an INVISIBLE reCAPTCHA on a job page: its corner badge and its hidden challenge frame
      // are no check; nothing to tick, the page's Apply Now is pressed
      const job = "<p>" + "You will lead real-time operations analytics for the strategy team, partnering with finance and product. ".repeat(40) + "</p>";
      await page.setContent(`<!doctype html><html><head><title>Staff Business Data Analyst | Intuit Careers</title></head><body>
        <h1>Staff Business Data Analyst, Strategy and Operations</h1>${job}<a href="#apply" id="apply">Apply Now</a>
        <div class="grecaptcha-badge" style="width:256px;height:60px;position:fixed;right:-186px;bottom:14px">
          <iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=6LeT0k0rAAAAAFMKexample&co=aHR0cHM6&hl=en&v=abc&size=invisible" width="256" height="60"></iframe></div>
        <div style="visibility:hidden;position:absolute;top:-10000px;left:0"><iframe title="recaptcha challenge" src="https://www.google.com/recaptcha/api2/bframe?hl=en&v=abc&k=6LeT0k0rAAAAAFMKexample" style="width:400px;height:580px"></iframe></div>
      </body></html>`);
      eq((await page.evaluate(HUMAN_CHECK_JS)).captcha, false, "an invisible reCAPTCHA is no human check");
      await page.evaluate(CORE);
      eq(await page.evaluate(() => window.TailorAutofill.pageBlocker()), "", "nor for the engine");
      // a visible reCAPTCHA checkbox on a form is one
      await page.setContent(`<!doctype html><html><head><title>Apply</title></head><body>${job}
        <div class="g-recaptcha" data-sitekey="6Lexample"><iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=6Lexample&size=normal" width="304" height="78"></iframe></div></body></html>`);
      eq((await page.evaluate(HUMAN_CHECK_JS)).captcha, true, "a visible checkbox is a check");
      // an application page that speaks of a background check is no human check
      await page.setContent(`<!doctype html><html><head><title>Apply</title></head><body><h2>Voluntary Disclosures</h2>
        <p>Offers are subject to a background check and a security clearance.</p><label>Name <input></label></body></html>`);
      eq((await page.evaluate(HUMAN_CHECK_JS)).captcha, false, "a background check is no captcha");
      await page.close();
    }
    // ---- Avature's "SELECT YOUR RESUME": a sign-in AND a first-time way in (Intuit) --------------------
    {
      const page = await open(`<!doctype html><html><body><h2>SELECT YOUR RESUME</h2>
        <form id="login"><h3>Already registered?</h3><p>Login (Username/Password)</p>
          <label>Username <input name="u"></label><label>Password <input type="password" name="p"></label><button type="submit">Login</button></form>
        <section id="first"><h3>First time here?</h3>
          <button type="button" id="wo">Without Resume<br><small>Upload CV later</small></button>
          <button type="button" id="cp">Copy &amp; Paste<br><small>Paste CV</small></button>
          <button type="button" id="mc" onclick="document.getElementById('fi').hidden = false">My Computer<br><small>Upload CV file</small></button>
          <input type="file" id="fi" hidden></section></body></html>`);
      const g = await page.evaluate(() => window.TailorAutofill.guestPath());
      assert(g && g.upload && /my computer/i.test(g.button) && g.offers, "the first-time way, by its upload button " + JSON.stringify(g));
      await page.setContent(`<!doctype html><html><body><h2>Sign in</h2><form><label>Email <input></label><label>Password <input type="password"></label><button>Sign in</button></form></body></html>`);
      await page.evaluate(CORE);
      eq(await page.evaluate(() => window.TailorAutofill.guestPath()), null, "a sign-in page with no other way in");
      await page.close();
    }
    // ---- Avature's Register: a register-AND-apply form is filled, only its password is the person's ----
    {
      const L = (id, lab, inner) => `<div class="f"><label for="${id}">${lab}</label>${inner || `<input id="${id}" name="${id}">`}</div>`;
      const sel = (id, opts) => `<select id="${id}" name="${id}"><option value="">Select</option>${opts.map((o) => `<option>${o}</option>`).join("")}</select>`;
      const page = await open(`<!doctype html><html><body><h2>Register</h2><form>
        ${L("pfn", "Preferred first name")}${L("ln", "Last name")}${L("em", "Email", '<input id="em" type="email">')}${L("ph", "Phone", '<input id="ph" type="tel">')}
        ${L("li", "LinkedIn URL", '<input id="li" type="url">')}${L("hc", "Home country", sel("hc", ["United States", "Ghana"]))}
        ${L("st", "State")}${L("ci", "City")}${L("zp", "Zip code")}
        ${L("ed1", "Highest level of education", sel("ed1", ["Bachelor's", "Master's"]))}${L("ed2", "Field of study", sel("ed2", ["Business Analytics", "Economics"]))}
        ${L("emp", "Employer")}${L("pos", "Position title")}${L("cur", "Current position?", sel("cur", ["Yes", "No"]))}
        ${L("sd", "Start date", '<input id="sd" type="month">')}${L("ed", "End date", '<input id="ed" type="month">')}
        ${L("cv", "Resume", '<input id="cv" type="file">')}
        ${L("pw", "Password", '<input id="pw" type="password">')}${L("pw2", "Password confirmation", '<input id="pw2" type="password">')}
        <label><input type="checkbox" id="ok"> I agree to the privacy statement</label><button type="submit">Create account</button></form></body></html>`);
      const T = (f) => page.evaluate(f);
      eq(await T(() => window.TailorAutofill.pageBlocker()), "", "a register-and-apply form is no wall");
      eq(await T(() => window.TailorAutofill.registerAndApply()), true, "its own questions beside the account boxes");
      // the month boxes take the profile's dates in their own form
      await T(() => { const A = window.TailorAutofill; const f = A.extractForm({}); const ref = (l) => f.find((x) => x.label.startsWith(l)).ref;
        A.applyOps([{ ref: ref("Start date"), op: "fill", text: "03/2026" }, { ref: ref("End date"), op: "fill", text: "September 2024" }, { ref: ref("Preferred first name"), op: "fill", text: "Kofi" }]); });
      eq(await T(() => [document.getElementById("sd").value, document.getElementById("ed").value, document.getElementById("pfn").value]), ["2026-03", "2024-09", "Kofi"], "month boxes as YYYY-MM");
      // never a password among the fields to fill; the needs line names the password once
      eq(await T(() => window.TailorAutofill.extractForm({}).some((f) => /password/i.test(f.label))), false, "the password boxes are never the fill's");
      const pwStep = await T(() => window.TailorAutofill.passwordStep());
      assert(pwStep && /password/i.test(pwStep.label), "the password step " + JSON.stringify(pwStep));
      const A = require(path.join(ROOT, "shell-electron", "agent.js"));
      const view = ['[1]<input label="Preferred first name" value="">', '[2]<input label="Last name" value="">', '[3]<input type=email label="Email" value="">',
        '[4]<select label="Home country" value="">', '[5]<input label="City" value="">', '[6]<input label="Employer" value="">', '[7]<input label="Position title" value="">',
        '[8]<input type=month label="Start date" value="">', '[9]<input type=password label="Password" value="">', '[10]<input type=password label="Password confirmation" value="">'].join("\n");
      eq(A.registerAndApplyView(view), true, "the agent sees no wall there either");
      // a pure sign-in stays a wall
      await page.setContent(`<!doctype html><html><body><h2>Sign in</h2><form><label>Email <input type="email"></label><label>Password <input type="password"></label><button>Sign in</button></form></body></html>`);
      await page.evaluate(CORE);
      eq(await page.evaluate(() => window.TailorAutofill.pageBlocker()), "auth", "a sign-in is a wall");
      eq(A.registerAndApplyView('[1]<input type=email label="Email" value="">\n[2]<input type=password label="Password" value="">'), false, "and for the agent");
      await page.close();
    }
    // ---- a needs field answered by someone else (a native select set by value + change): the line moves on --
    {
      const page = await open(`<!doctype html><html><body><h2>Register</h2><form>
        <label for="hc">Home country *</label><select id="hc" required><option value="">Select a country</option><option>Ghana</option><option>United States</option></select>
        <label for="ci">City *</label><input id="ci" required>
        <button type="button">Next</button></form></body></html>`);
      const g = await page.evaluate(async () => { const T = window.TailorAutofill; await T.verifyAndMark(); return T.guideEnd(); });
      assert(g && g.where === "needs" && /home country/i.test(g.label), "the line names Home country first " + JSON.stringify(g));
      // focused, then set the way a person (or the coordinator) sets it: value and change
      await page.evaluate(() => { const s = document.getElementById("hc"); s.focus(); s.value = "United States"; s.dispatchEvent(new Event("change", { bubbles: true })); });
      await new Promise((r) => setTimeout(r, 300));
      const last = await page.evaluate(() => window.__sjNeedsLast && window.__sjNeedsLast.d);
      assert(last && /city/i.test(last.label || ""), "within 300 ms the line is on City " + JSON.stringify(last));
      await page.close();
    }
    // ---- the confirmation page --------------------------------------------------------------------
    {
      const p = await open(DONE);
      const pr = await p.evaluate(() => window.TailorAutofill.pageProbe());
      assert(pr.success, "Application Submitted is the site's confirmation " + JSON.stringify(pr));
      await p.close();
    }
  } finally { await browser.close(); }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });

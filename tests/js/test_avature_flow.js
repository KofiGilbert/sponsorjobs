// Intuit's Avature applicant flow, as seen live (2026-12-03), in real headless Chromium: three pages served
// offline (JobApplication -> RegistrationMethods -> Register). The first offers "Already registered?
// Login" and "First time here? Without Resume / Copy & Paste / My Computer"; the second "Choose an
// Option to Register" with "My Computer - Upload CV file", which opens a file chooser; once a file is
// chosen the site uploads and parses it and shows the Register form (a register-AND-apply form).
// The shell's own chooser path (shell-electron/chooser.js) over a Playwright CDP session, the engine's
// readings at each step. Run by tests/test_avature_flow.py.
"use strict";
const path = require("path"), fs = require("fs"), os = require("os");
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
const { uploadViaChooser } = require(path.join(ROOT, "shell-electron", "chooser.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), (m || "") + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));

const BASE = "https://intuit.avature.example/en_US/externalCareers/";
const PAGES = {
  JobApplication: `<!doctype html><html><head><title>Job Application</title></head><body><h2>SELECT YOUR RESUME</h2>
    <form id="login" action="#"><h3>Already registered?</h3><p>Login (Username/Password)</p>
      <label>Username <input name="username" required></label><label>Password <input type="password" name="password" required></label>
      <button type="submit">Login</button></form>
    <section><h3>First time here?</h3>
      <a class="opt" href="RegistrationMethods?m=none">Without Resume <small>Upload CV later</small></a>
      <a class="opt" href="RegistrationMethods?m=paste">Copy &amp; Paste <small>Paste CV</small></a>
      <a class="opt" href="RegistrationMethods">My Computer <small>Upload CV file</small></a></section></body></html>`,
  RegistrationMethods: `<!doctype html><html><head><title>Register</title></head><body><h2>Choose an Option to Register</h2>
    <button type="button" id="wo">Without Resume</button><button type="button" id="cp">Copy &amp; Paste</button>
    <button type="button" id="mc">My Computer <small>Upload CV file</small></button>
    <input type="file" name="resumeFile" id="rf" style="display:none">
    <a href="JobApplication">Back</a>
    <script>
      document.getElementById("mc").addEventListener("click", () => document.getElementById("rf").click());
      document.getElementById("rf").addEventListener("change", (e) => {
        if (!e.target.files.length) return;
        window.__chosen = e.target.files[0].name;
        setTimeout(() => { location.href = "Register?parsed=" + encodeURIComponent(e.target.files[0].name); }, 400);   // uploads, parses
      });
    </script></body></html>`,
  Register: `<!doctype html><html><head><title>Register</title></head><body><h2>Register</h2><form>
    <label>Preferred first name <input name="pfn" value="Kofi"></label><label>Last name <input name="ln" value="Gilbert"></label>
    <label>Email <input type="email" name="em"></label><label>Phone <input type="tel" name="ph"></label>
    <label>Home country <select name="hc"><option value="">Select</option><option>United States</option></select></label>
    <label>City <input name="ci"></label><label>Employer <input name="emp" value="BlackOrigin"></label>
    <label>Position title <input name="pos"></label><label>Start date <input type="month" name="sd"></label>
    <label>Resume <input type="file" name="cv"></label>
    <label>Password <input type="password" name="pw"></label><label>Password confirmation <input type="password" name="pw2"></label>
    <button type="submit">Create account</button></form></body></html>`,
};

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sj-avature-"));
  const resume = path.join(dir, "Kofi Gilbert Resume.pdf");
  fs.writeFileSync(resume, "%PDF-1.4\n% made-up test resume\n");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    await page.route(BASE + "**", (route) => {
      const name = new URL(route.request().url()).pathname.split("/").pop();
      route.fulfill({ status: 200, contentType: "text/html", body: PAGES[name] || "<h1>Not found</h1>" });
    });
    const session = await page.context().newCDPSession(page);
    const cdp = {
      send: (m, p) => session.send(m, p || {}),
      on: (fn) => { const h = (params) => fn("Page.fileChooserOpened", params); session.on("Page.fileChooserOpened", h); return () => session.off("Page.fileChooserOpened", h); },
    };
    const inject = async () => { await page.waitForLoadState("load"); await page.evaluate(CORE); };
    const T = (f, a) => page.evaluate(f, a);

    // ---- 1. JobApplication: a sign-in AND a first-time way in -----------------------------------------
    await page.goto(BASE + "JobApplication");
    await inject();
    const g1 = await T(() => window.TailorAutofill.guestPath());
    assert(g1 && g1.choice && g1.login && /my computer/i.test(g1.button), "page 1: the first-time way " + JSON.stringify(g1));
    const pt1 = await T(() => window.TailorAutofill.uploadButtonPoint("My Computer"));
    assert(pt1, "its My Computer button");
    // pressed for real: it is a link here, so no chooser opens, and the page moves on
    const chose1 = await uploadViaChooser(cdp, pt1, resume, 1500);
    await page.waitForURL(/RegistrationMethods$/, { timeout: 5000 });
    eq(chose1, false, "page 1 opened no chooser (never claimed as attached)");

    // ---- 2. RegistrationMethods: My Computer opens the chooser; the resume is chosen; the site moves on --
    await inject();
    const g2 = await T(() => window.TailorAutofill.guestPath());
    assert(g2 && g2.choice && !g2.login && g2.fields === 0 && /my computer/i.test(g2.button), "page 2: a chooser page " + JSON.stringify(g2));
    const pt2 = await T(() => window.TailorAutofill.uploadButtonPoint("My Computer"));
    const chose2 = await uploadViaChooser(cdp, pt2, resume, 4000);
    eq(chose2, true, "the chooser it opened took this application's resume");
    await page.waitForURL(/Register\?parsed=/, { timeout: 5000 });
    assert(/Kofi%20Gilbert%20Resume\.pdf/.test(page.url()), "the site got the file and moved on " + page.url());

    // ---- 3. Register: a register-and-apply form, filled; only its password is the person's --------------
    await inject();
    const g3 = await T(() => window.TailorAutofill.guestPath());
    assert(!g3 || !g3.choice, "page 3 is no chooser page " + JSON.stringify(g3));
    eq(await T(() => window.TailorAutofill.pageBlocker()), "", "no wall");
    const pw = await T(() => window.TailorAutofill.passwordStep());
    assert(pw && /password/i.test(pw.label), "the password step " + JSON.stringify(pw));
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; });

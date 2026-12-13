// Thermo Fisher's job page on Phenom (live 2026-12-12): Autofill said "This site creates a profile with
// your email" on a plain job page. The job alert's email box was taken for an email-first step because
// the page looked busy: the site's job search bar counted as boxes, the "Add To Cart" (save job) tick
// beside Apply Now counted, and the chat's box sat in a same-origin frame that sidePanel could not
// climb out of. Real headless Chromium, the cut-down page offline. Run by tests/test_thermo_job_page.py.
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
const FIX = path.join(ROOT, "tests", "fixtures", "careersite");
const JOB = fs.readFileSync(path.join(FIX, "thermo_phenom_job.html"), "utf8");
const CHAT = fs.readFileSync(path.join(FIX, "thermo_phenom_chatbot.html"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };
const ORIGIN = "https://jobs.thermo.example";

async function open(page, pages) {
  await page.unroute("**/*").catch(() => null);
  await page.route("**/*", (r) => {
    const u = new URL(r.request().url());
    const body = u.origin === ORIGIN ? pages[u.pathname] : null;
    return body ? r.fulfill({ status: 200, contentType: "text/html", body }) : r.abort();
  });
  await page.goto(ORIGIN + "/global/en/job/R-01378436/Data-Analyst-III", { waitUntil: "load" });
  await page.waitForFunction(() => [...document.querySelectorAll("iframe")].every((f) => { try { return f.contentDocument && f.contentDocument.readyState === "complete"; } catch (e) { return true; } }));
  await page.addScriptTag({ content: CORE });
}
const chatBox = () => { const f = document.querySelector("iframe"); return f && f.contentDocument && f.contentDocument.querySelector("input"); };

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    // 1. the job page: not an email step, not a form, every box a widget beside it
    await open(page, { "/global/en/job/R-01378436/Data-Analyst-III": JOB, "/global/en/chatbot": CHAT });
    const r = await page.evaluate((cb) => {
      const T = window.TailorAutofill, chat = eval(cb)();
      return { email: T.emailStep(), jobOnly: T.jobPageOnly(), form: T.applicationForm(), chat: !!chat, chatSide: T.sideWidget(chat),
               alertSide: T.sideWidget(document.getElementById("notifiedEmail")), saveSide: T.sideWidget(document.getElementById("save-TFSCGLOBALR01378436EXTERNALENGLOBAL")) };
    }, "(" + chatBox.toString() + ")");
    assert(r.chat, "the chat's box is in the frame: " + JSON.stringify(r));
    assert(r.email === null, "a job page is no email step: " + JSON.stringify(r));
    assert(r.chatSide && r.alertSide && r.saveSide, "the chat, the job alert and Add To Cart are widgets beside the job: " + JSON.stringify(r));
    assert(r.jobOnly === true && r.form === false, "the page is the job page, press Apply Now: " + JSON.stringify(r));

    // 2. an email-first step is still one (one email box and Continue, no Apply on the page)
    await open(page, { "/global/en/job/R-01378436/Data-Analyst-III": `<!doctype html><body><h1>Apply: Data Analyst III</h1>
      <form><label for="e">Email</label><input type="email" id="e" autocomplete="email"><button type="button">Continue</button></form></body>` });
    const e2 = await page.evaluate(() => window.TailorAutofill.emailStep());
    assert(e2 && e2.ref, "an email-first page is still the email step: " + JSON.stringify(e2));

    // 3. an application inside a same-origin frame in the page (iCIMS) is the application, not a widget
    await open(page, { "/global/en/job/R-01378436/Data-Analyst-III": `<!doctype html><body><h1>Data Analyst III</h1><iframe src="/global/en/apply" style="width:900px;height:700px;border:0"></iframe></body>`,
                       "/global/en/apply": `<!doctype html><body><form><label>First name <input name="fn"></label><label>Last name <input name="ln"></label><label>Email <input type="email" name="em"></label><button>Next</button></form></body>` });
    const r3 = await page.evaluate(() => { const T = window.TailorAutofill, d = document.querySelector("iframe").contentDocument; return { side: ["fn", "ln", "em"].map((n) => T.sideWidget(d.getElementsByName(n)[0])), form: T.applicationForm() }; });
    assert(r3.side.every((x) => x === false) && r3.form === true, "a framed application is the application: " + JSON.stringify(r3));

    // 4. a frame inside a modal over the centre (an apply dialog) is the application too
    await open(page, { "/global/en/job/R-01378436/Data-Analyst-III": `<!doctype html><body><h1>Data Analyst III</h1><a href="#">Apply Now</a>
      <div role="dialog" aria-modal="true" style="position:fixed;inset:60px;background:#fff"><iframe src="/global/en/apply" style="width:100%;height:100%;border:0"></iframe></div></body>`,
                       "/global/en/apply": `<!doctype html><body><form><label>First name <input name="fn"></label><label>Email <input type="email" name="em"></label></form></body>` });
    const r4 = await page.evaluate(() => { const T = window.TailorAutofill, d = document.querySelector("iframe").contentDocument; return ["fn", "em"].map((n) => T.sideWidget(d.getElementsByName(n)[0])); });
    assert(r4.every((x) => x === false), "a framed apply dialog is never a widget: " + JSON.stringify(r4));
    console.log("ok");
  } finally { await browser.close(); }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

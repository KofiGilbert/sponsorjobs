// The bench's page capture (shell-electron/bench_capture.js), in real headless Chromium: a page with
// the person's values typed in is saved with its structure and labels, and without any value or any
// of the person's own words (name, email, phone, employer, school), wherever they appeared.
// Run by tests/test_apply_bench.py.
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
const cap = require(path.join(ROOT, "shell-electron", "bench_capture.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };

const PAGE = `<!doctype html><html><head><title>Apply</title><script>window.secret = 1;</script></head><body>
  <h2>My Information</h2><p>Welcome back, Ama Mensah! We emailed ama.mensah@example.com.</p>
  <label for="fn">First Name*</label><input id="fn" data-automation-id="legalNameSection_firstName" value="Ama">
  <label for="em">Email</label><input id="em" type="email" value="ama.mensah@example.com">
  <label for="ph">Phone</label><input id="ph" type="tel" value="(312) 555-0142">
  <label for="co">Current employer</label><input id="co" value="Northwind Analytics">
  <div data-automation-id="selectedItem" aria-label="DePaul University" title="DePaul University">DePaul University</div>
  <label><input type="checkbox" id="pp" checked> I accept the Privacy Policy</label>
  <select id="st"><option>Alabama</option><option selected>Illinois</option></select>
  <textarea id="cl">Dear hiring team, I am Ama Mensah.</textarea>
  <a href="https://example.com/secret?token=abc">Terms</a><iframe src="https://example.com/frame"></iframe>
</body></html>`;

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sj-capture-"));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    await page.evaluate(() => { document.getElementById("fn").value = "Ama"; document.getElementById("cl").value = "typed text"; });
    const cdp = await page.context().newCDPSession(page);
    const wc = {
      isDestroyed: () => false,
      executeJavaScript: async (e) => { const r = await cdp.send("Runtime.evaluate", { expression: e, returnByValue: true }); return r.result.value; },
    };
    const payload = { fields: { name: "Ama Mensah", first_name: "Ama", email: "ama.mensah@example.com", phone: "3125550142" },
                      history: [{ company: "Northwind Analytics", title: "Senior Data Analyst" }], education: [{ school: "DePaul University" }] };
    const file = await cap.capture(wc, dir, payload);
    assert(file && fs.existsSync(file), "a file is written under the host's folder: " + file);
    const out = fs.readFileSync(file, "utf8");
    for (const s of ["Ama Mensah", "ama.mensah@example.com", "555-0142", "3125550142", "Northwind Analytics", "DePaul University", "typed text", "token=abc", "window.secret"]) {
      assert(!out.includes(s), "never kept: " + s);
    }
    assert(!/value="/.test(out) && !/ checked/.test(out) && !/ selected/.test(out), "no value, tick or selection is kept");
    for (const s of ["First Name*", "legalNameSection_firstName", "I accept the Privacy Policy", "Illinois", "<label for=\"em\">Email</label>", "My Information"]) {
      assert(out.includes(s), "the structure stays: " + s);
    }
    assert(/^<!-- bench capture: /.test(out), "the first line names where it came from");
    assert(!cap.enabled() || process.env.SJ_BENCH_CAPTURE === "1", "off unless SJ_BENCH_CAPTURE=1");
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

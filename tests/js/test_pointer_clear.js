// (2026-12-12, the owner: the pointer's "Choose an answer" sat on Walmart's SMS text and its "Read
// more" link) the pointer's label never covers something the person can press, when the page leaves
// a free place for it; it stays whole inside the page and off the arrow. Run by tests/test_pointer_clear.py.
"use strict";
const path = require("path"), fs = require("fs");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const ROOT = path.join(__dirname, "..", "..");
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };

const PAGE = `<!doctype html><html><body style="margin:0;font:14px sans-serif">
<div style="width:520px;margin:60px auto">
  <label for="ph">Phone number *</label><input id="ph" style="display:block;width:500px;height:40px">
  <div style="display:flex;gap:8px;margin-top:14px"><input type="checkbox" id="sms" style="width:22px;height:22px">
    <label for="sms">By entering your mobile number and checking the box, you agree to receive multiple automated text
    messages about the status of your job application. <a href="#">Read more</a></label></div>
  <p style="margin-top:24px">What is your preferred language of communication? *</p>
  <label><input type="radio" name="l"> English</label><br><label><input type="radio" name="l"> Spanish</label>
</div></body></html>`;

(async () => {
  const b = await chromium.launch();
  const page = await b.newPage({ viewport: { width: 1000, height: 600 } });
  await page.setContent(PAGE);
  await page.addScriptTag({ content: POINTER });
  for (const [id, label] of [["sms", "Choose an answer"], ["ph", "Filling: Phone number"]]) {
    const got = await page.evaluate(async ([id, label]) => {
      window.TailorPointer.at(document.getElementById(id), label, { now: true, stay: true });
      await new Promise((r) => setTimeout(r, 400));
      const host = document.querySelector("[data-sj-pointer]");
      const t = host.shadowRoot.querySelector(".t"), svg = host.shadowRoot.querySelector("svg");
      const r = t.getBoundingClientRect(), a = svg.getBoundingClientRect();
      const hit = (x) => r.left < x.right && r.right > x.left && r.top < x.bottom && r.bottom > x.top;
      const covered = [...document.querySelectorAll("a[href], button, input, label")].filter((n) => hit(n.getBoundingClientRect()))
        .map((n) => n.tagName + "#" + (n.id || n.textContent.trim().slice(0, 20)));
      return { covered, arrow: hit(a), whole: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, r: [r.left, r.top, r.right, r.bottom] };
    }, [id, label]);
    assert(!got.covered.length, label + ": the label covers " + JSON.stringify(got));
    assert(!got.arrow && got.whole, label + ": on the arrow or cut by the page edge " + JSON.stringify(got));
  }
  await b.close();
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

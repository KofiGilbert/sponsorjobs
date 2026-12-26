// Only what the person set themselves is kept as their answer (2026-12-25), in a real headless
// Chromium on a made-up form. Run by tests/test_learn_answers_js.py.
//   * a value the page's own script puts in a box after a press on it is not learned;
//   * a box the page tidies after the person typed (its format only) still is;
//   * the submit-time snapshot holds the choices the person made, never one a script made or changed.
"use strict";
const path = require("path"), fs = require("fs");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const KEY = "0123456789abcdef0123456789abcdef";
const CORE = fs.readFileSync(path.join(__dirname, "..", "..", "extension", "autofill_core.js"), "utf8")
  + ";window.TailorAutofill.setChannel(" + JSON.stringify(KEY) + ");";
const assert = (c, m) => { if (!c) throw new Error(m); };
const YN = "<option value=''>Select...</option><option>Yes</option><option>No</option>";
const HTML = `<!doctype html><title>Apply</title><h1>Data Analyst</h1><form id=f onsubmit="return false">
<p><label for=a>Preferred work shift length</label><input id=a></p>
<p><label for=b>Favourite kind of project</label><input id=b></p>
<p><label for=c>Expected hours a week</label><input id=c></p>
<p><label for=s1>Which shift do you prefer?</label><select id=s1>${YN}</select></p>
<p><label for=s2>Do you like night work?</label><select id=s2>${YN}</select></p>
<p><label for=s3>Do you like early work?</label><select id=s3>${YN}</select></p>
<fieldset><legend>Do you like weekend work?</legend><label><input type=radio name=r value=y> Yes</label><label><input type=radio name=r value=n> No</label></fieldset>
<div><label id=ql>Which team would you like?</label><button type=button id=lb aria-haspopup=listbox aria-labelledby="ql lb">Select One</button></div>
<button type=button id=next>Next</button><button type=submit id=send>Submit</button></form>`;

async function main() {
  const b = await chromium.launch();
  try {
    const page = await b.newPage({ viewport: { width: 1000, height: 900 } });
    const said = (kind) => lines.filter((t) => t.startsWith("__sj_" + kind + "__" + KEY)).map((t) => JSON.parse(t.slice(("__sj_" + kind + "__" + KEY).length)));
    const lines = [];
    page.on("console", (m) => lines.push(m.text()));
    await page.setContent(HTML);
    await page.addScriptTag({ content: CORE });
    await page.evaluate(() => { window.TailorAutofill.armLearn(); window.TailorAutofill.armSubmitSnapshot(); });

    await page.click("#a");                                  // a press, then the page writes
    await page.evaluate(() => { document.getElementById("a").value = "written by the page"; });
    await page.click("#b"); await page.keyboard.type("Dashboards");
    await page.click("#c"); await page.keyboard.type("1200");
    await page.evaluate(() => { document.getElementById("c").value = "1,200.00"; });   // its format only
    await page.focus("#s1"); await page.keyboard.type("Yes");
    await page.click("input[value=n]");
    await page.click("#s2");
    await page.evaluate(() => { document.getElementById("s2").value = "Yes"; document.getElementById("s2").dispatchEvent(new Event("change", { bubbles: true })); });
    await page.keyboard.press("Escape");
    await page.click("#lb");                                 // opened, nothing chosen; the page writes
    await page.evaluate(() => { document.getElementById("lb").textContent = "Platform"; });
    await page.waitForTimeout(400);
    await page.click("#next");
    await page.waitForTimeout(100);
    const c = said("learn").filter((l) => l.commit).pop();
    const by = Object.fromEntries(c.items.map((x) => [x.question, x.value]));
    assert(by["Favourite kind of project"] === "Dashboards" && by["Expected hours a week"] === "1,200.00"
           && by["Which shift do you prefer?"] === "Yes" && /^no$/i.test(by["Do you like weekend work?"]), "the person's: " + JSON.stringify(by));
    assert(c.items.length === 4, "only the person's: " + JSON.stringify(by));

    // the submit-time snapshot: the person's choices only, and not one the page changed since
    await page.focus("#s3"); await page.keyboard.type("No");
    await page.evaluate(() => { document.getElementById("send").addEventListener("pointerdown", () => { document.getElementById("s3").value = "Yes"; }); });
    await page.click("#send");
    await page.waitForTimeout(100);
    const s = said("snapshot").pop();
    const sb = Object.fromEntries(s.items.map((x) => [x.question, x.value]));
    assert(sb["Which shift do you prefer?"] === "Yes" && /^no$/i.test(sb["Do you like weekend work?"]), "the person's choices: " + JSON.stringify(s.items));
    assert(s.items.length === 2, "nothing a script chose: " + JSON.stringify(s.items));
  } finally {
    await b.close();
  }
  console.log("ok");
}
main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

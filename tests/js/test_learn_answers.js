// Learn from your answers (2026-12-02) in a real headless Chromium, on a made-up form
// (tests/fixtures/forms/learn_form.html). Run by tests/test_learn_answers_js.py.
//   * the person answers a handed-over text box, a list and a react-select list, and presses the
//     site's Next: one "__sj_learn__" commit line with those answers, the page's step and address;
//   * a password box, a verification code box and an account number box are never captured;
//   * a box the app filled and the person corrected is learned as a correction (with what the app
//     had put there); a box the app filled and the person only clicked is not learned;
//   * what the app itself does while it holds the page (a fill, the agent) is never learned;
//   * the shell side (shell-electron/learn_answers.js) posts the commit to /api/answers/learn with
//     the record and keeps pending answers until the page changes. Nothing is announced (the
//     owner, 2026-12-02: learning and reuse are silent).
"use strict";
const path = require("path"), fs = require("fs");
const EventEmitter = require("events");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const ROOT = path.join(__dirname, "..", "..");
const KEY = "0123456789abcdef0123456789abcdef";   // the shell's key for the engine's console lines (page_world.js)
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8")
  + ";window.TailorAutofill.setChannel(" + JSON.stringify(KEY) + ");";
const learnMod = require(path.join(ROOT, "shell-electron", "learn_answers.js"));
const FIX = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "learn_form.html");
const assert = (c, m) => { if (!c) throw new Error(m); };

async function main() {
  const b = await chromium.launch();
  try {
    const page = await b.newPage({ viewport: { width: 1000, height: 900 } });
    const lines = [];
    page.on("console", (m) => { const t = m.text(); if (t.startsWith("__sj_learn__" + KEY)) lines.push(JSON.parse(t.slice(("__sj_learn__" + KEY).length))); });
    await page.goto(FIX);
    await page.addScriptTag({ content: CORE });

    // the app's own fill: two boxes, by the engine's ops (markFilled), while it holds the page
    await page.evaluate(() => {
      const A = window.TailorAutofill;
      A.learnHold(true);
      const f = A.extractForm({});
      const ref = (label) => f.find((x) => x.label.startsWith(label)).ref;
      A.applyOps([{ ref: ref("How did you hear"), op: "fill", text: "Job board" },
                  { ref: ref("Years of SQL"), op: "fill", text: "4" }]);
    });
    // a real key press while the app holds the page (its own typing through the browser): ignored
    await page.click("#shift_len");
    await page.keyboard.type("app typing");
    await page.evaluate(() => { const el = document.getElementById("shift_len"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ""); });
    await page.evaluate(() => window.TailorAutofill.armLearn());

    // the person: a handed-over text box, a list, a react-select list, a correction, a click only
    await page.click("#shift_len");
    await page.keyboard.type("8 hours");
    await page.focus("#shift");
    await page.keyboard.type("Night");              // a real choice (selectOption is a script's)
    await page.click("#team .select__control");
    await page.click("#team .select__option >> text=Platform");
    await page.click("#heard", { clickCount: 3 });
    await page.keyboard.type("A friend at a meetup");
    await page.click("#years");                      // looked, changed nothing
    await page.click("#pw"); await page.keyboard.type("made-up-secret-1");
    await page.click("#code"); await page.keyboard.type("123456");
    await page.click("#acct"); await page.keyboard.type("000123456789");
    for (let i = 1; i <= 6; i++) { await page.click("#d" + i); await page.keyboard.type(String(i)); }
    for (let i = 1; i <= 6; i++) { await page.click("#b" + i); await page.keyboard.type(String(9 - i)); }
    await page.click("#school"); await page.keyboard.type("Made-up State University");
    await page.waitForTimeout(400);
    const pending = lines.filter((l) => !l.commit);
    assert(pending.length >= 1, "pending lines while the person answers: " + JSON.stringify(lines));
    await page.click("#next");
    await page.waitForTimeout(100);
    const commit = lines.filter((l) => l.commit);
    assert(commit.length === 1, "one commit line on Next: " + JSON.stringify(lines));
    const c = commit[0];
    const by = Object.fromEntries(c.items.map((x) => [x.question, x]));
    assert(c.step === "Application Questions", "the step: " + c.step);
    assert(/learn_form\.html$/.test(c.url), "the page's address: " + c.url);
    assert(by["Preferred work shift length"] && by["Preferred work shift length"].value === "8 hours" && !by["Preferred work shift length"].was,
           "the handed-over text box: " + JSON.stringify(c.items));
    const shift = by["Which shift do you prefer?"];
    assert(shift && shift.value === "Night" && shift.kind === "select" && shift.options.join("|") === "Day|Night|Either",
           "the list with its choices: " + JSON.stringify(shift));
    const team = by["Which team would you most like to join?"];
    assert(team && team.value === "Platform" && team.kind === "combobox", "the react-select list: " + JSON.stringify(c.items));
    const heard = by["How did you hear about this job?"];
    assert(heard && heard.value === "A friend at a meetup" && heard.was === "Job board", "the correction: " + JSON.stringify(heard));
    assert(!by["Years of SQL experience"], "a box the app filled and the person only clicked is not learned");
    const all = JSON.stringify(lines);
    for (const bad of ["Made-up State University", "made-up-secret-1", "123456", "000123456789", "Create a password", "verification code", "Account number", "app typing"]) {
      assert(!all.includes(bad), "never captured: " + bad);
    }
    assert(!c.items.some((x) => /digit|box \d/i.test(x.question)), "no box of a one-time code is learned: " + JSON.stringify(c.items.map((x) => x.question)));
    assert(c.items.length === 4, "four answers: " + JSON.stringify(c.items.map((x) => x.question)));

    // Next again with nothing new: nothing is said twice
    await page.click("#next");
    await page.waitForTimeout(100);
    const again = lines.filter((l) => l.commit)[1];
    assert(again && again.items.length === 0, "nothing new the second time: " + JSON.stringify(again));

    // the person changes one more answer, then the app fills again (held): what they said is said first
    await page.click("#shift_len", { clickCount: 3 });
    await page.keyboard.type("10 hours");
    await page.evaluate(() => document.getElementById("shift_len").blur());
    await page.evaluate(() => window.TailorAutofill.learnHold(true));
    const heldLine = lines.filter((l) => l.held).pop();
    assert(heldLine && heldLine.items.some((x) => x.value === "10 hours"), "said before the hold: " + JSON.stringify(lines.slice(-2)));

    // ---- the shell side, with the lines the page said
    const posts = [];
    const L = learnMod.create({ post: async (p, body) => { posts.push({ p, body }); return { ok: true, learned: body.items.length }; },
                                recordId: () => 42,
                                said: (m) => (typeof m === "string" && m.startsWith("__sj_learn__" + KEY) ? m.slice(("__sj_learn__" + KEY).length) : null) });
    const wc = new EventEmitter(); wc.id = 7;
    L.watch(wc);
    assert(L.onConsole(wc, "__sj_needs__{}") === false, "other lines are not ours");
    // a line without the key (any page can log one) is never taken
    assert(L.onConsole(wc, "__sj_learn__" + JSON.stringify(Object.assign({}, c, { commit: true }))) === false, "a line without the key is not ours");
    await new Promise((r) => setTimeout(r, 20));
    assert(posts.length === 0, "a line without the key saves nothing");
    L.onConsole(wc, "__sj_learn__" + KEY + JSON.stringify(pending[pending.length - 1]));
    assert(posts.length === 0, "a pending line is kept, not saved");
    L.onConsole(wc, "__sj_learn__" + KEY + JSON.stringify(c));
    await new Promise((r) => setTimeout(r, 20));
    assert(posts.length === 1 && posts[0].p === "/api/answers/learn" && posts[0].body.record_id === 42, "posted: " + JSON.stringify(posts));
    assert(posts[0].body.items.length === 4 && posts[0].body.step === "Application Questions", "the commit's answers: " + JSON.stringify(posts[0].body));
    // a held line then a page change (no Next): saved on the navigation
    L.onConsole(wc, "__sj_learn__" + KEY + JSON.stringify(heldLine));
    L.onConsole(wc, "__sj_learn__" + KEY + JSON.stringify({ commit: false, url: c.url, step: c.step, items: [] }));
    assert(posts.length === 1, "still held");
    wc.emit("did-navigate");
    await new Promise((r) => setTimeout(r, 20));
    assert(posts.length === 2 && posts[1].body.items.some((x) => x.value === "10 hours"), "saved when the page changed: " + JSON.stringify(posts[1]));
    assert(!JSON.stringify(posts[1]).includes("__said"), "the shell's own marks stay in the shell");
    wc.emit("did-navigate");
    await new Promise((r) => setTimeout(r, 20));
    assert(posts.length === 2, "nothing twice");
  } finally {
    await b.close();
  }
  console.log("ok");
}

main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

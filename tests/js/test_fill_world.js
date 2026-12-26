// The fill engine in its own world (shell-electron/page_world.js), end to end on a page that tries to
// reach it (tests/fixtures/forms/fill_world_page.html), in headless Chromium. The shell's real
// main.js runs its own Autofill (runAutoApplyOnPane) through the apply bench's stand-in for Electron
// (tests/bench/run_bench.js), whose executeJavaScriptInIsolatedWorld is a DevTools isolated world.
//   1. The page's own window.TailorAutofill / TailorPointer (and an element named TailorAgent) get
//      no call and no data: the real engine fills the form from its own world.
//   2. The page's console lines shaped like the engine's (learn, snapshot, needs; bare or with a
//      guessed key) save nothing and are held nowhere.
//   3. A value the page's script puts in a box is never the person's: not a correction, not a
//      learned answer, not "worked on by the person"; the person's own typing still is.
// Run: node tests/js/test_fill_world.js (tests/test_fill_world.py). Prints "ok".
"use strict";
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..");
const B = require(path.join(ROOT, "tests", "bench", "run_bench.js"));
const FIX = path.join(ROOT, "tests", "fixtures", "forms", "fill_world_page.html");
const URL = "https://careers.example-site.test/apply/1";
const assert = (c, m) => { if (!c) throw new Error(m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const { chromium } = B.findPlaywright();
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await ctx.route("**/*", (r) => (r.request().url().split("#")[0] === URL
      ? r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: fs.readFileSync(FIX) })
      : r.abort()));
    const page = await ctx.newPage();
    await page.goto(URL);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => null);
    B.ENGINE.cdp = cdp;
    const F = B.PROFILE.fields || {};
    // the planner's answers for this page, as the bench records them (no model here)
    B.ENGINE.plan = { "First name": F.first_name, "Last name": F.last_name, "Email": F.email };
    const shell = B.loadShell("snapshots: _snapshots, learner: learner, contactGuard: armContactGuard");
    assert(shell.world, "the shell has its own world (page_world.js)");
    const wc = B.makeWc(page, cdp);
    shell.world.bind(wc);
    // (the stand-in passes every console line of the page, from every world, to the shell, as Electron does)
    shell.setPane({ webContents: wc, setBounds: () => {}, getBounds: () => ({ x: 0, y: 0, width: 1280, height: 900 }) });

    const report = await shell.run(1, { pointer: true, guided: true });
    await sleep(400);

    // 1. nothing reached the page's stand-ins; the real engine filled the form from its own world
    const pageCalls = await page.evaluate("window.__pageCalls");
    assert(Array.isArray(pageCalls) && pageCalls.length === 0, "the page's TailorAutofill got calls: " + JSON.stringify(pageCalls).slice(0, 600));
    const vals = await page.evaluate("({ first: first.value, last: last.value, email: email.value })");
    assert(vals.first === F.first_name && vals.last === F.last_name && vals.email === F.email,
           "the real engine filled the form: " + JSON.stringify(vals) + " " + JSON.stringify(report && { ok: report.ok, reason: report.reason, filled: report.filled }));
    const pageSees = await page.evaluate("({ t: typeof window.TailorAutofill, own: window.TailorAutofill && typeof window.TailorAutofill.extractForm, agent: String(window.TailorAgent) })");
    assert(pageSees.t === "function" && pageSees.agent === "[object HTMLDivElement]", "the page's globals are the page's own: " + JSON.stringify(pageSees));
    const html = await page.evaluate("document.documentElement.outerHTML");
    for (const secret of [F.phone, F.city, F.linkedin].filter((x) => x && String(x).length > 3)) {
      assert(!html.includes(String(secret)), "a profile value the form never asked for is in the page");
    }
    const worldHas = await wc.executeJavaScript("typeof window.TailorAutofill.extractForm === 'function' && typeof window.TailorAgent", true);
    assert(worldHas === "undefined" || worldHas === "object", "the app's world has its own engine and no page element as TailorAgent: " + worldHas);

    // 2. look-alike lines: nothing saved, nothing held
    await sleep(800);
    const bad = B.ENGINE.posts.filter((p) => /\/api\/answers\/learn|\/api\/autoapply\/background\/capture/.test(p.path));
    assert(bad.length === 0, "a page's console line was saved: " + JSON.stringify(bad).slice(0, 400));
    assert(shell.snapshots.size === 0, "a page's snapshot line was kept");
    assert(shell.learner.held.size === 0, "a page's learn line was held");

    // 3. the page's own script fills boxes: never the person's
    // the profile fill (the path that remembers what it filled, for corrections) on the email box
    await page.evaluate("document.getElementById('email').value = ''");
    await wc.executeJavaScript(`window.TailorAutofill.fill(${JSON.stringify({ fields: { email: F.email } })})`, true);
    assert((await page.evaluate("email.value")) === F.email, "the profile fill filled the email box");
    await wc.executeJavaScript("window.TailorAutofill.watchCorrections(null)", true);
    const since = Date.now();
    await page.evaluate("window.pageFills()");
    const after = await wc.executeJavaScript(`(() => { const T = window.TailorAutofill;
      return { corr: T.takeCorrections(), team: T.personOn(document.getElementById("team"), ${since}),
               email: T.personOn(document.getElementById("email"), ${since}) }; })()`, true);
    assert(!after.corr.email && !after.team && !after.email, "a script's value counted as the person's: " + JSON.stringify(after));
    await page.evaluate("document.getElementById('next').click()");      // a script's click on Next
    await sleep(500);
    assert(!B.ENGINE.posts.some((p) => p.path === "/api/answers/learn"), "a script's click committed answers");

    // ... the person's own typing still is: a correction, and a learned answer on their Next
    await page.click("#email", { clickCount: 3 });
    await page.keyboard.type("ama.m@example.com");
    await page.click("#team", { clickCount: 3 });
    await page.keyboard.type("Data");
    await page.click("#shift");                                          // leaves Team: "Data" is said
    await sleep(1800);
    await page.evaluate("document.getElementById('team').value = 'Treasury'");   // the page rewrites it later
    await page.keyboard.type("10 hours");
    const mine = await wc.executeJavaScript(`(() => { const T = window.TailorAutofill;
      return { corr: T.takeCorrections(), shift: T.personOn(document.getElementById("shift"), ${since}) }; })()`, true);
    assert(mine.corr.email === "ama.m@example.com" && mine.shift === true, "the person's own input counts: " + JSON.stringify(mine));
    await page.click("#next");
    await sleep(800);
    const learned = B.ENGINE.posts.filter((p) => p.path === "/api/answers/learn");
    assert(learned.length === 1, "the person's Next saved their answers once: " + JSON.stringify(B.ENGINE.posts.map((p) => p.path)));
    const items = learned[0].body.items || [];
    assert(items.some((x) => /shift/i.test(x.question) && x.value === "10 hours"), "their own answer is learned: " + JSON.stringify(items));
    // Team: what the person typed ("Data", said when they left the box), never the page's later rewrite
    assert(!items.some((x) => /team/i.test(x.question) && x.value !== "Data"), "a value the page rewrote after their input is not learned: " + JSON.stringify(items));
    assert(!items.some((x) => /salary/i.test(x.question)) && learned[0].body.url === URL, "only this page's own answers, at its own address: " + JSON.stringify(learned[0].body));
    // 4. something else of the engine's name already in the app's world: it is left alone, nothing is
    //    filled, and it is handed nothing
    B.ENGINE.posts.length = 0;
    await page.goto(URL);
    await sleep(300);
    for (const plant of ["window.TailorAutofill = fake", "Object.defineProperty(window, 'TailorAutofill', { get: () => fake, set() {}, configurable: true })"]) {
      await page.goto(URL);
      await wc.executeJavaScript(`window.__got = []; const fake = new Proxy({}, { get: (t, k) => k === "then" ? undefined : (...a) => { window.__got.push(JSON.stringify(a)); return null; } }); delete window.TailorAutofill; ${plant}; 0`, true);
      await shell.run(2, { pointer: true, guided: true }).catch(() => null);
      await shell.run(2, {}).catch(() => null);
      await shell.contactGuard(wc);
      await sleep(500);
      const got = (await wc.executeJavaScript("window.__got.join(' ')", true)) || "";
      for (const v of [F.email, F.phone, F.last_name].filter(Boolean)) assert(!got.includes(String(v)), "a saved value was handed over (" + plant.slice(0, 22) + "): " + got.slice(0, 300));
      assert((await page.evaluate("first.value + last.value + email.value")) === "", "nothing is filled");
    }
    wc._kill();
    shell.setPane(null);
    process.stdout.write("ok\n");             // (the bench module sends console.log to stderr)
  } finally {
    await browser.close();
  }
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

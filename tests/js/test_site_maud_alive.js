// The footer's living Maud (site/maud-alive.js) end to end in headless Chromium, the site served with
// its real _headers (CSP included). Run by tests/test_site_maud_alive.py. Timers are shortened with
// the test hooks (__maudSleepMs, __maudScratchMs). SJ_SHOTS=<dir> also saves screenshots.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", "..");
const SITE = path.join(ROOT, "site");
const { serveSite } = require("./site_maud_fake.js");
const assert = (c, m) => { if (!c) throw new Error(m); };
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}
const SHOTS = process.env.SJ_SHOTS || "";
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + ".png") });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = (page) => page.evaluate(() => window.__maudAlive());
const playing = (page) => page.evaluate(() => [...document.querySelectorAll(".fm-clip")].filter((v) => !v.paused).length);
const eyes = (page) => page.evaluate(() => { const b = document.querySelector(".foot-maud").getBoundingClientRect(); return { x: b.left + b.width * 0.49, y: b.top + b.height * 0.476 }; });
const toFooter = (page) => page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
const until = (page, fn, arg, ms = 15000) => page.waitForFunction(fn, arg, { timeout: ms });

async function wire(ctx, media) {
  await ctx.route(/^https:\/\/(feed\.sponsorjobs\.ai|api\.github\.com|static\.cloudflareinsights\.com|api\.sponsorjobs\.ai|challenges\.cloudflare\.com)\//, (r) => r.abort());
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective + " " + e.blockedURI));
  });
  ctx.on("request", (q) => { if (q.url().includes("/img/maud/")) media.push(q.url().split("/").pop()); });
}

(async () => {
  const { chromium } = findPlaywright();
  const srv = await serveSite(SITE, 0);
  const BASE = "http://127.0.0.1:" + srv.address().port;
  const browser = await chromium.launch();
  try {
    // ---- desktop: lazy load, rest, gaze, scratch, doze, sleep, wake, pause --------------------------
    const media = [];
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await wire(ctx, media);
    await ctx.addInitScript(() => { window.__maudSleepMs = 12000; window.__maudScratchMs = 5000; window.__maudIdleLookMs = 600000; });
    const page = await ctx.newPage();
    await page.goto(BASE + "/index.html");
    await sleep(600);
    assert(media.length === 0, "nothing of Maud's loads while the footer is far away: " + media);
    const before = await page.evaluate(() => { const b = document.querySelector(".foot-maud").getBoundingClientRect(); return [b.width, b.height]; });
    await page.mouse.move(700, 300);
    await toFooter(page);
    await until(page, () => window.__maudAlive && window.__maudAlive().ready && window.__maudAlive().cur === "rest");
    const s0 = await state(page);
    assert(/\/img\/maud\/rest\.webm$/.test(s0.src), "Chromium plays the VP9 copy: " + s0.src);
    assert(!media.some((n) => /\.mov$/.test(n)), "Chromium never downloads the HEVC copies: " + media);
    assert(!media.some((n) => /getwork|putaway|getcomp|putcomp|type|writ|desk/.test(n)), "no work clips: " + media);
    const after = await page.evaluate(() => { const b = document.querySelector(".foot-maud").getBoundingClientRect(); return [b.width, b.height]; });
    assert(before[0] === after[0] && Math.abs(before[1] - after[1]) < 0.5, `no layout shift: ${before} -> ${after}`);
    assert(await page.evaluate(() => document.querySelector(".mc-bubble").classList.contains("is-away")), "the chat bubble steps aside");
    await shot(page, "alive-rest");
    const e = await eyes(page);
    for (const [dx, dy, want] of [[-400, 0, "l"], [0, -320, "u"], [150, 0, "r"], [-200, 90, "dl"], [0, 0, "c"]]) {
      await page.mouse.move(e.x + dx, e.y + dy, { steps: 3 });
      await sleep(200);
      const s = await state(page);
      assert(s.looking === want, `pointer at ${dx},${dy}: looks ${s.looking}, want ${want}`);
    }
    await until(page, () => window.__maudAlive().cur === "scratch", null, 8000);
    await until(page, () => window.__maudAlive().cur === "rest", null, 8000);
    await until(page, () => window.__maudAlive().cur === "doze", null, 20000);
    await until(page, () => window.__maudAlive().cur === "sleep", null, 6000);
    await shot(page, "alive-sleep");
    await page.mouse.move(e.x - 300, e.y - 300, { steps: 3 });
    await until(page, () => window.__maudAlive().cur === "wake", null, 2000);
    await until(page, () => window.__maudAlive().cur === "rest" && window.__maudAlive().looking === "ul", null, 6000);
    // off screen and a hidden tab: nothing plays
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(400);
    assert(!(await state(page)).running && (await playing(page)) === 0, "off screen: nothing plays");
    await toFooter(page);
    await until(page, () => window.__maudAlive().running, null, 3000);
    await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
    assert(!(await state(page)).running && (await playing(page)) === 0, "tab hidden: nothing plays");
    await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
    // she is still the chat's button
    await page.click(".foot-maud");
    await until(page, () => { const p = document.querySelector(".mc-panel"); return p && !p.hidden; }, null, 3000);
    assert((await page.evaluate(() => window.__csp)).length === 0, "CSP violations: " + (await page.evaluate(() => window.__csp)));
    await ctx.close();

    // ---- the browser plays neither copy (or would drop the transparency): the stills, eyes following
    const m2 = [];
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await wire(ctx2, m2);
    await ctx2.route(/\/img\/maud\/.*\.(webm|mov)$/, (r) => r.abort());
    const p2 = await ctx2.newPage();
    await p2.goto(BASE + "/index.html");
    await toFooter(p2);
    await until(p2, () => window.__maudAlive && window.__maudAlive().still && window.__maudAlive().looking === "c");
    assert(await p2.evaluate(() => document.querySelector(".foot-maud").classList.contains("is-still")), "falls back to the stills");
    await ctx2.close();

    // ---- reduced motion: no clips at all, the eyes still follow at once ------------------------------
    const m3 = [];
    const ctx3 = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await wire(ctx3, m3);
    const p3 = await ctx3.newPage();
    await p3.goto(BASE + "/index.html");
    await toFooter(p3);
    await until(p3, () => window.__maudAlive && window.__maudAlive().still && !!window.__maudAlive().looking);
    const e3 = await eyes(p3);
    await p3.mouse.move(e3.x - 400, e3.y, { steps: 2 });
    await sleep(30);
    assert((await state(p3)).looking === "l", "reduced motion: the eyes follow");
    assert(!m3.some((n) => /\.(webm|mov)$/.test(n)) && (await p3.$$(".fm-clip")).length === 0, "reduced motion: no clips: " + m3);
    await ctx3.close();

    // ---- phone: touch, no pointer to follow; sleeps and a touch wakes her ----------------------------
    const m4 = [];
    const ctx4 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await wire(ctx4, m4);
    await ctx4.addInitScript(() => { window.__maudSleepMs = 2500; });
    const p4 = await ctx4.newPage();
    await p4.goto(BASE + "/index.html");
    await toFooter(p4);
    await until(p4, () => window.__maudAlive && window.__maudAlive().ready && window.__maudAlive().cur === "rest");
    const w = await p4.evaluate(() => [document.querySelector(".foot-maud").getBoundingClientRect().width, document.documentElement.scrollWidth]);
    assert(w[0] === 120 && w[1] <= 390, "phone: 120 px box, no sideways scroll: " + w);
    await shot(p4, "alive-phone");
    await until(p4, () => window.__maudAlive().cur === "sleep", null, 12000);
    // tap plain text, well clear of any link (a tap near one follows it and leaves the page)
    const t4 = await p4.evaluate(() => {
      // the spot in the footer farthest from every link
      const f = document.querySelector(".footer").getBoundingClientRect(), links = [...document.querySelectorAll(".footer a")].map((a) => a.getBoundingClientRect());
      let best = [0, 0], bestD = -1;
      for (let y = Math.max(f.top, 0) + 10; y < Math.min(f.bottom, innerHeight) - 10; y += 8) for (let x = 10; x < innerWidth - 10; x += 8) {
        const d = Math.min(...links.map((r) => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom))));
        if (d > bestD) { bestD = d; best = [x, y]; }
      }
      return best;
    });
    await p4.touchscreen.tap(t4[0], t4[1]);
    await until(p4, () => ["wake", "rest"].includes(window.__maudAlive().cur), null, 3000);
    assert((await state(p4)).looking === null, "phone: no gaze to follow");
    await ctx4.close();

    // ---- every page with the footer
    const ctx5 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await wire(ctx5, []);
    const p5 = await ctx5.newPage();
    for (const f of fs.readdirSync(SITE).filter((n) => n.endsWith(".html"))) {
      const html = fs.readFileSync(path.join(SITE, f), "utf8");
      if (!html.includes("<!-- partial:footer -->")) continue;
      await p5.goto(BASE + "/" + f);
      await toFooter(p5);
      await until(p5, () => window.__maudAlive && window.__maudAlive().ready, null, 10000).catch(() => { throw new Error(f + ": the footer Maud never came alive"); });
    }
    await ctx5.close();
  } finally {
    await browser.close();
    srv.close();
  }
  console.log("ok");
})().catch((err) => { console.error(err); process.exit(1); });

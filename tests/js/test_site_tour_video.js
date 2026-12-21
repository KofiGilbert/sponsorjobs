// The homepage's tour video (site/script.js wireValues) end to end in headless Chromium, the site
// served with its real _headers (CSP included). Run by tests/test_site_tour_video.py.
// SJ_SHOTS=<dir> also saves screenshots: desktop 1440, Kofi's 1893x1183 window, the same window at
// 76% zoom, and a 390 phone.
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
const until = (page, fn, arg, ms = 15000) => page.waitForFunction(fn, arg, { timeout: ms });
const tv = (page) => page.evaluate(() => {
  const v = document.getElementById("tvVideo"), f = document.querySelector(".tv");
  const on = [...document.querySelectorAll(".val")].findIndex((b) => b.classList.contains("is-on"));
  return { t: v.currentTime, rs: v.readyState, seeking: v.seeking, paused: v.paused, muted: v.muted, mode: f.dataset.mode, on, controls: v.controls,
           cap: document.querySelector(".tv-cap").textContent, play: !document.querySelector(".tv-play").hidden,
           bar: !document.querySelector(".tv-bar").hidden, sound: document.querySelector(".tv-sound span").textContent,
           soundLabel: document.querySelector(".tv-sound").getAttribute("aria-label"),
           soundIcon: [...document.querySelectorAll(".tv-sound svg")].filter((x) => getComputedStyle(x).display !== "none").map((x) => x.getAttribute("class")).join(),
           nudge: document.querySelector(".tv-sound").classList.contains("is-nudge"),
           pauseLabel: document.querySelector(".tv-pause").getAttribute("aria-label"),
           mediaTop: document.querySelector(".vals-media").getBoundingClientRect().top };
});
const parts = (page) => page.evaluate(() => [...document.querySelectorAll(".val")].map((b) => [+b.dataset.t, +b.dataset.end]));
// bring step i to the live spot: its top 200px from the top of the window, under the pinned video's top
const toStep = async (page, i) => {
  await page.evaluate((k) => { const b = document.querySelectorAll(".val")[k]; window.scrollTo(0, window.scrollY + b.getBoundingClientRect().top - 200); }, i);
  await sleep(120);
};
const inPart = (page, i) => until(page, (k) => {
  const v = document.getElementById("tvVideo"), b = document.querySelectorAll(".val")[k];
  return v.readyState >= 1 && v.currentTime >= +b.dataset.t - 0.05 && v.currentTime <= +b.dataset.end && b.classList.contains("is-on");
}, i);

async function wire(ctx) {
  await ctx.route(/^https:\/\/(feed\.sponsorjobs\.ai|api\.github\.com|static\.cloudflareinsights\.com|api\.sponsorjobs\.ai|challenges\.cloudflare\.com)\//, (r) => r.abort());
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective + " " + e.blockedURI));
    window.__nudges = 0;   // how many times the sound button started its pulse
    document.addEventListener("DOMContentLoaded", () => {
      const b = document.querySelector(".tv-sound");
      if (!b) return;
      let on = false;
      new MutationObserver(() => { const now = b.classList.contains("is-nudge"); if (now && !on) window.__nudges++; on = now; })
        .observe(b, { attributes: true, attributeFilter: ["class"] });
    });
  });
}

(async () => {
  const { chromium } = findPlaywright();
  const srv = await serveSite(SITE, 0);
  const BASE = "http://127.0.0.1:" + srv.address().port;
  const browser = await chromium.launch();
  try {
    // ---- desktop 1440: muted autoplay, pinned, seek on scroll, pause, sound on, steps follow ---------------
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await wire(ctx);
    const page = await ctx.newPage();
    await page.goto(BASE + "/index.html");
    await sleep(400);
    let s = await tv(page);
    assert(s.paused && s.mode === "idle" && !s.controls && s.muted, "nothing plays before the section shows: " + JSON.stringify(s));
    const P = await parts(page);
    assert(P.length === 5 && P[2][0] <= 74.5 && P[2][1] >= 103, "five parts, Apply covers Autofill: " + JSON.stringify(P));

    await toStep(page, 0);
    await until(page, () => { const v = document.getElementById("tvVideo"); return !v.paused && v.currentTime > 26.2; });
    s = await tv(page);
    assert(s.mode === "scroll" && s.muted && s.bar && !s.play && s.sound === "Tap for sound", "muted autoplay on the Find step: " + JSON.stringify(s));
    // muted, the button names the action and shows the crossed-out speaker; it pulses once to be seen
    assert(s.soundLabel === "Tap for sound" && s.soundIcon === "i-off", "muted: Tap for sound, crossed-out speaker: " + JSON.stringify(s));
    await until(page, () => window.__nudges === 1, null, 3000);
    await shot(page, "desktop-1440-sound-nudge");
    await until(page, () => !document.querySelector(".tv-sound").classList.contains("is-nudge"), null, 5000);
    assert((await tv(page)).muted, "the pulse never turns the sound on");
    assert(s.t >= P[0][0] && s.t < P[0][1], "it plays the Find part: " + s.t);
    const nCues = await page.evaluate(() => document.getElementById("tvVideo").textTracks[0].cues.length);
    assert(nCues > 30, "the captions track loaded: " + nCues);
    await until(page, () => document.querySelector(".tv-cap").textContent.length > 0, null, 8000);
    const cap0 = (await tv(page)).cap;
    assert(/real jobs|sponsored visas|Tell me what you need|OPT/.test(cap0), "Maud's Jobs words show as a caption: " + cap0);
    await shot(page, "desktop-1440-step1-find");

    const pinned = [];
    for (let i = 1; i < 5; i++) {
      await toStep(page, i);
      await inPart(page, i);
      pinned.push(Math.round((await tv(page)).mediaTop));
      await sleep(i === 2 ? 2200 : 900);   // a moment of the part (Autofill needs a little longer to show the form)
      await shot(page, `desktop-1440-step${i + 1}`);
    }
    assert(pinned.every((t) => t === 170), "the video stays pinned 170px from the top: " + pinned);

    // the muted part loops: near its end it goes back to its start
    await page.evaluate((t) => { document.getElementById("tvVideo").currentTime = t; }, P[4][1] - 0.6);
    await until(page, (a) => { const v = document.getElementById("tvVideo"); return v.currentTime < a + 3 && !v.paused; }, P[4][0], 6000);

    // pause (WCAG 2.2.2): stays paused, scrolling still seeks while muted
    await page.click(".tv-pause");
    await until(page, () => document.querySelector(".tv-pause").getAttribute("aria-label") === "Play the tour", null, 3000);
    s = await tv(page);
    assert(s.paused && s.pauseLabel === "Play the tour", "the pause button pauses: " + JSON.stringify(s));
    await toStep(page, 1);
    await inPart(page, 1);
    await sleep(700);
    s = await tv(page);
    assert(s.paused && s.t >= P[1][0] - 0.05 && s.t < P[1][0] + 0.3, "paused, a scroll seeks but does not play: " + JSON.stringify(s));
    await page.click(".tv-pause");
    await until(page, () => !document.getElementById("tvVideo").paused);

    // sound on: from the step's start, then scrolling never moves the video
    await page.click(".tv-sound");
    s = await tv(page);
    assert(s.mode === "listen" && !s.muted && s.sound === "Mute" && s.soundLabel === "Mute the tour" && s.soundIcon === "i-on",
           "sound on: Mute, speaker with waves: " + JSON.stringify(s));
    await until(page, (a) => { const v = document.getElementById("tvVideo"); return !v.paused && v.currentTime >= a && v.currentTime < a + 2; }, P[1][0]);
    await shot(page, "desktop-1440-sound-on");
    const t1 = (await tv(page)).t;
    await toStep(page, 3);
    await sleep(800);
    s = await tv(page);
    assert(!s.paused && s.t > t1 && s.t < t1 + 2.5 && s.on === 1, "with sound on a scroll leaves Maud talking: " + JSON.stringify(s) + " from " + t1);
    // the steps follow the video's time
    await page.evaluate(() => { document.getElementById("tvVideo").currentTime = 126; });
    await until(page, () => document.querySelectorAll(".val")[3].classList.contains("is-on"));
    await page.evaluate(() => { document.getElementById("tvVideo").currentTime = 80; });
    await until(page, () => document.querySelectorAll(".val")[2].classList.contains("is-on"));
    // a click on a step jumps there, sound kept
    await page.click(".val:nth-child(5) .vals-step");
    await until(page, (a) => { const v = document.getElementById("tvVideo"); return v.currentTime >= a && v.currentTime < a + 2 && !v.muted; }, P[4][0]);
    assert((await tv(page)).on === 4, "the clicked step is the live one");
    // keyboard: Tab to a step and press Enter
    await page.focus(".val:nth-child(2) .vals-step");
    await page.keyboard.press("Enter");
    await until(page, (a) => { const v = document.getElementById("tvVideo"); return v.currentTime >= a && v.currentTime < a + 2; }, P[1][0]);
    // sound off: back to the step in view, muted
    await toStep(page, 3);
    await page.click(".tv-sound");
    await inPart(page, 3);
    s = await tv(page);
    assert(s.mode === "scroll" && s.muted && s.on === 3 && s.sound === "Tap for sound" && s.soundLabel === "Tap for sound" && s.soundIcon === "i-off",
           "sound off goes back to the step in view: " + JSON.stringify(s));
    // off screen: it pauses, and comes back playing
    await page.evaluate(() => window.scrollTo(0, 0));
    await until(page, () => document.getElementById("tvVideo").paused);
    await toStep(page, 2);
    await inPart(page, 2);
    await until(page, () => !document.getElementById("tvVideo").paused);
    assert((await page.evaluate(() => window.__nudges)) === 1, "the sound button pulsed once only, never again on later plays");
    const csp = await page.evaluate(() => window.__csp);
    assert(csp.length === 0, "no CSP violations: " + csp);
    await ctx.close();

    // ---- reduced motion: nothing moves until the person presses Play ----------------------------------
    const rctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await wire(rctx);
    const rp = await rctx.newPage();
    await rp.goto(BASE + "/index.html");
    await toStep(rp, 0);
    await sleep(1200);
    s = await tv(rp);
    assert(s.paused && s.mode === "idle" && s.play && !s.bar, "reduced motion: no autoplay, a Play button: " + JSON.stringify(s));
    await toStep(rp, 2);
    await sleep(600);
    assert((await tv(rp)).paused, "reduced motion: scrolling plays nothing");
    await shot(rp, "desktop-1440-reduced-motion");
    await rp.click(".tv-play");
    await until(rp, (a) => { const v = document.getElementById("tvVideo"); return !v.paused && !v.muted && v.currentTime >= a; }, P[2][0]);
    assert((await tv(rp)).mode === "listen", "Play starts the tour with sound from the step in view");
    assert((await rp.evaluate(() => window.__nudges)) === 0, "reduced motion: the sound button never pulses");
    await rctx.close();

    // ---- phone 390: one plain video above the steps, Play button, nothing on scroll -----------------
    const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await wire(pctx);
    const pp = await pctx.newPage();
    await pp.goto(BASE + "/index.html");
    await pp.evaluate(() => document.querySelector(".vals-media").scrollIntoView({ block: "center" }));
    await sleep(1000);
    s = await tv(pp);
    assert(s.paused && s.play && s.mode === "idle" && s.t === 0, "phone: no autoplay, a Play button: " + JSON.stringify(s));
    const geo = await pp.evaluate(() => {
      const m = document.querySelector(".vals-media"), b = document.querySelector(".val");
      return { pos: getComputedStyle(m).position, mBottom: m.getBoundingClientRect().bottom, bTop: b.getBoundingClientRect().top,
               w: m.getBoundingClientRect().width, steps: document.querySelectorAll(".vals-step").length, sw: document.documentElement.scrollWidth };
    });
    await pp.evaluate(() => document.querySelector(".vals-media").scrollIntoView({ block: "center" }));
    assert(geo.pos === "static" && geo.mBottom <= geo.bTop && geo.steps === 0 && geo.sw <= 390, "phone: the video sits above the steps, not pinned: " + JSON.stringify(geo));
    await shot(pp, "phone-390");
    for (let i = 0; i < 5; i++) { await pp.evaluate((k) => document.querySelectorAll(".val")[k].scrollIntoView({ block: "center" }), i); await sleep(150); }
    s = await tv(pp);
    assert(s.paused && s.t === 0, "phone: scrolling the steps never seeks: " + JSON.stringify(s));
    await pp.evaluate(() => document.querySelector(".vals-media").scrollIntoView({ block: "center" }));
    await pp.tap(".tv-play");
    await until(pp, () => { const v = document.getElementById("tvVideo"); return !v.paused && !v.muted && v.currentTime > 2.5; });
    await until(pp, () => /Maud|Job hunting/.test(document.querySelector(".tv-cap").textContent), null, 6000);   // the hello is two one-line cues
    await pp.evaluate(() => document.querySelector(".vals-media").scrollIntoView({ block: "center" }));
    await sleep(300);
    await shot(pp, "phone-390-playing");
    await pp.tap(".tv-pause");
    assert((await tv(pp)).paused, "phone: the pause button pauses");
    await pctx.close();

    // ---- screenshots at Kofi's window, at 100% and at his 76% zoom ------------------------------------
    if (SHOTS) {
      for (const [name, vp, dsf] of [["kofi-1893x1183", { width: 1893, height: 1183 }, 1],
                                     ["kofi-1893x1183-zoom76", { width: Math.round(1893 / 0.76), height: Math.round(1183 / 0.76) }, 0.76]]) {
        const c = await browser.newContext({ viewport: vp, deviceScaleFactor: dsf });
        await wire(c);
        const p = await c.newPage();
        await p.goto(BASE + "/index.html");
        for (const i of [0, 2]) {
          await toStep(p, i);
          await inPart(p, i);
          await sleep(i === 2 ? 2500 : 1500);
          await shot(p, `${name}-step${i + 1}`);
        }
        await c.close();
      }
    }
    console.log("ok");
  } finally {
    await browser.close();
    srv.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });

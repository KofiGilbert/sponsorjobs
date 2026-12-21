// The homepage's tour video end to end in headless Chromium, the site served with its real _headers
// (CSP included). The hero's app picture turns into Maud's tour (site/script.js wireHeroTour), and the
// features below show a still per step (wireValues). Run by tests/test_site_tour_video.py.
// SJ_SHOTS=<dir> also saves screenshots: desktop 1440, Kofi's 1893x1183 window, and a 390 phone.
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
  const v = document.getElementById("tvVideo"), f = document.getElementById("tv");
  const ch = [...document.querySelectorAll(".tv-ch")];
  return { t: v.currentTime, rs: v.readyState, paused: v.paused, muted: v.muted, mode: f.dataset.mode, controls: v.controls,
           shown: f.classList.contains("is-video"), src: v.currentSrc,
           ch: ch.findIndex((c) => c.hasAttribute("aria-current")), row: !document.querySelector(".tv-chapters").hidden,
           cap: document.querySelector(".tv-cap").textContent, play: !document.querySelector(".tv-play").hidden,
           playLabel: document.querySelector(".tv-play span").textContent,
           bar: !document.querySelector(".tv-bar").hidden, sound: document.querySelector(".tv-sound span").textContent,
           soundLabel: document.querySelector(".tv-sound").getAttribute("aria-label"),
           soundIcon: [...document.querySelectorAll(".tv-sound svg")].filter((x) => getComputedStyle(x).display !== "none").map((x) => x.getAttribute("class")).join(),
           pauseLabel: document.querySelector(".tv-pause").getAttribute("aria-label"),
           flat: document.getElementById("fx-band").classList.contains("is-flat") };
});
const parts = (page) => page.evaluate(() => [...document.querySelectorAll(".tv-ch")].map((b) => [+b.dataset.t, +b.dataset.end]));
// scroll down to the hero frame the way a person does (several scroll events), until scroll-fx has it flat
const toHero = async (page) => {
  const target = await page.evaluate(() => document.getElementById("fx-band").getBoundingClientRect().top + scrollY - 80);
  for (let k = 1; k <= 6; k++) { await page.evaluate((y) => window.scrollTo(0, y), Math.round(target * k / 6)); await sleep(90); }
};
const toStep = async (page, i) => {
  await page.evaluate((k) => { const b = document.querySelectorAll(".val")[k]; window.scrollTo(0, window.scrollY + b.getBoundingClientRect().top - 200); }, i);
  await sleep(150);
};
const playingIn = (page, a, b, muted) => until(page, ([x, y, m]) => {
  const v = document.getElementById("tvVideo");
  return !v.paused && v.currentTime >= x && v.currentTime < y && (m === null || v.muted === m);
}, [a, b, muted === undefined ? null : muted]);

async function wire(ctx, log) {
  await ctx.route(/^https:\/\/(feed\.sponsorjobs\.ai|api\.github\.com|static\.cloudflareinsights\.com|api\.sponsorjobs\.ai|challenges\.cloudflare\.com)\//, (r) => r.abort());
  if (log) ctx.on("request", (r) => log.push(r.url()));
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
    // ---- desktop 1440 ---------------------------------------------------------------------------
    const reqs = [];
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await wire(ctx, reqs);
    const page = await ctx.newPage();
    await page.goto(BASE + "/index.html");
    await sleep(600);
    let s = await tv(page);
    const P = await parts(page);
    assert(P.length === 5 && P[0][0] === 27 && P[2][0] <= 74.8 && P[2][1] >= 103.4 && P[4][1] <= 152.7, "five parts, Find from 27 s, Apply covers Autofill: " + JSON.stringify(P));
    assert(await page.evaluate(() => document.querySelectorAll("video").length === 1 && !document.querySelector(".vals video")), "one video on the page, none in the features");
    // on load: the screenshot only, nothing of the video fetched
    assert(s.paused && s.mode === "idle" && !s.controls && s.muted && !s.shown && s.rs === 0 && !s.bar && s.row && s.ch === 0,
           "on load the hero is the screenshot, the video not loaded: " + JSON.stringify(s));
    assert(!reqs.some((u) => /\.mp4|tour-maud-hd-poster|\.vtt/.test(u)), "no video bytes with the page: " + reqs.filter((u) => /tour/.test(u)));
    await shot(page, "desktop-1440-landing");

    // the first scroll starts loading; nothing plays while the board is still tilted
    await page.evaluate(() => window.scrollTo(0, 120));
    await sleep(500);
    s = await tv(page);
    assert(s.mode === "idle" && s.paused && !s.flat && !s.shown, "tilted: nothing plays yet: " + JSON.stringify(s));
    await until(page, () => document.getElementById("tvVideo").readyState >= 1, null, 10000);
    assert(reqs.some((u) => /tour-maud-hd\.mp4/.test(u)) && !reqs.some((u) => /tour-maud-sm\.mp4/.test(u)), "desktop loads the HD file");

    // flat and fully in view: it fades in, muted, from the Jobs part, with captions
    await toHero(page);
    await playingIn(page, 26.9, 40, true);
    await until(page, () => getComputedStyle(document.getElementById("tvVideo")).opacity === "1", null, 3000);
    s = await tv(page);
    assert(s.flat && s.mode === "muted" && s.shown && s.bar && !s.play && s.sound === "Tap for sound" && s.soundIcon === "i-off" && s.ch === 0,
           "muted autoplay from Find: " + JSON.stringify(s));
    const geo = await page.evaluate(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(); };
      return { f: box(document.getElementById("tv")), v: box(document.getElementById("tvVideo")), i: box(document.querySelector("#tv img")) };
    });
    assert(geo.v === geo.i && geo.v === geo.f, "the video fills exactly the screenshot's box: " + JSON.stringify(geo));
    await until(page, () => window.__nudges === 1, null, 3000);
    await shot(page, "desktop-1440-sound-nudge");
    await until(page, () => !document.querySelector(".tv-sound").classList.contains("is-nudge"), null, 5000);
    assert((await tv(page)).muted, "the pulse never turns the sound on");
    const nCues = await page.evaluate(() => document.getElementById("tvVideo").textTracks[0].cues.length);
    assert(nCues > 30, "the captions track loaded: " + nCues);
    await until(page, () => document.querySelector(".tv-cap").textContent.length > 0, null, 8000);
    assert(/real jobs|sponsored visas|Tell me what you need|OPT/.test((await tv(page)).cap), "Maud's Jobs words show as a caption");
    await shot(page, "desktop-1440-playing");

    // the row of parts follows the video, and a click jumps there, still muted
    await page.evaluate(() => { document.getElementById("tvVideo").currentTime = 80; });
    await until(page, () => document.querySelectorAll(".tv-ch")[2].getAttribute("aria-current") === "step");
    await page.evaluate(() => { document.getElementById("tvVideo").currentTime = 112; });   // the Tracker counts as Apply
    await sleep(500);
    assert((await tv(page)).ch === 2, "the Tracker part marks Apply");
    await page.click(".tv-ch:nth-child(4)");
    await playingIn(page, P[3][0] - 0.05, P[3][0] + 2.5, true);
    assert((await tv(page)).ch === 3, "Projects is marked");
    await page.click(".tv-ch:nth-child(3)");
    await playingIn(page, P[2][0] - 0.05, P[2][0] + 2.5, true);
    await sleep(1200);
    await shot(page, "desktop-1440-chapter-apply");

    // pause (WCAG 2.2.2) and play
    await page.click(".tv-pause");
    await until(page, () => document.querySelector(".tv-pause").getAttribute("aria-label") === "Play the tour", null, 3000);
    assert((await tv(page)).paused, "the pause button pauses");
    await page.click(".tv-pause");
    await until(page, () => !document.getElementById("tvVideo").paused);

    // off screen it pauses, back on screen it plays on
    await toStep(page, 1);
    await until(page, () => document.getElementById("tvVideo").paused);
    await toHero(page);
    await until(page, () => !document.getElementById("tvVideo").paused);

    // muted, it goes round again from Jobs
    await page.evaluate(() => { document.getElementById("tvVideo").currentTime = 151.8; });
    await playingIn(page, 26.9, 30, true);

    // Tap for sound: Maud's whole tour from her hello, with her voice
    await page.click(".tv-sound");
    await playingIn(page, 0, 2.5, false);
    s = await tv(page);
    assert(s.mode === "listen" && s.sound === "Mute" && s.soundLabel === "Mute the tour" && s.soundIcon === "i-on" && s.ch === -1,
           "sound on from the start; no part marked during the hello: " + JSON.stringify(s));
    await shot(page, "desktop-1440-sound-on");
    // a part keeps the sound on
    await page.click(".tv-ch:nth-child(5)");
    await playingIn(page, P[4][0] - 0.05, P[4][0] + 2.5, false);
    assert((await tv(page)).ch === 4, "Interview is marked");
    // Mute: muted again, playing on where it was
    const tm = (await tv(page)).t;
    await page.click(".tv-sound");
    s = await tv(page);
    assert(s.mode === "muted" && s.muted && !s.paused && s.t >= tm && s.sound === "Tap for sound", "Mute keeps it playing, muted: " + JSON.stringify(s));
    assert((await page.evaluate(() => window.__nudges)) === 1, "the sound button pulsed once only");

    // the features: a still per step, switching with the step in view; no video there
    for (let i = 0; i < 5; i++) {
      await toStep(page, i);
      await until(page, (k) => document.querySelectorAll(".vals-pic")[k].classList.contains("is-on") && document.querySelectorAll(".val")[k].classList.contains("is-on"), i);
      await until(page, (k) => { const im = document.querySelectorAll(".vals-pic img")[k]; return im.complete && im.naturalWidth === 1600; }, i);
      if (i === 0 || i === 2) { await sleep(400); await shot(page, `desktop-1440-step${i + 1}`); }
    }
    assert(await page.evaluate(() => document.querySelectorAll(".vals-pic.is-on").length === 1 && getComputedStyle(document.querySelector(".val-pic")).display === "none"),
           "desktop: one still at a time, no per-step pictures");
    assert(await page.evaluate(() => document.getElementById("tvVideo").paused), "the hero tour pauses while the features are on screen");
    const csp = await page.evaluate(() => window.__csp);
    assert(csp.length === 0, "no CSP violations: " + csp);
    await ctx.close();

    // ---- reduced motion: the screenshot and a Play button, nothing moves until pressed -------------
    const rctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await wire(rctx);
    const rp = await rctx.newPage();
    await rp.goto(BASE + "/index.html");
    await toHero(rp);
    await sleep(1200);
    s = await tv(rp);
    assert(s.paused && s.mode === "idle" && s.play && s.playLabel === "Play the tour" && !s.bar && !s.shown && s.flat,
           "reduced motion: no autoplay, a Play button: " + JSON.stringify(s));
    assert(await rp.evaluate(() => getComputedStyle(document.getElementById("tvVideo")).transitionDuration === "0s"), "reduced motion: no crossfade");
    assert(await rp.evaluate(() => getComputedStyle(document.querySelector(".band-bg"), "::before").animationName === "none"), "reduced motion: the rings stay still");
    await shot(rp, "desktop-1440-reduced-motion");
    await rp.click(".tv-play");
    await playingIn(rp, 0, 3, false);
    s = await tv(rp);
    assert(s.mode === "listen" && s.bar && !s.play, "Play starts the tour with sound from the start: " + JSON.stringify(s));
    await until(rp, () => document.getElementById("tv").classList.contains("is-video"), null, 3000);
    assert((await rp.evaluate(() => window.__nudges)) === 0, "reduced motion: the sound button never pulses");
    await rctx.close();

    // ---- phone 390: the same hero tour from the small file; each step shows its own still ----------
    const preqs = [];
    const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await wire(pctx, preqs);
    const pp = await pctx.newPage();
    await pp.goto(BASE + "/index.html");
    await sleep(400);
    assert(!preqs.some((u) => /\.mp4/.test(u)), "phone: no video bytes with the page");
    await toHero(pp);
    await playingIn(pp, 26.9, 40, true);
    s = await tv(pp);
    assert(/tour-maud-sm\.mp4$/.test(s.src) && s.mode === "muted", "phone: the small file, muted: " + JSON.stringify(s));
    const pgeo = await pp.evaluate(() => {
      const ch = [...document.querySelectorAll(".tv-ch")].map((c) => c.getBoundingClientRect());
      const pics = [...document.querySelectorAll(".val-pic")].map((p) => getComputedStyle(p).display);
      return { sw: document.documentElement.scrollWidth, oneLine: ch.every((r) => Math.abs(r.top - ch[0].top) < 1), rowRight: ch[4].right,
               media: getComputedStyle(document.querySelector(".vals-media")).display, pics };
    });
    assert(pgeo.sw <= 390 && pgeo.oneLine && pgeo.rowRight <= 390 && pgeo.media === "none" && pgeo.pics.every((d) => d === "block"),
           "phone: no sideways scroll, the parts on one line, a still per step: " + JSON.stringify(pgeo));
    await sleep(1500);
    await shot(pp, "phone-390-playing");
    await pp.evaluate(() => document.querySelectorAll(".val")[2].scrollIntoView({ block: "center" }));
    await sleep(600);
    await shot(pp, "phone-390-step3");
    await pctx.close();

    // ---- screenshots at Kofi's window ---------------------------------------------------------------
    if (SHOTS) {
      const c = await browser.newContext({ viewport: { width: 1893, height: 1183 }, deviceScaleFactor: 1 });
      await wire(c);
      const p = await c.newPage();
      await p.goto(BASE + "/index.html");
      await toHero(p);
      await playingIn(p, 26.9, 40, true);
      await sleep(2500);
      await shot(p, "kofi-1893x1183-playing");
      await c.close();
    }
    console.log("ok");
  } finally {
    await browser.close();
    srv.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });

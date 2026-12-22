// The website's download control (site/script.js) with a faked GitHub release: macOS (Apple Silicon,
// Intel), Windows and Linux (.deb, .AppImage) each link to their own file, the line under the
// button is the one first-open step, and download.html is the same control with no steps section.
// Run by tests/test_site_downloads.py. SJ_SHOTS=<dir> saves screenshots.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", ".."), SITE = path.join(ROOT, "site");
const { serveSite } = require("./site_maud_fake.js");
const assert = (c, m) => { if (!c) throw new Error(m); };
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}
const DL = "https://github.com/KofiGilbert/sponsorjobs/releases/download/v9.9.9/";
const FILES = ["SponsorJobs-9.9.9-arm64.dmg", "SponsorJobs-9.9.9-x64.dmg", "SponsorJobs-Setup-9.9.9.exe",
               "SponsorJobs-9.9.9-amd64.deb", "SponsorJobs-9.9.9-x86_64.AppImage", "latest.yml"];
const RELEASE = { tag_name: "v9.9.9", published_at: "2026-12-21T12:00:00Z",
  assets: FILES.map((n) => ({ name: n, size: 440401920, browser_download_url: DL + n })) };
const SHOTS = process.env.SJ_SHOTS || "";
const shot = async (p, n) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, n + ".png") }); } };

(async () => {
  const { chromium } = findPlaywright();
  const srv = await serveSite(SITE, 0);
  const BASE = "http://127.0.0.1:" + srv.address().port;
  const browser = await chromium.launch();
  const errors = [];
  // chip: what Chrome's userAgentData reports ("arm", "x86"), or null for a browser that tells nothing
  async function page(ua, chip) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, userAgent: ua });
    await ctx.addInitScript((c) => {
      const v = c ? { platform: "macOS", getHighEntropyValues: () => Promise.resolve({ architecture: c }) } : undefined;
      Object.defineProperty(Navigator.prototype, "userAgentData", { configurable: true, get: () => v });
    }, chip);
    await ctx.route(/^https:\/\/(feed\.sponsorjobs\.ai|static\.cloudflareinsights\.com|api\.sponsorjobs\.ai|challenges\.cloudflare\.com)\//, (r) => r.abort());
    await ctx.route("https://api.github.com/**", (r) => r.request().url().includes("/releases/latest")
      ? r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(RELEASE) })
      : r.abort());
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(String(e)));
    if (process.env.SJ_DEBUG) p.on("console", (m) => console.log("console", m.text()));
    return p;
  }
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  const LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  try {
    // ---- a Mac: Apple Silicon first, Intel in the menu
    const p = await page(MAC, "arm");
    await p.goto(BASE + "/index.html");
    await p.waitForFunction(() => document.querySelector("#dlc .dlc-main").href.endsWith("arm64.dmg"));
    assert((await p.$$eval("#dlc .dlc-tab", (t) => t.map((x) => x.textContent))).join() === "Windows,macOS,Linux", "three OS tabs");
    assert((await p.$$(".dlc-hint")).length === 0, "no line under the button");
    await p.click("#dlc .dlc-pick");
    await p.click("#dlc .dlc-item:has-text('.dmg (Intel)')");
    assert((await p.getAttribute("#dlc .dlc-main", "href")) === DL + "SponsorJobs-9.9.9-x64.dmg", "Intel file");
    // ---- Linux tab: a menu of the two files
    await p.click("#dlc .dlc-tab[data-os=linux]");
    await p.click("#dlc .dlc-pick");
    const items = await p.$$eval("#dlc .dlc-menu a", (a) => a.map((x) => [x.textContent, x.href]));
    assert(JSON.stringify(items) === JSON.stringify([[".deb (Ubuntu, Debian)", DL + "SponsorJobs-9.9.9-amd64.deb"],
      [".AppImage (other Linux)", DL + "SponsorJobs-9.9.9-x86_64.AppImage"]]), "linux files: " + JSON.stringify(items));
    assert((await p.$$eval("#dlc .dlc-tab[aria-selected=true]", (t) => t.map((x) => x.dataset.os))).join() === "linux", "one tab selected");
    await p.waitForTimeout(350);                                   // the old tab's underline fades out
    await shot(p, "home-linux-menu");
    await p.keyboard.press("Escape");
    await p.click("#dlc .dlc-tab[data-os=win]");
    await p.click("#dlc .dlc-pick");
    assert((await p.getAttribute("#dlc .dlc-menu a", "href")) === DL + "SponsorJobs-Setup-9.9.9.exe", "windows file");
    // ---- download.html: the same control, no steps
    await p.goto(BASE + "/download.html");
    await p.waitForFunction(() => document.querySelector("#dlc-page .dlc-main").href.endsWith("arm64.dmg"));
    assert(!(await p.$(".steps")) && !(await p.$("#steps-h")), "no install steps section");
    assert((await p.textContent("#dl-meta")).startsWith("Version 9.9.9"), "version line");
    await shot(p, "download-mac");
    // ---- a Linux visitor gets the Linux tab first
    const q = await page(LINUX, null);
    await q.goto(BASE + "/download.html");
    await q.waitForFunction(() => document.querySelector("#dlc-page .dlc-tab[data-os=linux]").getAttribute("aria-selected") === "true");
    await shot(q, "download-linux");
    // ---- an Intel Mac whose browser says so (Chrome, Edge) gets the Intel file first
    const r = await page(MAC, "x86");
    await r.goto(BASE + "/index.html");
    await r.waitForFunction(() => document.querySelector("#dlc .dlc-main").href.endsWith("x64.dmg"));
    // ---- a phone can't run the app: an iPhone ("like Mac OS X") gets the platforms line, a Mac doesn't,
    // and Pricing stays in the nav on a 390px phone (2026-12-22)
    assert(!(await r.$("#dlc .dlc-phone")), "no phone line on a Mac");
    const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
    const ph = await page(IPHONE, null);
    await ph.setViewportSize({ width: 390, height: 844 });
    await ph.goto(BASE + "/index.html");
    await ph.waitForSelector("#dlc .dlc-phone");
    assert((await ph.textContent("#dlc .dlc-phone")) === "Available for macOS, Windows and Linux.", "phone line");
    assert(await ph.isVisible(".nav-pricing"), "Pricing in the phone nav");
    await shot(ph, "home-iphone");
    assert(!errors.length, "page errors: " + errors.join(" | "));
  } finally { await browser.close(); srv.close(); }
  console.log("ok");
})().catch((e) => { console.error(e); process.exit(1); });

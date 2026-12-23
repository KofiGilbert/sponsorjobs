// (2026-12-23, the owner) The tour holds the app, with REAL input: ui/static/tour_lock.js in headless
// Chromium, the person's clicks, wheel turns and keys sent by Playwright (trusted events, as a
// person's), the tour's own clicks and focus by the page (element.click(), focus()). Prints "ok".
//   node tour_lock_browser.js
"use strict";
const fs = require("fs");
const path = require("path");

function findPlaywright() {
  const cands = [process.env.SJ_PLAYWRIGHT_DIR,
                 path.join(__dirname, "..", "..", "shell-electron", "node_modules", "playwright"),
                 path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")];
  for (const c of cands) { if (c && fs.existsSync(path.join(c, "package.json"))) return require(c); }
  throw new Error("playwright not found");
}
const SRC = fs.readFileSync(path.resolve(__dirname, "..", "..", "ui", "static", "tour_lock.js"), "utf8");
const CSS = fs.readFileSync(path.resolve(__dirname, "..", "..", "ui", "static", "styles.css"), "utf8")
  .split("\n").filter((l) => l.startsWith(".tour-shield")).join("\n");
const assert = (c, m) => { if (!c) throw new Error(m); };

const PAGE = `<!doctype html><html><head><style>
  body { margin: 0; font: 14px sans-serif; }
  #side { position: absolute; left: 10px; top: 10px; width: 120px; height: 40px; }
  #box { position: absolute; left: 10px; top: 80px; width: 200px; }
  #list { position: absolute; left: 300px; top: 10px; width: 200px; height: 100px; overflow: auto; }
  #list div { height: 1000px; }
  #pop { position: fixed; left: 600px; top: 10px; width: 200px; height: 100px; background: #eee; z-index: 5; }
  #pop[hidden] { display: none; }
  ${CSS}
</style></head><body>
  <button id="side">Jobs</button>
  <input id="box">
  <div id="list"><div>long</div></div>
  <div id="pop" role="dialog" aria-modal="true" hidden><button id="popOk">OK</button></div>
</body></html>`;

(async () => {
  const { chromium } = findPlaywright();
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.setContent(PAGE);
    await page.addScriptTag({ content: SRC });
    await page.evaluate(() => {
      window.got = { side: 0, popOk: 0, nudge: 0, focus: 0, esc: 0, keysOnBox: 0 };
      document.querySelector("#side").addEventListener("click", () => { window.got.side += 1; });
      document.querySelector("#popOk").addEventListener("click", () => { window.got.popOk += 1; });
      document.addEventListener("keydown", (e) => { if (e.key === "Escape") window.got.esc += 1; });
      document.querySelector("#box").addEventListener("keydown", () => { window.got.keysOnBox += 1; });
      const overlay = () => { const p = document.querySelector("#pop"); return p.hidden ? null : p; };
      window.ctl = TourLock.install(window, {
        pass: (t) => { const o = overlay(); return !!(o && t && t.closest && t.closest("#pop")); },
        nudge: () => { window.got.nudge += 1; },
        focus: () => { window.got.focus += 1; },
      });
    });
    const got = () => page.evaluate(() => Object.assign({}, window.got));
    const center = async (sel) => { const b = await page.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

    // before the hello: the page is the person's
    await page.mouse.click(...await center("#side"));
    assert((await got()).side === 1, "before the tour: a click works");

    // the hello: a box being typed in lets go of the keyboard
    await page.mouse.click(...await center("#box"));
    await page.keyboard.type("ab");
    await page.evaluate(() => window.ctl.set(true, false));
    assert(await page.evaluate(() => document.activeElement === document.body), "lock on: the focused box let go");
    assert(await page.evaluate(() => !!document.querySelector("#tourShield") && !document.querySelector("#tourShield").hidden), "the layer shows");

    // the person's clicks reach nothing; each press shows Next
    await page.mouse.click(...await center("#side"));
    await page.mouse.click(...await center("#box"));
    let g = await got();
    assert(g.side === 1, "locked: the sidebar click did nothing");
    assert(g.nudge === 2, "locked: each press nudged Next (" + g.nudge + ")");
    assert(await page.evaluate(() => document.activeElement !== document.querySelector("#box")), "locked: the box did not take focus");
    // what is under the pointer is the clear layer
    assert(await page.evaluate(([x, y]) => document.elementFromPoint(x, y).id, await center("#side")) === "tourShield", "the layer is on top");

    // typing never lands in the page, Esc does not act, Tab goes to the bubble
    await page.keyboard.type("xyz");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    g = await got();
    assert(await page.evaluate(() => document.querySelector("#box").value) === "ab", "locked: typing did not land in the box");
    assert(g.esc === 0, "locked: Esc reached no listener");
    assert(g.focus === 1, "locked: Tab asked for the bubble");
    assert(await page.evaluate(() => document.activeElement === document.body), "locked: Tab moved no focus in the page");

    // a wheel turn scrolls nothing
    await page.mouse.move(...await center("#list"));
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(150);
    assert(await page.evaluate(() => document.querySelector("#list").scrollTop) === 0, "locked: the wheel scrolled nothing");

    // the tour's own demos: programmatic clicks, focus and typing still work
    await page.evaluate(() => { document.querySelector("#side").click(); const b = document.querySelector("#box"); b.focus(); b.value = "demo"; });
    g = await got();
    assert(g.side === 2, "locked: the tour's own .click() works");
    assert(await page.evaluate(() => document.activeElement === document.querySelector("#box")), "locked: the tour's own focus() works");
    await page.keyboard.type("q");
    assert(await page.evaluate(() => document.querySelector("#box").value) === "demo", "locked: the person's typing does not land even in a focused box");
    assert((await got()).keysOnBox === 2, "locked: the box's own key listener never heard the person");
    await page.evaluate(() => document.activeElement.blur());

    // a system pop-up shows: its own button works, the rest still waits
    await page.evaluate(() => { document.querySelector("#pop").hidden = false; window.ctl.set(true, true); });
    await page.mouse.click(...await center("#popOk"));
    await page.mouse.click(...await center("#side"));
    g = await got();
    assert(g.popOk === 1, "a system pop-up stays usable");
    assert(g.side === 2, "with the pop-up up, the app still waits");
    await page.evaluate(() => { document.querySelector("#pop").hidden = true; window.ctl.set(true, false); });

    // Done: the page is the person's again
    await page.evaluate(() => window.ctl.set(false));
    await page.mouse.click(...await center("#side"));
    await page.mouse.click(...await center("#box"));
    await page.keyboard.type("c");
    await page.keyboard.press("Escape");
    g = await got();
    assert(g.side === 3, "after Done: the sidebar clicks");
    assert(await page.evaluate(() => document.querySelector("#box").value) === "democ", "after Done: typing lands");
    assert(g.esc === 1, "after Done: Esc acts");
    assert(await page.evaluate(() => document.querySelector("#tourShield").hidden), "after Done: no layer");
    // the app repaints Maud on every `hidden` mutation and asks the lock again each time: that must
    // settle (writing `hidden` again unchanged is a mutation: it once looped and froze the page)
    const idle = await page.evaluate(() => new Promise((res) => {
      let n = 0;
      const mo = new MutationObserver(() => { n += 1; if (n < 1000) window.ctl.set(false); });
      mo.observe(document.body, { subtree: true, attributes: true });
      window.ctl.set(false); window.ctl.set(false);
      setTimeout(() => { mo.disconnect(); res(n); }, 200);
    }));
    assert(idle === 0, "asking again with nothing changed writes nothing (" + idle + " mutations)");
    console.log("ok");
  } finally { await browser.close(); }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

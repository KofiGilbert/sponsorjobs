// (2026-12-26, the owner) Maud's volume slider, with a REAL mouse: every move sends the app a new
// value, and the app sends the whole bubble back. The drag must live through that, the speaker's
// picture must change while the person still holds the slider, and a bubble that changed meanwhile
// shows once they let go. ui/static/orb.js and orb_core.js in headless Chromium. Prints "ok".
"use strict";
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };

(async () => {
  const { chromium } = require(process.env.SJ_PLAYWRIGHT_DIR);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 420, height: 320 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const body = read("ui/templates/orb.html").replace(/[\s\S]*<body[^>]*>/, "").replace(/<\/body>[\s\S]*/, "")
      .replace(/<script[\s\S]*?<\/script>/g, "").replace(/\{[{%][\s\S]*?[%}]\}/g, "").replace(/<(video|img|source)[^>]*>/g, "");
    await page.setContent(`<!doctype html><html><head><style>${read("ui/static/orb.css")}</style></head><body>${body}</body></html>`);
    await page.addScriptTag({ content: read("ui/static/orb_core.js") });
    // the app's side: #src is the bubble it copies; a value from the slider changes it, and it is sent again
    await page.evaluate(() => {
      const src = document.createElement("div");
      src.innerHTML = '<span class="bb-row bb-hello"><span class="bb-vol"><button class="btn bb-mute"></button>'
        + '<input class="bb-range" type="range" min="0" max="100" step="5" value="70"></span><button class="btn btn-primary">Start the tour</button></span>';
      const slider = src.querySelector("input"), go = src.querySelector(".btn-primary");
      const n = () => {};
      let upd = n;
      window.values = [];
      window.send = () => { const b = window.OrbCore.snapshot(src); b.cls = "bb-fill"; upd({ visible: true, bubble: b, labels: {} }); };
      window.rename = (t) => { go.textContent = t; window.send(); };
      window.orbShell = { onUpdate: (f) => { upd = f; }, onIdle: n, onCursor: n, onView: n, size: n, drag: n, dragEnd: n, move: n, reset: n, through: n,
        event: (d) => {
          if (d.kind !== "act" || d.op !== "input") return;
          const node = window.OrbCore.resolve(src, d.p);
          if (node !== slider) throw new Error("the value reached another control");
          slider.value = d.value; window.values.push(Number(d.value));
          src.querySelector(".bb-mute").classList.toggle("is-muted", Number(d.value) === 0);
          window.send();
        } };
    });
    await page.addScriptTag({ content: read("ui/static/orb.js") });
    await page.evaluate(() => window.send());
    const box = async () => page.locator("#orbBubble input").boundingBox();
    const now = () => page.evaluate(() => { const b = document.querySelector("#orbBubble"), r = b.querySelector("input");
      return { type: r.type, value: Number(r.value), fill: r.style.getPropertyValue("--v"), muted: !!b.querySelector(".is-muted"), words: b.textContent.trim() }; });
    let s = await now();
    assert(s.type === "range" && s.value === 70 && s.fill === "70%", "the slider shows 70: " + JSON.stringify(s));
    const b = await box(), at = (f) => [b.x + 7 + (b.width - 14) * f, b.y + b.height / 2];
    await page.mouse.move(...at(0.7)); await page.mouse.down();
    for (const f of [0.6, 0.5, 0.4, 0.2]) await page.mouse.move(...at(f));
    assert((await now()).value === 20, "one drag follows the mouse through its own redraws: " + JSON.stringify(await now()));
    await page.mouse.move(...at(-0.3));
    s = await now();
    assert(s.value === 0 && s.muted, "still held at zero, the speaker already shows muted: " + JSON.stringify(s));
    await page.evaluate(() => window.rename("Next"));
    await page.mouse.move(...at(0.5));
    assert((await now()).value === 50, "the bubble changing meanwhile does not end the drag");
    await page.mouse.up();
    s = await now();
    assert(s.words === "Next" && s.value === 50 && !s.muted, "let go: the bubble is up to date: " + JSON.stringify(s));
    await page.locator("#orbBubble input").focus();
    await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight");
    assert((await now()).value === 60, "the arrow keys move it, and keep the focus: " + JSON.stringify(await now()));
    assert(!errors.length, errors.join("; "));
    console.log("ok");
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });

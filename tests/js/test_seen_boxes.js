// (2026-12-25) Autofill fills what the person can see. In real headless Chromium with the real fill
// engine: a box, a choice, a list or a frame kept out of sight in any of these ways is never read as
// a field (or is left at the look just before filling), and every ordinary design still is.
// Everyone and every page here is made up.
"use strict";
const path = require("path"), fs = require("fs"), assert = require("assert");
const ROOT = path.join(__dirname, "..", "..");
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found");
}
const { chromium } = findPlaywright();
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");

const box = '<label for=p>Phone</label><input id=p name=phone type=tel>';
const inside = (style, more) => `<div style="${style}">${more || box}</div>`;
const HIDDEN = {
  "parked left": inside("position:absolute;left:-9999px"),
  "parked right": inside("position:absolute;left:5000px"),
  "see-through around it": inside("opacity:0"),
  "nearly see-through": inside("opacity:0.01"),
  "see-through in two steps": inside("opacity:0.3", inside("opacity:0.3")),
  "no height": inside("height:0;overflow:hidden"),
  "one pixel": inside("position:absolute;width:1px;height:1px;overflow:hidden"),
  "clip-path": inside("clip-path:inset(100%)"),
  "clip-path half": inside("clip-path:inset(50%)"),
  "clip-path point": inside("clip-path:circle(0)"),
  "clip": inside("position:absolute;clip:rect(0 0 0 0)"),
  "shrunk": inside("transform:scale(0.001)"),
  "not visible": inside("visibility:hidden"),
  "words with no colour": '<label for=p>Phone</label><input id=p name=phone type=tel style="color:transparent">',
  "behind the page": '<style>body{background:none}main{background:#fff}</style>' + inside("position:absolute;z-index:-1;top:20px"),
  "behind a white sheet": `<div style="position:relative">${box}<div style="position:absolute;inset:0;background:#fff"></div></div>`,
  "a list": inside("opacity:0", '<label for=p>Phone</label><select id=p name=phone><option>Select<option>Yes<option>No</select>'),
  "a choice": inside("opacity:0", '<fieldset><legend>Phone</legend><label><input type=radio name=q id=p value=Yes>Yes</label><label><input type=radio name=q value=No>No</label></fieldset>'),
};
const SEEN = {
  "plain": box,
  "far down": '<div style="height:3000px"></div>' + box,
  "in a panel that scrolls": inside("height:200px;overflow:auto", '<div style="height:900px"></div>' + box),
  "in a panel a script scrolls": inside("height:200px;overflow:hidden;position:relative", '<div style="height:900px"></div>' + box),
  "a page that does not scroll itself": '<style>html,body{height:100%;overflow:hidden}main{height:100%;overflow:auto}</style><div style="height:2000px"></div>' + box,
  "a label floating on it": '<div style="position:relative"><label for=p style="position:absolute;inset:0;background:#fff;padding:10px">Phone</label><input id=p name=phone type=tel style="height:40px;width:100%"></div>',
  "a clear layer over it": `<div style="position:relative">${box}<div style="position:absolute;inset:0"></div></div>`,
  "rounded, faded a little": inside("opacity:0.8", '<label for=p>Phone</label><input id=p name=phone type=tel style="border-radius:30px;height:40px">'),
  "placed out of a cut box": '<div style="height:0;overflow:hidden"><div style="position:absolute;top:300px">' + box + "</div></div>",
  "under a sticky header": '<header style="position:sticky;top:0;height:70px;background:#fff;z-index:9">Site</header><div style="height:1500px"></div>' + box,
  "drawn radios": '<style>.r{opacity:0;position:absolute}</style><fieldset><legend>Phone</legend><label><input class=r type=radio name=q id=p value=Yes><span>Yes</span></label><label><input class=r type=radio name=q value=No><span>No</span></label></fieldset>',
  "a drawn list, the browser's own beside it": '<label for=p>Phone</label><div><select id=p name=phone style="position:absolute;width:1px;height:1px;clip:rect(0 0 0 0)"><option>Select<option>Yes<option>No</select><span class="select2" style="display:block;width:200px;height:30px;border:1px solid">Select</span></div>',
  "a list with a see-through input": '<label id=lp for=p>Phone</label><div style="position:relative;height:36px;width:300px;border:1px solid"><span>Select</span><input id=p role=combobox aria-expanded=false aria-labelledby=lp style="opacity:0;position:absolute;inset:0;width:100%"></div>',
};
const page$ = (body) => `<!doctype html><meta charset=utf-8><title>Data Analyst - Apply</title><style>body{font:16px sans-serif;margin:30px}</style><main><h1>Apply for Data Analyst</h1>
<form method=post><label for=n>Full name *</label><input id=n name=full_name required><label for=e>Email *</label><input id=e type=email name=email required>${body}<p><button>Submit application</button></form></main>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
  // read, then the look just before filling: is the Phone field one the walk would fill?
  const filled = async (body) => {
    await page.setContent(page$(body));
    await page.evaluate(CORE + "\n;0"); await page.evaluate(POINTER + "\n;0");
    return page.evaluate(async () => {
      const T = window.TailorAutofill;
      const f = T.extractForm({}).find((x) => /phone/i.test(x.label));
      if (!f) return "";
      const w = await T.walkTo(f.ref);
      return w.ok && !w.unseen ? "filled" : "";
    });
  };
  const bad = [];
  try {
    for (const [name, body] of Object.entries(HIDDEN)) if (await filled(body)) bad.push("filled out of sight: " + name);
    for (const [name, body] of Object.entries(SEEN)) if (!(await filled(body))) bad.push("not filled, though in sight: " + name);
    // the engine's own fill (no walk) and the contact check leave such a box alone too
    await page.setContent(page$(inside("opacity:0", '<label for=p>Phone</label><input id=p name=phone type=tel><label for=e2>Email</label><input id=e2 name=email2 type=email value="old@example.com">')));
    await page.evaluate(CORE + "\n;0");
    const v = await page.evaluate(async () => {
      const T = window.TailorAutofill, fields = { name: "Avery Example", email: "avery@example.com", phone: "3125550142" };
      await T.fillAsync({ fields }, { budgetMs: 4000 }); T.enforceContact(fields);
      return ["n", "p", "e2"].map((i) => document.getElementById(i).value);
    });
    if (v[0] !== "Avery Example" || v[1] !== "" || v[2] !== "old@example.com") bad.push("the plain fill: " + JSON.stringify(v));
    // a frame, tagged by the shell, seen or not
    for (const [style, want] of [["", false], ["opacity:0.02", true], ["position:absolute;left:-4000px", true], ["width:1px;height:1px", true]]) {
      await page.setContent(`<div><iframe data-sj-frame="f1" style="width:600px;height:400px;${style}"></iframe></div>`);
      await page.evaluate(CORE + "\n;0");
      const got = await page.evaluate(() => window.TailorAutofill.frameUnseen("f1"));
      if (got !== want) bad.push(`frame "${style}": ${got}`);
    }
    if ((await page.evaluate(() => window.TailorAutofill.frameUnseen("none"))) !== null) bad.push("a frame that is not here");
  } finally { await browser.close(); }
  // both ways into frames ask it
  for (const f of ["main.js", "agent.js"]) if (!/seenFrames\(cdp, ctxs/.test(fs.readFileSync(path.join(ROOT, "shell-electron", f), "utf8"))) bad.push(f + " opens frames without asking");
  assert.deepStrictEqual(bad, []);
  console.log("ok: " + Object.keys(HIDDEN).length + " out of sight, " + Object.keys(SEEN).length + " in sight");
})().catch((e) => { console.error(e.message || e); process.exit(1); });

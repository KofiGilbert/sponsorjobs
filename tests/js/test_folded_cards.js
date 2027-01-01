// (2026-12-31) Two real misses: JPMorgan's folded Education cards (Oracle) and Capital One's Workday
// dates. In real headless Chromium with the real fill engine and walk; everyone here is made up.
"use strict";
const path = require("path"), fs = require("fs"), assert = require("assert");
const ROOT = path.join(__dirname, "..", "..");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const FIX = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "oracle_cards.html");
const PROFILE = {
  history: [{ title: "Analyst", company: "Lakeview Bank", start: { m: 2, y: 2018 }, end: { m: 9, y: 2024 }, current: false }],
  education: [{ school: "Lakeshore University", degree: "MBA", field: "Business Analytics", start: { m: 9, y: 2023 }, end: { m: 12, y: 2025 } },
              { school: "Harbor College", degree: "Bachelor of Arts", field: "Economics", start: { m: 8, y: 2011 }, end: { m: 5, y: 2015 } }],
};
let browser; const tests = []; const test = (n, f) => tests.push([n, f]);
async function walk(q) {
  const p = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await p.goto(FIX + (q || ""));
  await p.evaluate(CORE); await p.evaluate(POINTER);
  const js = (e) => p.evaluate(`(async () => (${e}))()`), lines = [];
  const out = await guided.walk({ js, debug: (l) => lines.push(l), done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map(), planLeft: new Set(),
    entries: { work: PROFILE.history.length, edu: PROFILE.education.length },
    // a plan that knows only one school, as the live one did: the card's own entry must win
    plan: async (fields) => ({ ok: true, cost: 0, left: [], ops: fields.filter((f) => /Degree|Area of Study/.test(f.label)).map((f) => ({ ref: f.ref, op: /Degree/.test(f.label) ? "select" : "fill", text: /Degree/.test(f.label) ? "Doctorate" : "Astronomy" })) }),
    extraPlan: () => p.evaluate((pr) => window.TailorAutofill.historyPlan(pr), PROFILE),
    upload: async () => ({ n: 0, seen: [] }), wait: async (ms) => { if (ms >= 2000) await p.evaluate("window.fxLate && window.fxLate()"); }, timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 } });
  const st = await p.evaluate("window.fxData()"), v = await js("window.TailorAutofill.verifyForm()"), left = await js("window.TailorAutofill.leftover ? window.TailorAutofill.leftover() : []");
  return { p, js, out, st, v, left, log: lines.join("\n") };
}
const short = (e) => [e.School, e.Degree, e["Area of Study"], e["End Date Month"], e["End Date Year"]].join(" | ");

test("each card missing a box is opened, filled from its own school, and saved", async () => {
  const r = await walk();
  assert.deepStrictEqual(r.st.data.edu.map(short), ["Lakeshore University | Master's Degree | Business Analytics | December | 2025", "Harbor College | Bachelor's Degree | Economics | May | 2015"], r.log);
  assert.strictEqual(r.st.data.exp.length, 1, "no second job");
  assert.deepStrictEqual(r.st.fx, { adds: { exp: 0, edu: 0 }, deletes: 0, saves: 2, cancels: 0, submits: 0, badSaves: 0 }, r.log);
  assert.strictEqual(r.st.open, null);
  assert.deepStrictEqual(r.v.needs.map((n) => n.label), [], r.log);
  await r.p.close();
});
test("before the walk a bad card is never a finished page: it is named", async () => {
  const p = await browser.newPage(); await p.goto(FIX); await p.evaluate(CORE);
  assert.deepStrictEqual(await p.evaluate(() => window.TailorAutofill.verifyForm().needs.map((n) => n.label)), ["Education: Lakeshore University", "Education: Harbor College"]);
  await p.close();
});
test("a card that cannot be finished stays open on the box that is missing, never saved, never submitted", async () => {
  const r = await walk("?nodegree=1");
  assert.strictEqual(r.st.fx.saves, 0, r.log); assert.strictEqual(r.st.fx.badSaves, 0); assert.strictEqual(r.st.fx.submits, 0);
  assert(r.st.open && r.st.open.i === 0 && r.st.open.v["Area of Study"] === "Business Analytics", JSON.stringify(r.st.open) + "\n" + r.log);
  const names = r.v.needs.map((n) => n.label);
  assert(names.some((n) => /Degree/.test(n)) && names.includes("Education: Harbor College"), JSON.stringify(names) + "\n" + r.log);
  await r.p.close();
});
test("a page that came with no cards gets the profile's own, once each", async () => {
  const r = await walk("?empty=1");
  assert.deepStrictEqual(r.st.data.exp.map((e) => [e["Employer Name"], e["Job Title"], e["Start Date Month"], e["Start Date Year"], e["End Date Year"]].join(" | ")), ["Lakeview Bank | Analyst | February | 2018 | 2024"], r.log);
  assert.deepStrictEqual(r.st.data.edu.map(short), ["Lakeshore University | Master's Degree | Business Analytics | December | 2025", "Harbor College | Bachelor's Degree | Economics | May | 2015"], r.log);
  assert.strictEqual(r.st.fx.deletes + r.st.fx.submits, 0);
  await r.p.close();
});

test("cards that come while the site is still reading the resume: nothing is added twice", async () => {
  const r = await walk("?late=1");
  assert.deepStrictEqual(r.st.fx.adds, { exp: 0, edu: 0 }, r.log);
  assert.deepStrictEqual([r.st.data.exp.length, r.st.data.edu.length, r.v.needs.length], [1, 2, 0], r.log);
  await r.p.close();
});

// ---- Workday dates: bare Month and Year boxes with a solid "MM" / "YYYY" drawn over them, the star
// only on the date's own label (Capital One). Each was "out of sight", so the page read as done.
const seg = (k, n, max) => `<div style="position:relative;display:inline-block;width:${n === "YYYY" ? 44 : 30}px;height:24px"><input role=spinbutton aria-label="${k}" aria-valuemin=1 aria-valuemax=${max} data-automation-id="dateSection${k}-input" style="position:absolute;inset:0;width:100%;height:100%;border:0;box-sizing:border-box"><div data-automation-id="dateSection${k}-display" style="position:absolute;inset:0;background:#fff;pointer-events:none">${n}</div></div>`;
const date = (id, label, req, style) => `<div data-automation-id="formField-${id}" style="margin:12px 0;${style || ""}"><label>${label}${req ? '<abbr title="required">*</abbr>' : ""}</label><div role=group data-automation-id="dateInputWrapper" style="border:1px solid #888;width:150px">${seg("Month", "MM", 12)}<span>/</span>${seg("Year", "YYYY", 9999)}</div></div>`;
async function dates(body) {
  const p = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await p.setContent(`<!doctype html><title>My Experience</title><body style="font:16px sans-serif;margin:30px"><h2>My Experience</h2><div role=group aria-labelledby=h1><h4 id=h1>Work Experience 1</h4><div data-automation-id="formField-jobTitle"><label for=jt>Job Title*</label><input id=jt value=Analyst aria-required=true></div>${body}</div><button data-automation-id="pageFooterNextButton">Save and Continue</button>`);
  await p.evaluate(CORE); return p;
}
test("a date whose Month and Year sit under their drawn MM and YYYY is a box to fill", async () => {
  const p = await dates(date("startDate", "From", 1) + date("endDate", "To", 1));
  const got = await p.evaluate(async () => { const T = window.TailorAutofill, r = [];
    for (const f of T.extractForm({}).filter((x) => { const el = document.querySelector("[data-tailor-ref='" + x.ref + "']"); return /From|To\b|Month|Year/.test(x.label); })) { const w = await T.walkTo(f.ref); r.push([!!w.ok && !w.unseen, w.why || "", !!f.required]); } return r; });
  assert(got.length >= 2 && got.every((g) => g[0] && g[2]), JSON.stringify(got));
  await p.close();
});
test("a required date left empty is named once each: From, To", async () => {
  const p = await dates(date("startDate", "From", 1) + date("endDate", "To", 1));
  assert.deepStrictEqual(await p.evaluate(() => window.TailorAutofill.verifyForm().needs.map((n) => n.label.replace(/\s*\*$/, ""))), ["From", "To"]);
  // and what Maud's chat is told of the page
  assert.deepStrictEqual(await p.evaluate(() => window.TailorAutofill.pageAsks().needs), ["Work Experience 1, From", "Work Experience 1, To"]);
  await p.close();
});
test("an optional empty date asks for nothing, and a date kept out of sight is left alone", async () => {
  const p = await dates(date("startDate", "From", 0) + date("endDate", "Hidden", 0, "opacity:0"));
  assert.deepStrictEqual(await p.evaluate(() => window.TailorAutofill.verifyForm().needs), []);
  const h = await p.evaluate(async () => { const T = window.TailorAutofill; const out = []; for (const f of T.extractForm({})) { if (!/Hidden/.test(f.label)) continue; const w = await T.walkTo(f.ref); if (w.ok && !w.unseen) out.push(f.label); } return out; });
  assert.deepStrictEqual(h, []);
  await p.close();
});

(async () => {
  browser = await chromium.launch(); let bad = 0; const only = process.argv[2];
  try { for (const [n, f] of tests) { if (only && !n.includes(only)) continue; try { await f(); console.log("ok   " + n); } catch (e) { bad++; console.log("FAIL " + n + "\n     " + String((e && e.message) || e).split("\n").slice(0, 60).join("\n     ")); } } }
  finally { await browser.close(); }
  console.log(bad ? bad + " failed" : "all passed"); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

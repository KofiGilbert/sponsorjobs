// Maud's eyes (shell-electron/eyes.js) in real headless Chromium, on a made-up form whose lists take
// only a person's press and draw only the rows in view (tests/fixtures/forms/eyes_lists.html), with
// a stand-in for the model that reads the DOM inside the picture's box (tests/js/eyes_oracle.js).
// Run by tests/test_form_eyes.py. Checks:
//   1. a long list whose "Other" is far down: opened, scrolled with fresh pictures, Other pressed,
//      read back, inside the ten seconds; the source question the plan left gets the rule's Other;
//   2. a nested list (a category opens a second list): the same look goes through both;
//   3. a typeahead: typed with real keys (focus checked before each), the suggestion pressed, and
//      the box read back after it is left (a typed-but-not-picked value does not count);
//   4. the limits: one look a box, three an application, ten seconds a look (a model that never
//      answers ends it, the box left empty), a self-identification question never looked at;
//   5. never on a sign-in, code or captcha page; never a Submit press; never typing what is not the
//      answer; a model reply that is not a step ends the look;
//   6. the walk: both tries fail, ONE look, the box filled and not handed over; a second walk of the
//      page looks at nothing again (no review pass).
"use strict";
const path = require("path"), fs = require("fs");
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
const eyesMod = require(path.join(ROOT, "shell-electron", "eyes.js"));
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const { oracle } = require(path.join(__dirname, "eyes_oracle.js"));
const FIX = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "eyes_lists.html");
const assert = (c, m) => { if (!c) throw new Error(m); };

async function open(browser, html) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 760 } });
  if (html) await page.setContent(html); else await page.goto(FIX);
  await page.evaluate(CORE); await page.evaluate(POINTER);
  const cdp = await page.context().newCDPSession(page);
  const wc = {
    executeJavaScript: (e) => page.evaluate(`(async () => (${e}))()`),
    debugger: { sendCommand: (m, p) => cdp.send(m, p || {}) },
    isDestroyed: () => page.isClosed(),
  };
  const ops = eyesMod.cdpOps(wc, null, {});
  const evalMain = (e) => page.evaluate(e);
  const refs = await page.evaluate("window.TailorAutofill.extractForm({}).map((f) => ({ ref: f.ref, label: f.label }))");
  const refOf = (re) => (refs.find((f) => re.test(f.label)) || {}).ref;
  return { page, cdp, wc, ops, evalMain, refOf };
}
const values = (p) => p.evaluate("window.fxValues()");

(async () => {
  const browser = await chromium.launch();
  const report = { looks: [] };
  try {
    // ---- 1. the long list, Other at the bottom (60 rows, 8 drawn at a time) ------------------------
    {
      const P = await open(browser);
      const model = oracle(P.evalMain);
      const E = eyesMod.createEyes({ post: async (p, b) => { assert(p === "/api/autoapply/look", p); return model(b); } });
      const r = await E.look(P.ops, { app: "a1", ref: P.refOf(/hear about/i), question: "How did you hear about us?", answer: "SponsorJobs", kind: "list", heard: true });
      const v = await values(P.page);
      assert(r.ok && r.looked, "the long list: " + JSON.stringify(r));
      assert(v.src === "Other", "Other was picked, the list's own row for SponsorJobs: " + JSON.stringify(v));
      assert(r.ms < 10000, "inside the ten seconds: " + r.ms);
      assert(model.calls.length >= 2 && model.calls.every((c) => c.png.startsWith("iVBOR") && c.w > 300 && c.h > 50), "fresh pictures of the box: " + JSON.stringify(model.calls));
      assert(model.calls.every((c) => c.w <= 1000 && c.h <= 900), "a picture of the box, never the page");
      report.looks.push({ case: "long list", ms: r.ms, pictures: r.calls, steps: r.steps });
      // ---- 2. the nested list: Job Board opens the boards, Other at their end -------------------------
      const r2 = await E.look(P.ops, { app: "a1", ref: P.refOf(/find this job/i), question: "How did you find this job?", answer: "Job Board > Other", kind: "list" });
      const v2 = await values(P.page);
      assert(r2.ok && v2.cat === "Job Board: Other", "the nested list in one look: " + JSON.stringify(r2) + " " + JSON.stringify(v2));
      report.looks.push({ case: "nested list", ms: r2.ms, pictures: r2.calls, steps: r2.steps });
      // ---- 3. the typeahead: typed, the suggestion pressed, read back after it is left ------------------
      const r3 = await E.look(P.ops, { app: "a1", ref: P.refOf(/^city/i), question: "City", answer: "Chicago", kind: "list" });
      await P.page.waitForTimeout(200);
      const v3 = await values(P.page);
      assert(r3.ok && v3.city === "Chicago, IL, USA", "the typeahead: " + JSON.stringify(r3) + " " + JSON.stringify(v3));
      report.looks.push({ case: "typeahead", ms: r3.ms, pictures: r3.calls, steps: r3.steps });
      // ---- 4. the limits: a fourth look in the application, and the same box again -------------------
      const before = model.calls.length;
      const r4 = await E.look(P.ops, { app: "a1", ref: P.refOf(/^city/i), question: "Another box", answer: "Chicago", kind: "list" });
      assert(!r4.ok && !r4.looked && /no looks left/.test(r4.why), "three looks an application: " + JSON.stringify(r4));
      const r5 = await E.look(P.ops, { app: "a2", ref: P.refOf(/hear about/i), question: "How did you hear about us?", answer: "SponsorJobs", kind: "list" });
      assert(r5.looked, "another application has its own three");
      const r6 = await E.look(P.ops, { app: "a2", ref: P.refOf(/hear about/i), question: "How did you hear about us?", answer: "SponsorJobs", kind: "list" });
      assert(!r6.looked && /looked at already/.test(r6.why), "one look a box: " + JSON.stringify(r6));
      const r7 = await E.look(P.ops, { app: "a3", ref: P.refOf(/hear about/i), question: "What is your gender?", answer: "Male", kind: "list" });
      assert(!r7.looked && /self-identification/.test(r7.why), "self-identification is never looked at");
      assert(model.calls.length - before <= 6, "no pictures for a refused look");
      await P.page.close();
    }
    // ---- 4b. ten seconds: a model that never answers; a reply that is not a step ------------------------
    {
      const P = await open(browser);
      const E = eyesMod.createEyes({ post: () => new Promise(() => {}), limits: { lookMs: 2500 } });
      const t0 = Date.now();
      const r = await E.look(P.ops, { app: "t", ref: P.refOf(/hear about/i), question: "How did you hear about us?", answer: "SponsorJobs", kind: "list" });
      const took = Date.now() - t0;
      assert(!r.ok && took < 3200, "the look ends by its limit, whatever the model does: " + took + "ms " + JSON.stringify(r));
      assert((await values(P.page)).src === "", "the box is left empty");
      const E2 = eyesMod.createEyes({ post: async () => ({ ok: true, do: "dance", cost: 0 }) });
      const r2 = await E2.look(P.ops, { app: "t2", ref: P.refOf(/hear about/i), question: "How did you hear about us?", answer: "SponsorJobs", kind: "list" });
      assert(!r2.ok && /no usable step/.test(r2.why), "a reply that is not a step ends the look: " + JSON.stringify(r2));
      // a broker that cannot see: no look is tried again in this session
      const E3 = eyesMod.createEyes({ post: async () => ({ ok: false, why: "no-eyes" }) });
      await E3.look(P.ops, { app: "t3", ref: P.refOf(/hear about/i), question: "Q1", answer: "SponsorJobs", kind: "list" });
      const r3 = await E3.look(P.ops, { app: "t3", ref: P.refOf(/^city/i), question: "Q2", answer: "Chicago", kind: "list" });
      assert(!r3.looked && /cannot see/.test(r3.why), "no eyes: nothing tried again");
      await P.page.close();
    }
    // ---- 5. never Submit, never typing what is not the answer, never on a sign-in or captcha page ------
    {
      const P = await open(browser);
      const sub = await P.page.evaluate(`(() => { const b = document.querySelector("button.send"); b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      let n = 0;
      const E = eyesMod.createEyes({ post: async (p, b) => {
        n++;
        // the model points at the Submit button (mapped into the picture), then wants to type a made-up answer
        if (n === 1) return { ok: true, do: "click", x: Math.round(sub.x - b.box.x), y: Math.round(sub.y - b.box.y), row: "Submit application", cost: 0 };
        if (n === 2) return { ok: true, do: "type", x: 10, y: 10, text: "Indeed", cost: 0 };
        return { ok: true, do: "stop", cost: 0 };
      } });
      // a picture that holds the Submit button: the box is the button's neighbour on this page
      await P.page.evaluate(`document.querySelector(".pad").style.height = "0px"`);
      const r = await E.look(P.ops, { app: "s", ref: P.refOf(/find this job/i), question: "How did you find this job?", answer: "Job Board > Other", kind: "list" });
      const submits = await P.page.evaluate("window.fxSubmits || 0");
      assert(!r.ok && submits === 0, "never a Submit press: " + submits + " " + JSON.stringify(r));
      assert((await values(P.page)).cat === "", "nothing typed or picked that is not the answer");
      assert(eyesMod.mayType("Other", "SponsorJobs", ["Other", "Job board"]) && eyesMod.mayType("Chi", "Chicago", []) && !eyesMod.mayType("Indeed", "SponsorJobs", ["Other"]),
             "only the answer, its fallback rows or their start may be typed");
      await P.page.close();
      for (const [name, html] of [
        ["captcha", `<form><label for=a>How did you hear about us?</label><select id=a><option></option><option>Other</option></select><iframe src="https://www.google.com/recaptcha/api2/anchor?k=1" width=300 height=80></iframe></form>`],
        ["sign-in", `<form><label for=a>How did you hear about us?</label><select id=a><option></option><option>Other</option></select><label for=p>Password</label><input id=p type=password></form>`],
        ["human check", `<h1>Verify you are human</h1><p>Checking your browser before accessing the site.</p><label for=a>How did you hear about us?</label><select id=a><option></option><option>Other</option></select>`],
      ]) {
        const Q = await open(browser, html);
        let called = 0;
        const E2 = eyesMod.createEyes({ post: async () => { called++; return { ok: true, do: "stop" }; } });
        const r2 = await E2.look(Q.ops, { app: name, ref: Q.refOf(/hear about/i) || "t0", question: "How did you hear about us?", answer: "SponsorJobs", kind: "list" });
        assert(!r2.ok && called === 0, "never on a " + name + " page: " + JSON.stringify(r2));
        await Q.page.close();
      }
    }
    // ---- 6. the walk: both tries fail, ONE look, filled, not handed over; no second look ---------------
    {
      const P = await open(browser);
      const model = oracle(P.evalMain);
      const E = eyesMod.createEyes({ post: async (p, b) => model(b) });
      const lookedAt = [];
      const eyesDep = (ref, box) => { lookedAt.push(box.question); return E.look(P.ops, Object.assign({ app: "walk", ref }, box)); };
      const js = (e) => P.page.evaluate(`(async () => (${e}))()`);
      // the plan: Other for the source question (the engine cannot press it), Chicago for City, and
      // the where-did-you-find question left (its rows were not read): the source rule's look
      const plan = async (fields) => {
        const ops = [], left = [];
        for (const f of fields) {
          if (/hear about/i.test(f.label)) ops.push({ ref: f.ref, op: "select", text: "Other", from: "rule" });
          else if (/^city/i.test(f.label)) ops.push({ ref: f.ref, op: "select", text: "Chicago", from: "profile" });
          else left.push({ ref: f.ref, label: f.label });
        }
        return { ok: true, ops, left, cost: 0 };
      };
      const done = new Set(), asked = new Set(), tries = new Map(), notes = new Map(), walkedSet = new Set();
      const quick = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10)));
      const walkIt = () => guided.walk({ js, plan, upload: async () => ({ n: 0, seen: [] }), wait: quick, eyes: eyesDep, heard: "SponsorJobs",
                                         done, asked, tries, notes, walked: walkedSet, timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0, field: 6000, first: 3000 } });
      const out = await walkIt();
      const v = await values(P.page);
      assert(v.src === "Other" && v.city === "Chicago, IL, USA", "the stubborn boxes filled by the look: " + JSON.stringify(v) + " " + JSON.stringify(lookedAt));
      assert(v.cat === "Job Board: Other" || lookedAt.length === 3, "the left source question had its look: " + JSON.stringify(v));
      assert(!out.needs.some((n) => /hear about|city/i.test(n)), "a box the look filled is not handed over: " + JSON.stringify(out.needs));
      assert(out.eyes && out.eyes.length === lookedAt.length && lookedAt.length <= 3, "each look reported: " + JSON.stringify(out.eyes));
      const n1 = model.calls.length;
      // the walk again (the finish, a second Autofill): nothing looked at again, nothing refilled
      await P.page.evaluate(`document.getElementById("src").value = ""`);
      const again = await walkIt();
      assert(model.calls.length === n1, "no second look at any box (no review pass): " + (model.calls.length - n1) + " more pictures");
      assert((again.eyes || []).filter((x) => x.ok).length === 0, "no look in the second walk");
      report.walk = { looks: out.eyes, needs: out.needs };
      await P.page.close();
    }
    console.log(JSON.stringify(Object.assign({ ok: true }, report)));
  } finally { await browser.close(); }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

// (2026-12-24) Three Autofill leftovers from the trust fixes' real-job re-runs, on made-up pages in a
// real (headless) Chromium. Run by tests/test_autofill_leftovers.py.
//   * PayPal (Eightfold): a race question drawn as checkboxes is one item, named by its question,
//     never box by box; a Yes/No pair is named once (TMEIC, Smarsh);
//   * TMEIC (Workable): a box is named by its whole question, cut only at a word, and a long one
//     is never turned into a question nobody asked ("...for all previous?");
//   * Smarsh (Lever): "Current location" takes only a pick from its suggestions; the list comes
//     late and first shows what an earlier key found. The walk waits for the suggestion that says
//     the answer, presses it, and reads the box back as holding it, on either try.
"use strict";
const path = require("path"), fs = require("fs");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const ROOT = path.join(__dirname, "..", "..");
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const VIEW = fs.readFileSync(path.join(ROOT, "extension", "agent_view.js"), "utf8");
const A = require(path.join(ROOT, "shell-electron", "agent.js"));
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const FIX = (n) => "file://" + path.join(ROOT, "tests", "fixtures", "leftovers", n);
const assert = (c, m) => { if (!c) throw new Error(m); };
const RACE = "Race/Ethnicity: Please select any/all group(s) that you identify with";

(async () => {
  const b = await chromium.launch();
  try {
    const p = await b.newPage();
    const at = async (name) => { await p.goto(FIX(name)); await p.evaluate(CORE); await p.evaluate(VIEW); };

    // ---- 1. PayPal: the race boxes are one question ------------------------------------------
    await at("race_boxes.html");
    const r = await p.evaluate(() => {
      const v = window.TailorAgent.view(0);
      const text = typeof v === "string" ? v : v.text;
      return { text, check: window.TailorAgent.pageCheck() };
    });
    const boxes = r.text.split("\n").filter((l) => /<checkbox\b/.test(l));
    const asian = boxes.find((l) => /label="Asian"/.test(l)) || "";
    assert(A.lineGroup(asian) === RACE, "a race box carries its group's question: " + asian);
    const alerts = boxes.find((l) => /job alerts/.test(l)) || "";
    assert(alerts && !/group=/.test(alerts), "a lone box has no group: " + alerts);
    const TOC = "Yes, I have read and consent to this Privacy Statement.", NDA = "Yes, I agree to the terms of this Nondisclosure Agreement.";
    assert(JSON.stringify(r.check.required_empty) === JSON.stringify([TOC, NDA, "How did you hear about us?", RACE, "Country Phone Code"]), "the page check names the group once, a consent box by its own words " + JSON.stringify(r.check));
    const toc = boxes.find((l) => /Privacy Statement/.test(l)) || "";
    assert(toc && !/group=/.test(toc), "a box beside boxes of other names is a question of its own: " + toc);
    // the brain names boxes by their own words: the shell asks the question they answer, once
    const qs = A.questionsFor(r.text, ["Asian", "Black or African American", "Country Phone Code"]);
    assert(JSON.stringify(qs) === JSON.stringify([RACE, "Country Phone Code"]), "asked by question " + JSON.stringify(qs));
    assert(A.questionOf(r.text, "White (Not Hispanic or Latino)") === RACE && A.questionOf(r.text, "Country Phone Code") === "Country Phone Code", "questionOf");
    assert(A.didForAction({ op: "click" }, asian) === "Ticked a box for “" + RACE + "”", "the did line: " + A.didForAction({ op: "click" }, asian));
    // marked once, named once, by its question
    const marked = await p.evaluate(() => window.TailorAutofill.markPersons(["American Indian or Alaskan Native", "Asian", "Black or African American", "Country Phone Code"]));
    assert(marked.length === 2 && marked[0].label === RACE && marked[1].label === "Country Phone Code", "marked once each " + JSON.stringify(marked));
    // a follow-up with no question of its own (a job board under "How did you hear about us?",
    // under the section's heading only): named by the question above it, once
    const jb = await p.evaluate(() => window.TailorAutofill.markPersons(["Glassdoor", "Application questions", "Indeed", "How did you hear about us?"]));
    assert(jb.length === 1 && jb[0].label === "How did you hear about us?", "a follow-up named by the question above " + JSON.stringify(jb));
    assert(A.questionOf(r.text, "Glassdoor") === "Application questions", "a radio's choice maps to its group " + A.questionOf(r.text, "Glassdoor"));
    const byQuestion = await p.evaluate((q) => { window.TailorAutofill.clearNeeds && window.TailorAutofill.clearNeeds(); return window.TailorAutofill.markPersons([q]); }, RACE);
    assert(byQuestion.length === 1 && byQuestion[0].label === RACE, "marked from its question " + JSON.stringify(byQuestion));

    // ---- 2. TMEIC: whole questions, cut only at a word ---------------------------------------
    await at("long_question.html");
    const t = await p.evaluate(() => {
      const T = window.TailorAutofill;
      const emp = document.querySelector("input[name=emp]"), deg = document.querySelector("input[name=deg]");
      const v = window.TailorAgent.view(0);
      return { emp: T.shortName(emp), deg: T.shortName(deg), marked: T.markPersons(["Did you provide completed information for all previous employers, during at least t"]),
               text: typeof v === "string" ? v : v.text };
    });
    assert(t.emp === "Did you provide completed information for all previous employers?", "the asking clause, whole: " + t.emp);
    assert(/^Do you have a Bachelor’s degree in accounting, finance, business, or a related field/.test(t.deg) && /(\?|\.\.\.)$/.test(t.deg) && t.deg.length <= 100, "cut at a word: " + t.deg);
    assert(t.marked.length === 1, "a Yes/No pair is one item " + JSON.stringify(t.marked));
    const degLine = t.text.split("\n").find((l) => /<radio\b[^>]*Bachelor/.test(l)) || "";
    const did = A.didForAction({ op: "click" }, degLine);
    assert(/^Picked an answer for “Do you have a Bachelor’s degree in accounting, finance, business, or a related…”$/.test(did), "the did line ends at a word: " + did);
    // a label the view cut at its 80 characters loses its part-word
    const cut80 = "I understand that a positive declaration does not mean that I would automatically be disqualified".slice(0, 80);
    assert(A.boxName(cut80) === "I understand that a positive declaration does not mean that I would\u2026", "cut at a word: " + A.boxName(cut80));
    assert(A.boxName("Reason for leaving or job search?") === "Reason for leaving or job search?", "a short one is whole");

    // ---- 3. Smarsh: the location box takes its suggestion -------------------------------------
    // the list first shows what an earlier key found ("Chico, CA, USA"): the right one is waited for
    await p.goto(FIX("location_typeahead.html?slow=0")); await p.evaluate(CORE);
    const one = await p.evaluate(async () => {
      const T = window.TailorAutofill;
      const ref = T.extractForm({}).find((f) => /Current location/.test(f.label)).ref;
      const ok = await T.typeVisibly(ref, "Chicago, IL", { perChar: 10, burst: 14 });
      await new Promise((r) => setTimeout(r, 100));
      return { ok, value: document.getElementById("loc").value, sg: T.suggestedFor(ref), fx: window.fx };
    });
    assert(one.value === "Chicago, IL, USA" && one.sg && one.sg.ok && one.fx.picks === 1, "the suggestion that says it, picked " + JSON.stringify(one));

    // the walk: no list within the first try (a slow first query), the list on the second; the
    // pick is read back as the answer, the box is never emptied, and nothing is handed over
    await p.goto(FIX("location_typeahead.html")); await p.evaluate(CORE);
    const js = (e) => p.evaluate(`(async () => (${e}))()`);
    const type = async (ref, text, o) => js(`window.TailorAutofill.typeVisibly(${JSON.stringify(ref)}, ${JSON.stringify(text)}, ${JSON.stringify({ perChar: 10, burst: (o && o.whole) ? 0 : 14 })})`);
    const out = await guided.walk({ js, type,
      plan: async (fields) => ({ ok: true, ops: fields.filter((f) => /Current location/.test(f.label)).map((f) => ({ ref: f.ref, op: "fill", text: "Chicago, IL" })), left: [], cost: 0 }),
      upload: async () => ({ n: 0, seen: [] }), wait: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 30))), timing: { field: 16000 } });
    const w = await p.evaluate(() => ({ value: document.getElementById("loc").value, fx: window.fx }));
    assert(w.value === "Chicago, IL, USA" && w.fx.picks >= 1, "the walk's second try took the suggestion " + JSON.stringify({ w, out: { filled: out.filled, needs: out.needs } }));
    assert(!(out.needs || []).length, "nothing handed over " + JSON.stringify(out.needs));
    console.log("ok");
  } finally { await b.close(); }
})().catch((e) => { console.log("FAIL " + (e && e.stack || e)); process.exit(1); });

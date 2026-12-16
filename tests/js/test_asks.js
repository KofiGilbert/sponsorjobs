// "Add to your resume" (2026-12-16, Kofi approved): the pure rules (ui/static/asks_core.js) for the
// resume page's panel, Maud's bubble and Apply's quick checks. Run directly (node tests/js/test_asks.js)
// or through tests/test_add_to_resume_js.py. The engine's shared state is in tests/test_add_to_resume.py.
"use strict";
const path = require("path");
const C = require(path.join(__dirname, "..", "..", "ui", "static", "asks_core.js"));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("ok   " + name); }
  catch (e) { failed++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); }
}
const assert = (c, m) => { if (!c) throw new Error(m || "assertion failed"); };
const eq = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error((m || "not equal") + ": " + x + " !== " + y); };

const SKILLS = ["VS Code", "Bitbucket", "GitHub Copilot", "Cursor", "UAT"];
function asks(over) {
  return Object.assign({
    skills: SKILLS.map((term) => ({ term, state: "open" })),
    project: { token: "t1", choice: "build_two", label: "Build 2 projects", state: "open",
               text: "None of your 9 public repos shows planning tools. Build two small projects for this role?",
               ask: "Build two small projects that show planning tools?" },
    company: "Harbor Bank", panel_closed: false, check_shown: false, bubble_off: false,
  }, over || {});
}
const withStates = (states) => asks({ skills: SKILLS.map((term, i) => ({ term, state: states[i] || "open" })) });

// ------------------------------------------------------------------ the shared state, read the same way
test("open skills are the ones still asked, in the job's order", () => {
  eq(C.openSkills(withStates(["added", "open", "declined", "open", "open"])), ["Bitbucket", "Cursor", "UAT"]);
  eq(C.openSkills(null), []);
});
test("a question is open while a skill or the projects offer waits", () => {
  assert(C.anyOpen(asks()));
  assert(C.anyOpen(asks({ skills: [] })), "the projects offer alone");
  assert(!C.anyOpen(asks({ skills: SKILLS.map((term) => ({ term, state: "declined" })), project: null })));
  assert(!C.anyOpen(asks({ project: Object.assign({}, asks().project, { state: "declined" }), skills: [] })));
  assert(!C.anyOpen(asks({ project: Object.assign({}, asks().project, { state: "done" }), skills: [] })));
});

// ------------------------------------------------------------------ A, the panel
test("the panel shows the skills (added ones marked) and the offer", () => {
  const p = C.panel(withStates(["added", "open", "declined"]));
  eq(p.skills, [{ term: "VS Code", added: true }, { term: "Bitbucket", added: false },
                { term: "Cursor", added: false }, { term: "UAT", added: false }]);
  assert(p.done, "one added: the button says Done, not None of these");
  eq(p.project.label, "Build 2 projects");
  assert(!C.panel(asks()).done, "nothing added yet: None of these");
});
test("answered items leave the panel, and it closes when nothing is left", () => {
  const skillsDone = asks({ skills: SKILLS.map((term) => ({ term, state: "declined" })) });
  eq(C.panel(skillsDone).skills, [], "None of these: the skills block leaves");
  assert(C.panel(skillsDone).project, "the offer stays");
  const allAdded = asks({ skills: SKILLS.map((term) => ({ term, state: "added" })), project: null });
  eq(C.panel(allAdded), null, "every skill added and no offer: the panel closes");
  eq(C.panel(asks({ skills: [], project: Object.assign({}, asks().project, { state: "declined" }) })), null);
});
test("the panel's x closes it for this resume", () => {
  eq(C.panel(asks({ panel_closed: true })), null);
});
test("the panel sits beside the page only when a full page still fits", () => {
  assert(C.roomBeside(1747), "1893 window: beside the page");
  assert(!C.roomBeside(950), "1096 window: the card goes above the page");
  assert(C.roomBeside(1200) && !C.roomBeside(1100));
});

// ------------------------------------------------------------------ B, Maud's bubble
test("the bubble names the question with two skills as its answers", () => {
  const b = C.bubble(asks(), {});
  eq(b, { kind: "skills", terms: ["VS Code", "Bitbucket"] });
  eq(C.orList(b.terms), "VS Code or Bitbucket");
  eq(C.orList(["A", "B", "C"], "oder"), "A, B oder C");
});
test("three short skills fit one row; long ones stay at two", () => {
  eq(C.pick(["Git", "Jira", "UAT", "SQL"]), ["Git", "Jira", "UAT"]);
  eq(C.pick(["GitHub Copilot", "LLM-driven code generation", "UAT"]), ["GitHub Copilot", "LLM-driven code generation"]);
  eq(C.pick(["UAT"]), ["UAT"]);
});
test("a skill answered anywhere moves the bubble on to the next one", () => {
  eq(C.bubble(withStates(["added", "declined"]), {}).terms, ["GitHub Copilot", "Cursor"]);
});
test("with every skill answered the bubble asks the projects offer", () => {
  const b = C.bubble(asks({ skills: SKILLS.map((term) => ({ term, state: "added" })) }), {});
  eq(b.kind, "project"); eq(b.label, "Build 2 projects"); eq(b.choice, "build_two");
});
test("the bubble is never on the resume page, over the open chat, over another line, or after Not now", () => {
  eq(C.bubble(asks(), { here: true }), null, "the panel is there");
  eq(C.bubble(asks(), { chat: true }), null, "the chat shows the same question");
  eq(C.bubble(asks(), { busy: true }), null, "Autofill's, a build's or a nudge's line comes first");
  eq(C.bubble(asks({ bubble_off: true }), {}), null, "Not now");
  eq(C.bubble(asks({ skills: [], project: null }), {}), null, "nothing open");
});
test("closing the panel does not silence the bubble elsewhere", () => {
  assert(C.bubble(asks({ panel_closed: true }), {}));
});

// ------------------------------------------------------------------ C, Apply's quick checks
test("Apply asks once per resume, and only while something is open", () => {
  assert(C.checkDue(asks()));
  assert(!C.checkDue(asks({ check_shown: true })), "shown once: never again for this resume");
  assert(!C.checkDue(asks({ skills: [], project: null })));
  assert(!C.checkDue(null));
});

// ------------------------------------------------------------------ the chat never opens by itself
test("the rules only describe what to show: nothing here opens anything", () => {
  const names = Object.keys(C);
  assert(!names.some((n) => /open(chat|mini)|mini|focus/i.test(n)), "no opener in the API: " + names.join(","));
});

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

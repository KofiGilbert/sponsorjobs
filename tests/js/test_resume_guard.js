// The resume workspace's guard rules (ui/static/resume_guard.js) under node; tests/test_resume_workspace.py
// runs it. The rules (Kofi, 2026-12-07, the approved workspace mockups, frames 9 to 12):
//  - typing past the end of a line's space is undone and says why; a paste is kept whole and the
//    extra words are marked; a delete is always kept;
//  - Apply waits while a line is over, and names the line ("Stanbic Bank, line 4 is over by 7 words.");
//  - "Add a line" and "Add a section" stay visible, greyed, with the reason.
"use strict";
const path = require("path");
const G = require(path.join(__dirname, "..", "..", "ui", "static", "resume_guard.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

// what kind of input it was
eq(G.inputKind("insertText"), "type", "a key is typing");
eq(G.inputKind("insertCompositionText"), "type", "an IME commit is typing");
eq(G.inputKind("insertFromPaste"), "paste", "paste");
eq(G.inputKind("insertFromDrop"), "paste", "a drop is a paste");
eq(G.inputKind("deleteContentBackward"), "delete", "backspace");
eq(G.inputKind("deleteByCut"), "delete", "cut");
eq(G.inputKind("historyUndo"), "delete", "undo only goes back to text that was there");

// what a fit answer means
eq(G.decide("type", true), "accept", "typing that fits is kept");
eq(G.decide("type", false), "revert", "typing past the end is undone");
eq(G.decide("paste", false), "mark", "a long paste is kept and marked, never cut");
eq(G.decide("delete", false), "mark", "a delete on a line still over keeps it marked");
eq(G.decide("paste", true), "accept", "a paste that fits is just text");

// the words past the fit
const t = "Automated the weekly loan-book reconciliation in Python and SQL, saving 10 hours";
const o = G.overflow(t, t.indexOf("saving"));
eq(o.fit, "Automated the weekly loan-book reconciliation in Python and SQL, ", "the part that fits");
eq(o.over, "saving 10 hours", "the marked part");
eq(o.words, 3, "three words over");
eq(G.overflow(t, t.indexOf("saving") + 3).at, t.indexOf("saving"), "a fit inside a word backs up to the word's start");
eq(G.overflow(t, t.length).words, 0, "nothing over when it all fits");
eq(G.overLabel(1), "Over by 1 word", "one word");
eq(G.overLabel(9), "Over by 9 words", "nine words");
eq(G.cutToFit(t, t.indexOf("saving")), "Automated the weekly loan-book reconciliation in Python and SQL", "cut drops the marked words and the dangling comma");

// naming lines and the Apply gate
eq(G.lineName({ org: "Stanbic Bank", index: 3 }), "Stanbic Bank, line 4", "a line is named by its place");
eq(G.lineName({ org: "Northwind Retail", index: 1, label: "Northwind Retail, bullet 2" }), "Northwind Retail, bullet 2", "the engine's own label wins");
let g = G.applyGate([], []);
eq([g.blocked, g.note], [false, ""], "nothing over: Apply is free");
g = G.applyGate([{ ref: "g2-r0-b3", org: "Stanbic Bank", index: 3, words: 7 }], []);
eq(g.blocked, true, "a line over blocks Apply");
eq(g.note, "Fix 1 line to apply", "the note beside Apply");
eq(g.reasons, ["Stanbic Bank, line 4 is over by 7 words."], "the reason names the line");
g = G.applyGate([{ org: "Acme Corp", index: 1, words: 1 }], [{ ref: "g3-r0-b0", label: "Hubtel, line 1", issue: "makes the page two pages" }]);
eq(g.note, "Fix 2 lines to apply", "two problems");
eq(g.reasons, ["Acme Corp, line 2 is over by 1 word.", "Hubtel, line 1 makes the page two pages."], "the engine's problem is named too");
eq(G.problemText({ label: "Acme Corp, bullet 2", issue: "is over by 2 words" }), "Acme Corp, bullet 2 is over by 2 words.", "the research's exact wording");
eq(G.problemText({ label: "Skills", issue: "Line 2 wraps." }), "Skills: Line 2 wraps.", "a full sentence after a colon");

// Add a line: greyed with the reason when the page is full
eq(G.addLine(0), { disabled: true, reason: "Page is full. Hide or shorten a line to add one." }, "full page");
eq(G.addLine(2).disabled, false, "free lines");

// Add a section: every section not on the page, each with why not
const menu = G.sectionMenu([
  { key: "experience", label: "Experience", present: true, allowed: true, est_lines: 0 },
  { key: "awards", label: "Awards", present: false, allowed: true, est_lines: 3 },
  { key: "publications", label: "Publications", present: false, allowed: false, est_lines: 3, templates: ["Academic", "Research"] },
  { key: "volunteering", label: "Volunteering", present: false, allowed: true, est_lines: 2, reason: "Already on your resume as Activities." },
  { key: "summary", label: "Summary", present: false, allowed: true, est_lines: 2 },
], 2);
eq(menu.map(m => m.key), ["awards", "publications", "volunteering", "summary"], "the present ones are not offered again");
eq(menu[0], { key: "awards", label: "Awards", disabled: true, reason: "Needs about 3 lines. The page is full, so hide or shorten lines first.", templates: [] }, "no room");
eq([menu[1].disabled, menu[1].reason, menu[1].templates], [true, "This template does not have it.", ["Academic", "Research"]], "not in the template, with the ones that have it");
eq([menu[2].disabled, menu[2].reason], [true, "Already on your resume as Activities."], "the engine's own reason wins");
eq([menu[3].disabled, menu[3].reason], [false, ""], "allowed with room: it can be added");

// the meter under the page
eq(G.meter({ free_lines: 0 }, 0).text, "One page, full", "full");
eq(G.meter({ free_lines: 2 }, 0).text, "One page, 2 lines free", "room");
eq(G.meter({ free_lines: 0 }, 1), { tone: "warn", text: "Showing your last one-page version while you fix this line." }, "a line over");

// points to pixels
eq(G.boxesPx([[36, 72, 306, 12]], 612, 1224), [{ left: 72, top: 144, width: 612, height: 24 }], "twice the size");

// only the newest fit answer counts
const s = G.sequencer();
const a1 = s.next(), a2 = s.next();
eq([s.isLatest(a1), s.isLatest(a2)], [false, true], "a stale answer is dropped");

// a term lights up the lines that carry it, as a whole word
const lines = [{ ref: "a", text: "Built Tableau dashboards" }, { ref: "b", text: "Ran A/B tests" }, { ref: "c", text: "Used SQLite" }];
eq(G.linesWithTerm(lines, "tableau"), ["a"], "case does not matter");
eq(G.linesWithTerm(lines, "A/B"), ["b"], "punctuation in a term");
eq(G.linesWithTerm(lines, "SQL"), [], "SQL is not SQLite");

// what changed, per line on the page
const ch = G.changedLines(
  [{ ref: "g2-r0-b0", org: "Stanbic Bank", index: 0, text: "Built 14 data pipelines in SQL and Python." },
   { ref: "g2-r0-b1", org: "Stanbic Bank", index: 1, text: "Trained 6 analysts." },
   { ref: "g2-r0-b2", org: "Stanbic Bank", index: 2, text: "Wrote the team's style guide." }],
  { reworded: [{ label: "Stanbic Bank", before: "Built 14 SQL and Python jobs.", after: "Built 14 data pipelines in SQL and Python." }],
    written: [{ label: "Stanbic Bank", text: "Wrote the team's style guide." }] },
  ["Data Pipelines", "SQL"]);
eq(ch.map(c => [c.ref, c.kind, c.why]), [["g2-r0-b0", "reworded", 'Uses the job\'s "Data Pipelines"'], ["g2-r0-b2", "written", "Written from your material"]], "matched by text, with why");
eq(ch[0].before, "Built 14 SQL and Python jobs.", "Original puts this back");
eq(G.changedLines([{ ref: "r", org: "A", index: 0, text: "Same words." }],
                  { reworded: [{ label: "A", before: "Same words.", after: "Same words." }] }, []), [], "a line put back as it was is not a change");

// the translator: the page's own words when it sets one
G.setTranslator((k, f) => (k === "ws.fix1" ? "Corrige 1 ligne" : f));
eq(G.applyGate([{ org: "X", index: 0, words: 2 }], []).note, "Corrige 1 ligne", "translated");
G.setTranslator((k, f) => f);

console.log("resume guard: all checks passed");

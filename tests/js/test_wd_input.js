// Workday's dates and lists, driven the way a person drives them (2026-12-03, Tyson Foods' My
// Experience, live): every From / To month had come out "02", the how-did-you-hear list was
// answered by guessing, and Enter took a list's first row. Real headless Chromium on
// tests/fixtures/forms/workday_experience_live.html (modelled on the live page's DOM), with real
// presses and keys (Playwright's mouse and keyboard, as the shell's debugger sends them).
// Run by tests/test_wd_input.py.
"use strict";
const path = require("path"), fs = require("fs");
const ROOT = path.join(__dirname, "..", "..");
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}
const { chromium } = findPlaywright();
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const POINTER = fs.readFileSync(path.join(ROOT, "extension", "pointer_overlay.js"), "utf8");
const guided = require(path.join(ROOT, "shell-electron", "guided.js"));
const wd = require(path.join(ROOT, "shell-electron", "wd_input.js"));
const PAGE = "file://" + path.join(ROOT, "tests", "fixtures", "forms", "workday_experience_live.html");
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), (m || "") + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));

let browser;
async function open(query) {
  const p = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await p.goto(PAGE + (query || ""));
  await p.evaluate(CORE);
  await p.evaluate(POINTER);
  return p;
}
// the shell's driver, over Playwright's real mouse and keyboard
const drvOf = (p, logs) => ({
  js: (e) => p.evaluate(`(async () => (${e}))()`),
  click: (x, y) => p.mouse.click(x, y),
  move: (x, y) => p.mouse.move(x, y),
  down: () => p.mouse.down(),
  up: () => p.mouse.up(),
  key: (k) => (String(k).length === 1 ? p.keyboard.type(k) : p.keyboard.press(k)),
  insert: (t) => p.keyboard.insertText(t),
  alive: () => true,
  log: (l) => { if (logs) logs.push(l); },
});
const refOf = (p, sel) => p.evaluate(`window.TailorAutofill.refOf(document.querySelector(${JSON.stringify(sel)}))`);
const W1 = "[data-automation-id='workExperience-41']";
const MONTH = (sec, which) => `${sec} [data-automation-id='formField-${which}'] [data-automation-id='dateSectionMonth-input']`;
const YEAR = (sec, which) => `${sec} [data-automation-id='formField-${which}'] [data-automation-id='dateSectionYear-input']`;
const SRC = "#srcHost input[data-uxi-widget-type='selectinput']";
const E1 = "[data-automation-id='education-71']";
const state = (p) => p.evaluate("fxState()");

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ------------------------------------------------------------------------------------- dates
test("the old way, reproduced: the Year's select-all and Backspace step back into the Month, and the year's '2026' types '02'", async () => {
  const p = await open();
  // the month as the walk typed any text box: focus, select-all, Backspace, the digits (it took)
  await p.focus(MONTH(W1, "startDate"));
  await p.keyboard.press("Meta+A"); await p.keyboard.press("Backspace"); await p.keyboard.type("03");
  eq((await state(p)).works[0].from, "M:3 Y:", "the month took on its own");
  // the year the same way: in the EMPTY year Backspace steps back into the month and empties it,
  // and "2026" goes to the month: "2" is no month's first digit, so it becomes 02 and moves on
  await p.focus(YEAR(W1, "startDate"));
  await p.keyboard.press("Meta+A"); await p.keyboard.press("Backspace"); await p.keyboard.type("2026");
  // the year's second try (the whole text at once) put the year right, and nobody looked at the month again
  await p.focus(YEAR(W1, "startDate"));
  await p.keyboard.press("Meta+A"); await p.keyboard.press("Backspace"); await p.keyboard.insertText("2026");
  eq((await state(p)).works[0].from, "M:2 Y:2026", "every month came out 02");
  await p.close();
});

test("typeDate: a press on the Month, its two digits, the Year, and the whole date read back", async () => {
  const p = await open();
  const logs = [];
  const r = await wd.typeDate(drvOf(p, logs), await refOf(p, MONTH(W1, "startDate")), { m: 3, y: 2026 });
  assert(r.ok, "took " + JSON.stringify(r));
  eq(r.segs.map((s) => [s.part, Number(s.have)]), [["m", 3], ["y", 2026]], "month AND year read back");
  const r2 = await wd.typeDate(drvOf(p, logs), await refOf(p, YEAR(W1, "endDate")), { m: 9, y: 2024 });
  assert(r2.ok, "the To date (from its Year box) " + JSON.stringify(r2));
  const st = await state(p);
  eq([st.works[0].from, st.works[0].to], ["M:3 Y:2026", "M:9 Y:2024"], "both dates as the profile says");
  eq(await p.evaluate("fx.keys"), [], "no Enter, no Tab");
  await p.close();
});

test("typeDate: a wrong date already there (every month 02) is corrected, the year that is right is left", async () => {
  const p = await open("?prefill=wrong");
  const r = await wd.typeDate(drvOf(p), await refOf(p, MONTH(W1, "startDate")), { m: 3, y: 2026 });
  assert(r.ok, JSON.stringify(r));
  eq((await state(p)).works[0].from, "M:3 Y:2026", "corrected");
  const log = await p.evaluate("fx.dateLog");
  assert(!log.some(([aid, part]) => aid === "startDate" && part === "Year"), "the right year was never typed again " + JSON.stringify(log));
  await p.close();
});

test("historyPlan: one date op per date with the profile's month and year; a wrong whole date only in a section that is surely that job", async () => {
  const p = await open("?prefill=wrong");
  const ops = await p.evaluate(`window.TailorAutofill.historyPlan(${JSON.stringify({ history: [
    { title: "Founder", company: "BlackOrigin", start: { m: 3, y: 2026 }, end: null, current: true },
    { title: "Analyst", company: "Stanbic Bank", start: { m: 2, y: 2018 }, end: { m: 9, y: 2024 }, current: false }], education: [] })})`);
  const dates = ops.filter((o) => o.op === "date");
  eq(dates.map((d) => [d.label, d.when.m, d.when.y, d.fix]), [["From", 3, 2026, true], ["To", 9, 2024, true]],
     "BlackOrigin's From corrected, Stanbic's From already right, its To corrected");
  assert(!ops.some((o) => o.op === "fill" && /^\d+$/.test(o.text)), "no segment typed as a text box " + JSON.stringify(ops));
  await p.close();
});

// ------------------------------------------------------------------------------------- lists
test("how did you hear, the plan knowing only the category: Job Boards opened, its 16 rows read (9 drawn), its Other picked", async () => {
  const p = await open();
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SRC), { want: "Job Boards", question: "How Did You Hear About Us?" });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq(r.path, ["Job Boards", "Other Job Board"], "the category, then the board's Other (the 16th row, out of the drawn window)");
  const st = await state(p);
  eq(st.source, "Other Job Board", "the answer");
  eq(st.cats, [["ms-source", "Job Boards"]], "the category opened its level, never taken as the answer");
  eq(st.keys, [], "no Enter, no Tab: they take the list's first row");
  eq(st.open, [], "its list closed");
  await p.close();
});

test("how did you hear with the board known: Job Boards > LinkedIn", async () => {
  const p = await open();
  const r = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, SRC), { want: "Job Boards > LinkedIn", question: "How Did You Hear About Us?" });
  assert(r.ok, JSON.stringify(r));
  eq((await state(p)).source, "LinkedIn", "the board");
  await p.close();
});

test("the trap is real: Tab in the box takes the list's first row (how 'job board' became CareerBuilder)", async () => {
  const p = await open();
  await p.click(SRC);
  await p.click("text=Job Boards");
  await p.focus(SRC);                        // the caret back in the box, the board's list open
  await p.keyboard.press("Tab");
  eq((await state(p)).source, "CareerBuilder", "the first row, whatever was meant");
  await p.close();
});

test("two lists open (the phone code's stays open): only the field's own rows, by its multiselect id", async () => {
  const p = await open("?stickyphone=1");
  await p.evaluate("fxOpenPhone()");
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SRC), { want: "Job Boards > Indeed", question: "How Did You Hear About Us?" });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  const st = await state(p);
  eq([st.source, st.phone], ["Indeed", ""], "its own answer; the phone code untouched");
  assert(st.picks.every(([ms]) => ms === "ms-source"), "nothing pressed in the other list " + JSON.stringify(st.picks));
  await p.close();
});

test("a pick the model names that is not on the screen is refused; the list's own label is pressed", async () => {
  const p = await open();
  const r = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, "#phoneHost input[data-uxi-widget-type='selectinput']"),
    { want: "+1", question: "Country Phone Code" }, { pick: async (_q, labels) => (labels.includes("United States of America (+1)") ? "United States (+1)" : "") });
  assert(!r.ok, "nothing invented " + JSON.stringify(r));
  eq((await state(p)).phone, "", "left empty, never the first row");
  const r2 = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, "#phoneHost input[data-uxi-widget-type='selectinput']"),
    { want: "+1", question: "Country Phone Code" }, { pick: async (_q, labels) => labels.find((l) => /United States/.test(l)) || "" });
  assert(r2.ok, JSON.stringify(r2));
  eq((await state(p)).phone, "United States of America (+1)", "the model's pick among the labels shown");
  await p.close();
});

const SCHOOL = `${E1} [data-automation-id='formField-schoolName'] input`;
const FIELD = `${E1} [data-automation-id='formField-fieldOfStudy'] input`;
test("School (live: quick typing left \"D\", the box is drawn anew after a key): one key at a time, the box pressed again, then Enter; the site takes its one result", async () => {
  const p = await open();
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SCHOOL), { want: "DePaul University", question: "School or University", kind: "school" });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  const st = await state(p);
  eq(st.edus[0].school, "DePaul University", "the school, not DePauw");
  eq(await p.evaluate("fx.searches"), [["ms-school-1", "DePaul", 1]], "searched by its distinctive word, whole");
  assert((await p.evaluate("fx.rerenders")) >= 1, "the box was drawn anew under the typing");
  eq(st.keys, [["ms-school-1", "Enter"]], "Enter only as the search");
  const r2 = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, `[data-automation-id='education-71'] [data-automation-id='formField-schoolName'] input`),
    { want: "University of Cape Coast", question: "School or University", kind: "school" });
  assert(r2.ok, JSON.stringify(r2));
  eq((await state(p)).edus[0].school, "University of Cape Coast", "searched as \"Cape Coast\"");
  await p.close();
});

test("the search's one result taken by the site is kept only when it IS the answer: a wrong one is taken back off", async () => {
  const p = await open();
  const r = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, SCHOOL), { want: "DePaul College", question: "School or University", kind: "school" });
  assert(!r.ok, "a result that is not the answer is not taken " + JSON.stringify(r));
  eq((await state(p)).edus[0].school, "", "taken back off: nothing wrong left in the field");
  await p.close();
});

test("a list that searches as it is typed: its results chosen from with no Enter (Enter would take the first row)", async () => {
  const p = await open("?schoolsearch=type");
  const r = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, FIELD), { want: "Economics and Sociology", question: "Field of Study", kind: "field" });
  assert(r.ok, JSON.stringify(r));
  const st = await state(p);
  eq(st.edus[0].field, "Economics", "Economics, not the first row (Agricultural Economics)");
  eq(st.keys, [], "no Enter, no Tab");
  await p.close();
});

test("Degree (Tyson's list, which scrolls under a pointer near its edge): centred, still, hit, then pressed; MBA, and B.A. for a Bachelor of Arts", async () => {
  const p = await open();
  const ref = await refOf(p, `${E1} button[aria-haspopup='listbox']`);
  const r = await wd.fillWorkdayPrompt(drvOf(p), ref, { want: "MBA - Business Analytics (STEM)", question: "Degree", kind: "degree" });
  assert(r.ok, JSON.stringify(r));
  eq((await state(p)).edus[0].degree, "MBA", "the MBA");
  const r2 = await wd.fillWorkdayPrompt(drvOf(p), ref, { want: "Bachelor of Arts in Economics and Sociology", question: "Degree", kind: "degree" });
  assert(r2.ok, JSON.stringify(r2));
  eq((await state(p)).edus[0].degree, "B.A.", "its own abbreviation, before the general Bachelor's Degree");
  eq((await p.evaluate("fx.degreePresses")).map(([a, b]) => a === b), [true, true], "every press landed on the row meant");
  await p.close();
});

test("a wrong value read back is put right: the list opened again and the answer pressed again", async () => {
  const p = await open("?degreeslip=1");
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, `${E1} button[aria-haspopup='listbox']`), { want: "MBA - Business Analytics (STEM)", question: "Degree", kind: "degree" });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq((await state(p)).edus[0].degree, "MBA", "put right");
  eq((await p.evaluate("fx.degreePresses")).length, 2, "pressed twice");
  await p.close();
});

test("a wrong value that will not be put right is taken back off: never left in the field", async () => {
  const p = await open("?degreeslip=2");
  const r = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, `${E1} button[aria-haspopup='listbox']`), { want: "MBA - Business Analytics (STEM)", question: "Degree", kind: "degree" });
  assert(!r.ok, JSON.stringify(r));
  eq((await state(p)).edus[0].degree, "", "back to Select One");
  await p.close();
});

test("Field of Study (a long list): its head words searched; one result taken by the site, several chosen from (Economics, not Agricultural Economics)", async () => {
  const p = await open();
  const r = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, FIELD), { want: "Business Analytics", question: "Field of Study", kind: "field" });
  assert(r.ok, JSON.stringify(r));
  eq((await state(p)).edus[0].field, "Business Analytics", "the one result");
  const r2 = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, FIELD), { want: "Economics and Sociology", question: "Field of Study", kind: "field" });
  assert(r2.ok, JSON.stringify(r2));
  eq((await state(p)).edus[0].field, "Economics", "chosen from four results");
  eq((await p.evaluate("fx.searches")).map(([, t, n]) => [t, n]), [["Business Analytics", 1], ["Economics", 4]], "the searches");
  await p.close();
});

// ------------------------------------------------------------------------------------ the walk
test("the walk on My Experience: the plan's '2026' in every Month box loses to the profile's dates; lists by the routine", async () => {
  const p = await open();
  const logs = [];
  const drv = drvOf(p, logs);
  const m = { done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() };
  const payload = {
    history: [
      { title: "Founder", company: "BlackOrigin", location: "Chicago, IL", description: "Built the product.", start: { m: 3, y: 2026 }, end: null, current: true },
      { title: "Relationship Manager", company: "Stanbic Bank", location: "Accra, Ghana", description: "Ran accounts.", start: { m: 2, y: 2018 }, end: { m: 9, y: 2024 }, current: false },
      { title: "Analyst", company: "Viva", location: "Accra, Ghana", description: "Analysed.", start: { m: 9, y: 2016 }, end: { m: 1, y: 2018 }, current: false },
      { title: "Research Assistant", company: "CSIR", location: "Accra, Ghana", description: "Researched.", start: { m: 9, y: 2015 }, end: { m: 8, y: 2016 }, current: false }],
    education: [
      { school: "DePaul University", degree: "MBA - Business Analytics (STEM)", level: "masters", field: "Business Analytics", start: { m: 9, y: 2024 }, end: { m: 12, y: 2025 } },
      { school: "University of Cape Coast", degree: "Bachelor of Arts in Economics and Sociology", level: "bachelors", field: "Economics and Sociology", start: { m: 9, y: 2011 }, end: { m: 5, y: 2015 } }],
  };
  const saves = [];
  const out = await guided.walk({
    js: (e) => p.evaluate(`(async () => (${e}))()`), done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
    // a model that guesses dates without knowing the job: "2026" in every Month and Year box
    plan: async (fields) => {
      const ops = [], left = [];
      for (const f of fields) {
        if (/^(month|year|from|to)\b/i.test(f.label)) ops.push({ ref: f.ref, op: "fill", text: "2026", from: "ai" });
        else if (/hear about/i.test(f.label)) ops.push({ ref: f.ref, op: "select", text: "Job Boards", from: "common_sense" });
        else if (/phone code/i.test(f.label)) ops.push({ ref: f.ref, op: "select", text: "United States of America (+1)", from: "profile" });
        else if (/^state/i.test(f.label)) ops.push({ ref: f.ref, op: "select", text: "Illinois", from: "profile" });
        else if (/postal/i.test(f.label)) ops.push({ ref: f.ref, op: "fill", text: "60615", from: "profile" });
        else left.push({ ref: f.ref, label: f.label });
      }
      return { ok: true, ops, left, cost: 0 };
    },
    extraPlan: async () => p.evaluate(`window.TailorAutofill.historyPlan(${JSON.stringify(payload)})`),
    typeDate: (ref, when) => wd.typeDate(drv, ref, when),
    prompt: (ref, intent, o) => wd.fillWorkdayPrompt(drv, ref, intent, o),
    // (Gartner, item A) a route saved for Education 1's Degree is never Education 2's
    savedPath: (q, w) => { saves.push(["get", q, w]); return /degree/i.test(q) ? ["MBA"] : null; },
    savePath: (q, p2, w) => saves.push(["put", q, w]),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(),
    debug: (l) => logs.push(l),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
  const st = await state(p);
  const why = "\n" + logs.join("\n");
  if (process.env.SJ_TEST_LOG) console.log(logs.join("\n"));
  eq(st.works.map((w) => [w.company, w.title, w.from, w.current ? "now" : w.to]), [
    ["BlackOrigin", "Founder", "M:3 Y:2026", "now"],
    ["Stanbic Bank", "Relationship Manager", "M:2 Y:2018", "M:9 Y:2024"],
    ["Viva", "Analyst", "M:9 Y:2016", "M:1 Y:2018"],
    ["CSIR", "Research Assistant", "M:9 Y:2015", "M:8 Y:2016"]], "every job with its own dates" + why);
  eq(st.edus.map((e) => [e.school, e.degree, e.field, e.from, e.to]), [
    ["DePaul University", "MBA", "Business Analytics", "Y:2024", "Y:2025"],
    ["University of Cape Coast", "B.A.", "Economics", "Y:2011", "Y:2015"]], "both schools" + why);
  eq([st.source, st.phone], ["Other Job Board", "United States of America (+1)"], "the lists" + why);
  assert(st.keys.every(([ms, k]) => k === "Enter" && /^ms-(school|field)-/.test(ms)), "no Tab anywhere; Enter only as a School or Field search " + JSON.stringify(st.keys) + why);
  assert(!st.picks.some(([, l]) => ["Agency", "College / University", "Employee Referral", "Job Boards", "Social Media"].includes(l)), "no category taken as an answer");
  eq(out.needs, [], "nothing left for the person" + why);
  assert(!saves.some(([, q]) => /degree|school|field of study/i.test(q)), "no saved route read or kept for a repeating section's entry " + JSON.stringify(saves));
  assert(saves.some(([k, q, w]) => k === "put" && /hear about/i.test(q) && w === "Job Boards"), "a route kept with its answer " + JSON.stringify(saves));
  await p.close();
});

// ---------------------------------------------------------------- Gartner, live (2026-12-03)
test("Gartner's how-heard: its own website is not a job board; the board's level is drawn anew and partly at first: waited for, then all 17 rows read", async () => {
  const p = await open("?src=gartner");
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SRC), { want: "Job board", question: "How Did You Hear About Us?" });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq(r.path, ["Job Board/Job Posting", "Other Job Board"], "the job board, then its Other (row 11 of 17, drawn late)");
  const st = await state(p);
  eq(st.source, "Other Job Board", "the answer");
  eq(st.cats, [["ms-source", "Job Board/Job Posting"]], "never Gartner Website");
  await p.close();
});

test("State (a select button) is read from the list its aria-controls names, never from other fields' pills", async () => {
  const p = await open();
  // two other fields hold pills (role=option on the live page), as on Gartner's page
  await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, SRC), { want: "Job Boards > LinkedIn", question: "How Did You Hear About Us?" });
  await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, "#phoneHost [data-automation-id='formField-countryPhoneCode'] input"), { want: "United States of America (+1)", question: "Country Phone Code" });
  const sref = await refOf(p, "[data-automation-id='formField-countryRegion'] button");
  const rows = await p.evaluate(`(async () => { const T = window.TailorAutofill; T.wdMark(${JSON.stringify(sref)});
    document.querySelector("[data-automation-id='formField-countryRegion'] button").click(); await new Promise((r) => setTimeout(r, 200));
    const r = T.wdRows(${JSON.stringify(sref)}); document.querySelector("[data-automation-id='formField-countryRegion'] button").click(); return r; })()`);
  assert(rows.ok && rows.rows.every((x) => x.label === "Select One" || /^[A-Z][a-z]+$/.test(x.label)), "only the State's own choices " + JSON.stringify(rows.rows.map((x) => x.label)));
  const r = await wd.fillWorkdayPrompt(drvOf(p), sref, { want: "Illinois", question: "State" });
  assert(r.ok, JSON.stringify(r));
  eq(await p.evaluate("fxState2()"), "Illinois", "Illinois");
  await p.close();
});

// (2026-12-14, The Home Depot's State, live: "Illinois" planned, "American Samoa" taken, the second
// try and the take-back failed the same way, and the field was handed over showing the wrong state)
test("The Home Depot's State (57 rows drawn a window at a time, Illinois off screen): only Illinois is ever taken", async () => {
  const p = await open("?hdstate=1");
  const logs = [];
  const sref = await refOf(p, "[data-automation-id='formField-countryRegion'] button");
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), sref, { want: "IL", question: "State" });
  const taken = (await p.evaluate("fx.statePresses")) || [];
  assert(taken.every((t) => t === "Illinois"), "a press only ever let go on Illinois: " + JSON.stringify(taken) + "\n" + logs.join("\n"));
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq(await p.evaluate("fxState2()"), "Illinois", "Illinois");
  await p.close();
});

// The walk around it: try 1 presses the old way (in one motion), the list moves and "Arizona" is
// taken; it would not come off. Try 2 must run and put Illinois over it, and a field handed back
// must name the answer meant (never only "picked the wrong choice and couldn't undo it").
async function walkState(p, prompt) {
  const m = { done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() };
  const logs = [];
  const out = await guided.walk({
    js: (e) => p.evaluate(`(async () => (${e}))()`), done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
    plan: async (fields) => ({ ok: true, cost: 0, left: [],
      ops: fields.filter((f) => /^state/i.test(f.label)).map((f) => ({ ref: f.ref, op: "select", text: "IL", from: "profile" })) }),
    prompt, upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), debug: (l) => logs.push(l),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
  return { out, logs, m };
}
const oneMotion = (p) => Object.assign(drvOf(p), { move: undefined, down: undefined, up: undefined });
test("a wrong State that would not come off is replaced by the second try (it ran, it was not 0 ms)", async () => {
  const p = await open("?hdstate=1&edu=0");
  const { out, logs } = await walkState(p, (ref, intent, o) => wd.fillWorkdayPrompt(o && o.second ? drvOf(p) : oneMotion(p), ref, intent, o));
  const why = "\n" + logs.join("\n");
  assert(((await p.evaluate("fx.statePresses")) || [])[0] !== "Illinois", "try 1 took a wrong row (the old press)" + why);
  eq(await p.evaluate("fxState2()"), "Illinois", "put right by try 2" + why);
  assert(!out.needs.includes("State"), "not handed over" + why);
  await p.close();
});
test("a wrong State handed back names the answer meant: 'I couldn't pick Illinois. Pick it here'", async () => {
  const p = await open("?hdstate=1&edu=0");
  const { out, logs } = await walkState(p, (ref, intent, o) => wd.fillWorkdayPrompt(oneMotion(p), ref, intent, o));
  const why = "\n" + logs.join("\n");
  const n = out.notes.find((x) => x.label === "State");
  assert(n && n.why_code === "wrong" && n.suggest === "Illinois" && /^I couldn't pick Illinois\. Pick it here$/.test(n.why),
         "the note names Illinois " + JSON.stringify(out.notes) + why);
  assert(logs.some((l) => /field .State. select: try 1 \d+ms, try 2 [1-9]\d*ms/.test(l)), "try 2 ran" + why);
  await p.close();
});

test("a select button's list longer than 60 rows (no search of its own) is read whole: Illinois found and taken", async () => {
  const p = await open("?hdstate=61");
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, "[data-automation-id='formField-countryRegion'] button"), { want: "Illinois", question: "State" });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq(await p.evaluate("fxState2()"), "Illinois", "Illinois");
  eq((await p.evaluate("fx.statePresses")) || [], ["Illinois"], "one press, on Illinois");
  await p.close();
});

test("a box drawn anew when it is left (new element, new id) is found again by its field's own container: no false hand-over", async () => {
  const p = await open();
  const ref = await refOf(p, "[data-automation-id='formField-postalCode'] input");
  await p.click("[data-automation-id='formField-postalCode'] input");
  await p.keyboard.type("60615");
  await p.click("#pageHead");                            // left: drawn anew
  await p.waitForTimeout(100);
  const chk = await p.evaluate(`window.TailorAutofill.textCheck(${JSON.stringify(ref)}, "60615")`);
  assert(chk.found && chk.ok, "found and holding it " + JSON.stringify(chk));
  await p.close();
});

test("self-identification by meaning (Tyson's veteran list): 'I am not a protected veteran' is I AM NOT A VETERAN, never one that identifies as a veteran", async () => {
  const p = await blank("<p>x</p>");
  const T4 = ["I IDENTIFY AS ONE OR MORE OF THE CLASSIFICATIONS OF PROTECTED VETERAN", "I IDENTIFY AS A VETERAN, JUST NOT A PROTECTED VETERAN",
              "I AM NOT A VETERAN", "I DO NOT WISH TO SELF-IDENTIFY"];
  const pick = (L, w) => p.evaluate(([L, w]) => window.TailorAutofill.wdChoose(L, w, {}), [L, w]);
  for (const w of ["I am not a protected veteran", "No", "I am not a veteran"]) eq(await pick(T4, w), "I AM NOT A VETERAN", w);
  eq(await pick(T4, "I do not wish to self-identify"), "I DO NOT WISH TO SELF-IDENTIFY", "the decline");
  const D = ["Yes, I have a disability (or previously had a disability)", "No, I do not have a disability and have not had one in the past", "I do not want to answer"];
  eq(await pick(D, "No, I do not have a disability"), D[1], "disability: no");
  eq(await pick(D, "I do not want to answer"), D[2], "disability: decline");
  await p.close();
});

test("Gartner's Field of Study (no 'Business Analytics'; a search with no match shows the whole list): each word searched alone, the closest true meaning for the MBA, never the first row", async () => {
  const p = await open("?gartnerfields=1");
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, FIELD),
    { want: "Business Analytics", question: "Field of Study", kind: "field", context: "MBA - Business Analytics (STEM)" });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq((await state(p)).edus[0].field, "Business Administration/Management", "closest to an MBA in Business Analytics");
  eq((await p.evaluate("fx.searches")).map((x) => x[1]), ["Business Analytics", "Business"], "the whole term, then its main word: two searches");
  assert(logs.some((l) => /whole list came back|showed nothing|No Items/.test(l)), "the unfiltered list was seen as no match\n" + logs.join("\n"));
  await p.close();
});

test("the bar names the entry and the field, no count; a Workday file field that lists its upload is filled (Gartner)", async () => {
  let p = await open();
  await p.evaluate(() => { document.querySelector("[data-automation-id='workExperience-41'] input[name='companyName']").value = "BlackOrigin"; });
  const ref = await refOf(p, MONTH(W1, "startDate"));
  await p.evaluate(`(() => { const T = window.TailorAutofill; T.noteNeeds(${JSON.stringify(ref)}, { why: "I couldn't fill this date", why_code: "box", suggest: "03/2026" }); return T.markNeeds(${JSON.stringify(ref)}); })()`);
  const d = await p.evaluate("window.TailorAutofill.needsStep(1)");
  eq([d.entry, d.suggest], ["Work Experience 1 (BlackOrigin)", "03/2026"], "the entry it belongs to");
  await p.close();
  p = await blank(`<div data-automation-id="formField-resume"><label for="f1">Upload a file (5MB max)</label><input type="file" id="f1" aria-required="true">
    <div data-automation-id="file-upload-successful">Kofi Gilbert Resume.pdf successfully uploaded</div></div>`);
  const fref = await refOf(p, "#f1");
  eq(await p.evaluate(`window.TailorAutofill.markNeeds(${JSON.stringify(fref)})`), false, "not left for the person");
  eq(await p.evaluate("window.TailorAutofill.leftover()"), [], "not in what is left");
  await p.close();
});

test("a Workday select button left for the person is a choice ('Choose an answer'), and leaves the needs list once it shows an answer (Gartner)", async () => {
  const p = await blank(`<div data-automation-id="formField-nonCompete"><label for="nc">Are you bound by a non-compete?*</label>
    <button type="button" id="nc" aria-haspopup="listbox" aria-required="true">Select One</button></div>`);
  const ref = await refOf(p, "#nc");
  eq(await p.evaluate(`window.TailorAutofill.markNeeds(${JSON.stringify(ref)})`), true, "left for the person");
  eq(await p.evaluate("window.TailorAutofill.needsKind(document.getElementById('nc'))"), "choice", "a choice");
  const d = await p.evaluate("window.TailorAutofill.needsStep(1)");
  const pt = await p.evaluate("window.TailorPointer.state()");
  assert(pt && /Choose an answer|Pick/.test(pt.label) && !/Enter/.test(pt.label), "the choice's words " + JSON.stringify([d, pt]));
  await p.evaluate(() => { document.getElementById("nc").textContent = "No"; });
  eq(await p.evaluate("window.TailorAutofill.needsList().length"), 0, "answered: off the list");
  eq((await p.evaluate("window.TailorAutofill.fieldValue(document.getElementById('nc'))")).value, "No", "read back as the person sees it");
  await p.close();
});

test("the page's own button decides the end: a step's Save and Continue is a next, the review step's Submit is the submit", async () => {
  let p = await blank(`<h2>Application Questions</h2><label for="q">Q</label><input id="q" value="x"><button type="button">Back</button><button type="button" data-automation-id="pageFooterNextButton">Save and Continue</button>`);
  eq(await p.evaluate("window.TailorAutofill.pageButtonKind()"), { kind: "next", words: "Save and Continue" }, "a middle step");
  await p.close();
  p = await blank(`<h2>Review</h2><label for="q">Q</label><input id="q" value="x"><button type="button">Back</button><button type="button" id="sub">Submit</button>
    <script>window.pressed = 0; document.getElementById("sub").addEventListener("click", () => window.pressed++);</script>`);
  eq(await p.evaluate("window.TailorAutofill.pageButtonKind()"), { kind: "submit", words: "Submit" }, "the final step");
  eq(await p.evaluate("window.pressed"), 0, "never pressed");
  await p.close();
});

test("Gartner's self-identification lists in the walk: the saved words ('meant') are mapped by meaning, a planned label that asserts a status is never followed", async () => {
  const VET = ["Select One", "I identify as one or more of the classifications of protected veterans listed above",
               "I identify as a veteran, just not a protected veteran", "I am not a veteran", "I do not wish to self-identify"];
  const DIS = ["Select One", "Yes, I have a disability or have had one in the past",
               "No, I do not have a disability and have not had one in the past", "I do not want to answer"];
  const p = await blank(`<h2>Self Identify</h2><div id="host"></div><script>
    let open = null;
    function sel(id, label, opts) {
      const f = document.createElement("div"); f.setAttribute("data-automation-id", "formField-" + id);
      f.innerHTML = '<label for="' + id + '">' + label + '*</label><button type="button" id="' + id + '" aria-haspopup="listbox" aria-controls="' + id + '-l" aria-required="true">Select One</button>';
      document.getElementById("host").appendChild(f);
      const b = f.querySelector("button");
      b.addEventListener("click", () => {
        if (open) { open.remove(); open = null; return; }
        const ul = document.createElement("ul"); ul.setAttribute("role", "listbox"); ul.id = id + "-l";
        for (const o of opts) { const li = document.createElement("li"); li.setAttribute("role", "option"); li.textContent = o;
          li.addEventListener("click", () => { b.textContent = o; ul.remove(); open = null; }); ul.appendChild(li); }
        f.appendChild(ul); open = ul;
      });
    }
    sel("vet", "Please select your veteran status.", ${JSON.stringify(VET)});
    sel("dis", "Please select your disability status.", ${JSON.stringify(DIS)});
  </script>`);
  const drv = drvOf(p);
  const m = { done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() };
  await guided.walk({
    js: (e) => p.evaluate(`(async () => (${e}))()`), done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
    plan: async (fields) => ({ ok: true, left: [], cost: 0, ops: fields.map((f) => /veteran/i.test(f.label)
      ? { ref: f.ref, op: "select", text: VET[2], meant: "I am not a protected veteran", from: "library" }
      : { ref: f.ref, op: "select", text: DIS[3], meant: "No", from: "library" }) }),
    prompt: (ref, intent, o) => wd.fillWorkdayPrompt(drv, ref, intent, o),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
  eq(await p.evaluate(() => [document.getElementById("vet").textContent, document.getElementById("dis").textContent]),
     ["I am not a veteran", "No, I do not have a disability and have not had one in the past"], "the saved answers, by meaning");
  await p.close();
});

test("Gartner step 4: a list labelled only 'Please select one of the following options' takes its question from the disability text above it", async () => {
  const p = await blank(`<h2>Voluntary Disclosures</h2><div>
    <p>Gartner is an Equal Opportunity Employer. This is a voluntary question.</p>
    <p><b>Disability Definition for the United States:</b> Under the Americans with Disabilities Act, a disability is defined as a physical or mental impairment that substantially limits one or more major life activities.</p>
    <div data-automation-id="formField-disability"><label for="ds">Please select one of the following options:<abbr>*</abbr></label>
      <button type="button" id="ds" aria-haspopup="listbox" aria-required="true">Select One</button></div></div>`);
  const f = await p.evaluate("window.TailorAutofill.extractForm({})");
  const d = f.find((x) => /following options/i.test(x.label));
  assert(d && /^Disability Definition for the United States/.test(d.label) && /Disabilities Act/.test(d.label), "the question above it " + JSON.stringify(f.map((x) => x.label)));
  await p.close();
});

test("Mass General Brigham's how-heard: a job from the employer's own career site is Our Web Site > its career website (the plan's pick); a category with no fitting row and no Other is left for the next one", async () => {
  let p = await open("?src=mgb");
  const logs = [];
  // the engine's plan, as heard_answer answers for a job from the Workday feed of Mass General Brigham
  const pick = async (_q, labels, ctx) => (ctx.sofar.length ? labels.find((l) => /^Mass General Brigham Career Website$/.test(l)) || "" : labels.includes("Our Web Site") ? "Our Web Site" : "");
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SRC), { want: "Job board", question: "How Did You Hear About Us?" }, { pick });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq([r.path, (await state(p)).source], [["Our Web Site", "Mass General Brigham Career Website"], "Mass General Brigham Career Website"], "the employer's own site");
  await p.close();
  // no plan: the rule's Job Board has neither the board nor an Other: back for the next category, never a made-up row
  p = await open("?src=mgb");
  const r2 = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, SRC), { want: "Job board", question: "How Did You Hear About Us?" });
  const cats = (await state(p)).cats.map(([, c]) => c);
  eq(cats.slice(0, 2), ["Job Board", "Our Web Site"], "after Job Board, the next sensible category " + JSON.stringify(r2));
  eq((await state(p)).source, "", "nothing invented");
  await p.close();
});

test("C.H. Robinson's how-heard (2026-12-14, live): 'Other' saved, its Other the last of Job Board's 75 rows (past the 60 the walk scrolled): reached at once; with no Other there, never Social Media's", async () => {
  // the plan's answers for a saved "Other": the category alone (planner.heard_other, the form read
  // saw no Other in the rows drawn first), the saved word itself, and the full path
  for (const want of ["Job Board", "Other", "Job Board > Other"]) {
    const p = await open("?src=chr&chrrows=75");
    const logs = [];
    const t0 = Date.now();
    const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SRC), { want, question: "How Did You Hear About Us?" }, { budgetMs: 8000 });
    const ms = Date.now() - t0;
    assert(r.ok, want + ": " + JSON.stringify(r) + "\n" + logs.join("\n"));
    eq(r.path, ["Job Board", "Other"], want + ": the category, then its own Other");
    const st = await state(p);
    eq(st.source, "Other", want + ": the answer");
    eq(st.cats, [["ms-source", "Job Board"]], want + ": only Job Board opened");
    assert(ms < 8000, want + ": inside the field's first try (" + ms + " ms)");
    eq(st.open, [], want + ": its list closed");
    await p.close();
  }
  // the Other worded as the category's own ("Job Board - Other"), on a level of 140 rows
  let p = await open("?src=chr&chrrows=140&chrother=" + encodeURIComponent("Job Board - Other"));
  let logs = [];
  let r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SRC), { want: "Other", question: "How Did You Hear About Us?" }, { budgetMs: 8000 });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq((await state(p)).source, "Job Board - Other", "its Other in other words");
  await p.close();
  // Job Board has no Other: never Social Media's (a source the person never gave), nothing invented
  p = await open("?src=chr&chrrows=75&chrother=none");
  logs = [];
  r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SRC), { want: "Other", question: "How Did You Hear About Us?" }, { budgetMs: 8000 });
  const st = await state(p);
  assert(!r.ok, JSON.stringify(r));
  assert(!st.cats.some(([, c]) => c === "Social Media"), "never Social Media " + JSON.stringify(st.cats) + "\n" + logs.join("\n"));
  eq(st.source, "", "nothing invented");
  await p.close();
});

test("State by its postal code: 'IL' is Illinois on Workday's 61-row list (Mass General Brigham, Gartner)", async () => {
  const p = await blank("<p>x</p>");
  const L = ["Select One", "Alabama", "Alaska", "American Samoa", "Arizona", "Arkansas", "Armed Forces Americas", "Armed Forces Europe",
    "Armed Forces Pacific", "California", "Colorado", "Connecticut", "Delaware", "District of Columbia", "Florida", "Georgia", "Guam",
    "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa", "Kansas", "Kentucky", "Louisiana", "Maine", "Marshall Islands", "Maryland",
    "Massachusetts", "Michigan", "Micronesia", "Minnesota", "Mississippi", "Missouri", "Montana", "Nebraska", "Nevada", "New Hampshire",
    "New Jersey", "New Mexico", "New York", "North Carolina", "North Dakota", "Northern Mariana Islands", "Ohio", "Oklahoma", "Oregon",
    "Palau", "Pennsylvania", "Puerto Rico", "Rhode Island", "South Carolina", "South Dakota", "Tennessee", "Texas", "Utah", "Vermont",
    "Virgin Islands", "Virginia", "Washington", "West Virginia"];
  const pick = (w) => p.evaluate(([L, w]) => window.TailorAutofill.wdChoose(L, w, {}), [L, w]);
  for (const [w, want] of [["IL", "Illinois"], ["il", "Illinois"], ["Illinois", "Illinois"], ["MA", "Massachusetts"], ["DC", "District of Columbia"], ["PR", "Puerto Rico"]]) eq(await pick(w), want, w);
  eq(await p.evaluate(() => window.TailorAutofill.wdChoose(["Select One", "Alberta", "Ontario", "Quebec"], "ON", {})), "Ontario", "a province");
  await p.close();
});

test("Mass General Brigham's search (the whole list drawn again at once, the results 2 s after Enter): the results are waited for, never 'the whole list came back'", async () => {
  const p = await open("?slowsearch=1");
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, SCHOOL), { want: "DePaul University", question: "School or University", kind: "school" });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq((await state(p)).edus[0].school, "DePaul University", "picked from the four results");
  assert(!logs.some((l) => /whole list came back/.test(l)), "never mistaken for the whole list\n" + logs.join("\n"));
  await p.close();
});

test("Mass General Brigham's Degree: a Bachelor of Arts is Bachelor's Degree (not Undergraduate Certificate), and a plan's Master's Degree is refused", async () => {
  const L = ["Select One", "Some High School Completed", "Advanced Level", "High School Diploma or Equivalent", "Trade/Technical/Vocational Diploma",
             "Associate's Degree", "Bachelor's Degree", "Undergraduate Certificate", "Graduate Certificate", "Graduate Diploma", "Master's Degree",
             "Doctor of Education", "Doctorate", "Other Certificate/Diploma"];
  const p = await blank(`<div data-automation-id="formField-degree"><label for="dg">Degree*</label><button type="button" id="dg" aria-haspopup="listbox" aria-controls="dg-l">Select One</button></div>
    <script>let o=null; const b=document.getElementById("dg"); b.addEventListener("click",()=>{ if(o){o.remove();o=null;return;}
      o=document.createElement("ul"); o.setAttribute("role","listbox"); o.id="dg-l";
      for (const t of ${JSON.stringify(L)}) { const li=document.createElement("li"); li.setAttribute("role","option"); li.textContent=t;
        li.addEventListener("click",()=>{ b.textContent=t; o.remove(); o=null; }); o.appendChild(li); }
      b.parentElement.appendChild(o); });</script>`);
  eq(await p.evaluate(([L]) => window.TailorAutofill.wdChoose(L, "Bachelor of Arts in Economics and Sociology", {}), [L]), "Bachelor's Degree", "by its level, the degree itself");
  const r = await wd.fillWorkdayPrompt(drvOf(p), await refOf(p, "#dg"), { want: "Bachelor of Arts in Economics and Sociology", question: "Degree", kind: "degree" },
    { pick: async () => "Master's Degree" });
  assert(r.ok, JSON.stringify(r));
  eq(await p.evaluate(() => document.getElementById("dg").textContent), "Bachelor's Degree", "never the highest degree");
  await p.close();
});

// (2026-12-14, Cisco's Workday, live) Education 1's Degree was handed over with "no choice on this list
// means the answer" though the list has "Master of Business Administration": the answer is written by
// its abbreviation, with a specialisation and honours ("MBA - Business Analytics (STEM), With
// Distinction"). The other entry's "Bachelor of Arts in Economics and Sociology" was right.
const CISCO_DEGREES = ["Select One", "Doctor of Medicine (MD)", "Associate of Science", "Bachelor of Science", "Doctor of Medicine",
  "Juris Doctorate", "Doctor of Education", "Doctor of Philosophy", "Master of Education", "Associate of Business Administration",
  "Master of Laws", "Doctor of Philosophy (PhD)", "Educational Certificate (NOT certification or license)", "Master of Engineering",
  "Doctoral equivalent (international or other)", "Master of Arts", "Bachelor of Education", "Master of Library Science",
  "Bachelor of Arts", "Master of Business Administration", "Associate of Arts", "Associate of Engineering",
  "Associate's equivalent (international or other)", "Bachelor of Engineering", "Doctor of Science", "General Equivalency Diploma (GED)",
  "Doctor of Arts", "Doctor of Business Administration", "Bachelor of Business Administration", "Doctor of Engineering",
  "High School Diploma", "Master of Science", "Bachelor's equivalent (international or other)", "Master's equivalent (international or other)"];
test("Cisco's Degree: 'MBA - Business Analytics (STEM), With Distinction' is Master of Business Administration (its abbreviation, read from the row's own words), the Bachelor of Arts stays Bachelor of Arts", async () => {
  const L = CISCO_DEGREES;
  // the School field's chosen pills (role=option, drawn before the Degree's list) are never the Degree's rows
  const p = await blank(`<div data-automation-id="formField-school"><label>School or University*</label>
      <div data-automation-id="multiSelectContainer"><ul data-automation-id="selectedItemList" role="listbox" aria-label="items selected">
        <li role="option" data-automation-id="selectedItem">DePaul University</li></ul></div></div>
    <div data-automation-id="formField-school2"><label>School or University*</label>
      <div data-automation-id="multiSelectContainer"><ul data-automation-id="selectedItemList" role="listbox" aria-label="items selected">
        <li role="option" data-automation-id="selectedItem">University of Cape Coast</li></ul></div></div>
    <div data-automation-id="formField-degree"><label for="dg">Degree*</label><button type="button" id="dg" aria-haspopup="listbox">Select One</button></div>
    <div data-automation-id="formField-degree2"><label for="dg2">Degree*</label><button type="button" id="dg2" aria-haspopup="listbox">Select One</button></div>
    <script>let o=null; for (const id of ["dg", "dg2"]) { const b=document.getElementById(id); b.addEventListener("click",()=>{ if(o){o.remove();o=null;return;}
      o=document.createElement("div"); o.setAttribute("data-automation-widget","wd-popup");
      const ul=document.createElement("ul"); ul.setAttribute("role","listbox"); ul.style.cssText="max-height:5000px"; o.appendChild(ul);
      ${JSON.stringify(L)}.forEach((t, i) => { const li=document.createElement("li"); li.setAttribute("role","option"); li.setAttribute("aria-posinset", i + 1);
        li.setAttribute("aria-setsize", ${L.length}); li.textContent=t; li.style.cssText="height:18px;font-size:12px";
        li.addEventListener("click",()=>{ b.textContent=t; o.remove(); o=null; }); ul.appendChild(li); });
      document.body.appendChild(o); }); }</script>`, 1100);
  const pick = (w) => p.evaluate(([L, w]) => window.TailorAutofill.wdChoose(L, w, {}), [L, w]);
  eq(await pick("MBA - Business Analytics (STEM), With Distinction"), "Master of Business Administration", "the MBA, by its abbreviation");
  eq(await pick("MBA - Business Analytics (STEM)"), "Master of Business Administration", "without the honours");
  eq(await pick("Bachelor of Arts in Economics and Sociology"), "Bachelor of Arts", "the Bachelor of Arts");
  eq(await pick("MS in Computer Science"), "Master of Science", "an MS (not Master of Library Science)");
  // never a row of another level, never a guess between two that both read as the abbreviation
  eq(await pick("MD"), "", "two Doctor of Medicine rows: not decided by this");
  eq(await p.evaluate(([L]) => window.TailorAutofill.wdChoose(L, "BBA", {}), [L.filter((x) => x !== "Bachelor of Business Administration")]), "", "no BBA row: never the MBA or the DBA");
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, "#dg"), { want: "MBA - Business Analytics (STEM), With Distinction", question: "Degree", kind: "degree" });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq(await p.evaluate(() => document.getElementById("dg").textContent), "Master of Business Administration", "the MBA pressed");
  const r2 = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, "#dg2"), { want: "Bachelor of Arts in Economics and Sociology", question: "Degree", kind: "degree" });
  assert(r2.ok, JSON.stringify(r2) + "\n" + logs.join("\n"));
  eq(await p.evaluate(() => document.getElementById("dg2").textContent), "Bachelor of Arts", "the Bachelor of Arts pressed");
  await p.close();
});

// (2026-12-14, The Nature Conservancy's Workday, live) Education 2's Degree was handed over with "no
// choice on this list means the answer" for "Bachelor of Arts in Economics and Sociology" though the
// list has "Bachelor of Arts (B.A.)": a row that carries its abbreviation in brackets is not a prefix
// of the answer, and the bachelor's level holds two rows. A degree named with its field of study is
// the row of the same degree type and level, the field ignored; a tie is never decided.
const TNC_DEGREES = ["Elementary School completed (ELEM)", "Non-Graduate (NG)", "High School Diploma (HS)", "General Equivalency Diploma (GED)",
  "Ordinary Level (O)", "Trade School Degree (TS)", "Associate of Arts (A.A.)", "Associate of Science (A.S.)", "Bachelor of Arts (B.A.)",
  "Bachelor of Science (B.S.)", "Graduate Certificate", "Master of Professional Studies (MPS)", "Masters of Science (M.S.)",
  "Masters of Business Administration (MBA)", "Masters of Arts (M.A.)", "Doctor of Business Administration (DBA)", "Doctor of Medicine (MD)",
  "Juris Doctor (JD)", "Doctor of Philosophy (PhD)", "Professional Doctorate (D)"];
test("The Nature Conservancy's Degree: a degree named with its field ('Bachelor of Arts in Economics and Sociology') is its row 'Bachelor of Arts (B.A.)'; a tie or a bare 'Arts' is not decided", async () => {
  const L = TNC_DEGREES;
  const p = await blank(`<div data-automation-id="formField-degree"><label for="dg">Degree*</label><button type="button" id="dg" aria-haspopup="listbox">Select One</button></div>
    <div data-automation-id="formField-degree2"><label for="dg2">Degree*</label><button type="button" id="dg2" aria-haspopup="listbox">Select One</button></div>
    <script>let o=null; for (const id of ["dg", "dg2"]) { const b=document.getElementById(id); b.addEventListener("click",()=>{ if(o){o.remove();o=null;return;}
      o=document.createElement("div"); o.setAttribute("data-automation-widget","wd-popup");
      const ul=document.createElement("ul"); ul.setAttribute("role","listbox"); ul.style.cssText="max-height:5000px"; o.appendChild(ul);
      ${JSON.stringify(L)}.forEach((t, i) => { const li=document.createElement("li"); li.setAttribute("role","option"); li.setAttribute("aria-posinset", i + 1);
        li.setAttribute("aria-setsize", ${L.length}); li.textContent=t; li.style.cssText="height:18px;font-size:12px";
        li.addEventListener("click",()=>{ b.textContent=t; o.remove(); o=null; }); ul.appendChild(li); });
      document.body.appendChild(o); }); }</script>`, 1100);
  const pick = (w) => p.evaluate(([L, w]) => window.TailorAutofill.wdChoose(L, w, {}), [L, w]);
  eq(await pick("MBA - Business Analytics (STEM), With Distinction"), "Masters of Business Administration (MBA)", "the MBA");
  eq(await pick("Bachelor of Arts in Economics and Sociology"), "Bachelor of Arts (B.A.)", "the Bachelor of Arts, its field ignored");
  eq(await pick("Bachelor of Science in Computer Science"), "Bachelor of Science (B.S.)", "a Bachelor of Science");
  eq(await pick("BSc Economics"), "Bachelor of Science (B.S.)", "a BSc is the B.S.");
  eq(await pick("B.A. History"), "Bachelor of Arts (B.A.)", "a B.A. with its field");
  eq(await pick("Master of Science in Finance"), "Masters of Science (M.S.)", "a Master of Science is the Masters of Science");
  // never a guess: two bachelor's rows, three Arts rows of three levels
  eq(await pick("Bachelor's degree"), "", "B.A. or B.S.: a tie");
  eq(await pick("Bachelor"), "", "Bachelor alone: a tie");
  eq(await pick("Arts"), "", "a bare Arts: A.A., B.A. or M.A.");
  eq(await p.evaluate(([L]) => window.TailorAutofill.wdChoose(L, "Bachelor of Arts in Economics", {}), [L.filter((x) => !/^Bachelor/.test(x))]), "", "no bachelor's row: never the A.A. or M.A.");
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, "#dg"), { want: "MBA - Business Analytics (STEM), With Distinction", question: "Degree", kind: "degree" });
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq(await p.evaluate(() => document.getElementById("dg").textContent), "Masters of Business Administration (MBA)", "the MBA pressed");
  const r2 = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, "#dg2"), { want: "Bachelor of Arts in Economics and Sociology", question: "Degree", kind: "degree" });
  assert(r2.ok, JSON.stringify(r2) + "\n" + logs.join("\n"));
  eq(await p.evaluate(() => document.getElementById("dg2").textContent), "Bachelor of Arts (B.A.)", "the Bachelor of Arts pressed");
  await p.close();
});

test("the saved My Experience capture with Cisco's and The Nature Conservancy's Degree lists (scrolled, pressed by pointer): the MBA and the Bachelor of Arts each land on their own row", async () => {
  for (const [q, mba, ba] of [["cisco", "Master of Business Administration", "Bachelor of Arts"],
                              ["tnc", "Masters of Business Administration (MBA)", "Bachelor of Arts (B.A.)"]]) {
    const p = await open("?degrees=" + q);
    const logs = [];
    const ref = await refOf(p, `${E1} button[aria-haspopup='listbox']`);
    const r = await wd.fillWorkdayPrompt(drvOf(p, logs), ref, { want: "MBA - Business Analytics (STEM), With Distinction", question: "Degree", kind: "degree" });
    assert(r.ok, q + " " + JSON.stringify(r) + "\n" + logs.join("\n"));
    eq((await state(p)).edus[0].degree, mba, q + ": the MBA");
    const r2 = await wd.fillWorkdayPrompt(drvOf(p, logs), ref, { want: "Bachelor of Arts in Economics and Sociology", question: "Degree", kind: "degree" });
    assert(r2.ok, q + " " + JSON.stringify(r2) + "\n" + logs.join("\n"));
    eq((await state(p)).edus[0].degree, ba, q + ": the Bachelor of Arts");
    eq((await p.evaluate("fx.degreePresses")).map(([a, b]) => a === b), [true, true], q + ": every press landed on the row meant");
    await p.close();
  }
});

test("a field the plan holds for the person (where they live) is handed over with a note: the finishing agent's held list has it", async () => {
  const L = "Do you live in, or plan to live in, any of these places while working for Mass General Brigham: Chicago, Illinois; North Dakota; Wyoming; Puerto Rico; or the U.S. Virgin Islands?";
  const p = await blank(`<label for="rs">${L}</label><select id="rs" aria-required="true"><option value="">Select One</option><option>Yes</option><option>No</option></select>`);
  const m = { done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() };
  const out = await guided.walk({
    js: (e) => p.evaluate(`(async () => (${e}))()`), done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
    plan: async (fields) => ({ ok: true, ops: [], cost: 0, left: fields.map((f) => ({ ref: f.ref, label: f.label, suggest: "Yes", hold: true })) }),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
  const held = [...m.notes.entries()];
  assert(held.length === 1 && /any of these places/.test(held[0][0]) && held[0][1].suggest === "Yes", "held for the person " + JSON.stringify(held));
  assert(out.needs.length === 1, "outlined for the person " + JSON.stringify(out.needs));
  eq(await p.evaluate(() => document.getElementById("rs").value), "", "nothing answered for them");
  await p.close();
});

async function walkHistory(p, payload) {
  const drv = drvOf(p);
  const m = { done: new Set(), asked: new Set(), walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() };
  const logs = [];
  const out = await guided.walk({
    js: (e) => p.evaluate(`(async () => (${e}))()`), done: m.done, asked: m.asked, walked: m.walked, tries: m.tries, notes: m.notes, values: m.values,
    plan: async (fields) => ({ ok: true, ops: [], cost: 0, left: [] }),
    extraPlan: async () => p.evaluate(`window.TailorAutofill.historyPlan(${JSON.stringify(payload)})`),
    typeDate: (ref, when) => wd.typeDate(drv, ref, when), prompt: (ref, intent, o) => wd.fillWorkdayPrompt(drv, ref, intent, o),
    upload: async () => ({ n: 0, seen: [] }), wait: () => Promise.resolve(), debug: (l) => logs.push(l),
    timing: { min: 0, move: 0, scroll: 0, needs: 0, perChar: 0 },
  });
  return { out, logs };
}
const TWO_JOBS = { history: [
  { title: "Founder", company: "BlackOrigin", start: { m: 3, y: 2026 }, end: null, current: true },
  { title: "Relationship Manager", company: "Stanbic Bank", start: { m: 2, y: 2018 }, end: { m: 9, y: 2024 }, current: false }], education: [] };
test("a wrong title the resume parse left in a section that is surely this job is corrected; a typing that is lost gets its second try (Mass General Brigham)", async () => {
  const p = await open("?prefill=wrong&losetitle=1&edu=0");
  const { out, logs } = await walkHistory(p, TWO_JOBS);
  eq((await state(p)).works[1].title, "Relationship Manager", "the profile's title, on the second try\n" + logs.join("\n"));
  assert(!logs.some((l) => /did not take/.test(l)), "never 'did not take' in silence\n" + logs.join("\n"));
  await p.close();
});

test("a title that never takes is handed over by name, never left in silence", async () => {
  const p = await open("?prefill=wrong&losetitle=2&edu=0");
  const { out, logs } = await walkHistory(p, TWO_JOBS);
  assert(out.needs.includes("Job Title") && out.notes.some((n) => n.label === "Job Title" && n.suggest === "Relationship Manager"),
         "handed over with the answer meant " + JSON.stringify([out.needs, out.notes]) + "\n" + logs.join("\n"));
  await p.close();
});

// ------------------------------------------------------- checkboxes, the pointer's words, assessments
async function blank(html, width) {
  const p = await browser.newPage({ viewport: { width: width || 1100, height: 700 } });
  await p.setContent(html);
  await p.evaluate(CORE);
  await p.evaluate(POINTER);
  return p;
}
const GROUP = `<h3>Application Questions</h3>
  <div data-automation-id="formField-best" style="width:320px"><fieldset><legend>What is the best time to contact you?</legend>
    <div><input type="checkbox" id="c1"><label for="c1">Morning 9a-12pm CST</label></div>
    <div><input type="checkbox" id="c2"><label for="c2">Afternoon 1pm-5pm CST</label></div>
    <div><input type="checkbox" id="c3"><label for="c3">Anytime 9a-5pm CST</label></div></fieldset></div>`;
test("a checkbox whose script tick does not stick: pressed for real (through its label when the box is hidden), read back", async () => {
  const p = await blank(GROUP + `<script>
    // a framework that takes only the person's own press: a script's click is undone
    for (const id of ["c1", "c2", "c3"]) document.getElementById(id).addEventListener("click", (e) => { if (!e.isTrusted) e.preventDefault(); });
    const c3 = document.getElementById("c3"); c3.style.cssText = "opacity:0;width:1px;height:1px;margin:0";
  </script>`);
  await p.evaluate(() => document.getElementById("c2").click());
  eq(await p.evaluate(() => document.getElementById("c2").checked), false, "a script's tick does not stick here");
  const r = await wd.tickReal(drvOf(p), await refOf(p, "#c3"), true);
  assert(r.ok, JSON.stringify(r));
  eq(await p.evaluate(() => [1, 2, 3].map((i) => document.getElementById("c" + i).checked)), [false, false, true], "only Anytime, ticked for real");
  const r2 = await wd.tickReal(drvOf(p), await refOf(p, "#c3"), true);
  eq(r2.how, "held", "already ticked: not pressed again");
  await p.close();
});

const chip = (p) => p.evaluate(() => {
  const t = document.querySelector("[data-sj-pointer]").shadowRoot.querySelector(".t");
  const cs = getComputedStyle(t), r = t.getBoundingClientRect();
  return { shown: cs.display !== "none" && cs.visibility !== "hidden", rect: { l: r.left, t: r.top, r: r.right, b: r.bottom } };
});
const wordsRects = (p) => p.evaluate(() => [...document.querySelectorAll("label")].map((l) => {
  const rg = document.createRange(); rg.selectNodeContents(l); const r = rg.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }));
const over = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
test("the pointer's words never sit on a choice's words: right of the group's widest label, else the arrow alone; they step aside when the person presses in the field", async () => {
  let p = await blank(GROUP);
  await p.evaluate(() => window.TailorPointer.at(document.getElementById("c1"), "Choose an answer", { now: true }));
  await p.waitForTimeout(700);
  let c = await chip(p);
  assert(c.shown, "the words show where they fit");
  const words = await wordsRects(p);
  assert(words.every((w) => !over(c.rect, w)), "no choice's words under them " + JSON.stringify({ chip: c.rect, words }));
  // the person presses inside the field: the words step aside, the arrow stays
  await p.click("label[for='c2']");
  c = await chip(p);
  assert(!c.shown, "hidden while the person works in the field");
  await p.close();
  // a narrow page: no room to the right of the words: the arrow alone
  p = await blank(GROUP, 460);
  await p.evaluate(() => window.TailorPointer.at(document.getElementById("c1"), "Choose an answer", { now: true }));
  await p.waitForTimeout(700);
  c = await chip(p);
  assert(!c.shown, "no words where they would cover the choices");
  await p.close();
});

test("an assessment step (Tyson's step 5 of 6): never 'nothing to fill': the pointer on Take Assessment, the bar's words name it and the page's Next", async () => {
  const p = await blank(`<h2>Take Assessment</h2><div role="alert" data-automation-id="errorMessage">You must complete the assessment test to continue with your job application.</div>
    <button type="button" id="ta" style="background:#c00;color:#fff">Take Assessment</button>
    <div><button type="button">Back</button> <button type="button" data-automation-id="pageFooterNextButton">Save and Continue</button></div>
    <script>window.pressed = 0; document.getElementById("ta").addEventListener("click", () => window.pressed++);</script>`);
  const g = await p.evaluate("window.TailorAutofill.guideEnd()");
  eq([g.where, g.button, g.next], ["assessment", "Take Assessment", "Save and Continue"], "what the bar is told");
  eq(await p.evaluate("window.pressed"), 0, "never pressed for the person");
  const pt = await p.evaluate("window.TailorPointer.state()");
  assert(pt && /Take it here/.test(pt.label), "the pointer on it " + JSON.stringify(pt));
  await p.close();
});

// ------------------------------------------------------------------- the sent watch (part C)
test("the sent watch: a step's Save and Continue is the form moving on, never a send; Submit Application is", async () => {
  const W = require(path.join(ROOT, "shell-electron", "applied_watch.js"));
  const p = await browser.newPage({ viewport: { width: 900, height: 600 } });
  await p.setContent(`<form onsubmit="return false"><input name="a" value="x"><button>Save and Continue</button>
    <button aria-haspopup="listbox">Select One</button><button>Add</button></form>
    <form id="f2" onsubmit="return false"><button>Submit Application</button></form>`);
  const probe = () => p.evaluate(W.PAGE_PROBE_JS);
  eq((await probe()).submitAt, 0, "nothing yet");
  await p.click("text=Save and Continue");
  await p.click("text=Select One");
  await p.click("text=Add");
  eq((await probe()).submitAt, 0, "a step's own buttons are not a send");
  await p.click("text=Submit Application");
  assert((await probe()).submitAt > 0, "the application's own Submit is");
  await p.close();
});

// ---- (2026-12-03, Capital One live) a box that keeps only the last key; a school the list does not have
const E2SCHOOL = `[data-automation-id='education-71'] [data-automation-id='formField-schoolName'] input`;
const CAPE = { want: "University of Cape Coast", question: "School or University", kind: "school", context: "Education 1" };
test("a search box that keeps only the last key typed: read back after the first keys, then the whole term at once (Capital One)", async () => {
  const p = await open("?lastkey=1");
  const logs = [];
  const r = await wd.fillWorkdayPrompt(drvOf(p, logs), await refOf(p, E2SCHOOL), CAPE);
  assert(r.ok, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq((await state(p)).edus[0].school, "University of Cape Coast", "found by the whole term");
  assert(logs.some((l) => /the whole term at once/.test(l)), "it saw the box keep one key and switched " + logs.join("\n"));
  const searched = (await p.evaluate("fx.searches")).map((x) => x[1]);
  assert(searched.every((t) => t.length > 1), "never a one-letter search: " + JSON.stringify(searched));
  await p.close();
});
test("a school the list does not have (No Items): ONE search, then 'Other' at once, and done; a later try or the agent never searches again (Kofi)", async () => {
  const p = await open("?lastkey=1&capecoast=gone&other=1");
  const logs = [];
  const drv = Object.assign(drvOf(p, logs), { memo: {} });
  const r = await wd.fillWorkdayPrompt(drv, await refOf(p, E2SCHOOL), CAPE, { budgetMs: 16000 });
  assert(r.ok && r.other, "Other taken " + JSON.stringify(r) + "\n" + logs.join("\n"));
  eq((await state(p)).edus[0].school, "Other", "the list's own Other");
  eq((await p.evaluate("fx.searches")).map((x) => [x[1], x[2]]), [["Cape Coast", 0], ["Other", 1]], "one search with the best term, then Other");
  assert(logs.some((l) => /No Items/.test(l)) && !logs.some((l) => /whole list came back/.test(l)), "No Items read as nothing found " + logs.join("\n"));
  // the walk's second try, or the agent typing the school: nothing searched, the Other stands
  const r2 = await wd.fillWorkdayPrompt(drv, await refOf(p, E2SCHOOL), CAPE, { budgetMs: 16000, second: true });
  assert(r2.ok && r2.other && r2.held, "it stands " + JSON.stringify(r2));
  eq((await p.evaluate("fx.searches")).length, 2, "nothing searched again");
  eq((await state(p)).edus[0].school, "Other", "still Other");
  await p.close();
});
test("a field of study with no match: the whole term, then its main word, then 'Other': exactly two searches (never a third term)", async () => {
  const p = await open("?gartnerfields=1&other=1");
  const logs = [];
  const drv = Object.assign(drvOf(p, logs), { memo: {} });
  const r = await wd.fillWorkdayPrompt(drv, await refOf(p, FIELD), { want: "Zymurgy Studies", question: "Field of Study", kind: "field", context: "MS - Zymurgy Studies" }, { budgetMs: 20000 });
  assert(r.ok && r.other, JSON.stringify(r) + "\n" + logs.join("\n"));
  eq((await p.evaluate("fx.searches")).map((x) => x[1]), ["Zymurgy Studies", "Zymurgy", "Other"], "two searches, then Other");
  const r2 = await wd.fillWorkdayPrompt(drv, await refOf(p, FIELD), { want: "Zymurgy Studies", question: "Field of Study", kind: "field", context: "MS - Zymurgy Studies" }, { budgetMs: 20000, second: true });
  assert(r2.ok && r2.held, JSON.stringify(r2));
  eq((await p.evaluate("fx.searches")).length, 3, "nothing searched again");
  await p.close();
});
test("no school on the list and no Other: handed over once, by name, with why; never searched again", async () => {
  const p = await open("?capecoast=gone");
  const logs = [];
  const drv = Object.assign(drvOf(p, logs), { memo: {} });
  const r = await wd.fillWorkdayPrompt(drv, await refOf(p, E2SCHOOL), CAPE, { budgetMs: 16000 });
  assert(!r.ok && r.not_listed && /University of Cape Coast isn't on their list/.test(r.why), JSON.stringify(r) + "\n" + logs.join("\n"));
  eq((await p.evaluate("fx.searches")).map((x) => x[1]), ["Cape Coast", "Other"], "one search, then Other");
  const r2 = await wd.fillWorkdayPrompt(drv, await refOf(p, E2SCHOOL), CAPE, { budgetMs: 16000, second: true });
  assert(!r2.ok && r2.not_listed, JSON.stringify(r2));
  eq((await p.evaluate("fx.searches")).length, 2, "the second time searched nothing");
  await p.close();
});
test("an uploaded file listed beside its drop zone is filled: 'Successfully Uploaded!' and a name with its size (Capital One)", async () => {
  const p = await browser.newPage();
  await p.setContent(`<div data-automation-id="formField-resume"><label>Upload a file (5MB max)</label>
    <div data-automation-id="file-upload-drop-zone"><p>Accepted: .pdf, .docx (5MB max)</p><input type="file" id="f"></div>
    <div><span>Kofi Gilbert Resume.pdf</span> <span>106.53 KB</span> <span>Successfully Uploaded!</span></div></div>
    <div data-automation-id="formField-cover"><label>Cover letter</label><div data-automation-id="file-upload-drop-zone"><p>Accepted: .pdf, .docx (5MB max)</p><input type="file" id="g"></div></div>`);
  await p.evaluate(CORE);
  const got = await p.evaluate(() => { const T = window.TailorAutofill; return [T.filledNow(document.getElementById("f")), T.filledNow(document.getElementById("g"))]; });
  eq(got, [true, false], "the listed resume is filled; the empty cover-letter box is not (its 'Accepted: .pdf ... 5MB max' is no file)");
  await p.close();
});

test("a resume the site kept from before ('Resume_2024.pdf') is replaced by ours; Amazon's 'Uploaded: Just now' is filled (Kofi)", async () => {
  const p = await browser.newPage();
  await p.setContent(`<div data-automation-id="formField-resume"><h3>Resume/CV</h3>
    <div data-automation-id="file-upload-drop-zone"><p>Accepted: .pdf, .docx (5MB max)</p><input type="file" id="f"></div>
    <div id="row"><span>Resume_2024.pdf</span> <span>88.10 KB</span><button aria-label="Delete Resume_2024.pdf" onclick="document.getElementById('row').remove()">Delete</button></div></div>
    <div data-automation-id="formField-amz"><h3>Resume</h3><input type="file" id="a"><div>Kofi Gilbert Resume.pdf</div><div>Uploaded: Just now</div></div>`);
  await p.evaluate(CORE);
  const ref = await p.evaluate(() => window.TailorAutofill.refOf(document.getElementById("f")));
  const L = await p.evaluate((r) => window.TailorAutofill.fileListing(r, "Kofi Gilbert Resume.pdf", 109000), ref);
  eq([L.same, L.foreign], [0, 1], "the old file is another name's, not ours " + JSON.stringify(L));
  const U = require(path.join(ROOT, "shell-electron", "uploads.js"));
  const d = U.uploadDecision(L, { name: "Kofi Gilbert Resume.pdf", path: "/x/Kofi Gilbert Resume.pdf", size: 109000 }, U.createUploadLog());
  assert(d.upload && d.drop === "earlier", "replace it " + JSON.stringify(d));
  const n = await p.evaluate((r) => window.TailorAutofill.dropEarlierFiles(r, "Kofi Gilbert Resume.pdf", 109000), ref);
  eq([n, await p.evaluate(() => !!document.getElementById("row"))], [1, false], "removed through its own Delete");
  // ours listed as "Uploaded: Just now" (Amazon): filled, never a needs line
  eq(await p.evaluate(() => window.TailorAutofill.filledNow(document.getElementById("a"))), true, "Amazon's listing is filled");
  await p.close();
});

(async () => {
  browser = await chromium.launch();
  let pass = 0, fail = 0;
  const only = process.argv[2] ? new RegExp(process.argv[2], "i") : null;
  for (const t of tests) {
    if (only && !only.test(t.name)) continue;
    try { await t.fn(); pass++; console.log("ok   " + t.name); }
    catch (e) { fail++; console.log("FAIL " + t.name + "\n     " + String(e && e.stack || e).split("\n").slice(0, 12).join("\n     ")); }
  }
  await browser.close();
  console.log(pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
})();

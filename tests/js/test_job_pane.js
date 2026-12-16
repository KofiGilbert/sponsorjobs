// The job pane's own logic (ui/static/job_pane.js), under node: the ad's headings sorted into
// do / need / nice, plain lines kept as text, markdown headings, places tidied, and the job object
// built from the app's payloads with each visa figure over its stated window and a partial year
// left out of the bars. tests/test_glance.py runs it.
"use strict";
const path = require("path");
const P = require(path.join(__dirname, "..", "..", "ui", "static", "job_pane.js"));
let bad = 0;
const eq = (a, b, n) => { if (JSON.stringify(a) !== JSON.stringify(b)) { bad++; console.log("WRONG", n, JSON.stringify(a), "want", JSON.stringify(b)); } };

// ---- headings to kinds
for (const [h, k] of Object.entries({ "About You": "need", "About This Role": "do", "Essential Functions": "do", "Preferred Qualifications": "nice",
  "What You'll Get": "benefits", "Equal Employment Opportunity": "legal", "About Us": "about", "Responsibilities": "do",
  "What we're looking for": "need", "Compensation": "benefits", "What sets you apart": "nice", "You will": "do", "Summary": "do" })) eq(P.kindOf(h), k, h);

// ---- the splitter
eq(P.parseJd("We are hiring.\n\nRequirements\nStrong SQL skills\n10+ years of experience\nWelding certification preferred by the shop").map((s) => [s.head, s.blocks.length]),
  [["", 1], ["Requirements", 3]], "plain lines stay text");
eq(P.parseJd("## Job Summary The Digital Architect supports the site. ## Duties ### Daily: Fix pages.").map((s) => [s.head, s.kind]),
  [["Job Summary", "do"], ["Daily", "other"]], "markdown");
eq(P.parseJd("Pay\nNew York - $20.00/hr\nBoston – $21.00/hr\nDallas: $19.00/hr").map((s) => s.head), ["Pay by location"], "a run of rates is a table");

// ---- places
eq(P.tidyPlace("PITTSBURGH, Pennsylvania"), "Pittsburgh, PA", "state name and shouting");
eq(P.tidyPlace("Washington, District of Columbia (DC)"), "Washington, DC", "DC");
eq(P.placeLine(["Work at Home - Ohio", "Work at Home - Texas"]), "Remote in 2 states", "all remote");
eq(P.placeLine([]), "", "no place");

// ---- the job object
const row = { source_id: "s1", title: "Data Engineer", company: "Acme", location: "Austin, Texas; Work at Home - Ohio", salary: "$100k-$120k/yr", saved: true,
  visa: [{ code: "H-1B" }, { code: "GREEN-CARD" }], sponsor: { matched_name: "ACME", industry: "Information", h1b_approvals: 395, fy_range: "FY2020 to 2023", e_verify: true } };
const det = { job: {}, jd: "Responsibilities\n- Build pipelines\n\nRequirements\n- SQL", match: { verdict: "good" },
  glance: { workplace: "Hybrid", level: "Mid level", experience: { text: "3+ years", preferred: false }, education: null, benefits: ["401(k)"],
    skills: { have: ["SQL"], must: ["dbt"], nice: [], total: 2 } } };
const hist = { matched: true, h1b_window: "FY2020 to 2023", denial_rate_window: 0.027, perm_years_total: 23, perm_window: "FY2024 to 2025",
  years: [{ fy: 2021, approvals: 129, denials: 3, partial: false }, { fy: 2022, approvals: 163, denials: 4, partial: false }, { fy: 2023, approvals: 23, denials: 0, partial: true }] };
const ui = { usLocation: (x) => x.trim(), type: "Full-time" };
const j = P.build(row, det, hist, null, ui);
eq([j.title, j.place, j.places, j.workplace, j.saved, j.loading], ["Data Engineer", "Austin, TX", ["Austin, TX", "Remote (Ohio only)"], "Hybrid", true, false], "basics");
eq([j.visa.h1b, j.visa.greenCard, j.visa.eVerify, j.skills.fit], [true, true, true, "Good fit"], "visa and fit");
eq([j.employer.h1bApproved, j.employer.span, j.employer.denialPct, j.employer.greenCards, j.employer.greenSpan], [395, "2020 to 2023", 2.7, 23, "2024 to 2025"], "one window per figure");
eq(j.employer.years.map((y) => y.year), [2021, 2022], "the partial year is not a bar");
eq(j.sections.map((s) => s.kind), ["do", "need"], "sections");
const before = P.build(row, null, null, null, ui);
eq([before.loading, before.sections.length, before.employer.greenCards, before.employer.span], [true, 0, null, "2020 to 2023"], "before the detail loads");

// ---- the At a glance edge tab (2026-12-16): where it sits, closed and riding on the open sheet
// measured at 1096x690 in the app: the box 152..997, the pane's inner box 483..996, the view from 104
const base = { feed: { left: 152, top: 229, right: 997, bottom: 715 }, dock: { left: 483, right: 996 }, tab: { w: 30, h: 117 }, sheetW: 320,
  view: { left: 104, top: 0, bottom: 690, clientWidth: 940, scrollLeft: 0, scrollTop: 0 }, win: { w: 1096, h: 690 } };
const at = (o) => P.tabPlace(Object.assign({}, base, o));
eq(at({}), { left: 892, top: 401, dx: -349 }, "on the pane's outer edge over its border, centred on the visible pane, riding 349px to the sheet");
// the gutter is too thin for it: it stays inside the view (never over the scrollbar or the rail)
eq(at({ view: Object.assign({}, base.view, { clientWidth: 900 }) }).left, 900 - 30, "kept inside the view");
// a short window: lifted clear of Maud's corner (72px ball, 16px in, plus a gap)
eq(at({ win: { w: 1096, h: 520 } }).top, 520 - 96 - 117, "clear of Maud");
// Maud is not under it (a wide window, the tab far from the corner): centred as usual
eq(at({ win: { w: 1600, h: 520 }, view: Object.assign({}, base.view, { bottom: 520 }) }).top, Math.round((229 + 520) / 2 - 117 / 2), "centred when Maud is elsewhere");
// the view scrolled: centred on the part still on screen, in the view's scrolled coordinates
eq(at({ feed: { left: 152, top: -50, right: 997, bottom: 436 }, view: Object.assign({}, base.view, { scrollTop: 279 }) }).top, Math.round(436 / 2 - 117 / 2) + 279, "centred on the visible part when scrolled");
// a narrow pane: the open tab never crosses the pane's left edge into the list
eq(at({ dock: { left: 600, right: 850 }, sheetW: 225 }).dx, 600 - 996, "open tab stops at the pane's left edge");

console.log(bad ? bad + " wrong" : "job pane checks pass");
process.exit(bad ? 1 : 0);

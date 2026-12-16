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

console.log(bad ? bad + " wrong" : "job pane checks pass");
process.exit(bad ? 1 : 0);

// "Autofill, then the agent finishes" (docs/apply-agent.md section 35): the rules, kept apart from
// main.js so they are tested without Electron (tests/js/test_autofill_finish.js).
//
//   needsFinish(report, extra)  whether the agent steps in after the fast Autofill, and why
//   planKey / unplannedFields / notePlanned
//                               the AI plan runs only for fields it has not been asked about on
//                               this page yet (an agent step on a page that did not change asks
//                               the model nothing)
"use strict";

// Never handed to the agent: the person's own step (a sign-in, a captcha), a site we do not fill,
// or no page at all.
const HAND_BACK = new Set(["blocked", "email-step", "linkedin", "fill-by-hand", "bad-url", "no-page", "no-viewport", "inject-failed", "stalled"]);

// report: what runAutoApplyOnPane (or assist:apply) said; extra: { invalid } (fields the page
// itself marks invalid after the fill). Returns { go, why } with why one of:
//   "job-page"  Autofill landed on the job or overview page instead of the form;
//   "empty"     required fields are still empty;
//   "invalid"   the page says a filled field is wrong;
//   "pages"     the form goes on over further pages.
// Otherwise { go: false, why: "" }: Autofill alone finished the page, as today.
function needsFinish(report, extra) {
  const r = report || {};
  const x = extra || {};
  if (!report) return { go: false, why: "" };
  // the job or overview page, or a page whose form has not shown yet (Ashby's overview, a
  // single-page app still loading): the agent opens the form
  // (2026-12-02, U.S. Bank: a finish run started on a filled form step, "job-page") a step of the
  // form with nothing left to fill (``x.onForm``) is finished: its end line is the end
  if (r.reason === "no-fields" && x.onForm) return { go: false, why: "" };
  if (r.reason === "not-a-form" || r.reason === "no-fields") return { go: true, why: "job-page" };
  if (HAND_BACK.has(r.reason) || r.blocker === "captcha" || r.captcha || r.wall) return { go: false, why: "" };
  if (r.submitted) return { go: false, why: "" };
  // (2026-12-02, U.S. Bank's Workday) a field the walk handed to the person after two tries is
  // theirs: never a reason to send the agent in, and while one is still empty the page cannot move
  // on, so "more pages" is no reason either. Only that left: Autofill's own end names it.
  const handed = (x.handed || r.handed || []).map(sameWords).filter(Boolean);
  const isHanded = (l) => {
    const w = sameWords(typeof l === "string" ? l : (l && l.label) || "");
    return !!w && handed.some((h) => h === w || (h.length >= 8 && w.length >= 8 && (h.startsWith(w) || w.startsWith(h))));
  };
  const left = (r.left || []).filter((l) => String(typeof l === "string" ? l : (l && l.label) || "").trim() && !isHanded(l));
  if (left.length) return { go: true, why: "empty" };
  if (Number(x.invalid) > 0) return { go: true, why: "invalid" };
  if (r.next_page && !handed.length) return { go: true, why: "pages" };
  return { go: false, why: handed.length ? "handed" : "" };
}

// One sentence for the bar when the agent steps in.
const WHY_WORDS = {
  "job-page": "Autofill opened the job page, so I am opening the form",
  "empty": "Some required fields are still empty",
  "invalid": "The site says a field needs fixing",
  "pages": "The form has more pages",
};

// A field's words for matching (case, marks, a trailing "*" and spacing aside).
function sameWords(t) {
  return String(t || "").toLowerCase().replace(/\*/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

function planKey(recordId, url) {
  let where = String(url || "");
  try { const u = new URL(where); where = u.host + u.pathname; } catch (e) { /* as it is */ }
  return String(recordId == null ? "" : recordId) + "|" + where;
}
// A field as the plan sees it: its words, kind, whether it is required, and its choices.
function fieldSig(f) {
  const o = (f && f.options) || [];
  return [String((f && f.label) || "").trim().toLowerCase(), String((f && f.type) || ""), f && f.required ? 1 : 0,
          o.length, o.slice(0, 8).map((x) => String(typeof x === "string" ? x : (x && (x.label || x.text)) || "").toLowerCase()).join("|")].join("~");
}
function unplannedFields(seen, fields) {
  const s = seen || new Set();
  return (fields || []).filter((f) => !s.has(fieldSig(f)));
}
function notePlanned(seen, fields) {
  const s = new Set(seen || []);
  for (const f of fields || []) s.add(fieldSig(f));
  return s;
}

// (2026-12-03, Mass General Brigham: the person pressed Back from Review to put My Experience right;
// the page watch filled it again and the agent pressed Save and Continue while they typed) the page
// watch fills a new page by itself only when the run is moving FORWARD onto a page it has not been
// on. A page of the form is its step and name where the form numbers its steps (Workday), else its
// questions.
function watchPageKey(s) {
  if (s && Number(s.step) > 0) return "step:" + Number(s.step) + ":" + String(s.page_name || "").toLowerCase();
  return "labels:" + ((s && s.labels) || []).slice().sort().join("|");
}
// st: { visited: Set, maxStep }, s: the new page's signature, ready: the run reached Review.
// Returns "" (fill it) or why not: "back" (the step went down: the person's correction), "visited"
// (a page this run was on: the person's), "ready" (the run is over until the person's Autofill).
// Remembers the page and the furthest step.
function watchSkip(st, s, ready) {
  const key = watchPageKey(s);
  const step = Number(s && s.step) || 0;
  const back = step > 0 && st.maxStep > 0 && step < st.maxStep;
  if (step > (st.maxStep || 0)) st.maxStep = step;
  const why = ready ? "ready" : back ? "back" : st.visited.has(key) ? "visited" : "";
  st.visited.add(key);
  return why;
}
// (2026-12-14, C.H. Robinson on Workday: the person answered the consent the finish handed back,
// pressed Save and Continue, and Voluntary Disclosures was never filled) Autofill was pressed on
// the job page (no form, so no page watch), and the finishing agent walked pages 1 to 3 with walks
// that never arm one. When the finish ends on a page that is the person's (a hand-back, a cap, its
// own stop), the watch follows the run to the page it ended on, so the person's own Next is
// followed by the next page's fill. Never once the run reached Review (ready), never when the page
// went (the person moved on or submitted), never after the person's Stop.
function watchAfterFinish(res) {
  if (!res || res.ready || res.submitted) return false;
  return !/^(page-gone|stopped|email-step)$/.test(String(res.reason || ""));
}
// The watch's state brought to the page the run ended on (sig: its pageSignature): that page is
// known (never "a new page"), counted as visited (the person's Back to it is theirs), and its step
// is the furthest one reached.
function anchorWatch(st, sig, page) {
  const s = sig || {};
  st.labels = new Set(s.labels || []);
  st.page = Math.max(Number(st.page) || 1, Number(page) || 1);
  if (!st.visited) st.visited = new Set();
  st.visited.add(watchPageKey(s));
  const step = Number(s.step) || 0;
  if (step > (Number(st.maxStep) || 0)) st.maxStep = step;
  return st;
}
module.exports = { needsFinish, WHY_WORDS, planKey, fieldSig, unplannedFields, notePlanned, HAND_BACK, sameWords, watchPageKey, watchSkip,
                   watchAfterFinish, anchorWatch };

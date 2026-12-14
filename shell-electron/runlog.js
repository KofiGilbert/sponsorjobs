// Autofill run logging (2026-12-10; autoapply/stoplog.py, docs/apply-agent.md section 37): whole
// runs, not only their stops, kept apart from main.js so it is tested without Electron
// (tests/js/test_autofill_runlog.js).
//
//   createRuns()        the run each application is in: begin(recordId) for the person's Autofill
//                       press (a new random id), current(recordId) for anything after it (the same
//                       id), part(recordId) for a page the app fills after the person's own Next
//   outcomeOf(ended)    how a run ended, one of OUTCOMES, read from the run's end report
//   runFinished / finishDecision / popupStop
//                       the events, in the stop log's own shape
//   send(postApp, ev)   fire-and-forget: never awaited by a run, never throws, never rejects
//
// Where and why, never who: field LABELS only (the engine scrubs them like a question), never a
// value typed or chosen. The run id is random and is never linked to the person.
"use strict";
const crypto = require("crypto");

const PATH = "/api/autoapply/stoplog";
// the same list as autoapply/stoplog.py OUTCOMES and worker/src/stoplog.ts
const OUTCOMES = ["ready_to_submit", "next_page", "needs_person", "assessment", "job_page", "no_form", "popup", "sign_in",
  "captcha", "email_step", "closed_posting", "already_applied", "cost_cap", "submitted", "handed_back", "stopped",
  "superseded", "page_gone", "stalled", "error", "other"];
const MAX_LEFT = 20;
const KEEP = 40;                               // applications remembered (the oldest go)

// 12 random letters (about 55 bits): the engine and the broker take only an id with no long digit run
const ID_LETTERS = "abcdefghijkmnpqrstuvwxyz";
function newRunId() {
  return Array.from(crypto.randomBytes(12), (b) => ID_LETTERS[b % ID_LETTERS.length]).join("");
}

function createRuns() {
  const runs = new Map();
  const key = (recordId) => String(recordId == null ? "" : recordId);
  const fresh = (k) => {
    const r = { id: newRunId(), part: 1, decision: "", agentSteps: 0, agentPage: 0, started: Date.now() };
    runs.delete(k);
    runs.set(k, r);
    while (runs.size > KEEP) runs.delete(runs.keys().next().value);
    return r;
  };
  // never throws: a run with no id (dropped by the engine) rather than a run in trouble
  const safe = (fn) => (recordId) => {
    try { return fn(key(recordId)); } catch (e) { return { id: "", part: 1, decision: "", agentSteps: 0, agentPage: 0, started: Date.now() }; }
  };
  return {
    begin: safe((k) => fresh(k)),
    current: safe((k) => runs.get(k) || fresh(k)),
    part: safe((k) => {
      const r = runs.get(k);
      if (!r) return fresh(k);
      Object.assign(r, { part: r.part + 1, decision: "", agentSteps: 0, agentPage: 0, did: [], replies: [] });
      return r;
    }),
    size: () => runs.size,
  };
}

const HANDED_BACK = new Set(["linkedin", "fill-by-hand"]);
const ERRORS = new Set(["bad-url", "no-page", "no-viewport", "inject-failed", "error"]);

// How the run ended, from what the shell hands back to the app at its end (assist:finish, or a
// page the watch filled): its own reason first, then where the pointer rests (guideEnd).
function outcomeOf(e) {
  if (!e || typeof e !== "object") return "error";
  const reason = String(e.reason || "");
  const a = e.agent && typeof e.agent === "object" ? e.agent : {};
  if (reason === "stopped") return "stopped";
  if (reason === "superseded") return "superseded";
  if (reason === "page-gone") return "page_gone";
  if (reason === "stalled" || reason === "stuck" || e.stalled) return "stalled";
  if (a.reason === "job-closed" || reason === "job-closed") return "closed_posting";
  if (a.reason === "already-applied" || reason === "already-applied") return "already_applied";
  if (a.reason === "cost-cap") return "cost_cap";
  if (e.submitted) return "submitted";
  if (reason === "blocked") return e.blocker === "captcha" ? "captcha" : "sign_in";
  if (reason === "email-step") return "email_step";
  if (HANDED_BACK.has(reason)) return "handed_back";
  if (ERRORS.has(reason)) return "error";
  const g = e.guide && typeof e.guide === "object" ? e.guide : null;
  const left = labelsOf(e.left).length;
  if (g) {
    const needs = Math.max(Number(g.needs) || 0, left);
    if (g.where === "needs" || g.where === "password" || g.where === "guest" || needs > 0) return "needs_person";
    if (g.where === "assessment") return "assessment";
    if (g.where === "start") return "job_page";
    if (g.where === "next") return "next_page";
    if (g.where === "submit" || g.review || e.review || a.ready) return "ready_to_submit";
  }
  if (e.modal) return "popup";
  if (left) return "needs_person";
  if (e.review || a.ready) return "ready_to_submit";
  if (reason === "not-a-form") return "job_page";
  if (reason === "no-fields") return "no_form";
  if (e.ok === false) return "error";
  return "other";
}

// The labels of what is left: strings or {label}, no empty ones, no repeats, at most MAX_LEFT.
function labelsOf(left) {
  const out = [];
  for (const x of Array.isArray(left) ? left : []) {
    const l = String(typeof x === "string" ? x : (x && x.label) || "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (l && !out.includes(l)) out.push(l);
    if (out.length >= MAX_LEFT) break;
  }
  return out;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const money = (v) => Math.round(Math.max(0, num(v)) * 10000) / 10000;

// (2026-12-10, Walmart) The run's "What I did" list, for the bar and the log: what the fast fill
// did (from its end report), then the agent's own lines (run.did, agent.js didPush), then how it
// ended when the agent did not say. Plain words, never a value typed; at most DID_MAX lines.
const DID_MAX = 30;
const SITE_REPLIES = new Set(["code", "error", "changed", "nothing"]);
function didLines(e, run) {
  const r = e && typeof e === "object" ? e : {};
  const x = run && typeof run === "object" ? run : {};
  const out = [];
  const add = (t) => { const s = String(t || "").replace(/\s+/g, " ").trim().slice(0, 160); if (s && !out.includes(s) && out.length < DID_MAX) out.push(s); };
  const g = r.guide && typeof r.guide === "object" ? r.guide : {};
  const filled = num(r.filled);
  if (filled > 0) add("Filled " + filled + (filled === 1 ? " box" : " boxes"));
  if (num(r.uploaded) > 0) add("Uploaded your resume");
  const agentDid = Array.isArray(x.did) ? x.did : [];
  if (r.reason === "email-step" && !agentDid.length) add("Found the site's email page. That page is yours, so I stopped there");
  if (r.reason === "blocked") add(r.blocker === "captcha" ? "Stopped at a check that only a person can pass" : "Stopped at a sign-in page");
  if (r.modal && !agentDid.length) add("Stopped at the site's pop-up");
  if (x.decision === "refused") add("Did not finish the page: the agent finish is not in your plan this month");
  for (const l of agentDid) add(l);
  if (!out.some((l) => /^Stopped\b/.test(l))) {
    const oc = outcomeOf(r);
    if (oc === "ready_to_submit") add("Stopped at Ready to send. Submitting is yours");
    else if (oc === "needs_person") add("Stopped: some boxes on this page need you");
    else if (oc === "next_page") add("Stopped: this page is done; its own button is yours");
    else if (oc === "stopped") add("Stopped because you pressed Stop");
  }
  return out;
}
// What the site showed after each forward press (agent.js afterForward): { button, saw, text, page }
function repliesOf(list) {
  const out = [];
  for (const y of Array.isArray(list) ? list : []) {
    if (!y || typeof y !== "object" || !SITE_REPLIES.has(String(y.saw))) continue;
    out.push({ button: String(y.button || "").slice(0, 40), saw: String(y.saw), text: String(y.text || "").replace(/\s+/g, " ").trim().slice(0, 160),
               page: Math.max(0, Math.min(99, Math.trunc(num(y.page)))) });
    if (out.length >= 12) break;
  }
  return out;
}

// run: the createRuns() entry; e: the run's end report; o: { url, version, cost }
function runFinished(run, e, o) {
  const x = o || {};
  const r = e && typeof e === "object" ? e : {};
  const g = r.guide && typeof r.guide === "object" ? r.guide : {};
  const a = r.agent && typeof r.agent === "object" ? r.agent : {};
  const filled = g.verified != null ? num(g.verified) : num(r.filled);
  const cost = a.cost != null ? num(a.cost) : x.cost != null ? num(x.cost) : num(r.cost);
  return {
    type: "run_finished", run_id: run.id, url: x.url || "", page_kind: "form",
    outcome: outcomeOf(e), pages: Math.max(num(r.page), num(run.agentPage)), filled, left: labelsOf(r.left),
    steps: num(run.agentSteps), cost: money(cost), version: x.version || "",
    detail: { part: run.part, agent: run.decision || "", did: didLines(e, run), replies: repliesOf(run.replies) },
  };
}

// d: finish.js needsFinish's {go, why}; c: { left, handed, invalid, next, modal }; decision "sent" |
// "skipped" | "refused"; refused "paid_only" | "used_up" | "no_answer" | ""
function finishDecision(run, decision, d, c, o) {
  const x = o || {};
  const k = c || {};
  return {
    type: "finish_decision", run_id: run.id, url: x.url || "", page_kind: (d && d.why) === "job-page" ? "job_page" : "form",
    outcome: decision, steps: 0, cost: money(x.cost), version: x.version || "",
    reason: x.refused ? "agent finish refused: " + x.refused : "",
    detail: { why: (d && d.why) || "", refused: x.refused || "", left: num(k.left), handed: num(k.handed), invalid: num(k.invalid),
              next: !!k.next, modal: !!k.modal },
  };
}

function popupStop(run, title, o) {
  const x = o || {};
  return { type: "popup_stop", run_id: run.id, url: x.url || "", page_kind: "form", question: String(title || "").slice(0, 300),
           reason: "Autofill stopped at the site's pop-up", steps: 0, cost: money(x.cost), version: x.version || "" };
}

// Fire-and-forget: the post is never awaited by the run, and a post that throws or rejects is
// dropped here. Returns nothing a caller could wait on.
function send(postApp, ev) {
  if (!ev) return;
  try { Promise.resolve(postApp(PATH, { events: [ev] })).catch(() => null); } catch (e) { /* never in a run's way */ }
}
// The same, building the event first: an error while building is dropped too.
function sendWith(postApp, build) {
  let ev = null;
  try { ev = build(); } catch (e) { ev = null; }
  send(postApp, ev);
}

module.exports = { OUTCOMES, MAX_LEFT, PATH, DID_MAX, newRunId, createRuns, outcomeOf, labelsOf, didLines, repliesOf, runFinished, finishDecision, popupStop, send, sendWith };

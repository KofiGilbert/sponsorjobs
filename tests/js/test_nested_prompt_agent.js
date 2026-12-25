// The apply agent and a list whose pick never takes (2026-12-01, an NVIDIA application on
// Workday: "How Did You Hear About Us?" is a nested list; the brain chose "Job Board" step after
// step, the repeats sent the run up its recovery ladder, the ladder reloaded the page, and the page
// was filled again and again). Under node with a fake pane and a fake brain (run by
// tests/test_nested_prompt.py):
//   * the brain's pick on one list is tried at most FIELD_TRIES (2) times on the page; then the
//     question is left for the person ("Left for you", asked once at the end) and every later
//     action on it is held, never sent to the page;
//   * nothing reloads the page and the fill runs once per step, never more;
//   * the person's answer to it is still filled (the hold lifts once they answered).
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-nested-"));
process.env.TMPDIR = TMP;
process.env.SJ_AGENT_PANE_MS = "300";
process.env.SJ_AGENT_FILL_MS = "300";
process.env.SJ_AGENT_RETRY_MS = "20";
const A = require(path.join(__dirname, "..", "..", "shell-electron", "agent.js"));
const { createAgent, DEFER_LINE, FIELD_TRIES, listQuestion, pagePath } = A;
const assert = (c, m) => { if (!c) throw new Error(m); };

const HEAR_Q = "How Did You Hear About Us?";
const OPTS = ["Associations", "Event/Conference", "Job Board", "Social Media", "University", "Website"];

function fakePane(P) {
  const view = () => ["My Information", "Step 1 of 4",
    '[3]<input label="First Name" value="(filled)" required>',
    `[5]<combobox label="${HEAR_Q}" value="${P.picked ? "(filled)" : ""}" required>`,
    "[30]<button>Submit</button>"].join("\n");
  const url = () => "https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/R1/apply/useMyLastApplication";
  const wc = {
    getURL: url, isDestroyed: () => false, on: () => {}, removeListener: () => {}, session: null,
    reload: () => { P.reloads++; },
    navigationHistory: { canGoBack: () => false, goBack: () => {}, getActiveIndex: () => 0, getEntryAtIndex: () => ({ url: url() }) },
    executeJavaScript: async (expr) => {
      if (expr.includes("!!window.TailorAutofill && !!window.TailorAgent")) return true;
      if (expr.includes("__tailorQuiet.at")) return "5000|complete";
      if (expr.includes("pageSignature")) return { labels: ["my information"] };
      if (expr.includes("termsItems")) return [];
      if (expr.includes("crossOriginFrames")) return 0;
      if (expr.includes("resumeInputOpen") || expr.includes("hasResumeUpload")) return false;
      if (expr.includes("pageShape")) return { fields: 3, buttons: 2, skeleton: false, words: 80 };
      if (expr.includes("TailorAgent.view(")) return { text: "URL: " + url() + "\n" + view() };
      if (expr.includes("TailorAutofill.leftover()")) return P.picked ? [] : [HEAR_Q];
      if (expr.includes("selectOptions(")) return null;
      if (expr.includes("comboOptions(") || expr.includes("agentOptions(")) return { options: OPTS, partial: false };
      if (expr.includes("chosenIs(")) return !!P.picked;
      if (expr.includes("popupOpen(")) return false;
      if (expr.includes("pageCheck")) return { required_empty: P.picked ? [] : [HEAR_Q], errors: [] };
      if (expr.includes("innerText || el.value")) return /element\(30\)/.test(expr) ? "Submit" : "";
      if (expr.includes("TailorAgent.act(")) {
        const a = JSON.parse(expr.slice(expr.indexOf("(") + 1, expr.lastIndexOf(")")));
        P.acts.push(a);
        if (a.op === "select" && a.index === 5) {
          if (P.takes && P.takes(a)) { P.picked = a.option; return { ok: true, picked: a.option }; }
          return { ok: false, note: "no such option; options: Job Board > LinkedIn, Job Board > Indeed" };
        }
        return { ok: true };
      }
      return true;
    },
  };
  return { webContents: wc };
}

function setup(brain, takes) {
  const P = { acts: [], reloads: 0, fills: 0, picked: "", takes };
  const pane = fakePane(P);
  const posts = [], progress = [];
  const deps = {
    noPolling: true,
    getPane: () => pane, openInPane: () => {}, waitPaneLoad: async () => {},
    autofillCore: () => "", agentViewSource: () => "",
    runAutoApplyOnPane: async () => { P.fills++; return { ok: true, filled: 0, left: P.picked ? [] : [HEAR_Q] }; },
    sendProgress: (info) => progress.push(JSON.parse(JSON.stringify(info))),
    acquireDebugger: () => null, frames: {},
    applyDecision: async () => ({ fill: true, click_submit: false }),
    isNewPage: () => false, attachResume: async () => false,
    getApp: async (p) => (p.startsWith("/api/autoapply/agent/parked") ? { ok: true, parked: [] } : { hosts: ["nvidia.wd5.myworkdayjobs.com"] }),
    postApp: async (p, b) => {
      posts.push([p, JSON.parse(JSON.stringify(b || {}))]);
      if (p === "/api/autoapply/agent/step") return brain(P, b, posts);
      if (p === "/api/autoapply/agent/ask") {
        if (b.known_only) return { ok: false, answers: {}, origins: {}, select: {}, open: (b.questions || []).map((q) => q.question) };
        return { ok: true, id: b.id, answers: { [HEAR_Q]: "Job Board > LinkedIn" } };      // the person answers it
      }
      if (p === "/api/autoapply/agent/critic") return { ok: true, issues: [] };
      return { ok: true };
    },
  };
  return { agent: createAgent(deps), posts, progress, P };
}
const ok = (actions, extra) => Object.assign({ ok: true, summary: "Choosing an option for " + HEAR_Q, actions, done: null, cost: 0.01 }, extra || {});
const READY = ok([], { done: { outcome: "ready_to_submit" } });
const steps = (posts) => posts.filter(([p]) => p === "/api/autoapply/agent/step").map(([, b]) => b);

(async () => {
  // ---- pure parts ----------------------------------------------------------------------------
  assert(FIELD_TRIES === 2, "two tries");
  const v = `[5]<combobox label="${HEAR_Q}" value="" required>\n[6]<input label="City" value="">`;
  assert(listQuestion(v, { op: "select", index: 5 }) === HEAR_Q, "a list's question");
  assert(listQuestion(v, { op: "type", index: 6 }) === "", "a plain text box is not counted");
  assert(listQuestion(v, { op: "click", index: 5 }) === "", "a click is not a pick");
  assert(pagePath("https://a.wd5.myworkdayjobs.com/x/apply?step=2") === "a.wd5.myworkdayjobs.com/x/apply", "one page, whatever the query");

  // ---- the brain picks the category again and again: two tries, then the person's -------------
  {
    let n = 0;
    const brain = (P, b) => {
      n++;
      if (b.answers && b.answers[HEAR_Q] && !P.picked) return ok([{ op: "select", index: 5, option: b.answers[HEAR_Q], placeholder: "answer_1" }]);
      if (n <= 6) return ok([{ op: "select", index: 5, option: n % 2 ? "Job Board" : "LinkedIn" }]);
      return READY;
    };
    const s = setup(brain, (a) => a.option === "Job Board > LinkedIn");
    const r = await s.agent.run(21, { url: "https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/R1/apply/useMyLastApplication", company: "NVIDIA" });
    const picks = s.P.acts.filter((a) => a.op === "select" && a.index === 5);
    const failedPicks = picks.filter((a) => a.option !== "Job Board > LinkedIn");
    assert(failedPicks.length === 2, "two failed picks reached the page, never more " + JSON.stringify(picks));
    assert(s.P.reloads === 0, "the page was never reloaded (" + s.P.reloads + ")");
    const nSteps = steps(s.posts).length;
    assert(s.P.fills <= nSteps, "at most one fill per step: " + s.P.fills + " fills, " + nSteps + " steps");
    // the brain heard that the question is the person's, and the held actions said so
    assert(steps(s.posts).some((b) => (b.deferred || []).includes(HEAR_Q)), "the step route carries it as left for the person");
    assert(steps(s.posts).some((b) => (b.observations || []).some((o) => /left for the person: two picks on it did not take/.test(o))),
           "a held action goes back as an observation");
    assert(s.progress.some((x) => x.state === "running" && x.message === DEFER_LINE && x.deferred === 1), "the bar: left for you " + JSON.stringify(s.progress.map((x) => x.message)));
    // asked once at the end, and the person's answer is filled (the hold lifts)
    const asks = s.posts.filter(([p, b]) => p === "/api/autoapply/agent/ask" && !b.known_only).map(([, b]) => b);
    assert(asks.length === 1 && asks[0].questions.some((q) => q.question === HEAR_Q), "asked once " + JSON.stringify(asks));
    assert(s.P.picked === "Job Board > LinkedIn", "the person's answer went in " + JSON.stringify(picks));
    // (2026-12-02) the second try is asked to be ANOTHER way; the hand-over says why, and what it tried
    assert(steps(s.posts).some((b) => (b.observations || []).some((o) => /did not take\. One more try, a DIFFERENT way/.test(o))),
           "after the first failed pick the brain hears: another way");
    const q = asks[0].questions.find((x) => x.question === HEAR_Q);
    // (2026-12-24, the owner) how the person heard is never theirs for want of a saved answer: the
    // hand-over says the list would not work, and never offers a refused pick as a suggestion
    assert(q.why === "I couldn't work this list" && q.why_code === "list" && !q.suggest, "why, and no suggested guess " + JSON.stringify(q));
    assert(r.ok && r.ready, "ready to send " + JSON.stringify(r));
  }
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exitCode = 1; })
  .finally(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* temp */ } process.exit(process.exitCode || 0); });

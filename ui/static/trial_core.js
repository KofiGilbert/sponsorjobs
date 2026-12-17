/* The free trial's words and rules (2026-12-08, the owner's pricing change). Pure: no page, no
   network, so tests/test_trial_app.py runs it in node. app.js reads it as window.SJTrial.

   The broker says what an account may do (/me/usage, passed through /api/account/status):
   access "preview" (no trial yet, or a trial that ended), "trial" or "paid", and the trial's state.
   No access at all (an older broker) means "as before": nothing is locked.

   * Maud's chat, Autofill and assisted apply open during an active trial (the owner, 2026-12-08:
     the whole app, with caps the broker keeps). Locked only in the preview: no trial running and
     no plan. The apply agent stays paid only (agentLocked).
   * The preview's Jobs page: the first 10 jobs in full, one count line, one "Get all N jobs".
   * One quiet trial line on Jobs: "Free trial: 2 resumes left, ends Dec 15", and from 24 hours
     before the end "Your free trial ends tomorrow". Home has no trial line (2026-12-09). Without a
     plan, one quiet "Upgrade" sits left of New Resume (upgradeShown) and "Choose a plan" is the
     profile menu's first item; a running trial's status is a muted line in that menu (sideStatus).
   * A trial that really ran and ended (time or resumes) gets ONE small dialog, once per account
     (endedNotice). An account that never could have a trial here (a plan before, or this email or
     computer already had one: neverEligible) is never told its trial ended: "Choose a plan".
   * Who the words are for (2026-12-09, the owner: words like real subscription apps): only someone
     with no account yet hears "Sign up". A trial that ended (or none allowed here) says "Upgrade";
     a plan that was cancelled ("paid_before") says "Renew" everywhere and gets its own once-only
     dialog, "Your subscription was cancelled" (cancelledNotice).
   * Invited testers (2026-12-17, worker/src/testers.ts): the broker marks their allowance
     `trial.tester`. The menu says "Tester", the Jobs line "Tester: ...", and when the test is over
     (its days or its resumes) every prompt thanks them and asks what they thought (testerEnded),
     never the plans. */
(function (root) {
  "use strict";
  const DAY = 24 * 3600 * 1000;
  const plain = (k, f) => f;

  function access(st) {
    const a = st && st.access;
    return a === "preview" || a === "trial" || a === "paid" ? a : null;
  }
  function trialState(st) {
    const t = st && st.trial;
    return t && (t.state === "active" || t.state === "ended") ? t.state : "none";
  }
  // An invited tester's allowance (the broker's trial.tester), running or over.
  function tester(st) {
    return !!(st && st.trial && st.trial.tester === true);
  }
  // A tester whose test is over by its days or its resumes, with no plan since.
  function testerEnded(st) {
    const tr = st && st.trial;
    return tester(st) && access(st) !== "paid" && trialState(st) === "ended"
      && (tr.ended_reason === "time" || tr.ended_reason === "resumes");
  }
  // Maud's chat, Autofill and assisted apply: locked only when there is no plan and no trial
  // running (the preview, or a trial the broker still calls "trial" after it ended).
  function paidLocked(st) {
    const a = access(st);
    if (a === null || a === "paid") return false;
    return !(a === "trial" && trialState(st) !== "ended");
  }
  // The apply agent: a plan only, the trial included (it is switched off at launch anyway).
  function agentLocked(st) {
    const a = access(st);
    return a !== null && a !== "paid";
  }
  // What a locked click opens: the email sign-in (confirming the email starts the trial) before
  // any trial, the plans panel once a trial has started or ended.
  function wants(st) {
    return trialState(st) === "none" && access(st) === "preview" ? "signin" : "plans";
  }
  function fmtDay(ms, lang) {
    const d = new Date(ms);
    try { return d.toLocaleDateString(lang || "en-US", { month: "short", day: "numeric" }); }
    catch (e) { return d.toDateString().slice(4, 10); }
  }
  // The one trial line, or "" when there is nothing to say (no trial running).
  function trialLine(st, now, t, lang) {
    t = t || plain;
    const tr = st && st.trial;
    if (!tr || tr.state !== "active") return "";
    const end = Date.parse(tr.ends_at || "");
    const at = typeof now === "number" ? now : Date.now();
    const tst = tester(st);
    if (!isNaN(end) && end - at <= DAY) {
      return tst ? t("tester.endsTomorrow", "Your test ends tomorrow") : t("trial.endsTomorrow", "Your free trial ends tomorrow");
    }
    const parts = [];
    const left = tr.resumes_left;
    if (Number.isInteger(left)) {
      parts.push(left === 1 ? t("trial.oneLeft", "1 resume left")
                            : t("trial.nLeft", "{n} resumes left").replace("{n}", String(left)));
    }
    if (!isNaN(end)) parts.push(t("trial.endsOn", "ends {date}").replace("{date}", fmtDay(end, lang)));
    if (!parts.length) return tst ? t("tester.name", "Tester") : t("trial.on", "Free trial");
    return (tst ? t("tester.line", "Tester: {rest}") : t("trial.line", "Free trial: {rest}")).replace("{rest}", parts.join(", "));
  }
  const num = (n) => Number(n || 0).toLocaleString("en-US");
  // "Showing 10 of 254,813 jobs that sponsor visas" (the board's real size from the manifest).
  function countLine(shown, total, t) {
    t = t || plain;
    if (total > 0) {
      return t("preview.count", "Showing {n} of {total} jobs that sponsor visas")
        .replace("{n}", String(shown)).replace("{total}", num(total));
    }
    return t("preview.countNoTotal", "Showing {n} jobs that sponsor visas").replace("{n}", String(shown));
  }
  // Why a trial is "ended" without ever running: a plan before ("paid_before"), or this email or
  // computer already had one ("email", "device"). Such an account never hears "trial ended".
  const NEVER = ["paid_before", "email", "device"];
  function neverEligible(st) {
    const tr = st && st.trial;
    return trialState(st) === "ended" && !!tr && NEVER.includes(tr.ended_reason);
  }
  // The one-time "Your free trial has ended" dialog: a trial that really ran out (its 7 days or its
  // 3 resumes) and no plan since.
  function endedNotice(st) {
    const tr = st && st.trial;
    return access(st) === "preview" && trialState(st) === "ended" && !!tr
      && (tr.ended_reason === "time" || tr.ended_reason === "resumes");
  }
  // Who a call to action speaks to: "none" (no account and no trial yet: sign up), "trial",
  // "trial_ended", "no_trial" (this email or computer already had one), "cancelled" (had a plan),
  // "paid", or null (a broker that does not report access).
  function who(st) {
    const a = access(st);
    if (a === null) return null;
    if (a === "paid") return "paid";
    const ts = trialState(st);
    if (ts === "active" && a === "trial") return "trial";
    if (ts === "ended") {
      const r = st.trial.ended_reason;
      return r === "paid_before" ? "cancelled" : r === "email" || r === "device" ? "no_trial" : "trial_ended";
    }
    return a === "trial" ? "trial" : "none";
  }
  const cancelled = (st) => who(st) === "cancelled";
  // The one-time "Your subscription was cancelled" dialog: a plan that ended, no plan since.
  function cancelledNotice(st) { return access(st) === "preview" && cancelled(st); }
  // The Jobs page's main button in the preview: "Sign up to apply" only without an account.
  function applyLabel(st, t) {
    t = t || plain;
    const w = who(st);
    return w === "cancelled" ? t("preview.renewApply", "Renew to apply")
      : w === "none" || w === null ? t("preview.signUpApply", "Sign up to apply")
      : t("preview.upgradeApply", "Upgrade to apply");
  }
  // The header's one button without a plan: "Renew" after a cancelled plan, else "Upgrade".
  function headerLabel(st, t) {
    t = t || plain;
    return cancelled(st) ? t("home.renew", "Renew") : t("home.upgrade", "Upgrade");
  }
  // The profile menu's first item: "Manage plan" on a plan, "Renew plan" after one, else "Upgrade plan".
  function menuItem(st, paid, t) {
    t = t || plain;
    return paid ? t("acct.managePlan", "Manage plan")
      : cancelled(st) ? t("acct.renewPlan", "Renew plan") : t("acct.upgradePlan", "Upgrade plan");
  }
  // The right end of the count line, and the button under the 10th card.
  function sideLink(st, t) {
    t = t || plain;
    if (testerEnded(st)) {
      return { text: t("plan.testerDoneH", "Your test is complete. Thank you!"), link: t("plan.testerFeedback", "Send feedback"),
               go: "feedback" };
    }
    if (cancelled(st)) return { text: "", link: t("acct.renewPlan", "Renew plan"), go: "plans" };
    if (neverEligible(st)) return { text: "", link: t("plan.choose", "Choose a plan"), go: "plans" };
    return trialState(st) === "ended" || wants(st) === "plans"
      ? { text: t("preview.ended", "Your free trial has ended."), link: t("preview.seePlans", "See plans"), go: "plans" }
      : { text: "", link: t("gate.signup", "Sign up for your free trial"), go: "signin" };
  }
  // The header's quiet "Upgrade" (2026-12-09): any account the broker says has no plan, the
  // preview and a running trial alike. Never on a plan, nor from a broker that does not report
  // access (nothing is locked there).
  function upgradeShown(st) {
    if (tester(st)) return false;                 // an invited tester is never offered a plan (2026-12-17)
    const a = access(st);
    return a === "preview" || a === "trial";
  }
  // The profile menu's status line without a plan (2026-12-09, the owner: there is NO free plan,
  // only the trial and the paid plans; never a no-plan or free-plan label): "trial" while one runs,
  // "cancelled" for an account that had a plan ("paid_before": "Subscription cancelled"),
  // "trial_ended" for any other trial that is over, or null for nothing to say (a plan, no trial
  // yet, a broker that does not say).
  function menuStatus(st) {
    const a = access(st);
    if (a === null || a === "paid") return null;
    if (tester(st) && trialState(st) !== "none") return "tester";
    const ts = trialState(st);
    if (ts === "active" && a === "trial") return "trial";
    if (ts !== "ended") return null;
    return st.trial.ended_reason === "paid_before" ? "cancelled" : "trial_ended";
  }
  // Where the plan stands, {top, link, go}, or null for nothing to say (a plan, no trial yet, or a
  // broker that does not report access): "Free trial / 2 resumes left", "Trial ended / See plans",
  // or just "Choose a plan" for an account that never had a trial here. The profile menu shows a
  // running trial's line from it (it sat in the sidebar until 2026-12-09).
  function sideStatus(st, now, t, lang) {
    t = t || plain;
    const a = access(st);
    if (a === null || a === "paid") return null;
    const tr = (st && st.trial) || {};
    if (testerEnded(st)) return { top: t("tester.name", "Tester"), link: t("plan.testerFeedback", "Send feedback"), go: "feedback" };
    if (trialState(st) === "active" && a === "trial") {
      const end = Date.parse(tr.ends_at || "");
      const at = typeof now === "number" ? now : Date.now();
      const left = tr.resumes_left;
      const link = !isNaN(end) && end - at <= DAY ? t("side.endsTomorrow", "Ends tomorrow")
        : Number.isInteger(left) ? (left === 1 ? t("trial.oneLeft", "1 resume left")
                                               : t("trial.nLeft", "{n} resumes left").replace("{n}", String(left)))
        : !isNaN(end) ? t("side.endsOn", "Ends {date}").replace("{date}", fmtDay(end, lang))
        : t("preview.seePlans", "See plans");
      return { top: tester(st) ? t("tester.name", "Tester") : t("trial.name", "Free trial"), link, go: "plans" };
    }
    if (cancelled(st)) return { top: t("acct.subCancelled", "Subscription cancelled"), link: t("acct.renewPlan", "Renew plan"), go: "plans" };
    if (neverEligible(st)) return { top: "", link: t("plan.choose", "Choose a plan"), go: "plans" };
    if (trialState(st) === "ended") {
      return { top: t("side.trialEnded", "Trial ended"), link: t("preview.seePlans", "See plans"), go: "plans" };
    }
    return null;
  }
  // The trial starts by itself when a person confirms their email at sign-in (the owner,
  // 2026-12-08, no card). So before any trial, every locked part says it is in the free trial and
  // offers the sign-in, never the plans. After a trial (or when this email or computer already had
  // one) the plan prompt stays as it was. The apply agent is never in the trial.
  const TRIAL_GATES = {
    chat: ["gate.chat", "Chat with Maud is in your free trial"],
    autofill: ["gate.autofill", "Autofill is in your free trial"],
    interview: ["gate.interview", "Live interviews are in your free trial"],
    alerts: ["gate.alerts", "Daily job alerts are in your free trial"],
    trial_not_started: ["gate.tailor", "Tailored resumes are in your free trial"],
    paid_only: ["gate.any", "This is in your free trial"],
  };
  // {line, button, go: "signin"} for a locked part before any trial, else null (the plan prompt).
  function signupGate(st, kind, t) {
    t = t || plain;
    if (kind === "agent" || wants(st) !== "signin") return null;
    const w = TRIAL_GATES[kind] || TRIAL_GATES.paid_only;
    return { line: t(w[0], w[1]), button: t("gate.signup", "Sign up for your free trial"), go: "signin" };
  }
  function getAllLabel(total, t) {
    t = t || plain;
    return total > 0 ? t("preview.getAll", "Get all {total} jobs").replace("{total}", num(total))
                     : t("preview.getAllNoTotal", "Get all jobs");
  }
  const api = { access, paidLocked, agentLocked, trialState, wants, signupGate, trialLine, countLine, sideLink,
                getAllLabel, neverEligible, endedNotice, sideStatus, upgradeShown, menuStatus, who, cancelled,
                cancelledNotice, applyLabel, headerLabel, menuItem, tester, testerEnded, DAY };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SJTrial = api;
})(typeof window !== "undefined" ? window : this);

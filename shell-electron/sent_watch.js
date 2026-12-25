// Did the site take the application? Read after the shell's own Send AND while a job waits at
// Ready to send, because the person may press the site's own Submit themselves.
//
// Measured on a real Workday tenant (2026-11-19): the person pressed the site's Submit during the
// Ready to send bar; Workday went to .../jobTasks/completed/application and showed a modal
// "Application Submitted ... You have no more tasks. Return to Home" over Candidate Home
// ("Welcome, <name>", "My Tasks", "My Applications"). The record stayed approved and the bar kept
// saying Ready to send, because nothing was watching after the agent stopped, and the Workday
// recipe knew none of those words.
//
// A page is counted as sent on a page signal only, never on an assumption, and only after a press
// of the application's Submit noted during this watch on the application's own site (2026-12-24):
//   * the recipe's success markers (autofill_core.js detectSuccess: words once the form is gone,
//     a selector, a URL, words in an open dialog);
//   * Workday's completed-application address on a Workday host;
//   * Candidate Home (My Applications) on the same host, with no Submit button left on the page,
//     right after a press of the application's Submit button on that site during this watch,
//     and not when Candidate Home says no application is active ("Active (0)").
//
// (2026-12-01, a real Workday tenant) Candidate Home after a struggle with sign-in, never at
// Review: its list of past applications read "Declined. Thank You For Applying", and a Submit
// pressed during account setup had been noted. Both were taken as this application's Submit.
// Now page-wide words never count on an account page (detectSuccess), a press on a sign-in /
// account / password page is never noted, and "Active (0)" ends the Candidate Home reading.
//
// Pure (no Electron): tests/js/test_after_submit.js runs it under node.
"use strict";

const HOME_AFTER_SUBMIT_MS = 5 * 60 * 1000;     // Candidate Home counts this long after a Submit press
const WORKDAY_HOST_RE = /(^|\.)(myworkdayjobs|myworkdaysite)\.com$/i;
const WORKDAY_DONE_RE = /\/jobTasks\/completed\/application(\/|$)/i;
// A press of a Submit-worded button on one of these pages is not the application's Submit
// (2026-12-01, a real Workday tenant: a press during sign-in / account creation / email
// verification was later read as the application's Submit).
const AUTH_PATH_RE = /\/(log-?in|sign-?in|sign-?up|register|create-?account|verify|verification|activate|forgot-?password|reset-?password|password)(\/|$|[?#])/i;
// Workday's wizard Submit: the bottom navigation button of the Review page (the Workday recipe's
// submit_buttons in autoapply/recipes.json, matched by its automation id; the words must say Submit).
const WORKDAY_SUBMIT = ["[data-automation-id='bottom-navigation-next-button']", "[data-automation-id='pageFooterNextButton']"];

// What the page says, read in the page. It also arms, once per document, a note of the moment a
// button whose words say Submit is pressed (kept in sessionStorage too, so a full navigation to
// Candidate Home on the same site still knows). Returns
// {url, success, phrase, home, active (Candidate Home's "Active (n)", -1 when not shown),
// submitShown, clickedAt}. The note is taken only for the APPLICATION's Submit: never on a
// sign-in / create-account / verify / password page or in a window with a password field, and on
// Workday only for the wizard's own bottom Submit button.
const SENT_PROBE_JS = `(() => {
  const SUBMIT_WORDS = /^(submit|submit (my |your )?application|send (my )?application)\\b/i;
  const AUTH_PATH_RE = ${AUTH_PATH_RE};
  const WORKDAY_HOST_RE = ${WORKDAY_HOST_RE};
  const WORKDAY_SUBMIT = ${JSON.stringify(WORKDAY_SUBMIT)};
  const words = (el) => String((el && (el.innerText || el.value || el.getAttribute("aria-label"))) || "").replace(/\\s+/g, " ").trim();
  const passwordShown = (root) => {
    for (const i of root.querySelectorAll("input[type='password']")) {
      const r = i.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return true;
    }
    return false;
  };
  if (!window.__sjSubmitWatch) {
    window.__sjSubmitWatch = true;
    const note = (e) => {
      try {
        const t = e.target && e.target.closest && e.target.closest("button, [role='button'], input[type='submit'], input[type='button']");
        if (!t || !SUBMIT_WORDS.test(words(t))) return;
        // (2026-12-01) Only the APPLICATION's Submit: never a press on a sign-in, create-account,
        // verify-email or password page or window.
        if (AUTH_PATH_RE.test(location.pathname) || passwordShown(document)) return;
        const box = t.closest("form, [role='dialog'], [role='alertdialog'], dialog, [aria-modal='true']");
        if (box && box.querySelector("input[type='password']")) return;
        // On Workday, only the wizard's own Submit (the Review page's bottom navigation button).
        if (WORKDAY_HOST_RE.test(location.hostname) && !WORKDAY_SUBMIT.some((s) => { try { return !!t.closest(s); } catch (e4) { return false; } })) return;
        const at = String(Date.now());
        window.__sjSubmitAt = at;
        try { sessionStorage.setItem("__sjSubmitAt", at); } catch (e2) { /* storage off */ }
      } catch (e3) { /* never in the page's way */ }
    };
    document.addEventListener("pointerdown", note, true);
    document.addEventListener("click", note, true);
    document.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") note(e); }, true);
  }
  let at = Number(window.__sjSubmitAt || 0);
  try { at = Math.max(at, Number(sessionStorage.getItem("__sjSubmitAt") || 0)); } catch (e) { /* storage off */ }
  let success = false;
  try { success = !!(window.TailorAutofill && window.TailorAutofill.detectSuccess()); } catch (e) { success = false; }
  let phrase = "";
  for (const d of document.querySelectorAll("[role='dialog'], [role='alertdialog'], dialog[open], [aria-modal='true']")) {
    const t = words(d);
    if (/submitted|received|thank you/i.test(t)) { phrase = t.slice(0, 160); break; }
  }
  const text = String((document.body && document.body.innerText) || "").slice(0, 8000);
  const home = /\\bmy applications\\b/i.test(text) && /candidate home|\\bmy tasks\\b|\\bwelcome\\b/i.test(text);
  // Candidate Home's count of applications in progress ("Active (0)"): -1 when the page shows none.
  const act = /\\bactive\\s*\\((\\d+)\\)/i.exec(text.replace(/\\binactive\\s*\\(\\d+\\)/ig, ""));
  const active = act ? Number(act[1]) : -1;
  let submitShown = false;
  for (const b of document.querySelectorAll("button, [role='button'], input[type='submit']")) {
    const r = b.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && SUBMIT_WORDS.test(words(b))) { submitShown = true; break; }
  }
  return { url: location.href, success, phrase, home, active, submitShown, clickedAt: at };
})()`;

const hostOf = (url) => { try { return (new URL(url).hostname || "").toLowerCase().replace(/^www\./, ""); } catch (e) { return ""; } };

// p: the probe's answer. o: {host (the Ready to send page's host), since (when the watch began,
// ms), now}. {how: "marker"|"url"|"home", phrase} when the site took it, else null.
// (2026-12-24, Outreach on Lever: marked Applied when the pane had moved on to another job whose
// page carried a hidden "application received" message) a marker or Workday's completed address
// counts only after a Submit press noted in THIS watch, on the application's own site.
const PAGE_AFTER_SUBMIT_MS = 15 * 60 * 1000;
function siteOf(host) {
  const parts = String(host || "").split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const second = parts[parts.length - 2];
  const short = parts[parts.length - 1].length === 2 && /^(co|com|ac|org|net|gov|edu)$/.test(second);
  return parts.slice(short ? -3 : -2).join(".");
}
function sentVerdict(p, o) {
  if (!p || typeof p !== "object") return null;
  o = o || {};
  const phrase = String(p.phrase || "").slice(0, 160);
  const url = String(p.url || "");
  const host = hostOf(url);
  const at = Number(p.clickedAt) || 0;
  const now = Number(o.now) || Date.now();
  const since = Number(o.since) || 0;
  const readyHost = String(o.host || "").toLowerCase().replace(/^www\./, "");
  // (2026-12-25) a press made while the app itself was at work on the page is never the person's
  const appPress = typeof o.appPress === "function" && o.appPress(at);
  const pressed = !!at && !appPress && at >= since - 1000 && now - at <= PAGE_AFTER_SUBMIT_MS;
  const ownSite = !readyHost || !host || siteOf(host) === siteOf(readyHost);
  if (!pressed || !ownSite) return null;
  if (p.success) return { how: "marker", phrase };
  let path = "";
  try { path = new URL(url).pathname; } catch (e) { path = ""; }
  if (WORKDAY_HOST_RE.test(host) && WORKDAY_DONE_RE.test(path)) return { how: "url", phrase };
  // "Active (0)" on Candidate Home: no application is in progress, so nothing was just sent,
  // whatever was pressed before (2026-12-01).
  const active = p.active == null ? -1 : Number(p.active);
  if (p.home && !p.submitShown && active !== 0 && host && host === readyHost
      && at && !appPress && at >= since - 1000 && now - at <= HOME_AFTER_SUBMIT_MS) {
    return { how: "home", phrase };
  }
  return null;
}

module.exports = { SENT_PROBE_JS, sentVerdict, HOME_AFTER_SUBMIT_MS, PAGE_AFTER_SUBMIT_MS };

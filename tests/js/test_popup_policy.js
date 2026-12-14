// shell-electron/popup_policy.js under node (audit case 9): a site window never replaces a
// half-filled form, and a window the app's own click opened is never followed.
// tests/test_job_identity.py runs it.
"use strict";
const path = require("path");
const P = require(path.join(__dirname, "..", "..", "shell-electron", "popup_policy.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
assert(P.decide({ valid: false }) === "deny", "not a web address: never opened");
assert(P.decide({ valid: true, ownBrowser: true, formHeld: true, gesture: true }) === "external", "account pages: the person's own browser");
assert(P.decide({ valid: true, ownBrowser: true, formHeld: true }) === "deny", "an account page with no click of the person's: not opened");
assert(P.decide({ valid: true, ownBrowser: true, gesture: true, appDriving: true }) === "deny", "never while the app drives the page");
assert(P.decide({ valid: true, ownBrowser: true, gesture: true, externalRecent: P.EXTERNAL_PER_MINUTE }) === "deny", "a few a minute at most");
assert(P.decide({ valid: true, appDriving: true, formHeld: true }) === "deny", "the app's own click never opens another service");
assert(P.decide({ valid: true, formHeld: true }) === "child", "Dropbox over a filled form: its own window, the form stays");
assert(P.decide({ valid: true }) === "pane", "no application in the pane: the pane, as before");
const c = P.childOptions({ id: 1 });
assert(c.parent && c.parent.id === 1 && c.webPreferences.sandbox && !c.webPreferences.nodeIntegration && c.webPreferences.contextIsolation,
       "the child window is the app's, sandboxed, no node");
// (2026-12-03, Tyson Foods' "Take Assessment") a usable window, about 1100 x 800, centred over the app
const big = P.childOptions({ id: 2, getBounds: () => ({ x: 100, y: 50, width: 1893, height: 1183 }) });
assert(big.width === 1100 && big.height === 800 && big.x === 100 + Math.round((1893 - 1100) / 2) && big.y === 50 + Math.round((1183 - 800) / 2),
       "a normal browser window's size, centred: " + JSON.stringify([big.width, big.height, big.x, big.y]));
const small = P.childOptions({ id: 3, getBounds: () => ({ x: 0, y: 0, width: 900, height: 700 }) });
assert(small.width === 860 && small.height === 660, "never wider or taller than the app's own window: " + JSON.stringify([small.width, small.height]));

// ---- (2026-12-01, ZipRecruiter) a job site's "Continue with Google" opens nowhere -------------
// Made-up job URLs; the sign-in hosts are the real ones the rule names.
const JOB = "https://www.jobsite.example/jobs/v2/data-analyst-123";
const GSI = "https://accounts.google.com/gsi/transform?client_id=made-up";
assert(P.idpOf(GSI) === "Google" && P.idpOf("https://appleid.apple.com/auth/authorize?x=1") === "Apple", "the provider by its host");
assert(P.idpOf("https://login.microsoftonline.com/common/oauth2") === "Microsoft" && P.idpOf("https://login.live.com/oauth20") === "Microsoft", "Microsoft");
assert(P.idpOf(JOB) === "" && P.idpOf("https://accounts.google.com.evil.example/x") === "" && P.idpOf("not a url") === "", "nothing else");
assert(P.decide({ valid: true, idp: "Google", ownBrowser: true, formHeld: true }) === "child", "a site's Google sign-in window: in the app, not the person's browser");
assert(P.decide({ valid: true, idp: "Google" }) === "child", "in its own window even with no form held, so it hands back to its opener");
assert(P.decide({ valid: true, idp: "Google", appDriving: true }) === "deny", "never a window the app's own click opened");
// the app's own flows still open in the person's own browser
for (const u of ["https://console.anthropic.com/settings/keys", "https://checkout.stripe.com/c/pay/cs_made_up",
                 "https://billing.stripe.com/p/session/made_up", "https://github.com/login/device", "https://github.com/apps/made-up/installations/new",
                 "https://accounts.google.com/o/oauth2/v2/auth?client_id=made-up"]) {
  assert(P.opensInOwnBrowser(u), "the app's own flow opens outside: " + u);
}
assert(P.decide({ valid: true, idp: P.idpOf("https://checkout.stripe.com/c/pay/x"), ownBrowser: P.opensInOwnBrowser("https://checkout.stripe.com/c/pay/x"), gesture: true }) === "external",
       "Stripe from the pane: the person's own browser, as before");
assert(!P.opensInOwnBrowser(JOB) && !P.opensInOwnBrowser("https://github.com/made-up/repo"), "a job page and a repo stay in the pane");

{
  const opened = [], said = [];
  let paneUrl = JOB;
  const g = P.ssoGuard({ openExternal: (u) => opened.push(u), paneUrl: () => paneUrl, say: (x) => said.push(x.provider) });
  assert(g.lastHeld() === null, "nothing held yet");
  // the site's popup
  assert(g.window(GSI) === true && opened.length === 0 && said.join() === "Google", "a popup to Google: no openExternal, the line is sent");
  assert(g.window(JOB + "/apply") === false && said.length === 1, "any other window is not the guard's");
  // the page itself heading there (a redirect from the site's own sign-in route)
  let prevented = 0;
  const ev = (main) => ({ isMainFrame: main, preventDefault: () => { prevented++; } });
  assert(g.navigate(ev(true), "https://appleid.apple.com/auth/authorize?x=1") === true && prevented === 1 && said[1] === "Apple", "the page going to Apple: held");
  // (2026-12-06) the agent reads the last hold: the bar is quiet while it drives
  assert(g.lastHeld() && g.lastHeld().provider === "Apple" && Date.now() - g.lastHeld().at < 1000, "the hold is remembered for the agent");
  assert(g.navigate(ev(false), "https://accounts.google.com/gsi/button?x=1") === false && prevented === 1, "the site's own Google button frame is left alone");
  assert(g.navigate(ev(true), JOB + "/apply") === false && prevented === 1, "the site's own pages are not held");
  assert(g.navigate({ preventDefault: () => { prevented++; } }, GSI, true) === true && prevented === 2, "Electron's older arguments: the main frame");
  // "Open in your browser": the job page, never the Google URL
  assert(g.openJob() === true && opened.length === 1 && opened[0] === JOB, "the job page goes to the person's browser: " + opened.join());
  paneUrl = GSI;
  assert(g.openJob() === false && opened.length === 1, "a sign-in page is never handed over");
  paneUrl = "";
  assert(g.openJob() === false, "no page, nothing opened");
}
{
  // (2026-12-06, Kofi: "still not letting me click it") Google Careers' Apply goes to Google's
  // sign-in with continue=<the application>: the person's browser opens on the application itself
  const JOBG = "https://www.google.com/about/careers/applications/jobs/results/1104?utm_source=x";
  const APPLY = "https://www.google.com/about/careers/applications/apply?jobId=Ci9&loc=US";
  const SIGN = "https://accounts.google.com/ServiceLogin?passive=1209600&continue=" + encodeURIComponent(APPLY) + "&followup=" + encodeURIComponent(APPLY);
  assert(P.returnUrl(SIGN, JOBG) === APPLY, "the application page it comes back to: " + P.returnUrl(SIGN, JOBG));
  const EVIL = "https://accounts.google.com/ServiceLogin?continue=" + encodeURIComponent("https://evil.example/x");
  assert(P.returnUrl(EVIL, JOBG) === "", "never a page on another site");
  assert(P.returnUrl("https://accounts.google.com/ServiceLogin?continue=javascript:alert(1)", JOBG) === "", "never a non-web link");
  assert(P.returnUrl(SIGN, "not a url") === "", "no page, nothing");
  const opened = [];
  const g = P.ssoGuard({ openExternal: (u) => opened.push(u), paneUrl: () => JOBG, say: () => {} });
  assert(g.target() === JOBG, "before any hold: the job page");
  g.navigate({ isMainFrame: true, preventDefault: () => {} }, SIGN);
  assert(g.lastHeld().url === SIGN, "the hold keeps where it was going");
  assert(g.openJob() === true && opened[0] === APPLY, "after the hold: the application page opens: " + opened.join());
}
console.log("popup policy ok");

// ---- (2026-12-14, The Home Depot) the job page's Apply link opens a new tab ---------------------
// The app pressed Apply, a target=_blank link, nine times in 80 s: every window it opened was
// denied. That one window (the clicked link's own address, on the job page) now loads in the pane.
{
  const APPLY = "https://careers.employer.example/jobs/123/apply?source=site";
  assert(P.sameLink(APPLY, APPLY) && P.sameLink(APPLY + "#top", APPLY), "the clicked link's own address (its #part aside)");
  assert(!P.sameLink("https://ads.example/x", APPLY) && !P.sameLink("javascript:void(0)", "javascript:void(0)") && !P.sameLink("", ""),
         "any other address, or no web address, is not the link");
  assert(P.isLinkedIn("https://www.linkedin.com/jobs/view/1") && !P.isLinkedIn("https://linkedin.com.evil.example/x") && !P.isLinkedIn(APPLY), "LinkedIn by its host");
  assert(P.linkFollowable(APPLY), "a web page on the employer's site can be followed");
  for (const u of ["javascript:alert(1)", "mailto:jobs@employer.example", "https://accounts.google.com/o/oauth2/auth?x=1",
                   "https://checkout.stripe.com/c/pay/x", "https://www.linkedin.com/jobs/view/1"]) {
    assert(!P.linkFollowable(u), "never followed: " + u);
  }
  assert(P.decide({ valid: true, appDriving: true, appLink: true, jobStage: true }) === "pane", "the app's own Apply link, on the job page: the pane");
  assert(P.decide({ valid: true, appDriving: true, appLink: true, jobStage: false }) === "deny", "once a form is held: never");
  assert(P.decide({ valid: true, appDriving: true, appLink: false, jobStage: true }) === "deny", "a window that is not the clicked link: never");
  assert(P.decide({ valid: true, appDriving: true, appLink: true, jobStage: true, idp: "Google" }) === "deny", "a sign-in window: never");
  assert(P.decide({ valid: true, appDriving: true, appLink: true, jobStage: true, ownBrowser: true }) === "deny", "an account or payment page: never");
  assert(P.decide({ valid: true, appDriving: true, appLink: true, jobStage: true, linkedin: true }) === "deny", "LinkedIn: never");
  assert(P.decide({ valid: false, appDriving: true, appLink: true, jobStage: true }) === "deny", "not a web address: never");
}
// the person pressed that same link (the app's Apply had set an application context, so a form
// counted as held): the application in the pane, never a small window over the job page
{
  assert(P.decide({ valid: true, formHeld: true, gesture: true, appLink: true, jobStage: true }) === "pane", "the person's press on the job page's Apply: the pane");
  assert(P.decide({ valid: true, formHeld: true, gesture: true, appLink: true, jobStage: false }) === "child", "a window from a form being filled: its own window, as before");
  assert(P.decide({ valid: true, formHeld: true, gesture: true, appLink: false, jobStage: true }) === "child", "a chooser or another service: its own window, as before");
  assert(P.decide({ valid: true, formHeld: true, appLink: true, jobStage: true, linkedin: true }) === "child", "LinkedIn: unchanged");
  assert(P.decide({ valid: true, formHeld: true, appLink: true, jobStage: true, idp: "Google" }) === "child", "a sign-in service: unchanged");
  assert(P.decide({ valid: true, formHeld: true, gesture: true, appLink: true, jobStage: true, ownBrowser: true }) === "external", "account pages: the person's own browser");
}
console.log("popup policy (new-tab Apply link) ok");

// Where a window the site opens goes (2026-11-26, audit case 9: Dropbox, Google Drive, "Apply with").
//
// Before, every site window was loaded INTO the Browser pane ("nothing opens a window"), so a
// person who pressed "Attach from Dropbox" on a half-filled form lost the form to the chooser.
// Now:
//   external  account and payment pages: the person's own browser, as before;
//   deny      the app itself is driving the page (a fill, the agent): a window its own click
//             opened is never followed; the app never uses another service to fill a form.
//             (2026-12-14, The Home Depot) One exception: on the job page, before any application
//             form is shown, the window a click on a link opened at that link's own address (an
//             Apply link with target=_blank) is the application itself: it loads in the pane
//             (``appLink``, ``jobStage``), never a sign-in service, an account or payment page, or
//             LinkedIn. The same holds when the person pressed it (no small window over the job
//             page, so never two copies of the application);
//   child     the pane holds an application the person is filling: the site's window opens as a
//             small window of its own above the app, so the form stays as it is, and the site's
//             chooser can still hand the file back to the page that opened it;
//   pane      anything else: loaded in the pane, as before.
//
// Pure (no Electron): tests/js/test_popup_policy.js runs it under node.
"use strict";

// A job site's "Continue with Google" (Apple, Microsoft) window: (2026-12-06, Kofi: "there is no rule
// that says we cannot open this job application in this app ... this is also a browser") it opens
// in the app as the site's own small window, so the sign-in can hand back to the page that opened
// it. The person signs in there themselves; a window the app's own click opened is never followed.
// An account or payment page goes to the person's own browser only after their own click or key
// in the pane (``gesture``), never while the app drives the page, and at most EXTERNAL_PER_MINUTE
// times a minute (``externalRecent``: how many it sent in the last minute).
const EXTERNAL_PER_MINUTE = 3;
const GESTURE_MS = 5000;
function decide(o) {
  o = o || {};
  if (!o.valid) return "deny";
  if (o.idp) return o.appDriving ? "deny" : "child";
  if (o.appDriving) return o.appLink && o.jobStage && !o.ownBrowser && !o.linkedin ? "pane" : "deny";
  if (o.ownBrowser) return o.gesture === true && (Number(o.externalRecent) || 0) < EXTERNAL_PER_MINUTE ? "external" : "deny";
  // the job page's own new-tab link (the person's press too): the application, in the pane
  if (o.appLink && o.jobStage && !o.linkedin) return "pane";
  if (o.formHeld) return "child";
  return "pane";
}

// The child window's options: above the app, no node, sandboxed. Same session as the pane
// (Electron gives a popup its opener's), so a site's chooser and the form share their sign-in.
// (2026-12-03, Tyson Foods' "Take Assessment") the size of a normal browser window, about 1100 x 800,
// centred over the app (an assessment, or a chooser, is used in it, never squeezed into 560 x 680);
// smaller only when the app's own window is.
const CHILD_W = 1100, CHILD_H = 800;
function childOptions(parent) {
  let b = null;
  try { b = parent && typeof parent.getBounds === "function" ? parent.getBounds() : null; } catch (e) { b = null; }
  const width = b ? Math.max(560, Math.min(CHILD_W, b.width - 40)) : CHILD_W;
  const height = b ? Math.max(600, Math.min(CHILD_H, b.height - 40)) : CHILD_H;
  const at = b ? { x: Math.round(b.x + (b.width - width) / 2), y: Math.round(b.y + (b.height - height) / 2) } : {};
  return Object.assign({
    parent: parent || undefined, modal: false, width, height, minWidth: 360, minHeight: 420,
    autoHideMenuBar: true, minimizable: true, fullscreenable: true, show: true,
    backgroundColor: "#ffffff",
    webPreferences: Object.assign({ sandbox: true, contextIsolation: true, nodeIntegration: false }, require("./browser_identity").sitePrefs()),
  }, at);
}

// Account and API-key pages open in the person's OWN browser, never the pane. Google refuses
// sign-in (passkeys included) inside embedded browsers, and RFC 8252 says native apps must not
// host sign-in in one: in 0.1.0 the Anthropic console opened in the pane and its Google sign-in
// hung on "Verifying it's you". Their own browser is also where they're already signed in.
// These are the app's OWN flows (the main window and the app's buttons, main.js openInPane).
const OWN_BROWSER_HOSTS = [
  "console.anthropic.com", "platform.claude.com", "claude.ai",
  "platform.openai.com", "auth.openai.com",
  "platform.tavus.io",
  "accounts.google.com", "appleid.apple.com", "login.microsoftonline.com", "login.live.com",
  // Payment pages open in the person's own browser (saved cards, password managers, a real
  // address bar), never in the in-app pane behind the Passes window (Kofi, 2026-10-23).
  "checkout.stripe.com", "billing.stripe.com",
];
// Sign-in pages on a host whose other pages may open in the pane. Sign in with GitHub (the
// device flow, ui/github_device.py) sends the person to github.com/login/device: approving there
// belongs in their own browser, where they are already signed in to GitHub.
const OWN_BROWSER_PATHS = [
  ["github.com", "/login"], ["github.com", "/sessions"],
  // Connect GitHub: the App's install page and "Choose repos on GitHub" need the person's own
  // signed-in browser, not the in-app pane.
  ["github.com", "/apps"], ["github.com", "/settings/installations"],
];
const hostIs = (host, h) => host === h || host.endsWith("." + h);
function opensInOwnBrowser(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (OWN_BROWSER_HOSTS.some((h) => hostIs(host, h))) return true;
    const path = u.pathname.toLowerCase();
    return OWN_BROWSER_PATHS.some(([h, p]) => (host === h || host === "www." + h)
                                            && (path === p || path.startsWith(p + "/")));
  } catch (e) { return false; }
}

// (2026-12-14, The Home Depot: the agent pressed "Apply" nine times; each opened a new tab at the
// Workday application, and each was refused) the window a click opened is that link's own: the
// same http(s) address, its #fragment aside. A redirect happens after it loads, in the pane.
function sameLink(url, href) {
  try {
    const a = new URL(String(url)), b = new URL(String(href));
    if (!/^https?:$/.test(a.protocol) || !/^https?:$/.test(b.protocol)) return false;
    a.hash = ""; b.hash = "";
    return a.href === b.href;
  } catch (e) { return false; }
}
function isLinkedIn(url) {
  try { return hostIs(new URL(String(url)).hostname.toLowerCase(), "linkedin.com"); } catch (e) { return false; }
}
// A link the app may load in the pane itself (its own click on it opened nothing): a web page that
// is not a sign-in service, the person's account or payment page, or LinkedIn.
function linkFollowable(url) {
  try { if (!/^https?:$/.test(new URL(String(url)).protocol)) return false; } catch (e) { return false; }
  return !idpOf(url) && !opensInOwnBrowser(url) && !isLinkedIn(url);
}

// The sign-in services a job site hands its "Continue with ..." to, by name for the bar.
const IDP_HOSTS = [["accounts.google.com", "Google"], ["appleid.apple.com", "Apple"],
                   ["login.microsoftonline.com", "Microsoft"], ["login.live.com", "Microsoft"]];
function idpOf(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return "";
    const host = u.hostname.toLowerCase();
    const hit = IDP_HOSTS.find(([h]) => hostIs(host, h));
    return hit ? hit[1] : "";
  } catch (e) { return ""; }
}

// A page IN THE PANE (a job site) that opens or goes to a sign-in service: nothing opens; the bar
// says why and offers the job in the person's own browser. deps: {openExternal(url), paneUrl(),
// say({provider})}. Only the pane's main frame counts as going there: a site's own Google button
// is a frame of accounts.google.com (gsi/button) and never leaves the page.
//   window(url)              a window the page opens: true when it was a sign-in service (held)
//   navigate(e, url, main)   a navigation of the page (will-navigate, will-redirect): held
//   openJob()                "Open in your browser": the job page itself, never the sign-in
// The page a sign-in service would send the person back to (its ``continue`` / ``followup``), when
// it is on the pane page's own site: Google Careers' Apply goes to accounts.google.com with
// continue=<the application page>. Anything else (another site, not http) is never opened.
function siteOf(host) { return String(host || "").toLowerCase().split(".").slice(-2).join("."); }
function returnUrl(idpUrl, paneUrl) {
  try {
    const u = new URL(idpUrl), from = new URL(paneUrl);
    for (const k of ["continue", "followup"]) {
      const v = u.searchParams.get(k);
      if (!v) continue;
      const r = new URL(v);
      if (/^https?:$/.test(r.protocol) && !idpOf(r.href) && siteOf(r.hostname) === siteOf(from.hostname)) return r.href;
    }
  } catch (e) { /* not a URL */ }
  return "";
}

function ssoGuard(deps) {
  // the last sign-in held ({provider, at}): the apply agent reads it, since the bar is quiet while
  // it drives (2026-12-06, Google Careers: the agent's Apply went to Google's sign-in, held, and the
  // run looped on Apply and Sign in, saying "Apply click did not change the page")
  let held = null;
  const said = (provider, url) => {
    held = { provider, at: Date.now(), url: url || "" };
    try { deps.say({ provider, url: url || "" }); } catch (e) { /* the bar is gone */ }
  };
  // (2026-12-06, Kofi: "still not letting me click it") where the person's browser should open: the
  // page the sign-in would come back to (Google's application itself), else the job page
  const target = () => {
    const page = deps.paneUrl() || "";
    if (!/^https?:/i.test(page) || idpOf(page)) return "";
    const back = held && Date.now() - held.at < 10 * 60 * 1000 ? returnUrl(held.url, page) : "";
    return back || page;
  };
  return {
    lastHeld() { return held; },
    window(url) {
      const p = idpOf(url);
      if (!p) return false;
      said(p, url);
      return true;
    },
    navigate(e, url, mainFrame) {
      const main = e && typeof e.isMainFrame === "boolean" ? e.isMainFrame : mainFrame !== false;
      const p = main ? idpOf(url) : "";
      if (!p) return false;
      if (e && typeof e.preventDefault === "function") e.preventDefault();
      said(p, url);
      return true;
    },
    target,
    openJob() {
      const url = target();
      if (!url) return false;
      deps.openExternal(url);
      return true;
    },
  };
}

module.exports = { decide, sameLink, isLinkedIn, linkFollowable, EXTERNAL_PER_MINUTE, GESTURE_MS, childOptions, opensInOwnBrowser, idpOf, ssoGuard, returnUrl, OWN_BROWSER_HOSTS, IDP_HOSTS };

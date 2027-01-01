// What the in-app browser tells job sites about itself (2026-12-11, the owner).
//
// Electron's own user agent names the app and Electron ("... sponsorjobs-shell/0.1.0
// Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36"), and some career sites refuse it by name
// (Hyatt: "Your browser is not supported. The Electron browser is not supported"). The engine IS
// Chromium of that version, so a site page gets the user agent string Chrome of the same version
// sends (reduced form, Chrome/<major>.0.0.0, no app or Electron token). Nothing else changes: the
// client hints stay Electron's own ("Chromium", the same brands the open-source Chromium browser
// reports), no debugger is attached for it, and nothing about automation is disguised.
//
// One exception (the owner, 2026-12-11): Google's sign-in page keeps the app's own identity. Google
// refuses sign-in inside app browsers by that name, and the app never hides from it.
"use strict";

function majorOf(version) { return Number(String(version || "").split(".")[0]) || 0; }

// The user agent string Chrome of ``version`` sends on this platform: Electron's own string with
// only its platform part kept (the OS's, already in Chrome's reduced form).
function chromeUserAgent(electronUa, version) {
  const m = /^Mozilla\/5\.0 \(([^)]*)\)/.exec(String(electronUa || ""));
  const platform = m ? m[1]
    : process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7"
    : process.platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${majorOf(version)}.0.0.0 Safari/537.36`;
}

// Google's own sign-in page (accounts.google.com): it gets the app's real identity.
function isGoogleSignIn(url) {
  try { return new URL(String(url || "")).hostname.toLowerCase() === "accounts.google.com"; } catch (e) { return false; }
}

function create({ electronUa, chromeVersion }) {
  const chrome = chromeUserAgent(electronUa, chromeVersion);
  const own = String(electronUa || "");
  const uaFor = (url) => (isGoogleSignIn(url) ? own : chrome);

  // One site page (the pane, or a window a site opened). ``firstUrl``: where it starts, if known.
  function apply(wc, firstUrl) {
    if (!wc || wc.isDestroyed()) return;
    try { wc.setUserAgent(uaFor(firstUrl || "")); } catch (e) { return; }
    // (2026-12-16, Google 400 "malformed ... should not be retried") Chromium RELOADS the page when
    // the user agent changes while a load is in progress. Switching back to Chrome's name on the
    // redirect out of Google's sign-in reloaded Google's one-time approval page, and Google refused
    // the second copy. So leaving Google, the name changes only once nothing is loading: the
    // site's callback still carries the app's own name, the person's next page Chrome's.
    let waiting = false;
    const settle = () => {
      if (wc.isDestroyed()) return;
      if (wc.isLoading()) {
        if (!waiting) { waiting = true; wc.once("did-stop-loading", () => { waiting = false; settle(); }); }
        return;
      }
      const want = uaFor(wc.getURL());
      try { if (wc.getUserAgent() !== want && !isGoogleSignIn(wc.getURL())) wc.setUserAgent(want); } catch (e) { /* gone */ }
    };
    const onNav = (e) => {
      const url = e && e.url;
      if (!url || e.isMainFrame === false) return;
      const want = uaFor(url);
      let now = "";
      try { now = wc.getUserAgent(); } catch (err) { return; }
      if (want === now) return;
      if (isGoogleSignIn(url)) {
        // the request into Google's page must already carry the app's own name: start it again with it
        e.preventDefault();
        wc.loadURL(url, { userAgent: want });  // the wrapper below sets the name, then loads
      } else if (wc.isLoading()) {
        settle();                             // leaving Google mid-load: once the page has loaded
      } else {
        wc.setUserAgent(want);               // leaving Google's page: the next requests report as Chrome
      }
    };
    wc.on("will-navigate", onNav);
    wc.on("will-redirect", onNav);
    // the app's own loads (the address bar, Open job): each carries the name for its address
    if (!wc.__sjLoad) {
      const load = wc.loadURL.bind(wc);
      wc.__sjLoad = load;
      wc.loadURL = (url, opts) => {
        const want = uaFor(url);
        try { wc.setUserAgent(want); } catch (e) { /* gone */ }
        return load(url, Object.assign({ userAgent: want }, opts || {}));
      };
    }
  }
  return { userAgent: chrome, uaFor, apply };
}

// (2027-01-01, Kofi: Google stuck on "Verifying it's you... Complete sign-in using your passkey")
// Chromium tells sites passkeys work, but on a Mac or Linux the app has no window that asks for one,
// so a site that asks waits forever. Site pages there say the truth: no passkeys, so the site asks
// for the password. Windows has its own passkey window, outside the app, and is left as it is.
// -> webPreferences for the pane, and for a window a site opens
function sitePrefs(platform) {
  return (platform || process.platform) === "win32" ? {} : { disableBlinkFeatures: "WebAuth" };
}

module.exports = { chromeUserAgent, isGoogleSignIn, create, sitePrefs };

// The in-app browser's user agent reads as Chrome; Google's sign-in page keeps the app's own (browser_identity.js).
"use strict";
const assert = require("assert");
const id = require("../../shell-electron/browser_identity");
const ELECTRON = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) sponsorjobs-shell/0.1.0 Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36";
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";
assert.strictEqual(id.chromeUserAgent(ELECTRON, "152.0.7977.130"), CHROME);
assert.ok(!/electron|sponsorjobs/i.test(id.chromeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) SponsorJobs/1.0 Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36", "152.0.7977.130")));
assert.ok(id.isGoogleSignIn("https://accounts.google.com/o/oauth2/v2/auth?client_id=x"));
assert.ok(!id.isGoogleSignIn("https://careers.google.com/jobs/"));
assert.ok(!id.isGoogleSignIn("https://accounts.google.com.evil.example/"));

// passkeys: the app cannot ask for one on a Mac or Linux, and says so; Windows is left as it is
assert.deepStrictEqual(id.sitePrefs("darwin"), { disableBlinkFeatures: "WebAuth" });
assert.deepStrictEqual(id.sitePrefs("linux"), { disableBlinkFeatures: "WebAuth" });
assert.deepStrictEqual(id.sitePrefs("win32"), {});

// a stand-in page: what the browser does on each navigation
function fakeWc() {
  const h = {}; const once = {}; const w = { ua: "", loads: [], destroyed: false, loading: false, url: "", sets: 0,
    isDestroyed: () => false, setUserAgent: (u) => { w.ua = u; w.sets++; }, getUserAgent: () => w.ua,
    isLoading: () => w.loading, getURL: () => w.url,
    once: (ev, fn) => { (once[ev] = once[ev] || []).push(fn); },
    stop: (url) => { w.url = url; w.loading = false; const fns = once["did-stop-loading"] || []; once["did-stop-loading"] = []; fns.forEach((f) => f()); },
    loadURL: (u, o) => { w.loads.push([u, o && o.userAgent]); }, on: (ev, fn) => { (h[ev] = h[ev] || []).push(fn); },
    fire: (ev, url) => { let prevented = false; for (const fn of h[ev] || []) fn({ url, isMainFrame: true, preventDefault: () => { prevented = true; } }); return prevented; } };
  return w;
}
const ident = id.create({ electronUa: ELECTRON, chromeVersion: "152.0.7977.130" });
const wc = fakeWc();
ident.apply(wc);
assert.strictEqual(wc.ua, CHROME, "a site page starts as Chrome");
assert.strictEqual(wc.fire("will-navigate", "https://careers.hyatt.com/en-US/careers"), false);
assert.strictEqual(wc.ua, CHROME);
// into Google's sign-in: the navigation starts again with the app's own name
assert.strictEqual(wc.fire("will-redirect", "https://accounts.google.com/signin"), true);
assert.strictEqual(wc.ua, ELECTRON);
assert.deepStrictEqual(wc.loads, [["https://accounts.google.com/signin", ELECTRON]]);
// a second Google page: nothing to change
assert.strictEqual(wc.fire("will-navigate", "https://accounts.google.com/challenge"), false);
// back to the site: Chrome again, the navigation is not restarted
assert.strictEqual(wc.fire("will-redirect", "https://jobs.example.com/callback?code=1"), false);
assert.strictEqual(wc.ua, CHROME);
// (2026-12-16) the redirect out of Google's sign-in arrives MID-LOAD: changing the name then makes
// Chromium reload Google's one-time approval page (Google: 400 "malformed"). It waits for the load.
const g = fakeWc(); ident.apply(g, "https://accounts.google.com/signin/oauth/legacy/consent");
g.url = "https://accounts.google.com/signin/oauth/legacy/approval"; g.loading = true; const before = g.sets;
assert.strictEqual(g.fire("will-redirect", "https://us.experteer.com/career/api/google_sso/google_sign_in?code=1"), false);
assert.strictEqual(g.ua, ELECTRON, "no change while the approval is loading");
assert.strictEqual(g.sets, before, "the name is not touched mid-load");
g.fire("will-redirect", "https://us.experteer.com/career/view-jobs/1");   // a second hop: still one wait
g.stop("https://us.experteer.com/career/view-jobs/1");
assert.strictEqual(g.ua, CHROME, "Chrome again once the site's page has loaded");
assert.strictEqual(g.sets, before + 1);
// a window the site opened straight onto Google's sign-in keeps the app's own name
const pop = fakeWc(); ident.apply(pop, "https://accounts.google.com/o/oauth2/auth"); assert.strictEqual(pop.ua, ELECTRON);
// the app's own load straight onto Google's page carries the app's own name, a site page Chrome's
const w2 = fakeWc(); const raw = []; w2.loadURL = (u, o) => { raw.push([u, o && o.userAgent]); }; ident.apply(w2);
w2.loadURL("https://accounts.google.com/"); w2.loadURL("https://jobs.lever.co/x");
assert.deepStrictEqual(raw, [["https://accounts.google.com/", ELECTRON], ["https://jobs.lever.co/x", CHROME]]);
assert.strictEqual(w2.ua, CHROME);
console.log("ok");

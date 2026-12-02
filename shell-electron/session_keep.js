// Stay signed in to job sites across app restarts (the owner, 2026-12-02).
//
// Why: Workday (and many other sites) keep a sign-in in SESSION cookies, cookies with no expiry
// date. Chromium drops those when the app quits, so every restart signed the person out of U.S.
// Bank's Workday. Chrome keeps them only when "Continue where you left off" is on: its cookie
// store then writes session cookies to disk too (SQLitePersistentCookieStore with
// restore_old_session_cookies), encrypted with the OS key (Keychain "Chrome Safe Storage" on a
// Mac), and loads them back on the next start instead of deleting them. Electron has no switch for
// that, so this module does the same by hand:
//
//   * save(): the browser session's session-only cookies (never the app's own 127.0.0.1 cookie)
//     are written to ONE file in the app's user-data folder, encrypted with Electron safeStorage
//     (Keychain-backed on macOS). No encryption available, nothing is written (and an old file
//     is deleted): a sign-in is never kept in plain text.
//   * restore(): at start, before the pane loads anything, they are set back into the same
//     session with their domain, path, Secure, HttpOnly and SameSite as the site set them, and
//     still without an expiry (they stay session cookies).
//   * no expiry of our own (the owner, 2026-12-02: "why should it ever expire"): like Chrome, a
//     kept cookie lives until the person signs out (the site deletes its cookie, or Settings' "Sign
//     out of all job sites") or the site itself replaces or deletes it; the file mirrors the
//     session's own cookies. A restored session the site no longer honours shows its sign-in page,
//     and the saved sign-in (signin_vault.js) signs the person back in.
//   * watch(): every cookie change saves again a moment later (and every few minutes as a
//     backstop), so a crash loses little, and a site's sign-out (it deletes its cookie) leaves the
//     file too. clearAll() is Settings' "Sign out of all job sites".
//
// Pure apart from the injected cookies API, safeStorage and fs: tests/js/test_remember_signins.js
// drives it with fakes.
"use strict";

const fsDefault = require("fs");
const pathMod = require("path");

const SAVE_DEBOUNCE_MS = 2000;
const BACKSTOP_MS = 5 * 60 * 1000;
const APP_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

const bareDomain = (d) => String(d || "").replace(/^\./, "").toLowerCase();
// A cookie with no expiry date (Electron: session true, no expirationDate)
const isSessionCookie = (c) => !!c && (c.session === true || c.expirationDate == null);
const isAppHost = (c, extra) => {
  const h = bareDomain(c && c.domain);
  return APP_HOSTS.has(h) || !!(extra && extra.has(h));
};
const keyOf = (c) => [bareDomain(c.domain), c.path || "/", c.name, c.hostOnly ? 1 : 0].join("|");

// The fields kept for one cookie: what cookies.set needs to put it back as it was.
function pickFields(c) {
  return { name: String(c.name), value: String(c.value == null ? "" : c.value), domain: String(c.domain || ""),
           hostOnly: !!c.hostOnly, path: String(c.path || "/"), secure: !!c.secure, httpOnly: !!c.httpOnly,
           sameSite: c.sameSite || "unspecified" };
}

// cookies.set details for a kept cookie. A host-only cookie gets no domain (so __Host- cookies
// stay valid); a domain cookie keeps its leading-dot domain. No expirationDate: a session cookie.
function setDetails(c) {
  const host = bareDomain(c.domain);
  const d = { url: (c.secure ? "https://" : "http://") + host + (c.path || "/"), name: c.name, value: c.value,
              path: c.path || "/", secure: !!c.secure, httpOnly: !!c.httpOnly };
  if (!c.hostOnly && c.domain) d.domain = c.domain;
  if (c.sameSite && c.sameSite !== "unspecified") d.sameSite = c.sameSite;
  return d;
}

// The entries to keep: exactly the live session cookies (a cookie the site replaced keeps its new
// value, one it deleted is gone), each with when it was first kept, for information only.
function merge(prev, live, now, skip) {
  const before = new Map((prev || []).map((e) => [keyOf(e.c), e]));
  const out = [];
  for (const c of live || []) {
    if (!isSessionCookie(c) || isAppHost(c, skip) || !c.name) continue;
    const f = pickFields(c);
    const old = before.get(keyOf(f));
    const first = old && old.c.value === f.value ? Number(old.first) || now : now;
    out.push({ c: f, first });
  }
  return out;
}

// o: { cookies (Electron Cookies), safe (safeStorage), file, fs?, now?, skipHosts?, log? }
function createSessionKeep(o) {
  const fs = o.fs || fsDefault;
  const now = o.now || Date.now;
  const skip = new Set((o.skipHosts || []).map((h) => String(h).toLowerCase()));
  const log = o.log || (() => {});
  let entries = [];
  let ready = false;          // nothing is saved before restore() ran (an early save would wipe the file)
  let timer = null, backstop = null, saving = null, again = false;

  const available = () => { try { return !!o.safe && o.safe.isEncryptionAvailable(); } catch (e) { return false; } };
  const remove = () => { try { fs.unlinkSync(o.file); } catch (e) { /* none */ } };

  function read() {
    if (!available()) return [];
    let raw = null;
    try { raw = fs.readFileSync(o.file); } catch (e) { return []; }
    try {
      const d = JSON.parse(o.safe.decryptString(Buffer.from(raw)));
      return Array.isArray(d && d.cookies) ? d.cookies : [];
    } catch (e) { log("session keep: the saved sign-ins could not be read"); return []; }
  }
  function write(list) {
    if (!available()) { remove(); return false; }
    if (!list.length) { remove(); return true; }
    const blob = o.safe.encryptString(JSON.stringify({ v: 1, cookies: list }));
    const tmp = o.file + ".tmp";
    try { fs.mkdirSync(pathMod.dirname(o.file), { recursive: true }); } catch (e) { /* there */ }
    fs.writeFileSync(tmp, blob, { mode: 0o600 });
    fs.renameSync(tmp, o.file);
    return true;
  }

  async function restore() {
    const list = read().filter((e) => e && e.c && e.c.name && !isAppHost(e.c, skip));
    let n = 0;
    for (const e of list) {
      try { await o.cookies.set(setDetails(e.c)); n++; } catch (err) { /* a cookie the site no longer takes */ }
    }
    entries = list;
    ready = true;
    log("session keep: restored " + n + " session cookie(s)");
    return n;
  }

  async function saveNow() {
    if (!ready) return 0;
    const live = await o.cookies.get({});
    entries = merge(entries, live, now(), skip);
    write(entries);
    return entries.length;
  }
  // one save at a time; a change during a save saves once more after it
  function save() {
    if (saving) { again = true; return saving; }
    saving = saveNow().catch(() => 0).finally(() => {
      saving = null;
      if (again) { again = false; save(); }
    });
    return saving;
  }
  function soon() {
    if (!ready) return;
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_DEBOUNCE_MS);
    if (timer.unref) timer.unref();
  }
  function watch() {
    if (o.cookies.on) {
      o.cookies.on("changed", (_e, cookie, _cause, removed) => {
        if (!cookie || isAppHost(cookie, skip)) return;
        // a session cookie came or went, or a kept one was removed (a sign-out)
        if (isSessionCookie(cookie) || removed) soon();
      });
    }
    backstop = setInterval(save, BACKSTOP_MS);
    if (backstop.unref) backstop.unref();
  }
  function stop() { clearTimeout(timer); clearInterval(backstop); }

  // "Sign out of all job sites": every web cookie of the session (session and persistent alike,
  // never the app's own) and the file. Returns the sites' origins, for the caller to clear their
  // page storage too.
  async function clearAll() {
    const all = await o.cookies.get({});
    const origins = new Set();
    for (const c of all) {
      if (isAppHost(c, skip)) continue;
      const host = bareDomain(c.domain);
      const url = (c.secure ? "https://" : "http://") + host + (c.path || "/");
      origins.add("https://" + host);
      try { await o.cookies.remove(url, c.name); } catch (e) { /* gone */ }
    }
    entries = [];
    remove();
    return [...origins];
  }

  return { restore, save, watch, stop, clearAll, available, read, ready: () => ready, size: () => entries.length };
}

module.exports = { createSessionKeep, merge, setDetails, pickFields, isSessionCookie, APP_HOSTS };

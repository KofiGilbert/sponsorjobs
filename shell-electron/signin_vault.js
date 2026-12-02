// Saved job-site sign-ins, kept like a browser's password manager (the owner, 2026-12-02).
//
// The person signs in on a job site in the Browser pane; the app offers once to save it; next time
// Autofill meets that site's sign-in wall it signs in for them (signin_auto.js). What is kept:
//
//   ONE file in the app's user-data folder, the whole of it encrypted with Electron safeStorage
//   (Keychain-backed on macOS). Inside: { v, sites: { host: { username, password_enc, site,
//   saved_at, last_used } }, never: [host] }, where password_enc is the password encrypted once
//   more on its own, so the Settings list can be read without ever decrypting a password.
//
// Never in plain text on disk; never sent to the engine, the broker, the model, a log, telemetry or
// the memory files. Without encryption (safeStorage.isEncryptionAvailable() false) nothing is
// saved and the offer is never made.
//
// Pure apart from the injected safeStorage and fs: tests/js/test_remember_signins.js drives it.
"use strict";

const fsDefault = require("fs");
const pathMod = require("path");

const MAX_USER = 320;
const MAX_PASS = 512;

// One key per sign-in: the site's host, lower case, without "www."
function hostKey(h) {
  let s = String(h || "").trim().toLowerCase();
  if (/^https?:\/\//.test(s)) { try { s = new URL(s).hostname; } catch (e) { return ""; } }
  s = s.replace(/^www\./, "").replace(/\.$/, "");
  return /^[a-z0-9.-]+$/.test(s) && s.includes(".") ? s : "";
}

// o: { safe (safeStorage), file, fs?, now? }
function createVault(o) {
  const fs = o.fs || fsDefault;
  const now = o.now || Date.now;
  const available = () => { try { return !!o.safe && o.safe.isEncryptionAvailable(); } catch (e) { return false; } };
  const empty = () => ({ v: 1, sites: {}, never: [] });

  function load() {
    if (!available()) return empty();
    let raw = null;
    try { raw = fs.readFileSync(o.file); } catch (e) { return empty(); }
    try {
      const d = JSON.parse(o.safe.decryptString(Buffer.from(raw)));
      return { v: 1, sites: d && typeof d.sites === "object" && d.sites ? d.sites : {}, never: Array.isArray(d && d.never) ? d.never : [] };
    } catch (e) { return empty(); }
  }
  function store(d) {
    if (!available()) return false;
    const tmp = o.file + ".tmp";
    try { fs.mkdirSync(pathMod.dirname(o.file), { recursive: true }); } catch (e) { /* there */ }
    fs.writeFileSync(tmp, o.safe.encryptString(JSON.stringify(d)), { mode: 0o600 });
    fs.renameSync(tmp, o.file);
    return true;
  }

  // What Settings shows: never a password.
  function list() {
    const d = load();
    return Object.keys(d.sites).sort().map((host) => {
      const e = d.sites[host] || {};
      return { host, site: String(e.site || ""), username: String(e.username || ""),
               saved_at: Number(e.saved_at) || 0, last_used: Number(e.last_used) || 0 };
    });
  }
  const has = (host) => { const k = hostKey(host); return !!k && !!load().sites[k]; };
  // The sign-in itself, for the shell's sign-in only (signin_auto.js): {username, password, site}
  function get(host) {
    const k = hostKey(host);
    if (!k) return null;
    const e = load().sites[k];
    if (!e || !e.password_enc) return null;
    try {
      return { username: String(e.username || ""), password: o.safe.decryptString(Buffer.from(String(e.password_enc), "base64")),
               site: String(e.site || "") };
    } catch (err) { return null; }
  }
  // the same username and password as saved? (so a sign-in already saved is not offered again)
  function same(host, username, password) {
    const g = get(host);
    return !!g && g.username === String(username || "") && g.password === String(password || "");
  }
  function save(host, c) {
    const k = hostKey(host);
    const u = String((c && c.username) || "").trim(), p = String((c && c.password) || "");
    if (!k || !u || !p || u.length > MAX_USER || p.length > MAX_PASS || !available()) return false;
    const d = load();
    const old = d.sites[k] || {};
    d.sites[k] = { username: u, password_enc: o.safe.encryptString(p).toString("base64"),
                   site: String((c && c.site) || old.site || "").slice(0, 120), saved_at: now(), last_used: Number(old.last_used) || 0 };
    d.never = d.never.filter((h) => h !== k);
    return store(d);
  }
  function remove(host) {
    const k = hostKey(host);
    const d = load();
    if (!k || !d.sites[k]) return false;
    delete d.sites[k];
    return store(d);
  }
  function never(host) {
    const k = hostKey(host);
    if (!k || !available()) return false;
    const d = load();
    if (!d.never.includes(k)) d.never.push(k);
    return store(d);
  }
  const isNever = (host) => { const k = hostKey(host); return !!k && load().never.includes(k); };
  function touch(host) {
    const k = hostKey(host);
    const d = load();
    if (!k || !d.sites[k]) return false;
    d.sites[k].last_used = now();
    return store(d);
  }
  function siteOf(host) { const k = hostKey(host); const e = k ? load().sites[k] : null; return e ? String(e.site || "") : ""; }

  return { available, list, has, get, same, save, remove, never, isNever, touch, siteOf };
}

module.exports = { createVault, hostKey, MAX_USER, MAX_PASS };

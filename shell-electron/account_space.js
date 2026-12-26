// One private profile per account (2026-12-25, with ui/account_space.py).
//
// The shell keeps things about the person too: cookies and page storage of the job sites in the
// Browser, the sign-ins saved for them (signin_vault.js), kept sessions (session_keep.js), the app
// page's own storage, and logs. Each account has its own.
//
// Electron's userData folder is therefore moved, before anything reads it, to
// <userData>/accounts/<key>, where <key> is the account folder the engine has open. EVERYTHING the
// shell or Chromium stores follows, including anything added later. The key is read from
// <userData>/account.json, the one state file the engine writes when the account changes
// (TAILOR_ACCOUNT_STATE); the engine then exits with RESTART_CODE and the whole app restarts, so
// nothing in this process's memory reaches the next account either.
"use strict";

const fsDefault = require("fs");
const path = require("path");
const crypto = require("crypto");

const RESTART_CODE = 75;                    // ui/account_space.py RESTART_CODE
const STATE = "account.json";
const ACCOUNTS = "accounts";
const KEY_RE = /^[0-9a-f]{24}$/;
const validKey = (k) => typeof k === "string" && KEY_RE.test(k);

function readState(fs, file) {
  try { const d = JSON.parse(fs.readFileSync(file, "utf8")); return d && typeof d === "object" ? d : {}; } catch (e) { return {}; }
}
function writeState(fs, file, d) {
  const tmp = file + "." + crypto.randomBytes(6).toString("hex") + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(d), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Call first thing, before app "ready" and before anything asks for a path. -> {key, stateFile, base}
function open({ app, fs = fsDefault, env = process.env }) {
  const base = app.getPath("userData");
  let logs = "";
  try { logs = app.getPath("logs"); } catch (e) { logs = ""; }
  // A copy started with its own profile (a test beside the installed app) keeps its logs there too:
  // the system's log folder is one per app name, so it would take over the installed app's logs.
  if (app.commandLine && app.commandLine.hasSwitch("user-data-dir")) {
    logs = path.join(base, "logs");
    fs.mkdirSync(logs, { recursive: true, mode: 0o700 });
  }
  const stateFile = env.TAILOR_ACCOUNT_STATE || path.join(base, STATE);
  fs.mkdirSync(path.join(base, ACCOUNTS), { recursive: true, mode: 0o700 });
  let d = readState(fs, stateFile);
  let key = d.active;
  const first = !validKey(key);
  if (first) {
    key = crypto.randomBytes(12).toString("hex");
    d = { v: 1, ...d, active: key };
    writeState(fs, stateFile, d);
  }
  const home = path.join(base, ACCOUNTS, key);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  if (first) {
    // the layout before this: the one profile moves into the account that is open now
    for (const name of fs.readdirSync(base)) {
      if (name === STATE || name === ACCOUNTS || path.join(base, name) === logs || name.startsWith("Singleton") || name.endsWith(".tmp")) continue;
      try { fs.renameSync(path.join(base, name), path.join(home, name)); } catch (e) { /* never read from there again */ }
    }
  }
  // erased accounts: their whole profile and logs go
  for (const k of Array.isArray(d.erased) ? d.erased : []) {
    if (!validKey(k) || k === key) continue;
    for (const dir of [path.join(base, ACCOUNTS, k), logs && path.join(logs, ACCOUNTS, k)]) {
      if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* tried again at the next start */ } }
    }
  }
  app.setPath("userData", home);
  try { app.setPath("sessionData", home); } catch (e) { /* follows userData */ }
  try { app.setPath("crashDumps", path.join(home, "Crashpad")); } catch (e) { /* keeps its own */ }
  if (logs) {
    const own = path.join(logs, ACCOUNTS, key);
    try {
      fs.mkdirSync(own, { recursive: true, mode: 0o700 });
      if (first) {
        for (const name of fs.readdirSync(logs)) {
          if (/\.log(\.\d+)?$/.test(name)) { try { fs.renameSync(path.join(logs, name), path.join(own, name)); } catch (e) { /* stays */ } }
        }
      }
      app.setPath("logs", own);
    } catch (e) { /* logs stay where they were */ }
  }
  return { key, stateFile, base };
}

// The options app.relaunch needs: an AppImage runs from a mount that is gone once the app quits, so
// the image itself is started again.
function relaunchOptions(env = process.env, argv = process.argv) {
  return env.APPIMAGE ? { execPath: env.APPIMAGE, args: argv.slice(1) } : { args: argv.slice(1) };
}

module.exports = { open, relaunchOptions, validKey, RESTART_CODE };

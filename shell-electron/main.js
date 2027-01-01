/* SponsorJobs' Electron shell (the Cursor-style architecture, chosen 2026-07-16).
 *
 * What it owns:
 *  - the Python engine as a child process (spawned only if 127.0.0.1:57000 is not
 *    already serving, so dev servers are reused; the WHOLE process tree is killed on
 *    quit -- the five-orphan-servers lesson from the Amazon case study, baked in)
 *  - the app window (loads the local Flask UI)
 *  - the in-app browser pane: a native WebContentsView laid over the area the web UI
 *    reserves for it. Clicks on external links anywhere in the app (including inside
 *    the embedded CV-preview PDF, which routes them through /api/open) open HERE, so
 *    the app window is never carried away -- and the pane is CDP-debuggable, which is
 *    the assisted-apply takeover hook (agent fills, the person watches and clicks).
 */
const paneView = require("./pane_view");
const orbView = require("./orb_view");
const tourShieldMod = require("./tour_shield");
const { app, BrowserWindow, WebContentsView, crashReporter, dialog, ipcMain, session, net, nativeTheme, shell, Notification, powerMonitor, screen, safeStorage } = require("electron");
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
// First of all: everything this app stores goes into the open account's own profile
// (account_space.js), before any module or Chromium asks where that is.
const accountSpace = require("./account_space");
const accountHome = accountSpace.open({ app });
const frames = require("./frames");
const pageWorld = require("./page_world");
const fillBudget = require("./fill_budget");
const fillRunMod = require("./fill_run");
const paneGuard = require("./pane_guard");
const { isNewPage, pageMessage, wallMessage } = require("./pagewatch");
const { createAgent } = require("./agent");
const uploads = require("./uploads");
const { isSupportMailto, isSupportGmailCompose, isDraftMailto, isDraftGmailCompose } = require("./links");
const originGuard = require("./origin_guard");
const jobIdentity = require("./job_identity");
const popupPolicy = require("./popup_policy");
const windowFit = require("./window_fit");
const leavePolicy = require("./leave_policy");
const browserIdentity = require("./browser_identity");
const dropUpload = require("./drop_upload");
const ownTarget = require("./own_target");            // real presses and keys: the page's own controls only
const paneIo = (wc) => ({ js: (e) => wc.executeJavaScript(e, true), send: (m, p) => wc.debugger.sendCommand(m, p) });
const sessionKeepMod = require("./session_keep");
const signinVault = require("./signin_vault");
const signinAuto = require("./signin_auto");
const crashWatch = require("./crash_watch");

// Crash reports (crash_watch.js, 2026-12-23): Crashpad minidumps kept on this computer, the shell's
// and the engine's logs in small rotating files, and a report sent to our own server only when the
// person presses "Send report" at the next launch. Started first, so a crash at startup is caught.
const crash = crashWatch.create({ app, crashReporter });
crash.start();
process.on("uncaughtException", (err) => { console.error("[shell] uncaught error:", err); });
process.on("unhandledRejection", (err) => { console.error("[shell] unhandled rejection:", err); });

// TAILOR_PORT / TAILOR_CDP_PORT let the dev app (dev-start.sh) run beside the installed app, which
// owns 57000. The installed app never sets them.
const PORT = Number(process.env.TAILOR_PORT) || 57000;
const SERVER = `http://127.0.0.1:${PORT}`;
// The remote-debugging port is for development (9223 by default, or TAILOR_CDP_PORT). A packaged
// build opens none unless TAILOR_CDP_PORT is set explicitly (origin_guard.debugPort).
const CDP_PORT = originGuard.debugPort({ isPackaged: app.isPackaged, env: process.env });
// A fresh random token each launch: handed to the engine this shell spawns and set as an
// HttpOnly, SameSite=Strict cookie on the app window, so only this app can use the engine
// (ui/app.py _session_gate). The shell's own requests send it as a header. TAILOR_SESSION_TOKEN
// lets a test that starts the engine itself share one token with the shell.
const SESSION_TOKEN = process.env.TAILOR_SESSION_TOKEN || crypto.randomBytes(32).toString("hex");
const SESSION_HEADER = { "X-Tailor-Session": SESSION_TOKEN };
// The STATIC job feed (docs/feed.md): a scheduled GitHub Action crawls and uploads the list + JD
// shards to Cloudflare R2; the engine downloads the slim list hourly and filters locally, so every
// user sees the fresh, sponsor-tagged board with no server to keep alive. It is read ONLY through
// the broker's locked route, <broker>/v1/feed (docs/feed.md "The locked route"): the engine sends
// its account token, so only SponsorJobs installs can read our crawl. Override with TAILOR_FEED_URL
// or JOBS_FEED_URL (e.g. a staging broker).
const DEFAULT_BROKER = "https://api.sponsorjobs.ai";
const feedUrl = (broker) => process.env.TAILOR_FEED_URL || `${broker.replace(/\/+$/, "")}/v1/feed`;
// A fixed CDP port for dev tooling (e2e scripts) to attach to the pane; none in a release build.
if (CDP_PORT) app.commandLine.appendSwitch("remote-debugging-port", CDP_PORT);
// Every IPC handler below answers only the app's own page (origin_guard.guardIpc).
originGuard.guardIpc(ipcMain, SERVER, (channel) => console.warn("[shell] refused IPC from another page:", channel));

let win = null;
let pane = null;           // WebContentsView for the in-app browser
const paneMedia = originGuard.paneMediaGrant();   // the one call-room origin the app opened in the pane
let paneOpen = false;
let paneBounds = null;     // last bounds reported by the renderer's slot element
let pyChild = null;        // the Python engine, when this shell spawned it
let brokerChild = null;    // the managed-AI broker (dev only; hosted in production)

// Tiny per-machine preferences file for the shell (window state). Not user data.
const PREFS_PATH = () => path.join(app.getPath("userData"), "shell-prefs.json");
function readPrefs() {
  try { return JSON.parse(fs.readFileSync(PREFS_PATH(), "utf8")) || {}; } catch (e) { return {}; }
}
function writePrefs(p) {
  try { fs.writeFileSync(PREFS_PATH(), JSON.stringify(p)); } catch (e) { /* best effort */ }
}

function ping(url, bare) {
  return new Promise((resolve) => {
    // The session token goes to this app's engine only, never to the broker or anything else.
    const headers = !bare && originGuard.sameOrigin(url, SERVER) ? SESSION_HEADER : {};
    const req = http.get(url, { headers }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on("error", () => resolve(false));
    req.setTimeout(2000, () => { req.destroy(); resolve(false); });
  });
}

function resolvePython() {
  /* Find an interpreter that can actually run the engine.
   *
   * Spawning a bare "python" is wrong on two counts: on macOS and most Linux distros the
   * name is `python3` and `python` does not exist at all, and even where it does exist it
   * is the SYSTEM interpreter, which has none of the engine's dependencies. The repo venv
   * is the only one guaranteed to have Flask installed, so it is tried first. A failure
   * here is silent and baffling -- the shell just sits on "engine did not come up" -- so
   * it is worth being explicit rather than hoping PATH is friendly.
   */
  const venvBin = process.platform === "win32"
    ? path.join(__dirname, "..", ".venv", "Scripts", "python.exe")
    : path.join(__dirname, "..", ".venv", "bin", "python");
  const candidates = [process.env.TAILOR_PYTHON, venvBin,
                      process.platform === "win32" ? "python" : "python3", "python"];
  for (const candidate of candidates) {
    if (!candidate) continue;
    // Bare names are resolved by PATH at spawn time; only absolute paths are checkable here.
    if (!path.isAbsolute(candidate)) return candidate;
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch (e) { /* try the next candidate */ }
  }
  return "python3";
}

// Is the program on the engine port THIS launch's engine? It must answer a fresh random
// challenge with HMAC-SHA256(session token, "sj-engine:" + challenge), which only an engine
// started with this launch's token can. Asked without the session header, so a program that took
// the port first never sees the token, and the window is never handed to it.
function proveEngine() {
  return new Promise((resolve) => {
    const n = crypto.randomBytes(24).toString("hex");
    const want = crypto.createHmac("sha256", SESSION_TOKEN).update("sj-engine:" + n).digest("hex");
    const req = http.get(SERVER + "/api/session/proof?n=" + n, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { if (body.length < 4096) body += c; });
      res.on("end", () => {
        let got = "";
        try { got = String((JSON.parse(body) || {}).proof || ""); } catch (e) { got = ""; }
        resolve(res.statusCode === 200 && got.length === want.length
                && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want)));
      });
    });
    req.on("error", () => resolve(false));
    req.setTimeout(2000, () => { req.destroy(); resolve(false); });
  });
}

// What the start-up error box says (plain words; the details are logged).
const START_IN_USE = "SponsorJobs may already be open. Quit it or restart your computer, then open SponsorJobs again.";
const START_AGAIN = "Open it again. If it happens again, send us the report it offers.";
function startError(detail, userText) {
  const e = new Error(detail);
  e.userText = userText;
  return e;
}

async function ensureServer() {
  if (await ping(SERVER + "/", true)) {
    // Something already answers on the engine port. A dev checkout reuses it. An installed app
    // first checks it can actually serve the UI: on 2026-10-06 an engine left running from a
    // deleted checkout answered "/" but 404'd every stylesheet, and the installed app attached to
    // it and showed a bare, unstyled page.
    if (!app.isPackaged || await ping(SERVER + "/static/styles.css", true)) {
      // An engine started by another launch holds a different session token, and would refuse
      // every request from this window. An installed app attaches only to an engine that proves
      // it holds this launch's token; a dev checkout may reuse one it started itself.
      if (app.isPackaged ? await proveEngine() : await ping(SERVER + "/api/lock/status")) return;
      throw startError(`another copy already holds 127.0.0.1:${PORT}`, START_IN_USE);
    }
    throw startError(`a program that is not working holds 127.0.0.1:${PORT} (an old engine?)`, START_IN_USE);
  }
  const env = { ...process.env, TAILOR_SERVER_ONLY: "1", TAILOR_SESSION_TOKEN: SESSION_TOKEN,
                // one folder per account, and who restarts whom when it changes (account_space.js)
                TAILOR_ACCOUNT_STATE: accountHome.stateFile, TAILOR_SHELL_RESTARTS: "1" };
  if (app.isPackaged) {
    // The official installer is the "SponsorJobs" edition: AI runs on the company service, so
    // nobody needs a key (docs/editions in memory: decided 2026-10-07). Running from source is
    // the open-source Community edition, bring-your-own-key.
    env.TAILOR_EDITION = env.TAILOR_EDITION || "official";
    env.TAILOR_BROKER_URL = env.TAILOR_BROKER_URL || DEFAULT_BROKER;
    delete env.SJ_EYES_DIRECT;                        // Maud's eyes go through the broker only
  }
  // Pull the jobs board from the static feed (fresh, high-volume) unless the user pointed us
  // elsewhere. This is what turns "82 stale local roles" into the full central feed. The feed is
  // on the broker the engine holds an account with (the token is sent only to that origin). A run
  // on the local dev broker (http://127.0.0.1, no feed route) gets no feed and uses its local
  // crawl, as the Community edition does.
  const feed = process.env.JOBS_FEED_URL
    || (/^https:\/\//.test(env.TAILOR_BROKER_URL || "") ? feedUrl(env.TAILOR_BROKER_URL) : process.env.TAILOR_FEED_URL);
  if (feed) env.JOBS_FEED_URL = feed;
  // macOS keeps every large block the engine frees in a per-process cache, and that cache counts
  // against the app's memory: reading the job descriptions left ~250 MB of freed blocks parked
  // there (measured 2026-10-21). Off, a freed block goes straight back to the system. Other
  // platforms ignore the variable.
  if (process.platform === "darwin" && env.MallocLargeCache === undefined) env.MallocLargeCache = "0";
  // The resume chat runs as one agent across uploads, GitHub, Projects and the quiz
  // (agent/resume_chat.py). On for everyone who runs the app; set TAILOR_CHAT_AGENT=0 to fall
  // back to the older chat. Tests and the bare engine keep it off unless they set it.
  env.TAILOR_CHAT_AGENT = env.TAILOR_CHAT_AGENT || "1";
  delete env.RESUME_AGENT_DEV;                        // real model only (CLAUDE.md 13)
  delete env.RESUME_AGENT_FAKE_LLM;
  // the engine's output goes to engine.log as it is written (crash_watch.js), not when a buffer fills
  env.PYTHONUNBUFFERED = "1";
  engineEnv = env;
  await startEngine();
}

// The engine process this launch started, and how to start it again (engine restarts once after a
// crash; onEngineGone). Its stdout and stderr go to engine.log (crash_watch.js pipeEngine); before
// 2026-12-23 they went nowhere, and a crash left nothing to read.
let engineEnv = null;
let engineUp = false;         // true once the engine proved itself; an exit after that is a crash
let engineRestarts = 0;
let quitting = false;
function spawnEngine() {
  const env = engineEnv;
  let child;
  if (app.isPackaged) {
    // Installed app: the engine is the PyInstaller sidecar shipped in resources/engine
    // (see the electron-builder extraResources config). One installer, one app.
    const engine = path.join(process.resourcesPath, "engine",
                             process.platform === "win32" ? "SponsorJobs.exe" : "SponsorJobs");
    child = spawn(engine, [], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  } else {
    child = spawn(resolvePython(), ["-m", "ui.app"], {
      cwd: path.join(__dirname, ".."),
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
  crash.pipeEngine(child);
  child.on("error", (err) => console.error("[engine] could not start:", err && err.message));
  child.on("exit", (code, signal) => {
    console.warn(`[engine] stopped (exit ${code}${signal ? ", signal " + signal : ""})`);
    if (child !== pyChild || quitting) return;
    if (code === accountSpace.RESTART_CODE) { restartForAccount(); return; }
    if (!engineUp) return;
    engineUp = false;
    onEngineGone(code, signal);
  });
  pyChild = child;
  return child;
}

// The account changed (sign in, sign out, delete, erase): the engine named the next account's folder
// and ended. The whole app starts again in that account's profile, so no cookie, page, cache or
// variable of the previous one is left. TAILOR_NO_RELAUNCH: a test starts the next run itself.
function restartForAccount() {
  if (quitting) return;
  console.log("[shell] the account changed: starting again");
  if (win && !win.isDestroyed()) win.hide();
  if (process.env.TAILOR_NO_RELAUNCH !== "1") app.relaunch(accountSpace.relaunchOptions());
  app.quit();
}

async function startEngine() {
  const child = spawnEngine();
  for (let i = 0; i < 60; i++) {
    if (await proveEngine()) { engineUp = true; return; }   // the engine this launch started, nothing else
    if (child.exitCode !== null || child.signalCode !== null) {
      crash.record("engine", `did not start (exit ${child.exitCode}${child.signalCode ? ", " + child.signalCode : ""})`);
      throw startError(`engine exited while starting (exit ${child.exitCode})`, START_AGAIN);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  crash.record("engine", "did not start in time");
  throw startError("engine did not come up on " + SERVER, START_AGAIN);
}

// The engine stopped while the app was running. Start it once more and reload the window, so the
// person keeps working; a second stop in the same run ends the app with a clear message instead of
// a window that silently does nothing. Either way the next launch offers to send a report.
async function onEngineGone(code, signal) {
  crash.record("engine", signal ? `signal ${signal}` : `exit ${code}`);
  const stop = () => {
    if (quitting) return;
    dialog.showMessageBoxSync(win && !win.isDestroyed() ? win : undefined, {
      type: "error", title: "SponsorJobs", buttons: ["Close SponsorJobs"],
      message: "SponsorJobs stopped working",
      detail: "Open it again. When it opens, you can send us a report so we can fix it.",
    });
    app.quit();
  };
  if (engineRestarts >= 1) { stop(); return; }
  engineRestarts++;
  try {
    await startEngine();
  } catch (e) { stop(); return; }
  reloadWithNotice("engine");
}

// Reload the app page after a crash and, once it is back, tell the person in one short line.
function reloadWithNotice(what) {
  if (!win || win.isDestroyed()) return;
  win.webContents.once("did-finish-load", () => {
    setTimeout(() => { if (win && !win.isDestroyed()) win.webContents.send("crash:notice", what); }, 1500);
  });
  win.loadURL(SERVER + "/").catch(() => null);
}

// Auto mode ("I'm away", docs/apply-agent.md section 26): while the agent works through the
// queue the pane is kept OUT OF VIEW. It still exists at a real size (the sites lay out, real
// clicks land), parked past the window's left edge, and the page is told it is closed, so the
// right panel never switches to the Browser tab and nothing takes the focus.
let paneQuiet = false;
function setPaneQuiet(on) {
  on = !!on;
  if (on === paneQuiet) return;
  if (on) {
    // the run takes the pane: a teardown armed by an earlier close is called off
    clearTimeout(paneReap);
    paneReap = null;
    // The person's own page in the Browser tab is never taken over: a quiet run starts only when
    // the pane is closed (agent:batch refuses otherwise).
    paneQuiet = true;
  } else {
    dropQuietDebugger();
    paneQuiet = false;
    // The hidden page is closed (and reaped a minute later, like any closed pane). A job left at
    // Ready to send keeps its place on the record: Send fills it again and submits (agent.send).
    if (pane) { disarmSuccessWatch("agent"); disarmPageWatch(); closePane(); return; }
  }
  layoutPane();
  pushPaneState();
}

function paneState() {
  const wc = pane && pane.webContents;
  if (paneQuiet) return { open: false, url: "", title: "", canGoBack: false, canGoForward: false };
  return {
    open: paneOpen,
    url: wc ? wc.getURL() : "",
    title: wc ? wc.getTitle() : "",
    canGoBack: wc ? wc.navigationHistory.canGoBack() : false,
    canGoForward: wc ? wc.navigationHistory.canGoForward() : false,
  };
}

function pushPaneState() {
  if (win && !win.isDestroyed()) win.webContents.send("pane:state", paneState());
}

// The pane at the slot's bounds while it is open and the slot has a size (CSS pixels from the
// page, scaled to window points by the app's zoom, panegeom.js); parked out of sight in a quiet
// run; else no size. Each time it comes into view, any device-size override a quiet run left on
// the page is cleared, so a visible pane always lays out to its own size (pane_view.js).
const paneSync = paneView.createPaneSync({
  setBounds: (rect) => { if (pane) pane.setBounds(rect); },
  setVisible: (v) => { if (pane) pane.setVisible(!!v); if (tourShield) tourShield.layout(); },
  onShown: () => paneShown(),
});
// (2026-12-23, the owner) the tour holds the app: while the page says so (tour:lock, renewed every
// 2 s, ui/static/tour_lock.js), a clear layer over the Browser pane takes the person's clicks there
// (the tour's practice form, Jobs step); the tour's own fill drives the pane over the DevTools
// protocol and passes. tour_shield.js.
let tourShield = null;
function ensureTourShield() {
  if (!tourShield && win && !win.isDestroyed()) {
    tourShield = tourShieldMod.createTourShield({
      win, WebContentsView,
      pane: () => {
        if (!pane || paneQuiet || pane.webContents.isDestroyed()) return null;
        let visible = false, bounds = null;
        try { visible = pane.getVisible(); bounds = pane.getBounds(); } catch (e) { return null; }
        return { open: paneOpen, visible, bounds };
      },
      raiseOrb: () => { if (orb) orb.raise(); },
    });
  }
  return tourShield;
}
function layoutPane() {
  if (!pane || !win || win.isDestroyed()) return;
  paneSync.layout({ open: paneOpen, quiet: paneQuiet, slot: paneBounds, zoom: win.webContents.getZoomFactor() });
}
function paneShown() {
  const wc = pane && pane.webContents;
  if (!wc || wc.isDestroyed()) return;
  try { if (wc.debugger.isAttached()) focusEmulation.show(wc.debugger, { always: true }).catch(() => {}); } catch (e) { /* gone */ }
}

// What site pages are told about the browser (browser_identity.js): built once from Electron's own.
let _identity = null;
function siteIdentity() {
  if (!_identity) _identity = browserIdentity.create({ electronUa: app.userAgentFallback, chromeVersion: process.versions.chrome });
  return _identity;
}

function ensurePane() {
  if (pane) return pane;
  // pane_preload.js: notices the person signing in on a job site (saved sign-ins, 2026-12-02).
  // It runs in its own isolated world and gives the site nothing.
  pane = new WebContentsView({ webPreferences: Object.assign({ preload: path.join(__dirname, "pane_preload.js") }, browserIdentity.sitePrefs()) });
  try { pane.setBackgroundColor("#ffffff"); } catch { /* older Electron: its default */ }   // no black frame before a page draws
  win.contentView.addChildView(pane);
  if (tourShield) tourShield.raise();       // (2026-12-23) the tour's clear layer over it, while held
  if (orb) orb.raise();                     // the Orb stays above the pane (orb_view.js)
  const wc = pane.webContents;
  // (2026-12-11, the owner) sites see Chrome's user agent, not "Electron" (Hyatt refused the app's
  // browser by name); Google's sign-in page keeps the app's own (browser_identity.js)
  siteIdentity().apply(wc);
  // Everything the app runs in the pane runs in the app's own world (page_world.js): the site's
  // scripts share the DOM with it, never its globals.
  pageWorld.bind(wc);
  orbChatKeys(wc);                          // Cmd/Ctrl+J on the site opens the Orb's mini chat
  // A window the site opens (popup_policy.js, 2026-11-26): only http(s) is followed. Over an
  // application the person is filling (Dropbox, Google Drive, "Apply with ..."), it opens as a
  // small window of its own so the half-filled form stays in the pane; a window the app's own
  // click opened is never followed; anything else loads in the pane, as before.
  // The person's own last click or key in the pane: an account or payment page the site opens
  // goes to their browser only right after one (popupPolicy.decide), a few times a minute at most.
  let personInputAt = 0;
  const externalAt = [];
  wc.on("input-event", (_e, ie) => {
    if (ie && /^(mouseDown|rawKeyDown|keyDown|gestureTap|touchStart)$/.test(ie.type)) personInputAt = Date.now();
  });
  // (2026-12-12, Walmart) A page that asks "Leave site?" before it unloads (beforeunload) kept the
  // pane on it with no word: Electron cancels the navigation unless someone allows it.
  // (2026-12-14) The ask holds the whole app, and it sat behind other windows twice, so the app
  // looked frozen: only a move the person just made asks, with the window in front (leave_policy.js).
  wc.on("will-prevent-unload", (e) => {
    const act = leavePolicy.decide({ appDriving: appDriving(), sincePersonInput: Date.now() - personInputAt });
    if (act === "leave") { console.log("[pane] the page asked to stay; it moves on (" + (appDriving() ? "the app is filling" : "the site moved by itself") + ")"); e.preventDefault(); return; }
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); app.focus({ steal: true }); }
    const pick = dialog.showMessageBoxSync(win, { type: "question", buttons: ["Leave", "Stay"], defaultId: 0, cancelId: 1,
                                                  message: "Leave this page?", detail: "Changes you made may not be saved." });
    if (pick === 0) e.preventDefault();
  });
  wc.setWindowOpenHandler(({ url }) => {
    const now = Date.now();
    while (externalAt.length && now - externalAt[0] > 60000) externalAt.shift();
    // (2026-12-14, The Home Depot) the link the agent's own click just pressed, on the job page
    const link = _appLink && now - _appLink.at < APP_LINK_MS && popupPolicy.sameLink(url, _appLink.href) ? _appLink : null;
    const act = popupPolicy.decide({ valid: originGuard.pageMayOpen(url, SERVER, wc.getURL()), idp: popupPolicy.idpOf(url), ownBrowser: opensInOwnBrowser(url),
                                     appDriving: appDriving(), formHeld: !!_appCtx && !paneQuiet,
                                     appLink: !!link, jobStage: !!(link && link.jobStage), linkedin: popupPolicy.isLinkedIn(url),
                                     gesture: now - personInputAt < popupPolicy.GESTURE_MS, externalRecent: externalAt.length });
    if (act !== "deny" || originGuard.originOf(url)) sentDetect.signal({ kind: "popup", url });   // a window the site opens after Submit
    if (act === "external" && /^https?:$/.test(new URL(url).protocol)) { externalAt.push(now); shell.openExternal(url); return { action: "deny" }; }
    if (act === "deny") return { action: "deny" };
    if (act === "child") {
      siteSaid({ kind: "popup", recordId: _appCtx ? _appCtx.recordId : null });
      return { action: "allow", overrideBrowserWindowOptions: popupPolicy.childOptions(win) };
    }
    if (link) { _appLink = null; console.log("[pane] the app's own Apply link opened a new tab: loaded in the pane"); }
    wc.loadURL(url);
    return { action: "deny" };
  });
  // the site's own window: it never opens more windows, never leaves the web, never runs our code
  wc.on("did-create-window", (child, details) => {
    try {
      const cwc = child.webContents;
      siteIdentity().apply(cwc, details && details.url);   // a window the site opened reports as the pane does
      cwc.setWindowOpenHandler(({ url }) => { if (originGuard.pageMayOpen(url, SERVER, "") && !opensInOwnBrowser(url)) cwc.loadURL(url); return { action: "deny" }; });
      // never the app's own address, never anything but the web
      const stay = (e, url) => { if (!originGuard.pageMayOpen(url, SERVER, "")) e.preventDefault(); };
      cwc.on("will-navigate", stay);
      cwc.on("will-redirect", stay);
      cwc.on("will-frame-navigate", (e) => { if (!e.isMainFrame && originGuard.isEngine(e.url, SERVER)) e.preventDefault(); });
    } catch (e) { /* the window closed at once */ }
  });
  // (2026-11-26, audit case 35) every page the pane reaches: another job lets the application go
  wc.on("did-navigate", (_e, url) => { forgetWalk(url); paneNavigated(wc, url); needsPageLeft(wc, url); });
  wc.on("did-navigate", (_e, url) => paneMedia.navigated(url));   // the call room's media ends when the pane leaves it
  wc.on("did-navigate-in-page", (_e, url, isMainFrame) => { if (isMainFrame !== false) { paneNavigated(wc, url); needsPageLeft(wc, url); } });
  for (const ev of ["did-navigate", "did-navigate-in-page", "page-title-updated", "did-finish-load"]) {
    wc.on(ev, pushPaneState);
  }
  // A page in the pane that heads back to our own app URL (a checkout or sign-in that ended
  // there): don't load the app INSIDE the pane -- close it and tell the main window the outcome
  // so it continues cleanly there. Google sign-in runs in the person's own browser and finishes
  // on the engine's callback page; a sign-in token arriving in the pane is never passed on.
  const send = (channel, data) => { if (win && !win.isDestroyed()) win.webContents.send(channel, data); };
  const onReturn = (e, url) => {
    if (!originGuard.sameOrigin(url, SERVER)) return;
    const co = /[?&]checkout=(success|cancel)\b/.exec(url);
    if (co) { e.preventDefault(); closePane(); send("checkout:return", co[1]); return; }
    if (/[#&]token=|[?&]account=/.test(url)) { e.preventDefault(); closePane(); send("signin:return", { error: "signin_failed" }); return; }
    const gerr = /[#&]error=([a-z_]+)/.exec(url);   // #error=cancelled | #error=signin_failed
    if (gerr) { e.preventDefault(); closePane(); send("signin:return", { error: gerr[1] }); return; }
    if (/[?&]signin=error\b/.test(url)) { e.preventDefault(); closePane(); send("signin:return", { error: "signin_failed" }); }
  };
  // a page in the pane never opens the app's own address: not by a link, a redirect or a frame
  // (a document the app itself showed there may move to another one)
  const keepOut = (e, url) => { if (originGuard.isEngine(url, SERVER) && !originGuard.pageMayOpen(url, SERVER, wc.getURL())) e.preventDefault(); };
  wc.on("will-navigate", (e, url) => { onReturn(e, url); keepOut(e, url); });
  wc.on("will-redirect", (e, url) => { onReturn(e, url); keepOut(e, url); });
  wc.on("will-frame-navigate", (e) => { if (!e.isMainFrame) keepOut(e, e.url); });
  // (2026-12-06, Kofi) the page going to a sign-in service (Google Careers' Apply, a site's "Sign in
  // with Google" route) loads here like any page: the person signs in in the app. The apply agent
  // never types there (agent.js idpName: it stops and hands the sign-in to the person).
  // a navigation may hand the page to a new process: what it is told about itself is sent again
  wc.on("did-navigate", () => {
    try { if (wc.debugger.isAttached()) focusEmulation.apply(wc.debugger, { quiet: isQuietPane(wc), log: emulationLog }); } catch (e) { /* gone */ }
  });
  return pane;
}

// Account, API-key and payment pages open in the person's OWN browser, never the pane (the
// list and the reasons: popup_policy.js OWN_BROWSER_HOSTS).
const opensInOwnBrowser = popupPolicy.opensInOwnBrowser;

// (2026-12-01, ZipRecruiter) A job site's "Continue with Google" (Apple, Microsoft) opens nowhere:
// the bar says Google refuses its sign-in inside apps and offers the email form or the job in
// the person's own browser. The app's own sign-ins (opensInOwnBrowser) are untouched.
const ssoGuard = popupPolicy.ssoGuard({
  openExternal: (url) => shell.openExternal(url),
  paneUrl: () => (pane && !pane.webContents.isDestroyed() ? pane.webContents.getURL() : ""),
  // ``form``: whether the page held is an application form (it may have an email way in) or a
  // job page whose Apply goes straight to the sign-in (Google Careers: no other way in)
  say: ({ provider }) => {
    const recordId = _appCtx ? _appCtx.recordId : null;
    const wc = pane && !pane.webContents.isDestroyed() ? pane.webContents : null;
    const ask = wc ? wc.executeJavaScript("(() => { const T = window.TailorAutofill; return T && T.applicationForm ? !!T.applicationForm() : true; })()", true).catch(() => true) : Promise.resolve(true);
    ask.then((form) => siteSaid({ kind: "sso", provider, recordId, form: form !== false }));
  },
});

// ``fromAgent``: the apply agent opening a page for its own run. Anything else is the person
// (a link, the address bar, a Fill button), and takes the browser back from a quiet Auto run.
function openInPane(url, fromAgent) {
  if (typeof url !== "string" || !/^https?:/i.test(url)) return;
  if (!originGuard.paneMayOpen(url, SERVER)) return;    // the engine's API and app page never load here
  if (!fromAgent) takePaneBack();
  if (opensInOwnBrowser(url)) { shell.openExternal(url); return; }
  clearTimeout(paneReap);
  paneReap = null;
  ensurePane();
  paneOpen = true;
  if (fromAgent) holdQuietDebugger();                    // a quiet run: the page gets its focus and size before it loads
  pane.webContents.loadURL(url);
  layoutPane();
  pushPaneState();
}

// A closed pane is hidden at once, and its page is torn down a minute later: a hidden job site
// (Workday, iCIMS, ...) kept its whole renderer process, often several hundred MB, alive and
// running for the rest of the session (2026-10-21, 8 GB laptops). The minute keeps a quick
// close-and-reopen exactly as before; the next open after that starts a fresh pane.
const PANE_REAP_MS = 60 * 1000;
let paneReap = null;

function closePane() {
  releaseGuideFrames();
  stopTopFrameSubmitWatch();
  paneOpen = false;
  layoutPane();
  pushPaneState();
  clearTimeout(paneReap);
  paneReap = setTimeout(destroyPane, PANE_REAP_MS);
}

// Never a pane a run is using (pane_guard.js): a quiet run's pane is not "open", and a run
// resumed on the same page never re-opened it, so a reaper armed by an earlier close used to
// destroy the pane under the running agent (2026-11-18). It is asked again a minute later.
function paneInUse() {
  let busy = false;
  try { busy = typeof agent !== "undefined" && !!agent && agent.busy(); } catch (e) { busy = false; }
  return paneQuiet || busy;
}
function destroyPane() {
  clearTimeout(paneReap);
  paneReap = null;
  if (!pane || paneOpen) return;
  if (!paneGuard.mayReap({ hasPane: !!pane, open: paneOpen, quiet: paneQuiet, busy: paneInUse() })) {
    paneReap = setTimeout(destroyPane, PANE_REAP_MS);
    if (paneReap.unref) paneReap.unref();
    return;
  }
  disarmSuccessWatch();
  disarmPageWatch();
  const p = pane;
  pane = null;
  paneMedia.clear();
  paneSync.reset();
  try { if (win && !win.isDestroyed()) win.contentView.removeChildView(p); } catch (e) { /* window gone */ }
  try { if (!p.webContents.isDestroyed()) p.webContents.close(); } catch (e) { /* already closed */ }
  pushPaneState();
}

// ------------------------------------------------------------- job-site sign-ins (2026-12-02)
// 1. Stay signed in across restarts (session_keep.js): the Browser's session-only cookies (the
//    kind Workday signs in with) are kept encrypted in the user-data folder and put back before
//    the pane loads anything. Never the app's own 127.0.0.1 cookie.
// 2. Saved sign-ins (signin_vault.js), like a browser's password manager: the person signs in on a
//    job site in the pane (pane_preload.js tells us), it worked, and the app saves it (no prompt);
//    at that site's sign-in wall Autofill then signs in for them (signin_auto.js), once, and hands
//    any captcha, code, verify-email step or wrong password to the person. The sign-in itself lives
//    only here, in the main process: never the engine, the model, the broker, a log or the page's
//    view (agent_view.js shows a password box's value as hidden).
let sessionKeep = null, vault = null;
// On Linux, safeStorage is only as strong as the desktop's keyring (GNOME Keyring / KWallet). With
// none it falls back to "basic_text", a fixed key built into Chromium, and still reports
// encryption as available. Saved sign-ins there would be as good as plain text, so on such a
// desktop the stores count encryption as unavailable and keep nothing (as macOS and Windows would
// with no keychain). Only after app ready: the backend is unknown before.
const keptSafe = {
  isEncryptionAvailable() {
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (process.platform !== "linux") return true;
    let backend = "";
    try { backend = String(safeStorage.getSelectedStorageBackend() || ""); } catch (e) { backend = ""; }
    return backend !== "" && backend !== "basic_text" && backend !== "unknown";
  },
  encryptString: (s) => safeStorage.encryptString(s),
  decryptString: (b) => safeStorage.decryptString(b),
};
function signinStores() {
  if (vault) return;
  const dir = app.getPath("userData");
  sessionKeep = sessionKeepMod.createSessionKeep({ cookies: session.defaultSession.cookies, safe: keptSafe,
    file: path.join(dir, "job-site-sessions.bin"), log: debugLine || undefined });
  vault = signinVault.createVault({ safe: keptSafe, file: path.join(dir, "job-site-signins.bin") });
}
const hostOfUrl = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch (e) { return ""; } };

// --- 2a. the person's own sign-in, noticed in the pane: kept in memory until they answer
const SIGNIN_WATCH_MS = 3 * 60 * 1000;          // a code or a verify step may take the person a while
let _pendingSignin = null;                      // {host, username, password, at, timer, poll}
let _autoSigninWc = null;                       // the pane while the app itself is typing a saved sign-in
function wipePending() {
  const p = _pendingSignin;
  _pendingSignin = null;
  if (!p) return;
  clearTimeout(p.timer); clearInterval(p.poll);
  p.password = ""; p.username = "";
}
// (2026-12-14, The Home Depot) a link that opens a new tab, pressed in the pane (pane_preload.js
// noteLink): the window it opens at that link's own address, on the job page, loads in the pane
// (popup_policy.decide, appLink), whoever pressed it; the main frame of the pane only.
ipcMain.onFrom("pane:link", (event) => !!pane && !pane.webContents.isDestroyed() && event.sender === pane.webContents
  && (!event.senderFrame || !event.senderFrame.parent), (event, d) => {
  if (!d || typeof d !== "object" || typeof d.href !== "string" || !popupPolicy.linkFollowable(d.href)) return;
  _appLink = { href: d.href.slice(0, 2048), jobStage: d.jobStage === true, at: Date.now() };
});
ipcMain.onFrom("signins:attempt", (event) => !!pane && !pane.webContents.isDestroyed() && event.sender === pane.webContents
  && (!event.senderFrame || !event.senderFrame.parent), (event, d) => {
  if (!d || typeof d !== "object" || _autoSigninWc === event.sender) return;
  signinStores();
  const username = String(d.username || "").trim(), password = String(d.password || "");
  const url = (event.senderFrame && event.senderFrame.url) || pane.webContents.getURL() || "";
  const host = signinVault.hostKey(hostOfUrl(url));
  if (!host || !username || !password || username.length > signinVault.MAX_USER || password.length > signinVault.MAX_PASS) return;
  if (!/^https:/i.test(url)) return;                    // a sign-in sent over plain http is never kept
  if (!vault.available()) return;
  wipePending();
  const p = { host, username, password, at: Date.now(), timer: null, poll: null };
  _pendingSignin = p;
  p.timer = setTimeout(() => { if (_pendingSignin === p) wipePending(); }, SIGNIN_WATCH_MS);
  watchSigninResult(event.sender, p);
});
// Did it work? No password box, no code or verify step, twice in a row, on the same site.
function watchSigninResult(wc, p) {
  let gone = 0, busy = false;
  p.poll = setInterval(async () => {
    if (busy || _pendingSignin !== p) return;
    if (!pane || pane.webContents !== wc || wc.isDestroyed()) { wipePending(); return; }
    busy = true;
    try {
      const s = await fillKeys.capped(wc.executeJavaScript(signinAuto.STATE_JS, true).catch(() => null), 3000);
      const v = signinAuto.verdict(s && s !== fillKeys.TIMED_OUT ? s : null, []);
      const here = signinVault.hostKey(hostOfUrl(wc.getURL() || ""));
      const sameSite = here === p.host || (here && here.split(".").slice(-2).join(".") === p.host.split(".").slice(-2).join("."));
      gone = v === "gone" && sameSite ? gone + 1 : 0;
      if (gone >= 2) { clearInterval(p.poll); signinWorked(p); }
    } finally { busy = false; }
  }, 1200);
}
// (2026-12-02, the owner: "I don't think we need to ask, just save it") a sign-in that worked is
// saved by itself, with no prompt and no line (like the answers the app learns); a changed password
// replaces the saved one. Settings > Applying lists them with Remove. The company the app knows for
// the application on the page names it there and in any line (never the host when it is known).
function signinWorked(p) {
  signinStores();
  if (_pendingSignin !== p) return;
  _signinTries.delete(p.host);                 // their own sign-in: the next wall may try the saved one again
  if (vault.same(p.host, p.username, p.password)) { vault.touch(p.host); wipePending(); return; }
  const ok = vault.save(p.host, { username: p.username, password: p.password, site: companyNow() || vault.siteOf(p.host) });
  if (debugLine) debugLine("sign-in on " + p.host + (ok ? " saved" : " not saved (no encryption)"));
  wipePending();
}
// The company of the application in the pane (Autofill and the agent are told it), else "".
const _companyOf = new Map();                  // record id -> company name
function noteCompany(recordId, company) {
  const c = String(company || "").trim();
  if (recordId === undefined || recordId === null || recordId === "" || !c) return;
  _companyOf.set(String(recordId), c.slice(0, 120));
}
function companyNow() {
  const ctx = _appCtx || _lastCtx;
  return ctx && ctx.recordId != null ? _companyOf.get(String(ctx.recordId)) || "" : "";
}
// Settings: the list (never a password), Remove, and "Sign out of all job sites"
ipcMain.handle("signins:list", () => {
  signinStores();
  return { available: vault.available(), items: vault.list() };
});
ipcMain.handle("signins:remove", (_e, host) => { signinStores(); return { ok: vault.remove(host) }; });
ipcMain.handle("signins:sign-out-all", async () => {
  signinStores();
  let origins = [];
  try { origins = await sessionKeep.clearAll(); } catch (e) { origins = []; }
  // the sites' own page storage too (a sign-in some sites keep there); never the app's own
  for (const origin of origins) {
    try { await session.defaultSession.clearStorageData({ origin, storages: ["localstorage", "indexdb", "serviceworkers", "cachestorage", "websql"] }); } catch (e) { /* fine */ }
  }
  try { await session.defaultSession.cookies.flushStore(); } catch (e) { /* fine */ }
  _signinTries.clear();
  if (pane && !pane.webContents.isDestroyed() && /^https?:/i.test(pane.webContents.getURL() || "")) { try { pane.webContents.reload(); } catch (e) { /* gone */ } }
  return { ok: true, sites: origins.length };
});

// After a saved sign-in went through: the site's next page loaded and drawn.
async function afterSavedSignin(wc) {
  try { if (pane && pane.webContents === wc) await waitPaneLoad(8000); } catch (e) { /* gone */ }
  await new Promise((r) => setTimeout(r, 800));
}
// --- 2b. at a sign-in wall: the saved sign-in, once. -> null (none saved, or tried a moment ago
// and it worked: the wall is the person's), or {ok, why, site, again}
const SIGNIN_TRY_MS = 10 * 60 * 1000;
const _signinTries = new Map();                 // host -> {at, ok, why, site}
async function savedSignin(wc, url) {
  signinStores();
  const host = signinVault.hostKey(hostOfUrl(url || (wc && wc.getURL()) || ""));
  if (!wc || wc.isDestroyed() || !host || !vault.available() || !vault.has(host)) return null;
  const last = _signinTries.get(host);
  if (last && Date.now() - last.at < SIGNIN_TRY_MS) return last.ok ? null : Object.assign({}, last, { again: true });
  const cred = vault.get(host);
  if (!cred) return null;
  const release = acquireDebugger(wc);
  if (!release) return null;
  _autoSigninWc = wc;
  let r = null;
  // typed only while the pane is still on the site the sign-in was saved for
  const onHost = () => !wc.isDestroyed() && signinVault.hostKey(hostOfUrl(wc.getURL() || "")) === host;
  try { r = await signinAuto.signIn(inputDriver(wc), cred, { log: debugLine || undefined, onHost }); }
  catch (e) { r = { ok: false, why: "typing" }; }
  finally { release(); _autoSigninWc = null; cred.password = ""; }
  const site = cred.site || "";
  if (debugLine) debugLine("saved sign-in on " + host + ": " + (r.ok ? "signed in" : r.why));
  // no sign-in form to fill (a verify-email page, a chooser): nothing was typed; the wall is the
  // person's, as before, and the next real sign-in form may still be tried
  if (!r.ok && r.why === "no-form") return null;
  _signinTries.set(host, { at: Date.now(), ok: !!r.ok, why: r.why || "", site, host });
  if (r.ok) vault.touch(host);
  return { ok: !!r.ok, why: r.why || "", site, host };
}

async function createWindow() {
  // Open in macOS native full screen, like Word: the window fills the display and the menu bar
  // hides until the pointer reaches the top edge (Kofi, 2026-10-09). Native full screen (not a
  // kiosk) so the green button, Mission Control and Cmd+Ctrl+F all behave as on any Mac app, and
  // the person can leave it. Remembered per machine: leaving full screen once sticks.
  const prefs = readPrefs();
  // (2026-12-17, Kofi on Windows: the app covered the whole screen with no minimize or close and
  // could only be left with Alt+Tab and a forced quit) Full screen and the hidden title bar are the
  // Mac's Word-like look; Windows and Linux have no traffic lights or green button to get out of
  // either. There the window keeps its normal title bar (minimize, maximize, close) and opens
  // maximized the first time, then as the person left it.
  const isMac = process.platform === "darwin";
  const startFullscreen = isMac && prefs.fullscreen !== false;
  // (2026-12-16) the last size and place, fitted inside the screen's usable area (window_fit.js):
  // a fixed 1560 x 980 put the window's bottom under the Dock on a 1440 x 900 screen.
  const primary = screen.getPrimaryDisplay();
  const areas = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea);
  const startBounds = windowFit.fit(prefs.bounds, areas);
  win = new BrowserWindow({
    ...startBounds,
    minWidth: windowFit.MIN.width,
    minHeight: windowFit.MIN.height,
    fullscreen: startFullscreen,
    // (2026-12-17, Kofi: the green button showed "+" and never went full screen) an explicit
    // `fullscreen: false` makes Electron disable the full-screen button on macOS, so after leaving
    // full screen once the window could never return. Keep the button working either way.
    fullscreenable: true,
    // No grey title bar, like Word: the traffic lights float over the top of the rail and the
    // page runs to the window's edge. In native full screen they hide altogether. The rail's
    // top strip is marked draggable in CSS (`-webkit-app-region: drag`) so the window can
    // still be moved when it is not full screen.
    ...(isMac ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 16 } } : {}),
    // The window and taskbar icon on Windows and Linux (the Mac takes the app bundle's).
    ...(isMac ? {} : { icon: path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "ui", "static"),
                                       process.platform === "win32" ? "icon.ico" : "icon.png") }),
    backgroundColor: "#111111",
    title: "SponsorJobs",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      // The live interview's timekeeper runs on a one-second timer in this page; a throttled
      // background window would deliver its notes to the interviewer late.
      backgroundThrottling: false,
      // (2026-12-20) Maud's recorded tour lines play from this page (and only here), with no click
      // first: the welcome comes on its own, and the tour's buttons are pressed in Maud's own view
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  win.setMenuBarVisibility(false);
  orbChatKeys(win.webContents);             // where the keys were, for the Orb's mini chat to give back
  win.on("leave-full-screen", () => writePrefs({ ...readPrefs(), fullscreen: false }));
  win.on("enter-full-screen", () => writePrefs({ ...readPrefs(), fullscreen: true }));
  if (!startFullscreen && (prefs.maximized || (!isMac && prefs.maximized === undefined))) win.maximize();
  // remember the size and place the person leaves it at (not full screen's, which fills the display)
  let boundsTimer = null;
  const keepBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!win || win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return;
      const maximized = win.isMaximized();
      writePrefs({ ...readPrefs(), maximized, ...(maximized ? {} : { bounds: win.getBounds() }) });
    }, 400);
  };
  for (const ev of ["resize", "move", "maximize", "unmaximize"]) win.on(ev, keepBounds);

  // Camera + mic: Round 1 (the recorded screen) and Round 2 (the live call engine) both run in
  // the app window on its own origin, and a Tavus frame there uses its exact host. In the pane,
  // only the call room the app window itself opened there (paneMedia), while the pane is still
  // on that exact origin; job sites and any other Daily room get nothing (originGuard.mediaAllowed).
  const fromAppWindow = (wc) => !!(wc && win && !win.isDestroyed() && wc === win.webContents);
  const fromPaneView = (wc) => !!(wc && pane && !pane.webContents.isDestroyed() && wc === pane.webContents);
  const wcUrl = (wc) => (wc && wc.getURL && wc.getURL()) || "";
  const mediaAsk = (wc, permission, url) => originGuard.mediaAllowed({
    permission, fromAppWindow: fromAppWindow(wc), url, server: SERVER,
    fromPane: fromPaneView(wc), paneTop: fromPaneView(wc) ? wcUrl(wc) : "", paneOrigin: paneMedia.origin() });
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(mediaAsk(wc, permission, (details && details.requestingUrl) || wcUrl(wc)));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin, details) => {
    return mediaAsk(wc, permission, origin || (details && details.requestingUrl) || wcUrl(wc));
  });

  // Any /api/open?u=... request from the app window (the resume preview's rerouted links) opens
  // the pane instead of the system browser: cancel the request, keep the app where it is. The
  // same request from anything else (a page in the pane) is cancelled and does nothing.
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: [SERVER + "/api/open*"] },
    (details, callback) => {
      try {
        const fromApp = !!(win && !win.isDestroyed() && details.webContentsId === win.webContents.id);
        const u = new URL(details.url).searchParams.get("u");
        if (u && fromApp) setImmediate(() => openInPane(u));
      } catch (e) { /* fall through: cancel regardless */ }
      callback({ cancel: true });
    });

  // Links the app page opens in a new window stay in-app: http(s) pages (the app's own files,
  // such as a resume PDF, included) open in the pane, which has no preload. No child window is
  // ever created, so nothing else gets the app's bridge; any other scheme is dropped.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSupportMailto(url) || isSupportGmailCompose(url) || isDraftMailto(url) || isDraftGmailCompose(url)) { shell.openExternal(url); return { action: "deny" }; }
    if (originGuard.originOf(url)) openInPane(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    // (2026-12-11) the Tracker's drafts too: a mailto: or Gmail compose to one address (links.js)
    if (isSupportMailto(url) || isSupportGmailCompose(url) || isDraftMailto(url) || isDraftGmailCompose(url)) { e.preventDefault(); shell.openExternal(url); return; }
    if (!originGuard.sameOrigin(url, SERVER)) { e.preventDefault(); openInPane(url); return; }
    // /api/open?u=... is a REROUTE INSTRUCTION, not a page to visit. It is same-origin,
    // so the check above lets it through, the main frame commits the navigation, and the
    // webRequest handler above then cancels it -- stranding the window on
    // chrome-error://chromewebdata with no sidebar, no browser bar and no way back
    // (exactly the "carried away" failure this shell exists to prevent). Intercept it
    // here, before the frame commits, and hand the target to the pane.
    if (isOpenReroute(url)) {
      e.preventDefault();
      try {
        const u = new URL(url).searchParams.get("u");
        if (u) openInPane(u);
      } catch (err) { /* malformed reroute: stay put rather than navigate */ }
    }
  });

  // The page crashed (out of memory, a renderer bug): reload it and say so in one line, instead
  // of leaving a blank window. Noted for a report at the next launch (crash_watch.js). Three in a
  // minute means reloading does not help: the app says so and closes, rather than looping.
  const pageCrashes = [];
  win.webContents.on("render-process-gone", (_e, details) => {
    const reason = (details && details.reason) || "gone";
    console.error(`[shell] the app page stopped (${reason}, exit ${details && details.exitCode})`);
    if (reason === "clean-exit" || quitting) return;
    crash.record("renderer", reason);
    const t = Date.now();
    pageCrashes.push(t);
    while (pageCrashes.length && t - pageCrashes[0] > 60_000) pageCrashes.shift();
    if (pageCrashes.length >= 3) {
      dialog.showMessageBoxSync({ type: "error", title: "SponsorJobs", buttons: ["Close SponsorJobs"],
        message: "SponsorJobs stopped working",
        detail: "Open it again. When it opens, you can send us a report so we can fix it." });
      app.quit();
      return;
    }
    reloadWithNotice("page");
  });

  // Belt and braces: if the app frame ever does land on an error page, put it back.
  // A blank window with no chrome gives the person no way to recover on their own.
  win.webContents.on("did-fail-load", (e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;         // -3 = aborted, normal on redirects
    if (originGuard.sameOrigin(url, SERVER) && !isOpenReroute(url)) return;
    win.loadURL(SERVER + "/");
  });

  win.on("resize", () => { layoutPane(); if (orb) orb.layout(); });
  win.webContents.on("zoom-changed", () => setTimeout(() => { layoutPane(); if (orb) orb.layout(); }, 50));
  // Hide the Orb only while the app page itself navigates (a reload). "did-start-loading" also
  // fired for frames inside the page (the resume's PDF preview), and the page never re-sent
  // "visible" (it dedupes), so the Orb vanished after every build (2026-12-01).
  win.webContents.on("did-start-navigation", (e, url, inPlace, isMain) => {
    const main = e && typeof e.isMainFrame === "boolean" ? e.isMainFrame : isMain;
    const same = e && typeof e.isSameDocument === "boolean" ? e.isSameDocument : inPlace;
    if (main && !same && orb) orb.set({ visible: false });
    if (main && !same && tourShield) tourShield.lock(false);   // (2026-12-23) a reloaded page asks again
  });
  // The session cookie goes in before the app page loads, so its first request already has it.
  await session.defaultSession.cookies.set(originGuard.sessionCookie(SERVER, PORT, SESSION_TOKEN));
  await win.loadURL(SERVER + "/");
}

// The engine's /api/open?u=... address on this app's origin (the resume preview's rerouted links).
function isOpenReroute(url) {
  if (!originGuard.sameOrigin(url, SERVER)) return false;
  try { return new URL(url).pathname === "/api/open"; } catch (e) { return false; }
}

// ------------------------------------------------------------- assisted fill
// The drawer version of the extension's assisted apply: inject the SHARED fill
// engine (extension/autofill_core.js) into the pane and run it with the person's
// saved payload. Fill-only, empty fields only, never the submit click (§7).
const FILLED_CSS =
  ".tailor-filled{outline:2px solid #12b76a !important;" +
  "background-color:#ecfdf3 !important;" +
  "transition:outline-color .4s ease, background-color .4s ease;}";

let _coreSource = null;
function autofillCore() {
  if (_coreSource) return _coreSource;
  const p = app.isPackaged
    ? path.join(process.resourcesPath, "autofill_core.js")
    : path.join(__dirname, "..", "extension", "autofill_core.js");
  // the engine gets the key for its console lines to the shell (page_world.js said)
  _coreSource = pageWorld.engineSource(fs.readFileSync(p, "utf8"));
  return _coreSource;
}

// The apply agent's page serializer and in-page actions (extension/agent_view.js), injected
// into the pane the same way as the fill engine.
let _agentViewSource = null;
function agentViewSource() {
  if (_agentViewSource) return _agentViewSource;
  const p = app.isPackaged
    ? path.join(process.resourcesPath, "agent_view.js")
    : path.join(__dirname, "..", "extension", "agent_view.js");
  _agentViewSource = fs.readFileSync(p, "utf8");
  return _agentViewSource;
}

// The visible pointer over the pane while Autofill or the agent works (extension/pointer_overlay.js).
let _pointerSource = null;
function pointerSource() {
  if (_pointerSource) return _pointerSource;
  const p = app.isPackaged
    ? path.join(process.resourcesPath, "pointer_overlay.js")
    : path.join(__dirname, "..", "extension", "pointer_overlay.js");
  try { _pointerSource = fs.readFileSync(p, "utf8"); } catch (e) { _pointerSource = ""; }
  return _pointerSource;
}
// The drawn pointer beside the resume box (its visible area: the file input itself is often hidden).
const POINT_UPLOAD_JS = `(() => { const P = window.TailorPointer, T = window.TailorAutofill; if (!P || !T || !T.resumeInput) return false;
  let el = T.resumeInput(); for (let i = 0; el && i < 5; i++) { const b = el.getBoundingClientRect();
    if (b.width > 20 && b.height > 10) return P.at(el, "Uploading resume"); el = el.parentElement; } return false; })()`;
async function pointerOn(wc) {
  const src = pointerSource();
  if (!src || !wc || wc.isDestroyed()) return false;
  try { await wc.executeJavaScript(src, true); return true; } catch (e) { return false; }
}
function pointerOff(wc) {
  if (!wc || wc.isDestroyed()) return;
  wc.executeJavaScript("window.TailorPointer && window.TailorPointer.hide()", true).catch(() => null);
}

function getApp(path) {
  return net.fetch(SERVER + path, { headers: { "X-Tailor-Extension": "1", ...SESSION_HEADER } })
    .then((r) => (r.ok ? r.json() : null)).catch(() => null);
}

function fetchAutofillPayload(recordId, sample) {
  // Same trust position as the extension's background worker: local shell code
  // talking to the local engine, so it sends the guarded-route header. The payload
  // carries the fill-recipe table too (also served at /api/autofill/recipes), and with a
  // record the work history of that application's resume (for Workday's My Experience).
  // (2026-12-20) the tour's practice form: the tour's sample person, John Doe, never the person's own
  const q = sample ? "?sample=tour"
    : recordId !== undefined && recordId !== null && recordId !== "" ? "?record_id=" + encodeURIComponent(recordId) : "";
  return net.fetch(SERVER + "/api/profile/autofill" + q,
                   { headers: { "X-Tailor-Extension": "1", ...SESSION_HEADER } })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
}

function postApp(path, body) {
  return net.fetch(SERVER + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Tailor-Extension": "1", ...SESSION_HEADER },
    body: JSON.stringify(body || {}),
  }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
}

// After a fill, watch the pane for evidence that the PERSON sent the application (they submit in
// their own time). Every kind of evidence goes to ONE detector (sent_detect.js), which combines
// them and announces the send once per record: the recipe's success marker or the model reading
// the changed page (top page or any frame), the site's own form post seen on the network after the
// person's own Submit click, the filled form going blank after that click, a window the site
// opens. One watch at a time, re-armed by every fill, dropped after 30 minutes or when the pane
// closes; leaving with no evidence asks the person once, "Did you send it?".
// ------------------------------------------------- the application the Browser holds (case 35)
// After an Autofill the pane holds ONE application: its record and the pages it was filled on
// (job_identity.js). Every page the pane reaches is checked against them, never while the app is
// filling or the agent runs. Another job lets the application go: the multi-page watch stops (it
// would fill the new job for the old record), the sent watch stops (a send there is not the old
// card's; the person is asked about the old one only when they had pressed its Submit), and the
// app is told, so Autofill there goes through the "any job opened in the Browser" path. Coming
// back to the same job gives the application back.
let _appCtx = null;                   // {recordId, anchor}
let _lastCtx = null;                  // the one let go, for a way back
let _fillBusy = 0;
let _lastFillEnd = 0;                  // when the app's last fill of a page ended (ms)
function appDriving() { return _fillBusy > 0 || agent.busy(); }
function siteSaid(info) {
  if (!paneQuiet && win && !win.isDestroyed()) win.webContents.send("assist:site-said", info || {});
}
function noteFilled(recordId, url, form) {
  const rid = recordId === undefined || recordId === "" ? null : recordId;
  if (!/^https?:/i.test(url || "")) return;
  if (!_appCtx || String(_appCtx.recordId) !== String(rid)) _appCtx = { recordId: rid, anchor: jobIdentity.createAnchor() };
  _appCtx.anchor.add(url, { form: form !== false });
  _lastCtx = null;
}
function paneNavigated(wc, url) {
  if (paneQuiet || appDriving() || !pane || pane.webContents !== wc) return;
  const st = sentDetect.shared().state();
  const afterSubmit = !!(st && st.clickAt && Date.now() - st.clickAt <= sentDetect.CLICK_WINDOW_MS);
  if (_appCtx) {
    const c = _appCtx.anchor.check(url, { afterSubmit });
    if (c.same) return;
    const gone = _appCtx;
    _appCtx = null;
    _lastCtx = gone;
    disarmPageWatch();
    const clicked = !!(st && st.clicked && !st.fired);
    if (clicked) disarmSuccessWatch("left-site");             // they pressed its Submit: asked once
    else { disarmSuccessWatch(); sentDetect.shared().leave("moved-on"); }
    siteSaid({ kind: "left", recordId: gone.recordId, url, why: c.why, clicked });   // the old line never stays
    return;
  }
  if (_lastCtx && _lastCtx.recordId != null) {
    const c = _lastCtx.anchor.check(url, {});
    if (c.same && /^(same job id|same application)$/.test(c.why)) {
      _appCtx = _lastCtx;
      _lastCtx = null;
      siteSaid({ kind: "back", recordId: _appCtx.recordId, url });
    }
  }
}
ipcMain.handle("pane:same-job", (_e, a, b) => jobIdentity.sameJob(String(a || ""), String(b || "")));
// (2026-12-03, Capital One: the builder's Apply opened capitalonecareers.com, its Apply led to
// Workday, and Autofill there offered to tailor a resume) the application the pane is on, as the
// shell's chain of pages says (the record's job page and every page it handed off to: its Apply
// link, a redirect, a window it opened)
ipcMain.handle("pane:app-ctx", () => ({ recordId: _appCtx ? _appCtx.recordId : null,
                                        url: pane && !pane.webContents.isDestroyed() ? pane.webContents.getURL() || "" : "" }));

let _successWatch = null;
function armSuccessWatch(wc, startUrl, recordId) {
  disarmSuccessWatch();
  const started = Date.now();
  sentDetect.shared().arm({ recordId: recordId || null, startUrl, fillUrl: wc.getURL() || "" });
  // When the markers say nothing, the model reads the changed page (applied_watch.js).
  const model = appliedWatch.createModelWatch({
    startUrl, fillUrl: wc.getURL() || "", recordId: recordId || null,
    read: () => wc.executeJavaScript(appliedWatch.PAGE_PROBE_JS, true),
    ask: (body) => postApp("/api/autofill/confirm-check", Object.assign({ evidence: [{ kind: "page-model" }] }, body)),
    // (2026-12-24) the person's own Submit press in this watch, as the click probe noted it
    pressed: () => { const s = sentDetect.shared().state(); return !!(s && s.clickAt && s.clickAt >= started - 15000); },
  });
  const check = async () => {
    const st = _successWatch;
    if (!st || st.wc !== wc || !pane || pane.webContents !== wc || wc.isDestroyed()) return;
    if (Date.now() - started > 30 * 60 * 1000) { disarmSuccessWatch("timeout"); return; }
    if (!sentDetect.shared().armed()) { disarmSuccessWatch(); return; }
    // the person's own Submit click, and whether the filled form went blank after it
    try {
      const p = await wc.executeJavaScript(sentDetect.CLICK_PROBE_JS, true);
      if (p) sentDetect.signal(Object.assign({ kind: "probe" }, p));
    } catch (e) { /* the page is changing */ }
    let hit = false;
    try {
      const has = await wc.executeJavaScript("!!window.TailorAutofill", true);
      if (!has) await wc.executeJavaScript(autofillCore(), true);
      hit = await wc.executeJavaScript("window.TailorAutofill.detectSuccess()", true);
    } catch (e) { hit = false; }
    if (_successWatch !== st) return;
    // every cross-origin frame (iCIMS, a Greenhouse form inside a careers site): its thank-you
    // marker, and the same click and blank-form probe as the top page
    const fr = hit ? { hit: false, url: "" } : await frameSuccess(wc);
    if (_successWatch !== st) return;
    if (hit || fr.hit) {
      sentDetect.signal({ kind: "page", how: "marker", frame: !hit, pageUrl: hit ? (wc.getURL() || "") : fr.url });
      return;
    }
    // (2026-12-03, Tyson Foods) while the app itself fills or finishes the form (the walk, the
    // page after Save and Continue, the agent), the page is the app's work in progress: the model
    // is not asked about it, and nothing is said about a send (the walk's next step was read as a
    // failed send: "The site did not take it yet" flashed, and after a dozen looks "Did you send
    // your application?" came up mid-run)
    if (appDriving() || (_pageWatch && _pageWatch.filling)) return;
    const v = await model.tick();
    if (_successWatch !== st) return;
    if (v && v.stop && !v.spent) { disarmSuccessWatch("left-site"); return; }
    // (2026-11-26) the page says the site did not take it, or the job closed: said plainly (never
    // while the app is at work on the form, nor right after a fill of the next step)
    if (v && v.problem && !appDriving() && !(v.problem === "error" && Date.now() - _lastFillEnd < 20000)) {
      siteSaid({ kind: v.problem, recordId: recordId || null, moved: !!(v.res && v.res.moved) });
    }
    if (v && v.applied) { sentDetect.signal({ kind: "page", how: "model", pageUrl: wc.getURL() || "", res: v.applied }); return; }
    // (2026-12-31, JPMorgan Chase on Oracle) a send without a thank-you text counts only after the
    // page was looked at with no trouble on it
    sentDetect.shared().look({ trouble: !!(v && v.problem === "error") });
  };
  const timer = setInterval(check, 2500);
  const onNav = () => { model.navigated(); setTimeout(check, 1500); };
  for (const ev of ["did-navigate", "did-navigate-in-page", "did-finish-load"]) wc.on(ev, onNav);
  _successWatch = { wc, timer, onNav, startUrl, recordId: recordId || null, net: armNetWatch(wc) };
  setTimeout(check, 300);                  // arms the click probe in the page and its frames at once
}

// The site's own form post, read from the pane's network (the Chrome DevTools Protocol, the top
// page and every out-of-process frame). Only the method, address and status are handed on, and
// the detector keeps only the host and a path shape: request bodies are never asked for
// (maxPostDataSize 0), responses are not buffered, and nothing is logged.
const NET_OPTS = { maxTotalBufferSize: 10000, maxResourceBufferSize: 1000, maxPostDataSize: 0 };
function armNetWatch(wc) {
  const release = acquireDebugger(wc);
  if (!release) return null;                              // DevTools holds the page: no network evidence
  const dbg = wc.debugger;
  const pending = new Map();
  const sessions = new Set();
  const enable = (sid) => (sid ? dbg.sendCommand("Network.enable", NET_OPTS, sid) : dbg.sendCommand("Network.enable", NET_OPTS)).catch(() => {});
  const report = (p, status) => sentDetect.signal({ kind: "network", method: p.method, url: p.url, type: p.type, status });
  const onMsg = (_e, method, params, sessionId) => {
    try {
      if (method === "Target.attachedToTarget" && params && params.targetInfo && params.targetInfo.type === "iframe") {
        if (!sessions.has(params.sessionId)) { sessions.add(params.sessionId); enable(params.sessionId); }
        return;
      }
      if (method === "Target.detachedFromTarget" && params) { sessions.delete(params.sessionId); return; }
      const key = (sessionId || "") + "|" + (params && params.requestId);
      if (method === "Network.requestWillBeSent") {
        const prev = pending.get(key);
        // a redirect answers the earlier request (a classic form post: 302 or 303 to "thank you")
        if (prev && params.redirectResponse) { pending.delete(key); report(prev, params.redirectResponse.status); }
        const r = params.request || {};
        if (/^(POST|PUT|PATCH)$/i.test(r.method || "")) pending.set(key, { method: r.method, url: r.url, type: params.type || "" });
        if (pending.size > 200) pending.clear();
      } else if (method === "Network.responseReceived") {
        const p = pending.get(key);
        if (p) { pending.delete(key); report(p, params.response && params.response.status); }
      } else if (method === "Network.loadingFailed") {
        pending.delete(key);
      }
    } catch (e) { /* never in the page's way */ }
  };
  dbg.on("message", onMsg);
  enable(null);
  dbg.sendCommand("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
  const renav = () => enable(null);              // a navigation may hand the page to a new process
  wc.on("did-navigate", renav);
  return () => {
    try { dbg.removeListener("message", onMsg); } catch (e) { /* gone */ }
    try { wc.removeListener("did-navigate", renav); } catch (e) { /* gone */ }
    pending.clear();
    if (!wc.isDestroyed() && dbg.isAttached()) {
      dbg.sendCommand("Network.disable").catch(() => {});
      for (const sid of sessions) dbg.sendCommand("Network.disable", {}, sid).catch(() => {});
    }
    release();
  };
}

// The detector decided: the site took it. Marked applied in the engine with the evidence (the
// model's yes already marked it), the app told, the one shared event announced.
async function sentFired(r) {
  const st = _successWatch;
  const wc = st && st.wc && !st.wc.isDestroyed() ? st.wc : null;
  disarmSuccessWatch();
  const startUrl = r.url || (st && st.startUrl) || "";
  const pageUrl = r.pageUrl || (wc && wc.getURL()) || "";
  const evidence = (r.evidence || []).map((e) => ({ kind: e.kind, ats: e.ats || "", gone: !!e.gone }));
  let res = r.res || null;
  if (!res) {
    res = await postApp("/api/autofill/applied", { url: startUrl, page_url: pageUrl, record_id: r.recordId, evidence });
  }
  if (win && !win.isDestroyed()) {
    win.webContents.send("assist:applied", Object.assign({ url: startUrl, page_url: pageUrl, evidence: r.label || "" }, res || { ok: false }));
  }
  // A job the agent left ready or paused on this page: it leaves that state and the bar says
  // Sent (Home Depot, 2026-11-19: the bar kept "Paused, not sent" over Workday's confirmation).
  const rid = (res && res.matched && res.record_id != null) ? res.record_id : r.recordId;
  // The one shared "the site took it" event (applied_watch.js onSubmitted).
  appliedWatch.announceSubmitted({ recordId: rid == null ? null : rid, url: startUrl, pageUrl, how: r.how,
                                   matched: !!(res && res.matched),
                                   evidence: (r.evidence || []).map((e) => ({ kind: e.kind, label: e.label, confidence: e.confidence })) });
  if (rid != null) agent.sentSeen(rid, { url: startUrl, pageUrl }).catch(() => {});
}
// One CDP attachment shared by everything that needs it (file uploads, the frame fill, the frame
// success check): attached on first use, detached when the last user is done, and never torn
// down under another user's feet. If DevTools already holds the debugger, CDP is unavailable
// and each caller falls back (the person attaches the resume; frames are left to them).
// Every time it is taken, the page is told it is focused and visible, and, while a quiet run
// keeps the pane out of sight, that it is 1280 x 900 (focus_emulation.js: a parked pane's page
// measured 0 x 0, hidden and unfocused; real keys did not reach it and Workday drew its
// small-screen pickers). Sent right after attaching and again on each later use and after every
// navigation; not waited for here, and a refusal changes nothing else. Both last only while the
// debugger is attached, so a quiet run holds it for its whole length (holdQuietDebugger) and it
// is not detached under it. SJ_AGENT_DEBUG=1 says once what the page reports afterwards.
const focusEmulation = require("./focus_emulation");
const siteDialog = require("./site_dialog");
const appliedWatch = require("./applied_watch");
const sentDetect = require("./sent_detect");
sentDetect.configure({
  onFire: (r) => { sentFired(r).catch(() => {}); },
  // leaving with no evidence: the Browser bar (and the Orb's bubble over it) asks once
  onAsk: (a) => { if (!paneQuiet && win && !win.isDestroyed()) win.webContents.send("assist:ask-sent", a); },
  // (2026-11-26) the site answered the person's Submit with an error (4xx) or its own trouble (5xx)
  // (never while the app itself is at work on the form: its own steps are not the person's Submit)
  onProblem: (p) => { if (!appDriving()) siteSaid({ kind: p.kind, recordId: p.recordId, status: p.status }); },
});
const emulationLog = process.env.SJ_AGENT_DEBUG === "1" ? (line) => console.warn(line) : null;
const isQuietPane = (wc) => !!(paneQuiet && pane && pane.webContents === wc);
let _quietHold = null;                // {wc, release}: the quiet run's own hold on the debugger
function holdQuietDebugger() {
  if (!paneQuiet || !pane) return;
  const wc = pane.webContents;
  if (_quietHold && _quietHold.wc === wc) return;
  dropQuietDebugger();
  const release = acquireDebugger(wc);
  if (release) _quietHold = { wc, release };
  else if (emulationLog) emulationLog("page emulation: the debugger could not be attached (DevTools open?)");
}
// The quiet run is over, or the person takes the pane: the size override is cleared before the
// pane is shown, and the run's hold on the debugger is given back.
function dropQuietDebugger() {
  const h = _quietHold;
  _quietHold = null;
  if (!h) return;
  try { if (!h.wc.isDestroyed() && h.wc.debugger.isAttached()) focusEmulation.show(h.wc.debugger).finally(h.release); else h.release(); }
  catch (e) { try { h.release(); } catch (e2) { /* gone */ } }
}
// Before a fill in a quiet run: a page under 600 wide (0 x 0 when parked) is sized and read
// again. false = still no real size: nothing is filled on it.
async function ensureQuietViewport(wc) {
  if (!isQuietPane(wc)) return { ok: true, width: -1, applied: false };
  holdQuietDebugger();
  return focusEmulation.ensureViewport({ width: () => wc.executeJavaScript("window.innerWidth", true),
                                         dbg: wc.debugger.isAttached() ? wc.debugger : null }, { log: emulationLog });
}
const _dbgUsers = new WeakMap();      // webContents -> {n, owned}
// (2026-12-03, Mass General Brigham) the times of the app's own real input (every Input.* command
// through the pane's debugger), so the page can tell the person's keys and presses from the app's
const _appInputTimes = [];
const _inputMarked = new WeakSet();
function markAppInput() { _appInputTimes.push(Date.now()); if (_appInputTimes.length > 400) _appInputTimes.splice(0, 100); }
function appInputTimes(sinceMs) { const from = Date.now() - (sinceMs || 180000); return _appInputTimes.filter((t) => t >= from); }
// (on the debugger class itself when it can, so every debugger object of every pane is covered)
function markInputOf(dbg) {
  if (!dbg || typeof dbg.sendCommand !== "function") return;
  const proto = Object.getPrototypeOf(dbg);
  const owner = proto && Object.prototype.hasOwnProperty.call(proto, "sendCommand") ? proto : dbg;
  if (_inputMarked.has(owner)) return;
  _inputMarked.add(owner);
  const send = owner.sendCommand;
  owner.sendCommand = function (method, params, ...rest) {
    if (!/^Input\./.test(String(method || ""))) return send.call(this, method, params, ...rest);
    markAppInput();
    // (2026-12-25) the app's own press is never the person's Submit (sent_detect.js drivenAt)
    let done = null;
    try { done = sentDetect.appInput(); } catch (e) { done = null; }
    return Promise.resolve(send.call(this, method, params, ...rest)).finally(() => { markAppInput(); if (done) done(); });
  };
}
// {active, why}: the person is working on the pane's page (keys or presses of their own in the last
// 5 s, or the caret in a box they put it in). The agent never presses Next then.
async function personActive(wc, o) {
  if (!wc || wc.isDestroyed()) return { active: false, why: "" };
  try {
    const r = await wc.executeJavaScript(`(() => { const T = window.TailorAutofill;
      return T && T.personActive ? T.personActive(${JSON.stringify(appInputTimes())}, ${JSON.stringify(o || {})}) : null; })()`, true);
    return r && typeof r === "object" ? r : { active: false, why: "" };
  } catch (e) { return { active: false, why: "" }; }
}
// (2026-12-03, Mass General Brigham: a walk started on Voluntary Disclosures, the person pressed
// Save and Continue, then Submit, and the Orb was still typing on "Application Submitted") the
// page the app is working on is watched while it works: when it is gone, the work on it ends at
// once. A walk never moves the page, so any new step or address ends it; the agent moves the page
// itself, so for it only the person's own move (their press a moment before) or the site's
// confirmation page ends it. The app is told (page_gone) and the Orb puts his computer away.
const PAGE_GONE_POLL_MS = 1000;
let _pageGoneAt = 0;                 // when a page the app was working on last went
const PAGE_PROBE_JS = "window.TailorAutofill && window.TailorAutofill.pageProbe ? window.TailorAutofill.pageProbe() : null";
function pathOf(u) { try { const x = new URL(String(u || "")); return x.host + x.pathname; } catch (e) { return String(u || "").split(/[?#]/)[0]; } }
// (2026-12-24) the person's own press of a send-type button since ``since`` (ms), from the sent
// detector's press note in the page (sent_detect.js CLICK_PROBE_JS; reading it arms it)
async function pressedSince(wc, since) {
  try {
    const q = await fillKeys.capped(wc.executeJavaScript(sentDetect.CLICK_PROBE_JS, true).catch(() => null), 1500);
    if (q && typeof q === "object" && Number(q.clickAt) >= since - 1000) return true;
  } catch (e) { /* the page is changing */ }
  const s = sentDetect.shared().state();
  return !!(s && s.clickAt && s.clickAt >= since - 1000);
}
function watchWork(wc, recordId, kind) {
  const w = { gone: "", timer: null, base: null, busy: false, at: Date.now() };
  const probe = async () => {
    if (!wc || wc.isDestroyed()) return null;
    const r = await fillKeys.capped(wc.executeJavaScript(PAGE_PROBE_JS, true).catch(() => null), 1500);
    if (r === fillKeys.TIMED_OUT) return null;           // the page is busy: the next look decides
    const url = wc.getURL() || "";
    if (r && typeof r === "object") return { url, step: Number(r.step) || 0, success: !!r.success };
    return { url, step: -1, success: false };            // a new document: no engine on it yet
  };
  const end = (why) => {
    if (w.gone) return;
    w.gone = why;
    _pageGoneAt = Date.now();
    clearInterval(w.timer);
    console.log("[fill] the page is gone (" + why + "): the " + kind + " on it ends here");
    _walkRun++;                                          // a walk's calls are dropped from now on
    if (kind === "agent" && agent.busy()) agent.stop("page-gone");
    sendProgress({ record_id: recordId == null ? null : recordId, page_gone: true, submitted: why === "submitted",
                   message: why === "submitted" ? "Submitted" : "The page moved on" });
  };
  const tick = async () => {
    if (w.busy || w.gone) return;
    w.busy = true;
    try {
      const p = await probe();
      if (!p) return;
      if (!w.base) { w.base = p; pressedSince(wc, w.at).catch(() => {}); return; }   // arms the press note
      // (2026-12-24) the site's thank-you counts as "submitted" only after the person's own
      // Submit press since this work began; else it is only the page moving on
      if (p.success && (await pressedSince(wc, w.at))) { end("submitted"); return; }
      const moved = pathOf(p.url) !== pathOf(w.base.url) || (p.step > 0 && w.base.step > 0 && p.step !== w.base.step)
        || (p.step === -1 && w.base.step !== -1);        // a new document (the engine went with the old one)
      if (!moved) return;
      if (kind === "walk") { end("moved"); return; }
      const who = await personActive(wc, { recentMs: 10000, focusMs: 1 });
      if (who && who.active) end("moved");
      else w.base = p;                                   // the agent's own Save and Continue
    } finally { w.busy = false; }
  };
  w.timer = setInterval(tick, PAGE_GONE_POLL_MS);
  tick();
  return { stop: () => clearInterval(w.timer), gone: () => w.gone };
}
// (2026-12-12, Chewy) the site's own pop-ups while the debugger is on the pane (site_dialog.js)
const _dialogWatched = new WeakSet();
function watchSiteDialogs(wc, dbg) {
  if (!_dialogWatched.has(dbg)) {
    _dialogWatched.add(dbg);
    dbg.on("message", (_e, method, params) => {
      if (method !== "Page.javascriptDialogOpening") return;
      const act = siteDialog.decide(params, appDriving());
      const said = siteDialog.quote(params);
      if (act === "ok") {
        console.log("[fill] the site said \u201c" + said + "\u201d: OK pressed (a notice, it asks nothing)");
        dbg.sendCommand("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
      } else if (act === "person") {
        console.log("[fill] the site asks \u201c" + said + "\u201d: left to the person");
        siteSaid({ kind: "dialog", message: said, recordId: _appCtx ? _appCtx.recordId : null });
      }
    });
  }
  dbg.sendCommand("Page.enable").catch(() => {});
}
function acquireDebugger(wc) {
  const dbg = wc.debugger;
  markInputOf(dbg);
  let st = _dbgUsers.get(wc);
  if (!st || st.n === 0) {
    st = { n: 0, owned: false };
    try {
      if (!dbg.isAttached()) { dbg.attach("1.3"); st.owned = true; }
    } catch (e) { return null; }
    _dbgUsers.set(wc, st);
    watchSiteDialogs(wc, dbg);
  }
  focusEmulation.apply(dbg, { quiet: isQuietPane(wc), log: emulationLog });
  st.n++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    st.n--;
    if (st.n === 0 && st.owned) { try { dbg.detach(); } catch (e) { /* gone */ } }
  };
}

// Inside every cross-origin frame (read only, nothing is filled): the "application received"
// marker, and the same click and blank-form probe as the top page, handed to the detector.
// {hit, url}.
// ``o.probe`` false: only the thank-you markers are read (Autofill's check before it fills,
// paneSentPage), never the click and blank-form probe the success watch feeds its detector
async function frameSuccess(wc, o) {
  const probe = !(o && o.probe === false);
  let count = 0;
  try { count = await wc.executeJavaScript("window.TailorAutofill ? window.TailorAutofill.crossOriginFrames() : 0", true); } catch (e) { count = 0; }
  if (!count) return { hit: false, url: "" };
  const release = acquireDebugger(wc);
  if (!release) return { hit: false, url: "" };
  const cdp = frames.electronCdp(wc.debugger);
  try {
    for (const ctx of await frames.crossOriginFrames(cdp)) {
      try {
        if (probe) {
          const p = await frames.evalIn(cdp, ctx, sentDetect.CLICK_PROBE_JS);
          if (p) sentDetect.signal(Object.assign({ kind: "probe", frame: true, frameUrl: ctx.url }, p));
        }
        await frames.injectEngine(cdp, ctx, autofillCore());
        if (await frames.evalIn(cdp, ctx, "window.TailorAutofill.detectSuccess()")) return { hit: true, url: ctx.url };
      } catch (e) { /* frame gone */ }
    }
    return { hit: false, url: "" };
  } catch (e) {
    return { hit: false, url: "" };
  } finally {
    cdp.dispose();
    release();
  }
}
// (2026-12-17, Kofi: Autofill on Appian's "Thank you for applying!" page showed "Filling..." and
// then "You applied to this job on Dec 17. Fill it again?") Is the page open in the Browser the
// site's confirmation page? The same detection the Tracker's auto Applied uses: the page where
// the success watch saw the site's confirmation (applied_watch.js onSubmitted, by the markers or
// the model), while it has no form left on it, or the site's own thank-you markers
// (autofill_core.js detectSuccess) on the page or in a cross-origin frame. Autofill never fills
// there: Maud says "This one is already sent." (app.js fillOnSentPage).
const SENT_PAGES = new Map();            // confirmation page address (no #) -> when it was seen
const sentPageKey = (u) => String(u || "").split("#")[0];
appliedWatch.onSubmitted((ev) => {
  const k = sentPageKey(ev && ev.pageUrl);
  if (!/^https?:/i.test(k)) return;
  SENT_PAGES.delete(k);
  SENT_PAGES.set(k, Date.now());
  while (SENT_PAGES.size > 50) SENT_PAGES.delete(SENT_PAGES.keys().next().value);
});
// visible fields a person could still fill (a confirmation page keeps at most a search box)
const OPEN_FIELDS_JS = `(() => { let n = 0;
  for (const el of document.querySelectorAll("input:not([type='hidden']):not([type='submit']):not([type='button']), textarea, select")) {
    const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0) n++;
  }
  return n; })()`;
async function paneSentPage() {
  if (!pane || pane.webContents.isDestroyed()) return { sent: false };
  const wc = pane.webContents;
  const url = wc.getURL() || "";
  if (!/^https?:/i.test(url)) return { sent: false };
  if (SENT_PAGES.has(sentPageKey(url))) {
    let fields = 99;
    try { fields = Number(await wc.executeJavaScript(OPEN_FIELDS_JS, true)) || 0; } catch (e) { fields = 99; }
    if (fields < 3) return { sent: true, how: "seen", url };
  }
  let hit = false;
  try {
    const has = await wc.executeJavaScript("!!window.TailorAutofill", true);
    if (!has) await wc.executeJavaScript(autofillCore(), true);
    hit = !!(await wc.executeJavaScript("window.TailorAutofill.detectSuccess()", true));
  } catch (e) { hit = false; }
  if (!hit) { try { hit = !!(await frameSuccess(wc, { probe: false })).hit; } catch (e) { hit = false; } }
  // (2026-12-24, LiveRamp on Ashby: "This one is already sent." on a job never applied to, its
  // page carrying the site's hidden success message) a page with a form still open is no
  // confirmation, whatever words it holds
  if (hit) {
    let fields = 99;
    try { fields = Number(await wc.executeJavaScript(OPEN_FIELDS_JS, true)) || 0; } catch (e) { fields = 99; }
    if (fields >= 3) hit = false;
  }
  return { sent: hit, how: hit ? "marker" : "", url };
}
ipcMain.handle("assist:page-sent", () => paneSentPage());
// ``reason`` says why the watch ends: "left-site" / "closed" (the person moved on: with no
// evidence the detector asks once, "Did you send it?"), "timeout" / "agent" (it lets go; the
// Tracker's own ask covers a quiet ending). No reason: only this watch stops (a new fill re-arms
// the same detector).
function disarmSuccessWatch(reason) {
  if (reason) sentDetect.shared().leave(reason);
  if (!_successWatch) return;
  const st = _successWatch;
  _successWatch = null;
  clearInterval(st.timer);
  try {
    for (const ev of ["did-navigate", "did-navigate-in-page", "did-finish-load"]) st.wc.removeListener(ev, st.onNav);
  } catch (e) { /* pane gone */ }
  if (st.net) { try { st.net(); } catch (e) { /* gone */ } }
}

// Learn from corrections: the engine remembers what it filled; whatever the person changed
// since is offered back to the profile (only on their click in the app).
// "Save what I changed" (learn_review.js): first what the person changed is read and shown to them
// (assist:learn-preview), then exactly what they saw is saved when they say yes (assist:learn with
// the preview's token). Nothing is read from the page a second time.
const learnReview = require("./learn_review").create();
ipcMain.handle("assist:learn-preview", async () => {
  if (!pane) return { ok: false, reason: "no-page" };
  const wc = pane.webContents;
  let corrections = {};
  try {
    corrections = await wc.executeJavaScript(
      "window.TailorAutofill ? window.TailorAutofill.takeCorrections() : {}", true);
  } catch (e) { return { ok: false, reason: "inject-failed" }; }
  const r = learnReview.preview(corrections && typeof corrections === "object" ? corrections : {},
    wc.isDestroyed() ? "" : wc.getURL());
  return { ok: true, token: r.token, changes: r.changes };
});

ipcMain.handle("assist:learn", async (_e, arg) => {
  const token = arg && typeof arg.token === "string" ? arg.token : "";
  if (!token) return { ok: false, reason: "preview-first" };
  const got = learnReview.take(token);
  if (!got) return { ok: false, reason: "expired" };
  const res = await postApp("/api/profile/autofill", { fields: got.fields, screening: got.screening });
  return res || { ok: false, reason: "app-unreachable" };
});

ipcMain.handle("assist:learn-cancel", async () => { learnReview.drop(); return { ok: true }; });

function waitPaneLoad(timeoutMs = 25000) {
  const wc = pane.webContents;
  if (!wc.isLoading()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); wc.removeListener("did-finish-load", done); resolve(); };
    const t = setTimeout(done, timeoutMs);
    wc.once("did-finish-load", done);
  });
}

async function armCorrections(wc) {
  try { await wc.executeJavaScript("window.TailorAutofill.watchCorrections(null)", true); }
  catch (e) { /* the page may have navigated; the next fill re-arms it */ }
}

// Attach a local file to the page's first file input. executeJavaScript cannot do this --
// scripts may not set a file input's files -- so it goes through CDP, the same mechanism a
// human's drag-and-drop uses. Without it every "applied" form still needs the résumé
// dragged in by hand, which is the one step that makes the rest pointless.
const RESUME_INPUT_JS = `(() => {
  const E = window.TailorAutofill;
  if (E && typeof E.resumeInput === "function") return E.resumeInput();
  const boxes = [...document.querySelectorAll('input[type="file"]')].filter((f) => !f.disabled && !(f.files && f.files.length));
  const words = (f) => ((f.closest("label,fieldset,[class*=field],[class*=upload]") || f.parentElement || f).innerText || "")
    + " " + (f.name || "") + " " + (f.id || "") + " " + (f.getAttribute("aria-label") || "");
  const letter = (f) => /cover.?letter|letter of (interest|motivation)|motivation(al)? letter/i.test(words(f));
  const named = boxes.find((f) => !letter(f) && /r[eé]sum[eé]|\\bcv\\b|curriculum/i.test(words(f)));
  if (named) return named;
  const rest = boxes.filter((f) => !letter(f));
  return rest.length === 1 ? rest[0] : null;
})()`;

// Is this file already in the box's upload area (Workday keeps a draft across visits and empties
// its file input after each upload)? Only a copy with the same name AND size counts, or one this
// run itself uploaded (shell-electron/uploads.js; every tailored resume shares the employer-facing
// name, so a name alone cannot tell this job's resume from an earlier application's).
// Returns { upload, how, earlier, own }: upload=false when the box already holds this file.
let uploadLog = uploads.createUploadLog();
function newUploadRun() { uploadLog = uploads.createUploadLog(); }
async function listedCheck(wc, ref, filePath, evalFn) {
  const run = evalFn || ((expr) => wc.executeJavaScript(expr, true));
  let size = 0;
  try { size = fs.statSync(filePath).size; } catch (e) { size = 0; }
  const file = { name: path.basename(filePath), path: filePath, size };
  const name = JSON.stringify(file.name), r = JSON.stringify(ref || "");
  let listing = null;
  try {
    listing = await run(`window.TailorAutofill.fileListing ? window.TailorAutofill.fileListing(${r}, ${name}, ${size}) : null`);
  } catch (e) { listing = null; }
  const d = uploads.uploadDecision(listing, file, uploadLog);
  try {
    if (d.drop === "extra_same") await run(`window.TailorAutofill.dropDuplicateFiles(${r}, ${name}, ${size})`);
    else if (d.drop === "unsized_own") await run(`window.TailorAutofill.dropUnsizedCopy(${r}, ${name}, ${size})`);
    else if (d.drop === "earlier") {
      const n = await run(`window.TailorAutofill.dropEarlierFiles ? window.TailorAutofill.dropEarlierFiles(${r}, ${name}, ${size}) : 0`);
      if (n) { console.log("[upload] replaced " + n + " file(s) the site kept from before with this application's"); await new Promise((res) => setTimeout(res, 800)); }
    }
  } catch (e) { /* the copies stay; the Review answers list still shows the file */ }
  return Object.assign({ file }, d);
}
// What attachResume / cdpUploadFiles report for the Review answers list.
function uploadFate(d, attached) {
  if (!d.upload) return d.own ? (d.earlier ? "own-earlier" : "own") : "listed";
  if (!attached) return false;
  return d.earlier ? "earlier" : true;
}

async function attachResume(wc, filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  // true: attached; "earlier": attached, and the box also holds an earlier file of that name;
  // "listed": the box already holds this file; "own": this run attached it before.
  const d = await listedCheck(wc, "", filePath);
  if (!d.upload) return uploadFate(d, false);
  let attached = false;
  const release = acquireDebugger(wc);
  if (!release) return false;
  try {
    // The resume's own box: one whose words say resume or CV, else the only box that does not say
    // cover letter. Never a cover letter box (2026-11-16, Gusto on Greenhouse: once the resume box
    // was filled and gone, "the page's first file input" was the cover letter's) and never a box
    // already holding a file.
    await wc.debugger.sendCommand("DOM.enable");
    const ev = await pageWorld.evaluate(wc, { expression: RESUME_INPUT_JS });     // the engine's world
    const objectId = ev && ev.result && ev.result.objectId;
    if (objectId && !(await notDocBox(wc.debugger, objectId))) {
      await wc.debugger.sendCommand("DOM.setFileInputFiles", { objectId, files: [filePath] });
      attached = await holdsFile(wc.debugger, objectId, filePath);
    }
  } catch (e) {
    attached = false;
  } finally {
    release();
  }
  if (attached) uploads.noteUpload(uploadLog, d.file);
  if (attached) armContactGuard(wc);
  return uploadFate(d, attached);
}

// (2026-11-26) The agent's checks on what the SITE filled (docs/apply-agent.md section 34).
// fixPhone: the page still rejects the phone's format; the box is emptied and the digits typed
// with real keys, once per box. checkPrefill: the final check before Ready to send; puts right
// what it can on this page (the contact boxes, the work history), then says in words what is
// still wrong (labels only, never a value).
async function fixPhone(wc, recordId) {
  const p = await fetchAutofillPayload(recordId);
  if (!p || !p.fields || wc.isDestroyed()) return { typed: 0 };
  await wc.executeJavaScript(autofillCore(), true).catch(() => null);
  const keys = await wc.executeJavaScript(pageWorld.handOver(`window.TailorAutofill.phoneRetype(${JSON.stringify(p.fields)})`), true).catch(() => []);
  if (!Array.isArray(keys) || !keys.length) return { typed: 0 };
  const r = await typeKeyOps(wc, keys, 8000);
  return { typed: r.landed || 0, of: keys.length };
}
async function checkPrefill(wc, recordId) {
  const p = await fetchAutofillPayload(recordId);
  if (!p || !p.fields || wc.isDestroyed()) return { ok: false, issues: [] };
  await wc.executeJavaScript(autofillCore(), true).catch(() => null);
  const fixed = await wc.executeJavaScript(pageWorld.handOver(`(async () => { const T = window.TailorAutofill;
    const c = T.enforceContact(${JSON.stringify(p.fields)}); const h = await T.checkHistory(${JSON.stringify(p)}, true);
    return { contact: c.email + c.phone + c.address, history: h.fixed, labels: c.labels }; })()`), true).catch(() => null);
  const issues = await wc.executeJavaScript(pageWorld.handOver(`window.TailorAutofill.prefillIssues(${JSON.stringify(p)})`), true).catch(() => []);
  return { ok: true, fixed: fixed || { contact: 0, history: 0, labels: [] }, issues: Array.isArray(issues) ? issues : [] };
}

// (2026-11-26) After a resume goes in, the site may parse it and fill the contact boxes over ours
// (Ashby, a Workday "Autofill with Resume"): the application's own email, phone and address are
// put back in the page for a while. Nothing waits for it.
function armContactGuard(wc) {
  fetchAutofillPayload().then((p) => {
    if (!p || !p.fields || wc.isDestroyed()) return;
    return wc.executeJavaScript("!!window.TailorAutofill", true).then((has) => has ? wc.executeJavaScript(
      pageWorld.handOver(`window.TailorAutofill.guardContact && window.TailorAutofill.guardContact(${JSON.stringify(p.fields)}, 15000)`), true) : null);
  }).catch(() => null);
}

// (2026-11-19, iCIMS) An upload box with no file input of its own until its button is pressed:
// the resume goes in through the page's own file chooser (shell-electron/chooser.js), the way a
// person presses Upload and picks the file. Only this application's resume.
async function attachViaChooser(wc, filePath, label) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  let pt = null;
  try {
    pt = await wc.executeJavaScript(`window.TailorAutofill && window.TailorAutofill.uploadButtonPoint ? window.TailorAutofill.uploadButtonPoint(${JSON.stringify(String(label || ""))}) : null`, true);
  } catch (e) { pt = null; }
  if (!pt) return false;
  const release = acquireDebugger(wc);
  if (!release) return false;
  const dbg = wc.debugger;
  const cdp = {
    send: (m, p) => dbg.sendCommand(m, p || {}),
    on: (fn) => { const h = (_e, method, params) => fn(method, params); dbg.on("message", h); return () => dbg.removeListener("message", h); },
  };
  let ok = false;
  const refuse = async (backendNodeId) => {
    try {
      const r = await dbg.sendCommand("DOM.resolveNode", { backendNodeId });
      const objectId = r && r.object && r.object.objectId;
      const no = objectId ? await notDocBox(dbg, objectId) : "";
      if (no) console.log("[upload] the chooser opened for a box that is not the application's document box (" + no + "): nothing chosen");
      return no;
    } catch (e) { return ""; }
  };
  try { ok = await require("./chooser").uploadViaChooser(cdp, pt, filePath, 4000, refuse, (x, y) => ownTarget.ownPoint(paneIo(wc), x, y)); } catch (e) { ok = false; } finally { release(); }
  if (ok) {
    try { uploads.noteUpload(uploadLog, { name: path.basename(filePath), path: filePath, size: fs.statSync(filePath).size }); } catch (e) { /* noted or not */ }
  }
  return ok;
}

// A wall we are NOT allowed to walk through (CLAUDE.md 7): a VISIBLE captcha or a sign-in gate
// (wall_check.js; an invisible reCAPTCHA is no wall, 2026-12-25 PayPal). Detected so the apply
// path can stop and hand back to the person, never so it can try to get around it.
const { WALL_JS } = require("./wall_check");

// Find the site's own final submit control. With click=false (every site NOT on the verified
// AUTO allowlist) it only scrolls to the button and outlines it so the person sees where THEIR
// click goes; with click=true (allowlisted sites only, decided by the engine) it clicks it.
function submitScript(click) {
  return `(() => {
  const doClick = ${click ? "true" : "false"};
  const vis = e => e.offsetParent !== null && !e.disabled;
  const label = e => ((e.innerText || e.value || '') + ' ' + (e.getAttribute('aria-label') || ''))
    .trim().toLowerCase();
  const all = [...document.querySelectorAll('button,input[type=submit]')].filter(vis);
  // Deliberately strict: only a control that says it submits THIS application. A loose
  // match here clicks "Attach", "Dropbox" or "Autofill my application" and looks like a
  // successful submit while nothing was sent.
  const btn = all.find(e => /^(submit application|submit|send application)$/.test(label(e)))
           || all.find(e => /^apply( now)?$/.test(label(e)));
  if (!btn) return { clicked: false, seen: all.map(label).filter(Boolean).slice(0, 8) };
  // Is something drawn OVER the button? A cookie banner or consent modal sitting on top
  // of Submit swallows the click, and a click that lands on the banner looks exactly like
  // a click that landed on the button. So look at what is actually at that point first,
  // and report it rather than pretend. (Diagnosis adapted from AIHawk, MIT; NOTICES.md.)
  try { btn.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { /* fine */ }
  const r = btn.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (top && top !== btn && !btn.contains(top) && !top.contains(btn)) {
    const box = top.closest('[role=dialog],[aria-modal=true],[class*=cookie],[id*=cookie],'
      + '[class*=consent],[id*=consent],[class*=banner],[id*=banner],[class*=modal],[class*=overlay]') || top;
    const what = (box.getAttribute('aria-label') || box.id || String(box.className || '').split(/\s+/)[0]
      || box.tagName || '').toString().slice(0, 60);
    return { clicked: false, covered_by: what, seen: [label(btn)] };
  }
  if (!doClick) {
    try { btn.classList.add('tailor-submit-hint'); } catch (e) { /* non-element */ }
    if (!document.getElementById('tailor-submit-hint-css')) {
      const st = document.createElement('style'); st.id = 'tailor-submit-hint-css';
      st.textContent = '.tailor-submit-hint{outline:3px solid #f79009 !important;outline-offset:3px !important}';
      (document.head || document.documentElement).appendChild(st);
    }
    return { clicked: false, highlighted: true, label: label(btn) };
  }
  btn.click();
  return { clicked: true, label: label(btn) };
})()`;
}

// ------------------------------------------------------------- AI autonomous fill (autoapply)
// The AI-planned upgrade of assisted apply: extract the open form's STRUCTURE, ask the engine's
// brain (POST /api/autoapply/plan) which data goes where -- the person's real data NEVER reaches the
// model, only field structure + placeholder keys -- then fill it in the pane and STOP for the person
// to review and submit. Résumé upload is fulfilled here via CDP (script can't set a file input).
// Never clicks submit; drops to the person on any captcha/auth wall or a prohibited site (section 7).
// ``filePath`` is one path for every ref, or a function ref -> path (the plan names the file per
// box: the cover letter box gets the cover letter, every other box the resume).
// ``seen`` (optional): each file's fate, {ref, path, how: "attached" | "listed", earlier}, for the
// agent's Review answers list ("listed": the box already held this file, the same name and size,
// nothing was attached; ``earlier``: the box also holds another file of that name, left alone).
// (2026-12-24, Mirantis / Pella / PayPal: the resume went into a profile-image box, a chat's
// attachment and a match-scoring upload) a file box that is not the application's document box is
// never given a file (autofill_core resumeBoxNo: a photo's, a chat's, a sign-up's, a match check, a
// box on the job page); and a file counts as attached only once the box is read back holding it.
// The page's own world may not hold the engine: then the box's accept list (only image types:
// Mirantis's ".bmp,.gif,.jfif,.jpeg,.jpg,.png,.tif,.tiff,.webp") or its own name says a photo.
const NOT_DOC_BOX_JS = `(function () { const E = window.TailorAutofill;
  if (E && E.resumeBoxNo) { try { return String(E.resumeBoxNo(this) || ""); } catch (e) { return ""; } }
  const acc = String(this.getAttribute("accept") || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (acc.length && acc.every((a) => /^(image\\/|\\.(png|jpe?g|jfif|pjpeg|pjp|gif|webp|heic|heif|svg|bmp|tiff?|ico|avif)$)/i.test(a))) return "photo";
  const own = [this.getAttribute("aria-label"), this.name, this.id, this.title].join(" ");
  return /(photo|image|picture|avatar|headshot|selfie)/i.test(own) && !/(resume|cv|document)/i.test(own) ? "photo" : ""; })`;
const HOLDS_FILE_JS = `(function (n) { try { return !!(this.files && Array.from(this.files).some((f) => f.name === n)); } catch (e) { return false; } })`;
async function notDocBox(dbg, objectId, sid) {
  try {
    const r = sid ? await dbg.sendCommand("Runtime.callFunctionOn", { functionDeclaration: NOT_DOC_BOX_JS, objectId, returnByValue: true }, sid)
                  : await dbg.sendCommand("Runtime.callFunctionOn", { functionDeclaration: NOT_DOC_BOX_JS, objectId, returnByValue: true });
    return String((r && r.result && r.result.value) || "");
  } catch (e) { return ""; }
}
async function holdsFile(dbg, objectId, filePath, sid) {
  try {
    const p = { functionDeclaration: HOLDS_FILE_JS, objectId, returnByValue: true, arguments: [{ value: path.basename(filePath) }] };
    const r = sid ? await dbg.sendCommand("Runtime.callFunctionOn", p, sid) : await dbg.sendCommand("Runtime.callFunctionOn", p);
    return !!(r && r.result && r.result.value);
  } catch (e) { return false; }
}
async function cdpUploadFiles(wc, refs, filePath, seen) {
  const pathOf = typeof filePath === "function" ? filePath : () => filePath;
  const dbg = wc.debugger;
  const release = acquireDebugger(wc);
  if (!release) return 0;                // devtools already attached -> leave the résumé for the person
  let done = 0;
  try {
    await dbg.sendCommand("DOM.enable");
    for (const ref of refs) {
      try {
        const sel = JSON.stringify('[data-tailor-ref="' + ref + '"]');
        const ev = await pageWorld.evaluate(wc, { expression: "document.querySelector(" + sel + ")" });
        const objectId = ev && ev.result && ev.result.objectId;
        if (!objectId) continue;
        const file = pathOf(ref);
        if (!file) continue;
        const no = await notDocBox(dbg, objectId);
        if (no) { console.log("[upload] not the application's document box (" + no + "): left empty"); continue; }
        const d = await listedCheck(wc, ref, file);
        if (!d.upload) {                                          // never the same file twice
          if (seen) seen.push({ ref, path: file, how: d.own ? "attached" : "listed", earlier: !!d.earlier });
          continue;
        }
        // By objectId: DOM.requestNode needs DOM.getDocument first, and without it every
        // upload here failed quietly (found on the real Gusto form, 2026-11-16).
        await dbg.sendCommand("DOM.setFileInputFiles", { files: [file], objectId });
        if (!(await holdsFile(dbg, objectId, file))) { console.log("[upload] the box did not take the file"); continue; }
        done++;
        uploads.noteUpload(uploadLog, d.file);
        if (seen) seen.push({ ref, path: file, how: "attached", earlier: !!d.earlier });
      } catch (e) { /* skip this one input; the person can still attach it */ }
    }
  } finally {
    release();
  }
  return done;
}

// The frames of the pane the top page's engine cannot enter (cross-origin: iCIMS and friends),
// opened through CDP (shell-electron/frames.js). Only frames on hosts the engine's policy lets
// SponsorJobs fill are returned. Returns null when there are none or the debugger is busy
// (DevTools open): then the top page alone is filled, as before.
const FRAME_EVAL_MS = 10000;          // one plain call into a frame (a phase's own budget runs longer)
const FRAME_PHASE_MS = 120000;        // a phase's call (fillBudget.runPhase caps it tighter)
async function openFrameSession(wc) {
  let count = 0;
  try { count = await wc.executeJavaScript("window.TailorAutofill.crossOriginFrames()", true); } catch (e) { count = 0; }
  if (!count) return null;
  const release = acquireDebugger(wc);
  if (!release) return null;
  const cdp = frames.electronCdp(wc.debugger);
  const close = () => { cdp.dispose(); release(); };
  try {
    let ctxs = [];
    for (const ctx of await frames.crossOriginFrames(cdp)) {
      const d = await applyDecision(ctx.url, "");
      if (!d.fill) continue;                               // a prohibited board's frame: hands off
      // (2026-12-02, Chewy's "Scout") a frame pinned beside the page (a chat widget) or in its
      // footer is not the application: never filled, walked or read (its owner tagged, then
      // judged by the top page's layout)
      try {
        if (await frames.tagOwner(cdp, ctx) && await wc.executeJavaScript(
          `window.TailorAutofill && window.TailorAutofill.sideFrame ? window.TailorAutofill.sideFrame(${JSON.stringify(ctx.prefix)}) : false`, true)) continue;
      } catch (e) { /* judged as before */ }
      try {
        await frames.injectEngine(cdp, ctx, autofillCore());
        await frames.evalIn(cdp, ctx, `(() => { if (document.getElementById("tailor-filled-css")) return;
          const st = document.createElement("style"); st.id = "tailor-filled-css";
          st.textContent = ${JSON.stringify(FILLED_CSS)};
          (document.head || document.documentElement).appendChild(st); })()`);
        ctxs.push(ctx);
      } catch (e) { /* the frame navigated away mid-way */ }
    }
    ctxs = await frames.seenFrames(cdp, ctxs, (x) => wc.executeJavaScript(x, true));
    if (!ctxs.length) { close(); return null; }
    return { cdp, ctxs, close,
             // a frame that never answers answers null after ms (default FRAME_EVAL_MS)
             eval: (ctx, expr, ms) => fillKeys.capped(frames.evalIn(cdp, ctx, expr), ms || FRAME_EVAL_MS)
               .then((v) => (v === fillKeys.TIMED_OUT ? null : v)) };
  } catch (e) {
    close();
    return null;
  }
}

// Real input for a fill (fill_keys.js): typing date segments, and searching lists that filter
// only on a real Enter. Both are bounded there (a cap per call and per job, each field once) and
// always return; SJ_AGENT_DEBUG=1 prints one line per sub-step (positions and times, never a
// label or a value). Main frame only.
const fillKeys = require("./fill_keys");
const debugLine = process.env.SJ_AGENT_DEBUG === "1" ? (line) => console.warn(line) : null;
function inputDriver(wc) {
  return { evalJs: (expr) => wc.executeJavaScript(expr, true),
           send: (method, params) => wc.debugger.sendCommand(method, params) };
}
async function typeKeyOps(wc, keys, capMs) {
  const none = { typed: 0, of: (keys || []).length, landed: 0, missed: 0, timed_out: false, dead: false, ms: 0 };
  if (!keys || !keys.length) return none;
  const release = acquireDebugger(wc);
  if (!release) { if (debugLine) debugLine("typeKeyOps: debugger busy"); return none; }
  try { return await fillKeys.typeKeys(inputDriver(wc), keys, { log: debugLine, keysMs: Math.min(fillKeys.KEYS_MS, capMs || fillKeys.KEYS_MS) }); }
  catch (e) { if (debugLine) debugLine("typeKeyOps: " + String(e && e.message || e)); return none; }
  finally { release(); }
}
// (2026-12-02, U.S. Bank's Workday: the walk's typing showed in the boxes, but the site's own state
// never heard it: "The field First Name is required and must have a value") The walk types a text
// box with REAL keys, the way a person does and the site's framework hears: the box focused and its
// text selected, Backspace, each character as a key (paced so it reads as typing), then the box is
// left. true when the box then holds the text; null when real keys are not possible (the debugger
// is taken): the walk then uses the page's own way.
async function typeReal(wc, ref, text, o) {
  const release = acquireDebugger(wc);
  if (!release) return null;
  const dbg = wc.debugger;
  const send = (m, p) => dbg.sendCommand(m, p);
  const alive = () => !wc.isDestroyed() && (!o || !o.alive || o.alive());
  const R = JSON.stringify(ref);
  try {
    // the page must take itself for focused BEFORE the box is focused: an unfocused page gets no
    // focus or blur events and a real key does not reach its box (focus_emulation.js, measured)
    await send("Emulation.setFocusEmulationEnabled", { enabled: true });
    const ready = await wc.executeJavaScript(`window.TailorAutofill.readyBox ? window.TailorAutofill.readyBox(${R}) : { ok: false }`, true);
    if (!ready || !ready.ok || !alive()) return null;
    const mod = process.platform === "darwin" ? 4 : 2;
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: mod, commands: ["selectAll"] });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: mod });
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    const per = Math.max(0, Math.min(120, Number(o && o.perChar) || 0)), burst = Number(o && o.burst) || 14;
    // ``whole``: the second way, the answer as one piece of typed text (still real input the site
    // hears, but no single keys a page may take as shortcuts)
    const chars = o && o.whole ? [] : Array.from(String(text));
    if (o && o.whole && String(text)) { if (!alive()) return null; await send("Input.insertText", { text: String(text) }); }
    // each character a key, the first ones paced so it reads as typing; a long answer's rest (and
    // anything from its first line break on) goes in as one piece of typed text, so a field never
    // takes longer than a few seconds
    let i = 0;
    for (; i < chars.length && i < TYPE_KEYS_MAX; i++) {
      const ch = chars[i];
      if (ch === "\n" || ch === "\r" || ch === "\t") break;
      if (!alive()) return null;                     // a newer fill has the page: not one key more
      if (i % 8 === 0 && !(await ownTarget.ownFocus(paneIo(wc).js))) return null;
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch, unmodifiedText: ch });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
      if (per && i < burst) await new Promise((r) => setTimeout(r, per));
    }
    if (i < chars.length) {
      if (!alive() || !(await ownTarget.ownFocus(paneIo(wc).js))) return null;
      await send("Input.insertText", { text: chars.slice(i).join("") });
    }
    if (!alive()) return null;
    // (2026-12-11, Lever's "Current location") the box's suggestion picked before it is left
    // (2026-12-12, live on Matillion's Lever form) the second way picks it too: typed whole and left
    // without a pick, a clear-on-blur box empties
    const now = await wc.executeJavaScript(`window.TailorAutofill.doneBox(${R}, ${JSON.stringify(String(text))})`, true);
    if (String(now || "") === String(text)) return true;
    const sg = await wc.executeJavaScript(`window.TailorAutofill.suggestedFor ? window.TailorAutofill.suggestedFor(${R}) : null`, true);
    if (sg) console.log("[walk] suggestion list under the box: " + JSON.stringify(sg).slice(0, 300) + "; the box holds \u201c" + String(now || "").slice(0, 60) + "\u201d");
    return !!(sg && sg.ok && String(now || "") === String(sg.value || ""));
  } catch (e) { return null; }
  finally { release(); }
}
const TYPE_KEYS_MAX = 120;             // characters sent as single keys before the rest goes in whole

// ---- (2026-12-03, Tyson Foods' My Experience) Workday's dates and lists, driven the way a person
// drives them (wd_input.js): a date's month and year typed together and read back together; a
// prompt or select button opened with a real press and walked by its labels, its own list only.
const wdInput = require("./wd_input");
const wdLog = (line) => console.log("[walk] " + line);
async function typeDateReal(wc, ref, when, o) {
  const release = acquireDebugger(wc);
  if (!release) return null;
  try {
    await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    return await wdInput.typeDate(wdInput.cdpDriver(wc, { alive: o && o.alive, log: wdLog }), ref, when, {});
  } catch (e) { return null; }
  finally { release(); }
}
// (2026-12-03, Capital One: the same school searched again and again by the walk and the agent) what
// the Workday routine searched in vain, per application (the pane's record, else its site), shared by
// every walk and agent step of it, for two hours
const _wdMemo = new Map();
function wdMemoFor(wc) {
  // per application FORM (its address without the query): never per record, which the walk's first
  // try and its second (or the agent) could see differently (live: the second try searched it all again)
  let k = "";
  try { const u = new URL(wc.getURL() || ""); k = u.host + u.pathname.replace(/\/apply(\/[a-z]+)?\/?$/i, ""); } catch (e) { k = ""; }
  let m = _wdMemo.get(k);
  if (!m || Date.now() - m.at > 2 * 3600 * 1000) { m = { at: Date.now() }; _wdMemo.set(k, m); while (_wdMemo.size > 30) _wdMemo.delete(_wdMemo.keys().next().value); }
  return m;
}
async function choosePromptReal(wc, ref, intent, o) {
  o = o || {};
  const release = acquireDebugger(wc);
  if (!release) return null;
  try {
    await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    return await wdInput.fillWorkdayPrompt(wdInput.cdpDriver(wc, { alive: o.alive, log: wdLog, memo: wdMemoFor(wc) }), ref, intent, o);
  } catch (e) { return { ok: false, why: String((e && e.message) || e).slice(0, 80) }; }
  finally { release(); }
}
async function tickRealCdp(wc, ref, want, o) {
  const release = acquireDebugger(wc);
  if (!release) return null;
  try {
    await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    return await wdInput.tickReal(wdInput.cdpDriver(wc, { alive: o && o.alive, log: wdLog }), ref, want);
  } catch (e) { return null; }
  finally { release(); }
}
// The engine's own plan for a set of fields (the walk's plan, and the routine's one-label pick).
async function planFieldsFor(url, recordId, fields) {
  try {
    const resp = await net.fetch(SERVER + "/api/autoapply/plan", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Tailor-Extension": "1", ...SESSION_HEADER },
      body: JSON.stringify({ url, record_id: recordId, fields }), signal: AbortSignal.timeout(30000) });
    return resp.ok ? await resp.json() : null;
  } catch (e) { return null; }
}
// The routine's choice when no path, rule or meaning decides: the engine's plan (the person's saved
// answers and rules first, the model last) picks ONE of the labels shown at this level; a level
// under a category is offered as "Category > Choice" so the rules that know two levels apply
// (how they heard: the board the job came from, else the category's Other; on a list with neither,
// the closest true row). Anything that is not one of the labels is refused (wd_input.js planPicker).
function promptPicker(url, recordId) {
  return wdInput.planPicker((fields) => planFieldsFor(url, recordId, fields));
}
// The way through a Workday list that worked, kept per employer site and question (the next
// application there takes it first): userData/workday_paths.json, labels only, never a value the
// person typed.
const WD_PATHS = () => path.join(app.getPath("userData"), "workday_paths.json");
let _wdPaths = null;
const wdPathKey = (url, question) => {
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch (e) { host = ""; }
  return host + "|" + String(question || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
};
// (2026-12-03, Gartner: Education 2's Degree took Education 1's saved "Master's Degree") A saved
// path is only a route to the SAME answer: kept with the answer it led to, used only when the
// answer wanted now is that one. An entry saved without its answer is dropped when read.
const wantKey = (w) => String(w || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function wdPaths() {
  if (_wdPaths) return _wdPaths;
  try { _wdPaths = JSON.parse(fs.readFileSync(WD_PATHS(), "utf8")) || {}; } catch (e) { _wdPaths = {}; }
  for (const k of Object.keys(_wdPaths)) if (!_wdPaths[k] || !_wdPaths[k].want) delete _wdPaths[k];
  return _wdPaths;
}
function savedPromptPath(url, question, want) {
  const hit = wdPaths()[wdPathKey(url, question)];
  if (!hit || !Array.isArray(hit.path) || !hit.path.length || !wantKey(want) || wantKey(hit.want) !== wantKey(want)) return null;
  return hit.path.slice(0, 4);
}
function savePromptPath(url, question, pathLabels, want) {
  const k = wdPathKey(url, question);
  if (!k.split("|")[0] || !k.split("|")[1] || !wantKey(want)) return;
  const m = wdPaths();
  m[k] = { path: pathLabels.slice(0, 4).map((x) => String(x).slice(0, 120)), want: String(want).slice(0, 200), at: Date.now() };
  const keys = Object.keys(m);
  if (keys.length > 500) for (const old of keys.sort((a, b) => (m[a].at || 0) - (m[b].at || 0)).slice(0, keys.length - 500)) delete m[old];
  fs.promises.writeFile(WD_PATHS(), JSON.stringify(m)).catch(() => {});
}
async function searchPicks(wc, ops, capMs) {
  const none = { picked: 0, fields: 0, left_open: 0, trouble: [], timed_out: false, dead: false, ms: 0 };
  if (!ops || !ops.length) return none;
  const release = acquireDebugger(wc);
  if (!release) return none;
  try { return await fillKeys.searchPicks(inputDriver(wc), ops, { log: debugLine, searchMs: Math.min(fillKeys.SEARCH_MS, capMs || fillKeys.SEARCH_MS) }); }
  catch (e) { if (debugLine) debugLine("searchPicks: " + String(e && e.message || e)); return none; }
  finally { release(); }
}

// What one fill run did on one page, summed over the top page and its frames.
function sumPre(list) {
  const out = { filled: 0, system: "", system_name: "", next_page: false, continue_hint: "",
                submit_highlighted: false, captcha: false };
  for (const p of list) {
    if (!p || !p.ok) continue;
    out.filled += (p.filled || 0) + (p.screening || 0) + (p.eeo || 0);
    out.system = out.system || p.system || "";
    out.system_name = out.system_name || p.system_name || "";
    out.next_page = out.next_page || !!p.next_page;
    out.continue_hint = out.continue_hint || p.continue_hint || "";
    out.submit_highlighted = out.submit_highlighted || !!p.submit_highlighted;
    out.captcha = out.captcha || !!p.captcha;
  }
  return out;
}

// opts: { page, fromWatch }. Fills the page open in the pane: the top document (with its open
// shadow roots and same-origin frames) and every cross-origin frame it is allowed to fill; then
// reports {filled, left:[labels]} for this page, saves that on the application record, and keeps
// watching for the person's Next so the following page fills itself (never clicking Next or
// Submit itself).
// The fill's time limits (fill_budget.js): a cap per phase, an overall cap, and the page's
// heartbeat, instead of one stopwatch over everything.
const FILL_CAPS = fillBudget.caps(process.env);
const PLAN_MS = FILL_CAPS.plan;
let _fillPhase = "";
function fillPhase() { return _fillPhase; }
// ---- (2026-11-26) Guided fill: top to bottom, visible, ends where the person acts --------------
// The form's empty fields are read with their choices and the plan decides every one of them (the
// same engine route as the fill's own plan). Then the walk: in page order, the page scrolls to
// each field ("Scrolling"), the pointer moves to it ("Clicking: <field>"), text is typed a few
// characters at a time, a choice is picked and its list closed ("Filling: <field>"), a file goes
// in ("Uploading resume"); a field the person must answer gets a short pause and an outline
// ("Needs you"). About 0.6 to 1.2 s a field. Nothing is ever submitted here.
// The boxes the walk already filled on each page (record + page address): a second walk on the
// same page (after the site's window was acknowledged, or the agent's next step) carries on where
// the first stopped and never fills a box twice.
const _walkDone = new Map();
// A new document on a page the walk did before (the person came back to it, or it reloaded): its
// boxes are new and empty, so what the walk remembered doing there no longer holds (live check
// 2026-11-27: back on a form the site had cleared, Autofill filled nothing).
function forgetWalk(url) {
  let where = "";
  try { const u = new URL(url); where = "|" + u.host + u.pathname; } catch (e) { return; }
  for (const m of [_walkDone, _walkAsked]) for (const k of [...m.keys()]) if (k.endsWith(where)) m.delete(k);
}
const _walkAsked = new Map();          // the boxes the walk left for the person, per page
const _walkPlanLeft = new Map();       // the fields a plan left, per page (guided.js planLeft)
// (2026-12-01) the longest the walk waits for the Orb to reach his writing pose (get-to-work is 6 s)
const ORB_READY_MS = 7000;
// (2026-12-01, an NVIDIA application on Workday) What a page's walks have done, that a reload
// does NOT wipe (forgetWalk leaves it): the fields they filled, by their words (a later walk
// leaves such a box alone while it holds an answer: never emptied, never refilled), and how often
// each field's answer failed to take there (the person's after guided.MAX_TRIES). The agent's
// recovery reloaded the page while it failed one nested list, and every walk after the reload
// emptied and refilled every box, over and over.
// (2026-12-02) and the note of each field handed to the person (why, a suggestion), for later walks
const _walkSeen = new Map();           // record + page -> { walked: Set(field key), tries: Map(field key -> n), notes: Map }
// The fields the walks of a page handed to the person (their words, lowercase), from its memory.
// (2026-12-02, U.S. Bank: page 1's hand-overs were named on page 3, the same URL) the walks' memory
// is kept per PAGE OF THE FORM: the address and the form's own step (Workday's "Application
// Questions"), as the last walk of that address read it.
const _pageStep = new Map();           // planKey -> the step name its last walk saw
const memKeyOf = (recordId, url) => { const k = finishRules.planKey(recordId, url); return k + "|" + (_pageStep.get(k) || ""); };
function handedOn(recordId, url) {
  const w = _walkSeen.get(memKeyOf(recordId, url));
  return w ? [...w.notes.keys()].map((k) => String(k).split("|")[0]).filter(Boolean) : [];
}
function walkSeen(pkey) {
  let w = _walkSeen.get(pkey);
  if (!w) { w = { walked: new Set(), tries: new Map(), notes: new Map(), values: new Map() }; _walkSeen.set(pkey, w); while (_walkSeen.size > 40) _walkSeen.delete(_walkSeen.keys().next().value); }
  return w;
}
// (2026-12-02, U.S. Bank: a page-watch walk and the person's Autofill walked the same page at once,
// truncating "5035 S " and "6302051") ONE walk per pane: a new one supersedes the one before, which
// stops touching the page at once (guided.js drops its calls) and reports nothing.
let _walkRun = 0;
// (2026-12-07, Google Careers: "Checking your answers" for more than 8 hours, no Stop) every
// Autofill run (the person's, a page the watch fills after their Next, the finish) runs under ONE
// guard (fill_run.js): the person's Stop ends it at once, no sign of life for 2 minutes or 15
// minutes in all ends it by itself. What a cut run was doing is dropped: the walk's calls (its run
// number), the finishing agent, the pointer. Its late result says nothing.
let _fillCutAt = 0;
const fillRun = fillRunMod.createRunGuard({
  busy: () => typeof agent !== "undefined" && agent.busy(),
  onCut: (why, r) => cutFill(why, r),
});
function cutFill(why, r) {
  if (why === "superseded") return;                   // the new run carries on with the page
  _fillCutAt = Date.now();
  _walkRun++;                                          // a walk's calls are dropped from now on
  _fillPhase = "";
  console.log("[fill] the run ends here: " + (why === "stopped" ? "the person pressed Stop" : why === "stuck" ? "a field took too long" : "no sign of life (" + why + ")"));
  try { if (typeof agent !== "undefined" && agent.busy()) agent.stop(why === "stopped" ? "person" : "stalled"); } catch (e) { /* not running */ }
  // the person is taking over: a page they reach next is not filled behind their back
  if (why === "stopped") disarmPageWatch();
  const wc = pane && !pane.webContents.isDestroyed() ? pane.webContents : null;
  // (2026-12-08, Microsoft Careers) stuck on a field: that field is the person's now. It is
  // outlined and pointed at by name (the bar says it, with Done), and the next Autofill on this
  // page leaves it to them (never refilled over their pick)
  const f = why === "stuck" && r && r.field && r.field.ref ? r.field : null;
  if (f) {
    console.log("[fill] stuck on \u201c" + String(f.name || "").slice(0, 40) + "\u201d: handed to the person");
    if (f.pkey) { const d = _walkAsked.get(f.pkey); if (d) d.add(f.ref); }
    if (wc && f.top) {
      const ref = JSON.stringify(f.ref), lab = JSON.stringify("Needs you: " + String(f.name || "this field"));
      fillKeys.capped(wc.executeJavaScript(`(() => { const T = window.TailorAutofill; if (!T) return false; try { T.markNeeds(${ref}, "", "", false); } catch (e) {} return T.pointAt(${ref}, ${lab}); })()`, true).catch(() => null), 3000);
      return;
    }
  }
  if (wc) fillKeys.capped(wc.executeJavaScript("window.TailorPointer && window.TailorPointer.hide()", true).catch(() => null), 2000);
}
// a fill (any part of it) that started before the last cut: it says and does nothing more
function cutSince(t) { return _fillCutAt >= t; }
// (2026-12-24) Maud's eyes (eyes.js): on unless SJ_EYES=0. Their model calls go through the app's
// own /api/autoapply/look (autoapply/eyes.py).
const eyesMod = require("./eyes");
const eyes = eyesMod.createEyes({ post: (p, b) => postApp(p, b), debug: (line) => console.log("[eyes] " + line) });
const eyesOn = () => process.env.SJ_EYES !== "0";
async function guidedWalk(wc, recordId, url, page, say, retryAsked, walkFrames, fr, payload, skipLeft) {
  const pkey = finishRules.planKey(recordId, url);
  const run = ++_walkRun;
  let step = "";
  try {
    const got = await fillKeys.capped(wc.executeJavaScript("window.TailorAutofill && window.TailorAutofill.pageName ? window.TailorAutofill.pageName() : ''", true), 1500);
    step = typeof got === "string" ? got : "";      // (a page that did not answer in time: no step name)
  } catch (e) { step = ""; }
  _pageStep.set(pkey, step);
  const seen = walkSeen(pkey + "|" + step);
  // (2026-12-02, U.S. Bank's Workday) The page takes itself for focused for the whole walk (the
  // debugger held, focus_emulation.js): an unfocused page gets no focus or blur events, so a form
  // that takes a box's value when it is left never took what the walk put in. The same as a walk
  // of a page with frames another origin serves already had (their session holds the debugger).
  const releaseDbg = acquireDebugger(wc);
  if (releaseDbg) {
    try { await fillKeys.capped(wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }), 1500); }
    catch (e) { /* the walk goes on; real keys enable it again themselves */ }
  }
  const work = watchWork(wc, recordId, "walk");
  try {
  return await guided.walk({
    js: (e, ms) => fillKeys.capped(wc.executeJavaScript(e, true), ms || 15000),
    frames: walkFrames || [],
    walked: seen.walked,
    tries: seen.tries,
    notes: seen.notes,
    values: seen.values,
    // a text box typed with real keys (typeReal); null when they are not possible: the page's own way
    type: (ref, text, o) => fillKeys.capped(typeReal(wc, ref, text, Object.assign({}, o, { alive: () => run === _walkRun })), 12000)
      .then((r) => (r === fillKeys.TIMED_OUT ? null : r)),
    // (2026-12-03) a date typed whole, a Workday list walked by its labels (wd_input.js)
    typeDate: (ref, when) => fillKeys.capped(typeDateReal(wc, ref, when, { alive: () => run === _walkRun }), 12000)
      .then((r) => (r === fillKeys.TIMED_OUT ? null : r)),
    prompt: (ref, intent, o) => fillKeys.capped(choosePromptReal(wc, ref, intent, Object.assign({}, o, {
      alive: () => run === _walkRun, pick: promptPicker(url, recordId) })), (Number(o && o.budgetMs) || 10000) + 4000)
      .then((r) => (r === fillKeys.TIMED_OUT ? { ok: false, why: "out of time" } : r)),
    // (2026-12-03) a checkbox pressed for real, its state read back (wd_input.js tickReal)
    tick: (ref, want) => fillKeys.capped(tickRealCdp(wc, ref, want, { alive: () => run === _walkRun }), 6000)
      .then((r) => (r === fillKeys.TIMED_OUT ? null : r)),
    savedPath: (question, want) => savedPromptPath(wc.getURL() || url, question, want),
    savePath: (question, p, want) => savePromptPath(wc.getURL() || url, question, p, want),
    page,
    timing: _tourRun ? TOUR_WALK_TIMING : undefined,       // the tour's practice form: a quick walk
    // (2026-12-02, Tyson Foods) the work history and education sections from the person's profile,
    // for the boxes the plan leaves (TailorAutofill.historyPlan)
    // (2026-12-03, Amazon) and what the site kept from earlier applications that the profile
    // contradicts (TailorAutofill.staleAnswers: its address, its schools, today)
    extraPlan: payload && ((payload.history && payload.history.length) || (payload.education && payload.education.length) || (payload.fields && (payload.fields.street || payload.fields.name)))
      ? async () => {
        const facts = { history: payload.history || [], education: payload.education || [], today: new Date().toISOString().slice(0, 10),
                        fields: { street: (payload.fields && payload.fields.street) || "", address: (payload.fields && payload.fields.address) || "",
                                  name: (payload.fields && payload.fields.name) || "", first_name: (payload.fields && payload.fields.first_name) || "",
                                  last_name: (payload.fields && payload.fields.last_name) || "", middle_name: (payload.fields && payload.fields.middle_name) || "",
                                  city: (payload.fields && payload.fields.city) || "", zip: (payload.fields && payload.fields.zip) || "" } };
        const got = await fillKeys.capped(wc.executeJavaScript(pageWorld.handOver(`window.TailorAutofill.historyPlan ? window.TailorAutofill.historyPlan(${JSON.stringify(facts)}) : []`), true), 15000);
        return Array.isArray(got) ? got : [];
      } : null,
    // how many jobs and schools the profile has: a section of folded cards that came empty (nextCard)
    entries: { work: ((payload && payload.history) || []).length, edu: ((payload && payload.education) || []).length },
    // (2026-12-24) Maud's eyes: one look at a box both tries could not fill (eyes.js), at most
    // three an application, ten seconds each; never on the tour's practice form
    eyes: eyesOn() && !_tourRun
      ? (ref, box) => eyes.look(eyesMod.cdpOps(wc, acquireDebugger, { alive: () => !wc.isDestroyed() && run === _walkRun }),
                                Object.assign({ app: recordId == null ? pkey : String(recordId), ref, url: wc.getURL() || url }, box))
      : null,
    // the how-did-you-hear answer the source rule starts from: the saved one, else SponsorJobs
    // (no list names it, so its row is the list's own Other)
    heard: String((payload && payload.answers && payload.answers.hear_about_us) || "").trim() || "SponsorJobs",
    // one line per field with its tries' times (never a value), for live checks of the walk's pace
    debug: (line) => console.log("[walk] " + line),
    alive: () => !wc.isDestroyed() && run === _walkRun,
    // (2026-12-19, the owner: "Maud's animation is late with her typing animation cos you just
    // appeared on an already filled form") the tour's practice form waits for her typing too: she
    // comes from putting her board away, then gets her computer out (TOUR_READY_MS at most)
    // (2026-12-20) the tour's: the app page hears the moment (Maud's "fill" line starts with it)
    ready: () => {
      const w = orb && orb.whenWriting ? orb.whenWriting(_tourRun ? TOUR_READY_MS : ORB_READY_MS) : null;
      if (!_tourRun) return w;
      const said = () => { if (_tourRun && win && !win.isDestroyed()) win.webContents.send("tour:moment", "fill"); };
      return Promise.resolve(w).then((x) => { said(); return x; }, (e) => { said(); throw e; });
    },
    done: (() => { let d = _walkDone.get(pkey); if (!d) { d = new Set(); _walkDone.set(pkey, d); while (_walkDone.size > 40) _walkDone.delete(_walkDone.keys().next().value); } return d; })(),
    asked: (() => { let d = _walkAsked.get(pkey); if (!d || retryAsked) { d = new Set(); _walkAsked.set(pkey, d); while (_walkAsked.size > 40) _walkAsked.delete(_walkAsked.keys().next().value); } return d; })(),
    notePlanned: (fields) => { _planned.set(pkey, finishRules.notePlanned(_planned.get(pkey), fields)); },
    // (2026-12-12) what a plan on this page left: the agent's later walks do not plan it again
    planLeft: (() => { let d = _walkPlanLeft.get(pkey); if (!d || !skipLeft) { d = new Set(); _walkPlanLeft.set(pkey, d); while (_walkPlanLeft.size > 40) _walkPlanLeft.delete(_walkPlanLeft.keys().next().value); } return d; })(),
    sigOf: finishRules.fieldSig,
    skipLeft: !!skipLeft,
    plan: (fields) => planFieldsFor(url, recordId, fields),
    upload: async (refs, pathOf, fctx) => {
      const seen = [];
      if (fctx && fr) {                                  // a file box inside a frame: CDP in that frame
        let n = 0;
        for (const ref of refs || []) {
          const p = pathOf(ref);
          if (!p) continue;
          const k = await frames.uploadInFrame(fr.cdp, fctx.raw, [ref], p);
          n += k;
          if (k) seen.push({ ref, path: p, how: "attached" });
        }
        return { n, seen };
      }
      const n = await cdpUploadFiles(wc, refs, pathOf, seen); return { n, seen };
    },
    say: (t) => { if (run === _walkRun) say(t); },
    // a field reached: progress (fill_run.js), and the field a stuck run hands to the person
    field: (name, ref, top) => { if (run === _walkRun) fillRun.field(ref ? { name: String(name || ""), ref, top: !!top, pkey } : null); },
  });
  } finally { if (run === _walkRun) fillRun.walkDone(); work.stop(); if (releaseDbg) releaseDbg(); }
}

// ---- (2026-11-26) The walk inside frames another origin serves (iCIMS and similar) -------------
// Before the walk, each such frame the engine may fill gets the pointer's overlay with its moves
// relayed (never drawn inside the frame) and its <iframe> element tagged on the top page, so the
// ONE pointer is drawn on the top page where the person sees the field. A frame with a sign-in in
// it is the person's and is left alone.
async function prepareWalkFrames(fr) {
  const list = [];
  for (const ctx of (fr ? fr.ctxs : [])) {
    try {
      const b = await fr.eval(ctx, "window.TailorAutofill.pageBlocker()");
      if (b === "auth") continue;
      await frames.injectPointerRelay(fr.cdp, ctx, pointerSource());
      await frames.tagOwner(fr.cdp, ctx);
      list.push(ctx);
    } catch (e) { /* the frame went away */ }
  }
  return frames.walkContexts(fr ? fr.cdp : null, list, fillKeys.capped);
}
// After a walk that went into frames, the frames stay reachable while the person works through
// what needs them (the Enter flow, Next / Previous, the pointer on Submit): their CDP session is
// held, and twice a second the pointer moves a frame kept are drawn on the top page and its needs
// line goes to the bar. Let go when a new fill walks frames, on the site's confirmation, the pane
// closing, the frames going away, or after 30 minutes (Done only takes the outlines away).
let _guideFrames = null;
const frameSignals = require("./frame_signals");
function holdGuideFrames(wc, fr, ctxs, info) {
  releaseGuideFrames();
  const st = { wc, fr, ctxs: ctxs.slice(), seq: new Map(), needsSeq: new Map(), last: new Map(), misses: 0,
               started: Date.now(), timer: null, busy: false, reread: new Set(), url: (info && info.url) || "", recordId: info ? info.recordId : null };
  // (2026-11-26) what a frame shows after the person's Submit inside it, as signals for the app's
  // one sent detector (sent_detect.js via frame_signals.js); nothing here decides it was sent
  st.watch = frameSignals.createFrameSignalReader({});
  for (const c of st.ctxs) c.js("window.TailorAutofill && window.TailorAutofill.armFrameSubmitWatch(true)", 2000);
  const top = (e, ms) => fillKeys.capped(wc.executeJavaScript(e, true).catch(() => null), ms || 2000);
  const place = (c, p) => {
    const expr = p.hide ? "window.TailorPointer && window.TailorPointer.hide()"
      : `window.TailorAutofill && window.TailorAutofill.pointFrom(${JSON.stringify(c.prefix)}, ${JSON.stringify(p.rect || null)}, ${JSON.stringify(String(p.label || ""))}, ${JSON.stringify(Object.assign({}, p.opts || {}, { now: true }))})`;
    wc.executeJavaScript(expr, true).catch(() => null);
  };
  const poll = async () => {
    if (_guideFrames !== st || st.busy) return;
    if (wc.isDestroyed() || Date.now() - st.started > 30 * 60 * 1000) { releaseGuideFrames(); return; }
    st.busy = true;
    try {
      let answered = 0;
      for (const c of st.ctxs.slice()) {
        if (_guideFrames !== st) return;
        await guided.syncSight(top, c);                 // what of the frame the person sees now
        const got = await c.js(`window.TailorAutofill && window.TailorAutofill.relayTake(${st.seq.get(c.prefix) || 0})`, 1500);
        if (!got || got === fillKeys.TIMED_OUT) {
          // its page changed (a Submit's reload, a next page): read the new one, once per change
          if (!st.reread.has(c.prefix)) { st.reread.add(c.prefix); await rereadFrame(st, c); }
          continue;
        }
        st.reread.delete(c.prefix);
        answered++;
        st.watch.seen(c, got);
        const p = got.point;
        if (p && p.seq) { st.seq.set(c.prefix, p.seq); st.last.set(c.prefix, p); place(c, p); }
        else {
          // a resting pointer follows its field when the top page scrolls (the frame cannot see that)
          const l = st.last.get(c.prefix);
          if (l && !l.hide && l.opts && l.opts.stay) place(c, l);
        }
        const n = got.needs;
        if (n && n.seq && n.seq !== st.needsSeq.get(c.prefix)) {
          st.needsSeq.set(c.prefix, n.seq);
          sayNeeds(wc, n.d || {});
        }
      }
      st.misses = answered ? 0 : st.misses + 1;
      if (st.misses >= 8) releaseGuideFrames();          // the frames are gone (a new page)
    } finally { st.busy = false; }
  };
  st.timer = setInterval(() => { poll().catch(() => null); }, 500);
  _guideFrames = st;
}
// A walked frame stopped answering after the person's Submit: its page changed. Read the new page
// once (a fresh engine in it, a frame-reloaded signal) and carry on watching it.
async function rereadFrame(st, c) {
  const found = await frames.reopenFrame(st.fr.cdp, c.raw);
  if (!found) return;
  try {
    await frames.injectEngine(st.fr.cdp, found, autofillCore());
    const got = await frames.evalIn(st.fr.cdp, found, "(() => { const T = window.TailorAutofill, r = T.relayTake(0); "
      + "return Object.assign(r, { form: r.form || T.formFill(), success: r.success || !!T.detectSuccess() }); })()");
    st.watch.seen(c, got);
    const [w] = await prepareWalkFrames({ cdp: st.fr.cdp, ctxs: [found], eval: (x, e) => frames.evalIn(st.fr.cdp, x, e).catch(() => null) });
    if (w) {
      st.ctxs = st.ctxs.map((x) => (x === c ? w : x));
      w.js("window.TailorAutofill.armFrameSubmitWatch()", 2000);
    }
  } catch (e) { /* the frame went away again */ }
}
// The top page's engine reaches same-origin frames (iCIMS): after a guided fill it watches their
// Submit and their form coming back empty (frame_signals.js, {top: true}), once a second, for up to
// 30 minutes, until the next fill, the pane closing, or the site's confirmation.
let _topSubmitWatch = null;
function armTopFrameSubmitWatch(wc) {
  stopTopFrameSubmitWatch();
  const st = { wc, started: Date.now(), timer: null, busy: false,
               reader: frameSignals.createFrameSignalReader({}), c: { prefix: "top", url: wc.getURL() || "", top: true } };
  wc.executeJavaScript("window.TailorAutofill && window.TailorAutofill.armFrameSubmitWatch(true)", true).catch(() => null);
  st.timer = setInterval(async () => {
    if (_topSubmitWatch !== st || st.busy) return;
    if (wc.isDestroyed() || Date.now() - st.started > 30 * 60 * 1000) { stopTopFrameSubmitWatch(); return; }
    st.busy = true;
    try {
      // a frame that loaded its page again is armed again (the stamp stays on the top page)
      const got = await fillKeys.capped(wc.executeJavaScript("window.TailorAutofill && (window.TailorAutofill.armFrameSubmitWatch(), window.TailorAutofill.relayTake(0))", true).catch(() => null), 2000);
      if (got && got !== fillKeys.TIMED_OUT) st.reader.seen(st.c, got);
    } finally { st.busy = false; }
  }, 1000);
  _topSubmitWatch = st;
}
function stopTopFrameSubmitWatch() {
  const st = _topSubmitWatch;
  if (!st) return;
  _topSubmitWatch = null;
  clearInterval(st.timer);
}
appliedWatch.onSubmitted(() => stopTopFrameSubmitWatch());
function releaseGuideFrames() {
  const st = _guideFrames;
  if (!st) return;
  _guideFrames = null;
  clearInterval(st.timer);
  try { st.fr.close(); } catch (e) { /* gone */ }
}
function guideFramesFor(wc) { return _guideFrames && _guideFrames.wc === wc ? _guideFrames : null; }
appliedWatch.onSubmitted(() => releaseGuideFrames());
const guided = require("./guided");

// (2026-11-26) Background answers, saved at submit time: the page's snapshot of its choice
// questions, taken as the person presses Submit (autofill_core armSubmitSnapshot, a console line
// only the shell reads), and sent to the engine once the site confirms the application through
// the one shared signal (applied_watch.js onSubmitted). The engine keeps only the background
// questions among them, as the person's own answers (autoapply/legalai.py). Never a guess.
const _snapshots = new Map();            // webContents id -> { at, url, items }
// (2026-12-02) Learn from your answers (learn_answers.js): what the person answers on the page is
// saved when they move on, silently (the owner: learning and reuse are never announced).
let _learnRecord = null;
const learner = require("./learn_answers").create({
  post: (path, body) => postApp(path, body),
  said: (msg) => pageWorld.said("learn", msg),
  recordId: () => _learnRecord,
  // (2026-12-17, the owner) what was saved reaches the app, so Maud can say ONCE that she will fill
  // it from now on (app.js afLearned); counts only, never a question or an answer
  onLearned: (r) => { if (win && !win.isDestroyed()) win.webContents.send("assist:learned", { learned: Number(r.learned) || 0 }); },
});
// while the app itself fills (a fill, the agent's finish) the page notes nothing
function holdLearn(wc) {
  return wc.executeJavaScript("window.TailorAutofill && window.TailorAutofill.learnHold && window.TailorAutofill.learnHold(true)", true).catch(() => null);
}
function armLearn(wc, recordId) {
  _learnRecord = recordId == null ? null : recordId;
  watchSnapshots(wc);                    // its console lines reach learner.onConsole
  learner.watch(wc);
  wc.executeJavaScript(require("./learn_answers").ARM_JS, true).catch(() => null);
}
function watchSnapshots(wc) {
  if (!wc || wc.__sjSnapWatch) return;
  wc.__sjSnapWatch = true;
  wc.on("console-message", (...args) => {
    const msg = typeof args[0] === "object" && args[0] && "message" in args[0] ? args[0].message : args[2];
    // only the engine's own lines count: they carry the key only the app's world holds
    // (page_world.js); a line the site logs, however it looks, is ignored
    if (learner.onConsole(wc, msg)) return;
    const needs = pageWorld.said("needs", msg);
    if (needs !== null) {
      // the item that needs the person now (autofill_core tellNeeds): the bar names the same one
      try { const d = JSON.parse(needs); sayNeeds(wc, d); } catch (e) { /* not ours */ }
      return;
    }
    const snap = pageWorld.said("snapshot", msg);
    if (snap === null) return;
    try { const d = JSON.parse(snap); _snapshots.set(wc.id, Object.assign({ at: Date.now() }, d)); } catch (e) { /* not ours */ }
  });
}
appliedWatch.onSubmitted((ev) => {
  const wc = pane && !pane.webContents.isDestroyed() ? pane.webContents : null;
  const snap = wc ? _snapshots.get(wc.id) : null;
  if (!snap || Date.now() - snap.at > 10 * 60 * 1000 || !(snap.items || []).length) return;
  _snapshots.delete(wc.id);
  postApp("/api/autoapply/background/capture", { record_id: ev.recordId, url: ev.url || snap.url, items: snap.items }).catch(() => null);
});

const benchCapture = require("./bench_capture");
async function runAutoApplyOnPane(recordId, opts) {
  opts = opts || {};
  if (!pane) return { ok: false, reason: "no-page" };
  const wc = pane.webContents;
  const url = wc.getURL() || "";
  if (!/^https?:/i.test(url)) return { ok: false, reason: "no-page" };
  try {
    if (/(^|\.)linkedin\.com$/i.test(new URL(url).hostname)) return { ok: false, reason: "linkedin" };
  } catch (e) { return { ok: false, reason: "no-page" }; }

  let fr = null;
  // (2026-12-07) a run cut since this fill began (the person's Stop, no sign of life): nothing more
  // is read, filled, outlined or armed on the page; it is the person's
  const born = Date.now();
  const cutNow = () => {
    if (!cutSince(born)) return null;
    if (fr) { try { fr.close(); } catch (e) { /* gone */ } fr = null; }
    return { ok: false, reason: "stopped", page: opts.page || 0 };
  };
  // (the last walk's frames are let go only when this fill walks frames again, holdGuideFrames: a
  // fill that does not walk, the agent's plain retry, must not drop the person's needs-you fields)
  try {
    // never fill a page with no size (a parked pane measured 0 x 0, and sites drew their
    // small-screen forms): size it first; if it still has none, say so instead of filling
    const vp = await ensureQuietViewport(wc);
    if (!vp.ok) return { ok: false, reason: "no-viewport", page: opts.page || 0, left: [],
                         message: "The page has no size yet (" + vp.width + " wide)." };
    await wc.insertCSS(FILLED_CSS);
    await wc.executeJavaScript(autofillCore(), true);
    await holdLearn(wc);
    const pointer = !!opts.pointer && !opts.quietPane && await pointerOn(wc);
    const page = opts.page || pageNumberFor(wc, recordId, await mainSignature(wc));
    const blocker = await wc.executeJavaScript("window.TailorAutofill.pageBlocker()", true);
    if (blocker === "auth") {                              // never fight an auth wall
      // (2026-12-02) a sign-in the person saved for this site: signed in once, like a password
      // manager, and this page is filled as usual. Anything else at the wall is theirs.
      const si = !opts.signedIn && !opts.quietPane ? await savedSignin(wc, url) : null;
      if (si && si.ok) {
        sendProgress({ record_id: recordId || null, page, guide: true, signed_in: true, message: signinAuto.SIGNED_IN_LINE });
        await afterSavedSignin(wc);
        return runAutoApplyOnPane(recordId, Object.assign({}, opts, { signedIn: true, page: 0 }));
      }
      const signinLine = si ? signinAuto.failLine(si.site || companyNow() || si.host, si.why) : "";
      sendProgress({ record_id: recordId || null, page, wall: "auth", filled: 0, left: [],
                     message: signinLine || wallMessage(page), signin_failed: !!si });
      if (!opts.fromWatch) {
        armPageWatch(wc, recordId, page - 1, await mainSignature(wc));
        if (_pageWatch) _pageWatch.wallSaid = true;      // already said above
      }
      // (2026-12-02) the saved sign-in did not get through: its line is the run's ONE end line
      return Object.assign({ ok: false, reason: "blocked", blocker, page }, signinLine ? { signin_line: signinLine } : {});
    }
    // A job description page is not a form: its only boxes are the site's own job search,
    // and a fill once typed the person's city into Amazon's. Checked on the first page only
    // (later pages of a form are reached through it), and only when no cross-origin frame
    // could be holding the real form (iCIMS), which the top page can't see into.
    if (!opts.fromWatch) {
      const form = await wc.executeJavaScript(
        "window.TailorAutofill.applicationForm() || window.TailorAutofill.crossOriginFrames() > 0", true);
      if (!form) {
        const apply = await wc.executeJavaScript("window.TailorAutofill.applyButtonLabel()", true);
        return { ok: false, reason: "not-a-form", apply, page };
      }
    }
    // (2026-11-26, owner decision) a page that only asks for an email first (iCIMS): the
    // person's choice for this site, never the walk's
    // (2026-12-11, Walmart) a one-time code page: the code is in the person's email or phone, so
    // nothing is typed, pressed or planned; the page watch fills the form once they are through
    const cs = await wc.executeJavaScript("window.TailorAutofill.codeStep ? window.TailorAutofill.codeStep() : null", true).catch(() => null);
    if (cs && cs.ref) return await codeStepTurn(wc, recordId, page, cs, opts);
    const es = await wc.executeJavaScript("window.TailorAutofill.emailStep ? window.TailorAutofill.emailStep() : null", true).catch(() => null);
    if (es && es.ref) return await emailStepTurn(wc, recordId, page, es, opts);
    // Order of play: 1. the site's fill recipe, 2. the label patterns, 3. custom widgets (all
    // inside fillAsync), 4. the model plan for whatever is STILL empty. Deterministic first, the
    // model last, and the model only ever sees field structure, never the person's data.
    const t0 = Date.now(), ms = {};
    // (2026-11-18) Each page-side phase runs under its own cap and is told it (so the engine
    // returns what it filled), while the shell reads the engine's heartbeat: a phase that is
    // still moving runs to its cap, one that went silent is given up as stalled. ``cut``: the
    // first phase that ran out of time; the fill still returns its report (``timed_out``).
    const C = FILL_CAPS;
    let cut = null;
    const counts = { engine_filled: 0, ops_filled: 0, planned: 0, pending: 0, from_memory: 0, opens: 0 };
    const beatMain = () => wc.executeJavaScript("window.TailorAutofill && window.TailorAutofill.fillProgress ? window.TailorAutofill.fillProgress() : null", true);
    const beatIn = (ctx) => () => fr.eval(ctx, "window.TailorAutofill && window.TailorAutofill.fillProgress ? window.TailorAutofill.fillProgress() : null");
    // run(name, phase key, start(budgetMs), beat): the phase's value, or null when it was cut
    const run = async (name, key, start, beat) => {
      if (cut && cut.stalled) return null;                  // the page stopped answering: nothing more is asked of it
      const capMs = fillBudget.room(C, key, Date.now() - t0);
      if (!capMs) { cut = cut || { phase: name, stalled: false }; return null; }
      const r = await fillBudget.runPhase({ name, capMs, stallMs: C.stall, pollMs: C.poll, graceMs: C.grace, start, beat });
      if (r.timedOut) { cut = cut && cut.stalled ? cut : { phase: name, stalled: r.stalled }; return null; }
      if (r.value && r.value.timed_out) cut = cut || { phase: name, stalled: false };
      return r.value;
    };
    const tally = (rep) => {
      if (!rep) return;
      counts.from_memory += rep.from_memory || 0;
      counts.opens += rep.opens || 0;
      counts.pending += rep.pending || 0;
    };
    // Each phase's time, and the phase running now (fillPhase), so a fill that runs past the
    // agent's cap says WHERE it stood ("fill timed out while the AI planned 112 fields").
    const lap = (k, next) => { ms[k] = (ms[k] || 0) + (Date.now() - (lap.at || t0)); lap.at = Date.now(); _fillPhase = next || ""; };
    _fillPhase = "reading your saved answers";
    const payload = await fetchAutofillPayload(recordId, _tourRun && isTourForm(url));
    lap("payload", "filling the page");
    // (2026-12-03) the application bench's capture, off unless SJ_BENCH_CAPTURE=1: this page's
    // structure, every value and the person's own words taken out (shell-electron/bench_capture.js)
    if (benchCapture.enabled()) {
      benchCapture.capture(wc, path.join(app.getPath("userData"), "bench_captures"), payload)
        .then((f) => { if (f) console.log("[bench] page saved for the bench: " + path.basename(f)); }).catch(() => null);
    }
    const havePayload = !!(payload && payload.loaded !== false);
    // (2026-11-26) Guided fill: the decisions first (the plan), then the walk, top to bottom, field
    // after field, with the drawn pointer. Nothing on the page is filled out of sight (the owner,
    // after Lam): when the walk ran, the engine's own fast pass and the second plan do not touch
    // the page; a site window over the form stops the walk and is handed back (``modal``).
    let walked = null, walkFrames = [];
    watchSnapshots(wc);
    // (2026-12-19) the tour's practice form is always walked in sight, field after field, even with
    // nothing saved yet (a new person who skipped the onboarding): what nothing saved answers stays
    // empty, marked as theirs, never made up and never filled out of sight
    if (opts.guided && pointer && (havePayload || (_tourRun && isTourForm(url)))) {
      _fillPhase = "walking the form";
      // the saved how-did-you-hear answer orders which categories of a nested list the form read
      // opens first (the plan still decides the answer)
      const heard = payload && payload.answers ? String(payload.answers.hear_about_us || "") : "";
      await wc.executeJavaScript(`window.TailorAutofill.setHints && window.TailorAutofill.setHints(${JSON.stringify({ hear_about_us: heard })})`, true).catch(() => null);
      // (2026-11-26) frames another origin serves are walked in the same pass, in sight
      fr = await openFrameSession(wc);
      if (fr) walkFrames = await prepareWalkFrames(fr);
      walked = await guidedWalk(wc, recordId, url, page, (t) => sendProgress(Object.assign({ record_id: recordId || null, page }, t)), !!opts.retryAsked, walkFrames, fr, payload,
                                !!opts.samePlanSkip && !opts.retryAsked);
      lap("walk", "filling the page");
      // a newer walk took the page over: this run is over, it says and does nothing more
      if (walked && walked.superseded) {
        if (fr) { try { fr.close(); } catch (e) { /* gone */ } fr = null; }
        console.log("[walk] superseded by a newer fill of the page: this run ends here");
        return { ok: false, reason: "superseded", page };
      }
      { const c = cutNow(); if (c) return c; }
    }
    // (2026-11-26) a guided fill whose walk could not run (no pointer) fills nothing in frames: a
    // frame's form is never filled out of sight
    const noFrameFill = !!opts.guided && !walked;
    const fillExpr = (budgetMs) => (havePayload
      ? pageWorld.handOver(`(window.TailorAutofill.setTrace(${!!debugLine}), window.TailorAutofill.setPointer(${pointer && !walked}), window.TailorAutofill.fillAsync(${JSON.stringify(payload)}, ${JSON.stringify({ budgetMs })}))`) : "null");
    const pres = [];
    let searchTrouble = [];                              // labels of lists whose search did not finish
    if (havePayload && !walked) {
      try { pres.push(await run("filling the page", "engine", (b) => wc.executeJavaScript(fillExpr(b), true), beatMain)); } catch (e) { /* fill what we can below */ }
      tally(pres[0]);
      if (pres[0] && debugLine) for (const line of (pres[0].trace || [])) debugLine("engine: " + line);
      if (!pres[0] && debugLine) {                         // cut or silent: what it had got to, if the page still answers
        const sofar = await fillKeys.capped(wc.executeJavaScript("window.TailorAutofill.takeTrace()", true), 1000);
        for (const line of (Array.isArray(sofar) ? sofar : [])) debugLine("engine (cut): " + line);
        if (!Array.isArray(sofar)) debugLine("engine (cut): the page did not answer a plain call either");
      }
      // Real input, after the engine's pass: each bounded, each field once, and a page that stops
      // answering ends it at once (the fill carries on to its report).
      if (pres[0] && pres[0].left_open) counts.left_open = pres[0].left_open;
      // what the fill's overall cap still allows the real-input jobs (0: skipped)
      const inputRoom = () => Math.max(0, C.overall - (Date.now() - t0) - 3000);
      if (pres[0] && pres[0].keys && pres[0].keys.length && inputRoom() >= 1000) {
        lap("engine", "typing the dates");
        // a typed date counts as filled only when the page holds it (the engine reads it back)
        const kr = await typeKeyOps(wc, pres[0].keys, inputRoom());
        pres[0].filled = (pres[0].filled || 0) + kr.landed;
        // Typing the dates and searching a list are extras after the engine's own fill: a
        // problem in them is counted (and the field named in ``left``), and NEVER makes the fill
        // timed out or stalled. Only the engine going silent is a stall.
        if (kr.timed_out) counts.keys_cut = 1;
        lap("keys", "filling the page");
      }
      if (pres[0] && pres[0].searches && pres[0].searches.length && inputRoom() >= 1000) {
        lap("engine", "searching a list");
        const sr = await searchPicks(wc, pres[0].searches, inputRoom());
        pres[0].filled = (pres[0].filled || 0) + sr.picked;
        counts.left_open = (counts.left_open || 0) + sr.left_open;
        if (sr.timed_out) counts.search_cut = 1;
        searchTrouble = sr.trouble || [];
        lap("search", "filling the page");
      }
    }
    if (debugLine && havePayload) {                        // what the engine noted while the shell typed and searched
      const more = await fillKeys.capped(wc.executeJavaScript("window.TailorAutofill.takeTrace()", true), 1000);
      if (Array.isArray(more)) for (const line of more) debugLine("engine: " + line);
    }
    lap("engine", "reading the form");
    { const c = cutNow(); if (c) return c; }
    if (!fr) fr = await openFrameSession(wc);
    const liveFrames = [];
    for (const ctx of (fr ? fr.ctxs : [])) {
      const b = await fr.eval(ctx, "window.TailorAutofill.pageBlocker()");
      if (b === "auth") continue;                          // a sign-in inside the frame: theirs
      liveFrames.push(ctx);
      // (2026-11-26) a walked page's frames were walked too: nothing is filled out of sight
      if (havePayload && !walked && !noFrameFill) {
        const p = await run("filling the page", "engine", (b) => fr.eval(ctx, fillExpr(b), FRAME_PHASE_MS), beatIn(ctx));
        pres.push(p); tally(p);
      }
    }
    const pre = sumPre(pres);
    counts.engine_filled = pre.filled;

    // The form read: ONE cap across the page and its frames (each is told what is left of it).
    const extractEnds = Date.now() + (fillBudget.room(C, "extract", Date.now() - t0) || 0);
    const extract = () => `window.TailorAutofill.extractFormAsync(${JSON.stringify({ onlyEmpty: true, budgetMs: Math.max(1, extractEnds - Date.now() - C.grace) })})`;
    const readForm = async (start, beat) => {
      const capMs = extractEnds - Date.now();
      if (capMs < 500 || (cut && cut.stalled)) {
        // no time left to open dropdowns: the fields as they stand (a plain, fast read)
        if (!(cut && cut.stalled)) { cut = cut || { phase: "reading the form", stalled: false }; return (await start("window.TailorAutofill.extractForm({ onlyEmpty: true })").catch(() => null)) || []; }
        return [];
      }
      const r = await fillBudget.runPhase({ name: "reading the form", capMs, stallMs: C.stall, pollMs: C.poll, graceMs: 0, start: () => start(extract()), beat });
      if (r.timedOut) {
        // The read with open dropdowns did not come back. That is a stall only if the page no
        // longer answers at all: ask it for the plain read (no waits on the page side). If that
        // answers, the fill carries on with those fields; a fill is never thrown away because
        // the slower read ran out of time.
        const plain = await fillKeys.capped(start("window.TailorAutofill.extractForm({ onlyEmpty: true })"), 3000);
        const alive = plain !== fillKeys.TIMED_OUT && plain != null;
        if (debugLine) debugLine("readForm: the read with dropdowns " + (r.stalled ? "went silent" : "ran out of time") + "; the plain read " + (alive ? "answered" : "did not answer"));
        cut = cut && cut.stalled ? cut : { phase: "reading the form", stalled: r.stalled && !alive };
        return alive && Array.isArray(plain) ? plain : [];
      }
      return r.value || [];
    };
    // the page itself was walked: its boxes are done or the person's (frames are read as before)
    let fields = walked ? [] : await readForm((expr) => wc.executeJavaScript(expr, true), beatMain);
    if (!walked && !noFrameFill) for (const ctx of liveFrames) fields = fields.concat(await readForm((expr) => fr.eval(ctx, expr, FRAME_PHASE_MS), beatIn(ctx)));
    lap("extract", fields.length ? "the AI planned " + fields.length + " fields" : "checking what is left");

    let applied = { filled: 0, uploaded: 0, pending_upload: 0, skipped: 0 };
    const files = [];                                     // the agent's Review answers list
    let planReason = "", wantsLetter = false, letterAttached = false, declined = 0, planCost = 0;
    // (2026-11-26) The AI plan only for fields it has not planned on this page yet: an agent step
    // on a page that did not change asks the model nothing (6 to 17 plan calls an application).
    const pkey = finishRules.planKey(recordId, url);
    const unplanned = finishRules.unplannedFields(_planned.get(pkey), fields);
    const skipPlan = !!(opts.samePlanSkip || walked) && fields.length > 0 && unplanned.length === 0;
    if (skipPlan) { counts.plan_skipped = 1; planReason = "already-planned"; }
    if (fields.length && !skipPlan && !(cut && cut.stalled) && fillBudget.room(C, "plan", Date.now() - t0)) {
      let plan = null;
      try {
        // Capped (PLAN_MS): a slow model call ends this page's plan with a reason instead of
        // running the whole fill past the agent's cap; what the engine filled stands.
        const resp = await net.fetch(SERVER + "/api/autoapply/plan", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Tailor-Extension": "1", ...SESSION_HEADER },
          body: JSON.stringify({ url, record_id: recordId, fields }),
          signal: AbortSignal.timeout(fillBudget.room(C, "plan", Date.now() - t0) || 1000),
        });
        plan = resp.ok ? await resp.json() : null;
        _planned.set(pkey, finishRules.notePlanned(_planned.get(pkey), fields));
        while (_planned.size > 40) _planned.delete(_planned.keys().next().value);
        planCost = (plan && Number(plan.cost)) || 0;
      } catch (e) {
        plan = (e && (e.name === "TimeoutError" || e.name === "AbortError"))
          ? { ok: false, reason: "The AI planner took longer than " + Math.round(PLAN_MS / 1000) + " s on " + fields.length + " fields." } : null;
      }
      lap("plan", "filling the planned fields");
      wantsLetter = !!(plan && plan.wants_letter);
      if (plan && plan.ok) {
        const ops = plan.ops || [];
        const routed = frames.routeOps(ops, liveFrames);
        const uploadPath = new Map(ops.filter((o) => o.op === "upload" && o.path).map((o) => [o.ref, o.path]));
        const uploadFrom = new Map(ops.filter((o) => o.op === "upload").map((o) => [o.ref, o.from === "letter" ? "cover_letter" : "resume"]));
        const resumePath = uploadPath.size ? (ref) => uploadPath.get(ref) || "" : "";
        letterAttached = ops.some((o) => o.op === "upload" && o.from === "letter");
        declined = ops.filter((o) => o.from === "eeo_decline").length;
        const runOps = (list, budgetMs) => `window.TailorAutofill.applyOpsAsync(${JSON.stringify(list)}, ${JSON.stringify({ budgetMs })})`;
        const reports = [];
        counts.planned = ops.length;
        if (routed.main.length) {
          const rep = await run("filling the planned fields", "ops", (b) => wc.executeJavaScript(runOps(routed.main, b), true), beatMain);
          reports.push(rep);
          if (rep && (rep.uploads || []).length && resumePath) {
            if (pointer) wc.executeJavaScript(POINT_UPLOAD_JS, true).catch(() => null);
            const seen = [];
            applied.uploaded += await cdpUploadFiles(wc, rep.uploads, resumePath, seen);
            for (const x of seen) files.push({ kind: uploadFrom.get(x.ref) || "resume", path: x.path, how: x.how, earlier: !!x.earlier });
          }
        }
        for (const [ctx, list] of routed.byFrame) {
          const rep = await run("filling the planned fields", "ops", (b) => fr.eval(ctx, runOps(list, b), FRAME_PHASE_MS), beatIn(ctx));
          reports.push(rep);
          if (rep && (rep.uploads || []).length && resumePath) {
            for (const ref of rep.uploads) {
              const n = await frames.uploadInFrame(fr.cdp, ctx, [ref], resumePath(ref));
              applied.uploaded += n;
              if (n) files.push({ kind: uploadFrom.get(ref) || "resume", path: resumePath(ref), how: "attached" });
            }
          }
        }
        for (const rep of reports) {
          applied.filled += (rep && rep.filled) || 0;
          applied.skipped += (rep && rep.skipped) || 0;
          applied.pending_upload += ((rep && rep.uploads) || []).length;
          tally(rep);
        }
        counts.ops_filled = applied.filled;
        applied.pending_upload = Math.max(0, applied.pending_upload - applied.uploaded);
        lap("ops", "checking what is left");
      } else {
        planReason = (plan && plan.reason) || "no-plan";
      }
    }

    // (2026-11-18) The page stopped answering during the fill (no heartbeat): nothing more is
    // asked of it. The agent treats this, and only this, as a hang (its reload ladder).
    if (cut && cut.stalled) {
      lap("leftover", "");
      const stalled = { ok: false, reason: "stalled", timed_out: true, stalled: true, timed_out_phase: cut.phase, page, cost: planCost,
                        filled: pre.filled + applied.filled, left: [], ms, counts };
      console.log("[fill] " + fillBudget.fillLogLine(stalled));
      return stalled;
    }
    { const c = cutNow(); if (c) return c; }
    // What is still blank and needs the person, across the page and its frames.
    let left = (await wc.executeJavaScript("window.TailorAutofill.leftover()", true)) || [];
    for (const ctx of liveFrames) left = left.concat((await fr.eval(ctx, "window.TailorAutofill.leftover()")) || []);
    left = [...new Set(left.concat(searchTrouble))].slice(0, 60);
    if (walked && !walked.modal) {
      // the required boxes still empty are outlined, in page order, for Next / Previous and the end
      const outline = `(() => { const T = window.TailorAutofill; let n = 0;
        for (const f of T.extractForm({ onlyEmpty: true })) if (f.required && T.markNeeds(f.ref)) n++; T.tidyMenus(); return n; })()`;
      await wc.executeJavaScript(outline, true).catch(() => 0);
      for (const ctx of liveFrames) await fr.eval(ctx, outline);
    }
    if (walked) {
      applied.filled += walked.filled; applied.uploaded += walked.uploaded;
      for (const f of walked.files) files.push(f);
      planCost += walked.cost;
    }
    // (the agent only) What this fill set and where each value came from, for the Review answers
    // list at Ready to send. Kept in the shell: never in the fill report, a log or a model call.
    let answers = [];
    if (opts.answers) {
      const take = "window.TailorAutofill.takeFillLog ? window.TailorAutofill.takeFillLog() : []";
      try { answers = (await wc.executeJavaScript(take, true)) || []; } catch (e) { answers = []; }
      for (const ctx of liveFrames) answers = answers.concat((await fr.eval(ctx, take).catch(() => [])) || []);
    }
    lap("leftover", "finishing");
    const filled = pre.filled + applied.filled;

    // (2026-11-26) A resume went in: the site's own parse may fill the contact boxes again over
    // ours a few seconds later (Ashby put the resume's email back). Guarded in the page for a
    // while; nothing waits for it.
    if (applied.uploaded && havePayload && !walked) {
      wc.executeJavaScript(pageWorld.handOver(`window.TailorAutofill.guardContact(${JSON.stringify(payload.fields || {})}, 15000)`), true).catch(() => null);
    }
    await armCorrections(wc); armSuccessWatch(wc, url, recordId);
    noteFilled(recordId, wc.getURL() || url, true);
    watchSnapshots(wc);
    wc.executeJavaScript("window.TailorAutofill && window.TailorAutofill.armSubmitSnapshot && window.TailorAutofill.armSubmitSnapshot()", true).catch(() => null);
    // (2026-11-26) a Submit inside a same-origin frame (iCIMS): signals for the sent detector
    if (walked) armTopFrameSubmitWatch(wc);
    // Enter in a filled form never sends it; a script never clicks its Submit (Meriton, 2026-11-26),
    // in the top page, its same-origin frames and (2026-11-26) every frame another origin serves
    wc.executeJavaScript("window.TailorAutofill && window.TailorAutofill.armSubmitGuard && window.TailorAutofill.armSubmitGuard()", true).catch(() => null);
    for (const ctx of liveFrames) await fr.eval(ctx, "window.TailorAutofill.armSubmitGuard()");
    if (fr) {
      // a walk that went into frames keeps them for the person's turn (the Enter flow, the pointer)
      const held = walked && walkFrames.length ? walkFrames.filter((c) => liveFrames.includes(c.raw)) : [];
      if (held.length) holdGuideFrames(wc, fr, held, { url, recordId }); else fr.close();
      fr = null;
    }
    const sig = await mainSignature(wc);
    if (!opts.fromWatch) armPageWatch(wc, recordId, page, sig);
    if (walked && walked.modal) {
      // the site's window is up: the caller reads it and acknowledges it in sight, then walks on
      runlog.sendWith(postApp, () => runlog.popupStop(_runs.current(recordId), walked.modal,
                                                      { url: wc.getURL() || url, cost: planCost, version: app.getVersion() }));
      return { ok: true, modal: walked.modal, filled, uploaded: applied.uploaded, left: [], page, ms, counts, cost: planCost,
               ...(opts.answers ? { answers, files } : {}) };
    }
    if (!filled && !applied.uploaded && !fields.length && !left.length) {
      // A whole-page bot check instead of the form (SmartRecruiters' DataDome page): say so, so
      // the person clears it themselves; we never touch the challenge (CLAUDE.md section 7).
      if (blocker === "captcha") return { ok: false, reason: "blocked", blocker, page };
      return { ok: false, reason: "no-fields", page };
    }
    // one line per fill: the phase timings and the counts (never a value or a label)
    const cost = { filled, left, ms, counts, timed_out: !!cut, timed_out_phase: cut ? cut.phase : "", stalled: false };
    console.log("[fill] " + fillBudget.fillLogLine(cost));
    if (!filled && !applied.uploaded && planReason && planReason !== "already-planned") return { ok: false, reason: planReason, page, left, wants_letter: wantsLetter, ms, counts, cost: planCost,
                                                             timed_out: !!cut, timed_out_phase: cut ? cut.phase : "" };
    const report = { page, url: wc.getURL() || url, filled, left, system: pre.system };
    recordFillReport(recordId, report);
    if (!opts.quiet) sendProgress(Object.assign({ record_id: recordId || null, message: pageMessage(page, filled, left) }, report));
    return { ok: true, filled, uploaded: applied.uploaded, pending_upload: applied.pending_upload,
             skipped: applied.skipped, left, page,
             // (2026-12-02) the fields the walk handed to the person after two tries: the finish
             // leaves them alone (finish.js needsFinish, agent.js)
             // (a later fill of the page, the agent's: the earlier walks' hand-overs too)
             handed: [...new Set((walked ? (walked.notes || []).map((n) => n.label) : []).concat(handedOn(recordId, wc.getURL() || url)).filter(Boolean))], wants_letter: wantsLetter, letter_attached: letterAttached,
             declined,
             system: pre.system, system_name: pre.system_name, next_page: pre.next_page,
             continue_hint: pre.continue_hint, submit_highlighted: pre.submit_highlighted,
             captcha: pre.captcha, ms, counts, cost: planCost,
             // a phase ran out of time while the page was still answering: what was filled
             // stands, and the caller carries on from the page as it is (fill_budget.js)
             timed_out: !!cut, timed_out_phase: cut ? cut.phase : "",
             // (2026-12-24) Maud's looks at stubborn boxes on this page: each one's time and outcome
             ...(walked && walked.eyes && walked.eyes.length ? { eyes: walked.eyes } : {}),
             ...(opts.answers ? { answers, files } : {}) };
  } catch (err) {
    return { ok: false, reason: "inject-failed" };
  } finally {
    if (fr) fr.close();
    // (2026-12-02) the page is the person's now: what they answer on it is learned
    if (!wc.isDestroyed()) armLearn(wc, recordId);
  }
}

// ------------------------------------------------------------- the one-time code page
// (2026-12-11, Walmart)
// The one-time code page rides the email step's hand-back (reason "email-step", state "code"):
// every path that stops for the email page stops here too, and the bar says the one line.
async function codeStepTurn(wc, recordId, page, cs, opts) {
  if (!opts.fromWatch) {
    armPageWatch(wc, recordId, page, await mainSignature(wc));
    if (opts.pointer && !opts.quietPane && await pointerOn(wc)) {
      const ref = JSON.stringify(cs.ref);
      await wc.executeJavaScript(`(() => { const T = window.TailorAutofill; if (T.pointAt) T.pointAt(${ref}, "Your code"); return true; })()`, true).catch(() => false);
    }
  }
  const info = { host: hostOfPage(wc), state: "code", tick: false };
  sendProgress({ record_id: recordId || null, page, filled: 0, left: [], email_step: info, message: codeStepLine() });
  return { ok: false, reason: "email-step", email_step: info, page };
}
function codeStepLine() { return "Enter the code they sent you. I'll fill the form after."; }
// the line for either of the person's first steps (the agent can meet either one)
function personStepLine(info) { return info && info.state === "code" ? codeStepLine() : emailStepLine(info); }

// ------------------------------------------------------------- the email-first step
// (2026-11-26, owner decision; docs/apply-failure-modes.md case 7.) A page that only asks for an
// email before the application (autofill_core emailStep: read from its shape). Asked once per
// site on the bar and the Orb ("This site creates a profile with your email. Fill it in for
// you?"); the answer is kept per site (/api/autofill/email-step, editable on Memory).
// (2026-12-24, AutoZone on Oracle) no longer asked: nothing is typed or pressed on it, like any
// sign-in page; the person is told with the sign-in line. Never Next, never the check box or the
// captcha, never a password, never a code. The page watch fills the form once they are through.
function hostOfPage(wc) { try { return new URL(wc.getURL()).hostname.replace(/^www\./, ""); } catch (e) { return ""; } }
async function emailStepTurn(wc, recordId, page, es, opts) {
  const host = hostOfPage(wc);
  const pref = host ? await getApp("/api/autofill/email-step?host=" + encodeURIComponent(host)) : null;
  // (2026-12-24, AutoZone on Oracle: the email typed and NEXT pressed on the email-first page) the
  // page is the person's like any sign-in: nothing is typed or pressed, whatever was saved for
  // this site; the page watch fills the form once they are through
  void pref;
  const state = "self";
  if (!opts.fromWatch) armPageWatch(wc, recordId, page, await mainSignature(wc));
  const info = { host, state, tick: !!es.tick || !!es.captcha, button: es.button || "" };
  sendProgress({ record_id: recordId || null, page, filled: 0, left: [], email_step: info, message: emailStepLine(info) });
  return { ok: false, reason: "email-step", email_step: info, page };
}
// (2026-12-24) the sign-in stop line: the email-first page is a way in, the person's like a sign-in
function emailStepLine(info) {
  void info;
  return "Sign in or create your account here. I'll fill the form after.";
}
// The person's answer to the ask (an older bar's): kept for this site; nothing is typed (2026-12-24).
ipcMain.handle("assist:email-step", async (_e, choice, recordId) => {
  const wc = pane && !pane.webContents.isDestroyed() ? pane.webContents : null;
  if (!wc) return { ok: false };
  const host = hostOfPage(wc);
  const c = choice === "yes" ? "yes" : "self";
  if (host) await postApp("/api/autofill/email-step", { host, choice: c });
  const state = "self";
  // read for the button's own word; (2026-12-24) the email is never typed for the person
  const es = await wc.executeJavaScript("window.TailorAutofill && window.TailorAutofill.emailStep ? window.TailorAutofill.emailStep() : null", true).catch(() => null);
  const info = { host, state, tick: !!(es && (es.tick || es.captcha)), button: (es && es.button) || "" };
  return { ok: true, email_step: info, message: emailStepLine(info) };
});

// ------------------------------------------------------------- an upload box that takes only drops
// (2026-11-26, audit case 9) No file input took the resume, and the page has a box that accepts a
// dropped file (autofill_core dropZones): the page scrolls to it, the pointer says "Uploading
// resume", and the file is dragged in through CDP (drop_upload.js). Read back before it counts.
async function dropResume(wc, filePath) {
  if (!filePath || !fs.existsSync(filePath) || !wc || wc.isDestroyed()) return false;
  let zones = [];
  try { zones = (await wc.executeJavaScript("window.TailorAutofill && window.TailorAutofill.dropZones ? window.TailorAutofill.dropZones() : []", true)) || []; } catch (e) { zones = []; }
  if (!zones.length) return false;
  await pointerOn(wc);
  const pt = await wc.executeJavaScript(dropUpload.POINT_JS(zones[0].ref), true).catch(() => null);
  if (!pt || !pt.inView) return false;
  await new Promise((r) => setTimeout(r, 450));       // the person sees where it goes
  const release = acquireDebugger(wc);
  if (!release) return false;                         // DevTools holds the page: the resume is theirs
  let r = null;
  try { r = (await ownTarget.ownPoint(paneIo(wc), pt.x, pt.y)) ? await dropUpload.dropFile((m, p) => wc.debugger.sendCommand(m, p), pt, filePath) : null; }
  finally { release(); }
  if (!r || !r.ok) return false;
  await new Promise((res) => setTimeout(res, 1500));
  const took = await fillKeys.capped(wc.executeJavaScript(`window.TailorAutofill.dropTook(${JSON.stringify(zones[0].ref)}, ${JSON.stringify(path.basename(filePath))})`, true).catch(() => false), 5000);
  if (took === true) armContactGuard(wc);
  return took === true;
}

// ------------------------------------------------------------- multi-page forms
// Workday, SmartRecruiters, Taleo and iCIMS split an application over several pages. After a
// fill, the shell watches the pane; when the PERSON presses Next/Continue and a new page of
// questions appears (a URL change, a frame navigating, or the form's fields changing in a
// single-page app), it fills that page too and says so ("Page 2 filled: 9 fields"). It never
// presses Next or Submit itself, and at a sign-in / create-account wall it stops and says so;
// once the person is past it, the next page fills as usual. One watch at a time, 30 minutes max.
function sendProgress(info) {
  fillRun.beat();                                       // a line said: the run is alive
  // A quiet (Auto) run: every line is marked, so the page shows no bar for it.
  if (paneQuiet && info && !info.quiet) info = Object.assign({}, info, { quiet: true });
  if (info && info.agent && info.finish && info.record_id != null) {
    _finishMsg.set(String(info.record_id), { message: info.message || "", state: info.state || "",
                                             fields: Array.isArray(info.fields) ? info.fields.slice(0, 5) : [],
                                             cost: info.activity && info.activity.cost != null ? info.activity.cost : null,
                                             step: info.activity ? Number(info.activity.step) || 0 : 0,
                                             page: info.activity ? Number(info.activity.page) || 0 : 0 });
  }
  if (win && !win.isDestroyed()) win.webContents.send("autoapply:progress", info);
}
function recordFillReport(recordId, report) {
  if (recordId === undefined || recordId === null || recordId === "") return;
  postApp("/api/autoapply/fill-report", Object.assign({ record_id: recordId }, report));
}

async function mainSignature(wc) {
  try {
    const has = await wc.executeJavaScript("!!window.TailorAutofill", true);
    if (!has) await wc.executeJavaScript(autofillCore(), true);
    return await wc.executeJavaScript("window.TailorAutofill.pageSignature()", true);
  } catch (e) { return null; }
}


let _appLink = null;                 // { href, jobStage, at }: a new-tab link just pressed in the pane (agent.js appLink, pane_preload.js)
const APP_LINK_MS = 8000;
let _pageWatch = null;
const PAGE_WATCH_IDLE_MS = 90 * 60 * 1000;
const _readyReached = new Set();     // records whose run reached Review: only the person's Autofill runs again

const _planned = new Map();          // record + page -> the fields the AI plan was asked about (finish.js)
const finishRules = require("./finish");
// (2026-12-10) Autofill run logging (runlog.js): one random run id per Autofill press, on every event
// of that run; a run_finished at its end, the finish decision, a site pop-up. Fire-and-forget only.
const runlog = require("./runlog");
const _runs = runlog.createRuns();
function logRunEnd(recordId, run, ended, url) {
  runlog.sendWith(postApp, () => runlog.runFinished(run, ended, { url: url || paneUrl(), version: app.getVersion() }));
}
function paneUrl() {
  try { return pane && !pane.webContents.isDestroyed() ? pane.webContents.getURL() || "" : ""; } catch (e) { return ""; }
}
function pageNumberFor(wc, recordId, sig) {
  const w = _pageWatch;
  if (!w || w.wc !== wc || w.recordId !== recordId) return 1;
  return isNewPage(w.labels, sig) ? w.page + 1 : Math.max(1, w.page);
}

function armPageWatch(wc, recordId, page, sig) {
  disarmPageWatch();
  // (live check 2026-11-27) the watch belongs to this page's job: anchored, so another job lets it
  // go (an email-first step or a sign-in wall arms it without a fill; the watch then filled the
  // next site's form for that application)
  noteFilled(recordId, wc.getURL() || "", true);
  // (2026-12-03, Tyson Foods: page 3 was not filled after the person's Save and Continue) the watch
  // lets go after PAGE_WATCH_IDLE_MS with no change on the page, never at a fixed time after it was
  // armed (the person had spent half an hour putting page 2 right by hand)
  const st = { wc, recordId, page, labels: new Set((sig && sig.labels) || []),
               url: wc.getURL() || "", started: Date.now(), active: Date.now(), seen: "", busy: false, wallSaid: false,
               visited: new Set([finishRules.watchPageKey(sig || {})]), maxStep: Number(sig && sig.step) || 0,
               timer: null, debounce: null, handlers: [] };
  const check = async (reason) => {
    if (st.busy || _pageWatch !== st || !pane || pane.webContents !== wc || wc.isDestroyed()) return;
    // (2026-12-08, Microsoft Careers: the person's Autofill went silent and Stop did nothing) a watch
    // armed on an earlier page never starts a fill while another fill runs (a list the walk opened
    // looked like a new page): it superseded the person's run, which then had no Stop to answer
    if (_fillBusy > 0 || fillRun.active()) return;
    if (Date.now() - st.active > PAGE_WATCH_IDLE_MS) { disarmPageWatch(); return; }
    st.busy = true;
    try {
      const s = await mainSignature(wc);
      if (!s) return;
      const seen = (s.labels || []).join("|") + "#" + (s.empty || 0) + "#" + String(s.url || "");
      if (seen !== st.seen) { st.seen = seen; st.active = Date.now(); }
      if (s.success) { disarmPageWatch(); return; }      // the success watch takes it from here
      // (2026-12-03, Mass General Brigham: "All filled. Check it, then carry on" showed while the
      // person typed on Workday's Create Account / Sign In page) a page with a password box is the
      // sign-in: its own line stays until the page changes
      if (s.blocker === "auth" || (s.password && st.wallSaid)) {
        if (!st.wallSaid) {
          st.wallSaid = true;
          // (2026-12-02) the saved sign-in first; signed in, the next check fills the page after it
          const si = await savedSignin(wc, wc.getURL() || "");
          if (si && si.ok) {
            sendProgress({ record_id: recordId || null, page: st.page + 1, guide: true, signed_in: true, message: signinAuto.SIGNED_IN_LINE });
            await afterSavedSignin(wc);
            st.wallSaid = false;
            return;
          }
          sendProgress({ record_id: recordId || null, page: st.page + 1, wall: "auth", filled: 0,
                         left: [], message: si ? signinAuto.failLine(si.site || companyNow() || si.host, si.why) : wallMessage(st.page + 1), signin_failed: !!si });
        }
        return;
      }
      const urlNow = wc.getURL() || "";
      const framed = reason === "frame" && s.cross_frames > 0;
      if (!isNewPage(st.labels, s) && !framed) {
        if (urlNow !== st.url && s.labels.length) { st.url = urlNow; }
        return;
      }
      const next = st.page + 1;
      // (2026-12-03) a new page: the old page's needs line goes at once ("One for you: Upload a
      // file" stayed up on the next page)
      sendProgress({ record_id: recordId || null, page: next, page_changed: true, message: "Page " + next });
      // (2026-12-03, Mass General Brigham: the person pressed Back from Review to correct a field, the
      // walk ran and the agent pressed on to Review while they typed) a page this run has been on
      // before is the person's correction, and a run that reached Review is over: nothing runs by itself
      const skip = finishRules.watchSkip(st, s, recordId != null && _readyReached.has(String(recordId)));
      if (skip) {
        console.log("[watch] a new page, not filled by itself (" + skip + ")");
        st.labels = new Set(s.labels); st.url = urlNow;
        return;
      }
      if (!framed && !s.empty) {
        // nothing to fill: the page still ends the way a filled one does (what it asks, an
        // assessment to take, its own Next), never the old page's line
        st.labels = new Set(s.labels); st.page = next; st.url = urlNow;
        if (s.password) return;                          // a sign-in or account page: its own line
        let ended = null;
        try { ended = await guideEnd({ ok: true, filled: 0, left: [] }); } catch (e) { ended = null; }
        if (ended && ended.guide && _pageWatch === st) {
          sendProgress({ record_id: recordId || null, page: next, filled: 0, left: ended.left || [], page_end: ended,
                         message: pageMessage(next, 0, ended.left || []) });
        }
        return;
      }
      // (2026-12-02, U.S. Bank's Workday page 2: "Page 2: filled 8. 1 need you", the field named only
      // under Details, and already answered) the page's fill ends the way Autofill's does: the final
      // check on the page as it is now, the pointer on the first field left for the person (named on
      // the bar), else on the page's own Next / Submit. No count-only line in between.
      // (2026-12-02, Kofi: "it filled this last page with its arms folded") this fill marks the Orb
      // typing for its whole length, like Autofill's own: a start, and an end that always comes
      let res = null;
      sendProgress({ record_id: recordId || null, page: next, page_fill: "start", message: "Filling the page" });
      // (2026-12-03) the app is at work on the form for the page's whole fill: no sent ask, no
      // "the site did not take it" line, no model reading the half-filled page (see armSuccessWatch)
      st.filling = true; st.fillAt = Date.now();
      // (2026-12-10) the run log: this page is the next part of the same run (runlog.js)
      let wrun = null;
      try { wrun = _runs.part(recordId); } catch (e) { wrun = null; }
      _fillBusy++;
      try {
        // (2026-12-07) the same guard as the person's Autofill: their Stop ends it, a page that
        // stops answering ends it, and the end line says so (fill_run.js)
        const out = await fillRun.run(async () => {
          const fillHere = () => runAutoApplyOnPane(recordId, { page: next, fromWatch: true, pointer: true, guided: true, quiet: true });
          res = await walkPastTerms(await fillHere(), recordId, null, fillHere);
          if (!(res && res.ok !== false && !res.modal && _pageWatch === st && !wc.isDestroyed())) return null;
          let ended = null;
          // (2026-12-02, Tyson Foods' My Experience was left half empty) a page filled after the
          // person's Save and Continue ends the way Autofill's does: when Autofill was asked to
          // finish (the app's own Autofill and apply buttons), what the walk left that the person's
          // material answers is finished by the agent (finish.js decides), then the end line
          const last = recordId != null ? _assistOpts.get(String(recordId)) : null;
          try {
            if (last && last.finish && !agent.busy()) {
              _fillBusy++;
              try { ended = await finishAndEnd(Object.assign({}, last, { recordId, url: wc.getURL() || urlNow }), res); }
              finally { _fillBusy--; }
            } else ended = await guideEnd(res);
          } catch (e) { ended = res; }
          return { ended: ended || res };
        });
        if (out && out.cut) {
          if (out.reason !== "superseded") sendProgress({ record_id: recordId || null, page: next, filled: 0, left: [], page_end: out, message: fillRunMod.cutLine(out.cut, out.field) });
        } else if (out && out.ended) {
          const e2 = out.ended;
          // the person moved on (or submitted): nothing is said about the page that went
          if (!(e2 && e2.reason === "page-gone")) sendProgress({ record_id: recordId || null, page: next, filled: e2.filled, left: e2.left || [],
                         page_end: e2, message: pageMessage(next, e2.filled, e2.left || []) });
        }
        if (wrun) logRunEnd(recordId, wrun, out ? (out.cut ? out : out.ended) : res, urlNow);
      } finally {
        st.filling = false;
        _fillBusy--;
        _lastFillEnd = Date.now();
        sendProgress({ record_id: recordId || null, page: next, page_fill: "end", message: "Filled the page" });
      }
      // (2026-12-03) the page went while it was being filled (the person moved on): the watch has
      // not seen the page they are on now, so its next look fills it (forward) or leaves it (Back)
      if (_pageGoneAt >= st.fillAt) {
        st.page = next; st.labels = new Set(s.labels); st.url = urlNow; st.wallSaid = false;
        return;
      }
      const after = await mainSignature(wc);
      if (framed && !(res && res.ok)) return;            // an ad or widget frame reloading
      st.page = Math.max(next, Number(st.page) || 0);     // a finish that walked on keeps its page (anchorWatch)
      st.labels = new Set((after && after.labels) || s.labels);
      st.url = wc.getURL() || urlNow;
      st.wallSaid = false;
    } finally {
      st.busy = false;
    }
  };
  const soon = (reason) => () => {
    clearTimeout(st.debounce);
    st.debounce = setTimeout(() => check(reason), 1200);     // let the new page render first
  };
  for (const [ev, reason] of [["did-navigate", "nav"], ["did-navigate-in-page", "nav"],
                              ["did-finish-load", "nav"], ["did-frame-navigate", "frame"]]) {
    const h = ev === "did-frame-navigate"
      ? (_e, _url, _code, _status, isMainFrame) => { if (!isMainFrame) soon(reason)(); }
      : soon(reason);
    wc.on(ev, h);
    st.handlers.push([ev, h]);
  }
  st.timer = setInterval(() => check("poll"), 1500);         // single-page apps change no URL
  _pageWatch = st;
}
function disarmPageWatch() {
  const st = _pageWatch;
  if (!st) return;
  _pageWatch = null;
  clearInterval(st.timer);
  clearTimeout(st.debounce);
  try { for (const [ev, h] of st.handlers) st.wc.removeListener(ev, h); } catch (e) { /* pane gone */ }
}

// ------------------------------------------------------------- the ONE apply path
// Every "Fill application" / "Apply" / "Open application" button in the app comes here, so the
// behaviour is the same everywhere: open the application in the in-app pane, run the best fill
// (site recipe, then the AI plan, then the resume upload), then ask the ENGINE whether this site
// may be submitted by SponsorJobs (submit.policy.apply_decision). Only a site on the verified
// AUTO allowlist is ever clicked; everywhere else the form is filled and left for the person,
// with the site's submit button scrolled into view and outlined (CLAUDE.md section 7). LinkedIn
// and the other prohibited boards are never filled. A captcha or sign-in wall always stops it.
async function applyDecision(url, pageUrl) {
  try {
    const q = "?url=" + encodeURIComponent(url || "") + "&page_url=" + encodeURIComponent(pageUrl || "");
    const resp = await net.fetch(SERVER + "/api/submit/decision" + q, { headers: SESSION_HEADER });
    if (!resp.ok) return { fill: false, click_submit: false };
    const d = await resp.json();
    return { fill: d.fill === true, click_submit: d.click_submit === true };
  } catch (e) {
    return { fill: false, click_submit: false };   // engine unreachable: never submit, never fill
  }
}

// opts: { url, recordId, resumePath, submit, here }
//   here   -> fill the page already open in the pane (after the person pressed Next / signed in)
//   submit -> the caller is an Apply button; the engine still has the final say per site
// (2026-11-26) The Autofill button's second half (preload's assistApply calls it with the fill's
// own result): the agent finishes only what the fast fill left (finish.js needsFinish), or, for a
// plain fill, the drawn pointer goes. The site's Submit is never pressed on this path.
ipcMain.handle("assist:finish", (_e, opts, report) => {
  const rid = opts && opts.recordId;
  const run = _runs.current(rid);
  // the run's end, logged after it is decided (runlog.js: never awaited, never throws)
  const ended = (x) => {
    // (2026-12-10) the run's "What I did" list rides on its end report to the bar (runlog.didLines)
    try { if (x && typeof x === "object") x.did = runlog.didLines(x, run); } catch (e) { /* the bar does without */ }
    logRunEnd(rid, run, x);
    return x;
  };
  // stopped by the person: the page is theirs, nothing more is checked, pointed at or finished
  if (report && (report.reason === "stopped" || report.reason === "superseded")) { _tourRun = false; return Promise.resolve(ended(report)); }
  // the tour's practice form: the pointer rests on its Submit with the tour's words, never pressed
  // (and the practice run is not logged as an application's run)
  if (_tourRun && opts && opts.tour) { _tourRun = false; return tourEnd(String(opts.tourEnd || "").slice(0, 80)).then(() => report); }
  _fillBusy++;                       // the agent's own navigations never let the application go
  return fillRun.run(() => finishAndEnd(opts || {}, report)).finally(() => { _fillBusy--; }).then(ended);
});
// (2026-12-20, the owner) before Submit, the pointer rests on the practice form's question only the
// person can answer (data-tour-yours), while Maud says she leaves those for them
ipcMain.handle("tour:point-yours", async (_e, label) => {
  const wc = pane && !pane.webContents.isDestroyed() ? pane.webContents : null;
  if (!wc || !isTourForm(wc.getURL() || "")) return false;
  const js = `(async () => { const b = document.querySelector("[data-tour-yours]"), P = window.TailorPointer;
    if (!b || !P) return false;
    const r = b.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight) { b.scrollIntoView({ block: "center", behavior: "smooth" }); await new Promise((d) => setTimeout(d, 450)); }
    return P.at(b, ${JSON.stringify(String(label || "").slice(0, 80))}, { stay: true, on: true }); })()`;
  return fillKeys.capped(wc.executeJavaScript(js, true).catch(() => false), 3000);
});
async function tourEnd(label) {
  const wc = pane && !pane.webContents.isDestroyed() ? pane.webContents : null;
  if (!wc || !isTourForm(wc.getURL() || "")) return;
  const js = `(async () => { const b = document.querySelector("[data-tour-submit]"), P = window.TailorPointer;
    if (!b || !P) return false;
    const r = b.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight) { b.scrollIntoView({ block: "center", behavior: "smooth" }); await new Promise((d) => setTimeout(d, 450)); }
    return P.at(b, ${JSON.stringify(label)}, { stay: true }); })()`;
  await fillKeys.capped(wc.executeJavaScript(js, true).catch(() => null), 3000);
}
async function finishAndEnd(o, report) {
  // the email-first step is the person's: no agent, no needs-you end (emailStepTurn said it)
  if (report && report.reason === "email-step") return report;
  if (report && report.reason === "superseded") return report;       // a newer fill has the page
  // (2026-12-02, live on U.S. Bank) the saved sign-in did not get through: the page is still the
  // sign-in form, so no "Filled 1. Check it, then submit" end (the email box counted as filled) and
  // no second line under it: the one line from the sign-in says what to do
  if (report && report.reason === "blocked" && report.signin_line) return report;
  const t0 = Date.now();
  const r = o.finish ? await finishAfterAutofill(o, report) : report;
  if (r && r.reason === "page-gone") return r;
  if (r && r.reason === "email-step") return r;        // the agent met the email-first page: the person's
  // the same when the finishing agent stopped at a sign-in (its saved sign-in did not get through,
  // or there is none: 2026-12-12, Turo on Workday): its line, not the sign-in form's own boxes as
  // "Email Address: I don't have an answer"
  if (r && r.agent && r.agent.reason === "sign-in" && r.agent.message) {
    return Object.assign({}, r, { ok: false, reason: "blocked", blocker: "auth", signin_line: r.agent.message });
  }
  const wc = pane && !pane.webContents.isDestroyed() ? pane.webContents : null;
  // the pages the agent reached are this application's too
  if (wc && o.recordId != null && r && r.agent) noteFilled(o.recordId, wc.getURL() || "", true);
  const t1 = Date.now();
  const ended = await guideEnd(r);
  // (2026-12-03, Mass General Brigham: "checking its answers was taking too much time") how long the
  // end of a page took: the finish (agent or not) and the final check, for live checks of the pace
  console.log("[finish] the page's end took " + (Date.now() - t0) + "ms (finish " + (t1 - t0) + "ms, final check " + (Date.now() - t1) + "ms"
              + (r && r.review ? ", a read-only review page" : "") + ")");
  return ended;
}

// (2026-11-26) The end of every Autofill: the pointer rests on the first field that needs the
// person (outlined, with Next / Previous on the status line), else on the site's Submit, outlined,
// with "Your turn: check and submit". Never pressed.
const GUIDE_END_JS = `(async () => { const T = window.TailorAutofill; if (!T || !T.guideEnd) return null;
      await T.tidyMenus(); return T.guideEnd(); })()`;
const NEEDS_N_JS = "window.TailorAutofill && window.TailorAutofill.needsList ? window.TailorAutofill.needsList().length : 0";
const GATE_JS = "window.TailorAutofill && window.TailorAutofill.verifyAndMark ? window.TailorAutofill.verifyAndMark() : null";

// THE final verification gate (top page + every frame): fresh from the page, never the walk's own
// count. Every required field empty or marked wrong becomes a needs-you item (ring; the pointer and
// the bubble go to it), duplicate uploads and multi-ticked one-answer groups too. Returns
// {needs, filled, total, items} summed over the page and its frames.
async function finalGate(wc) {
  const sum = { needs: 0, filled: 0, total: 0, items: [], reasons: [], invalid: 0, dup_uploads: 0, multi_ticked: 0 };
  const add = (g) => {
    if (!g || g === fillKeys.TIMED_OUT) return;
    for (const k of ["needs", "filled", "total", "invalid", "dup_uploads", "multi_ticked"]) sum[k] += Number(g[k]) || 0;
    // (2026-12-17) each item's reason beside it (autofill_core needReason), "" when none is sure
    const its = g.items || [];
    // (2026-12-24, the owner's rule) every box that needs the person is named: no cap hides some
    sum.reasons = sum.reasons.concat(its.map((_x, i) => String((g.reasons || [])[i] || "")));
    sum.items = sum.items.concat(its);
  };
  // the frames: the walk's held ones, else opened now (and held, so Next can reach them)
  let gf = guideFramesFor(wc);
  if (!gf) {
    const fr = await openFrameSession(wc);
    if (fr) {
      const ctxs = await prepareWalkFrames(fr);
      if (ctxs.length) { holdGuideFrames(wc, fr, ctxs, { url: wc.getURL() || "", recordId: null }); gf = guideFramesFor(wc); }
      else fr.close();
    }
  }
  const release = acquireDebugger(wc);
  if (release) {
    const cdp = frames.electronCdp(wc.debugger);
    try {
      await frames.axTagRequired(cdp, undefined);
      for (const c of (gf ? gf.ctxs : [])) if (c.raw && c.raw.sessionId) await frames.axTagRequired(cdp, c.raw.sessionId);
    } finally { cdp.dispose(); release(); }
  }
  add(await fillKeys.capped(wc.executeJavaScript(GATE_JS, true).catch(() => null), 8000));
  for (const c of (gf ? gf.ctxs : [])) add(await c.js(GATE_JS, 8000));
  return sum;
}
async function guideEnd(r) {
  const wc = pane && !pane.webContents.isDestroyed() ? pane.webContents : null;
  if (!wc) return r;
  const top = (e, ms) => fillKeys.capped(wc.executeJavaScript(e, true).catch(() => null), ms || 8000);
  const ok = (g) => g && g !== fillKeys.TIMED_OUT;
  // the final check first: what the page holds NOW decides the end, never the walk's count
  let gate = null;
  try { gate = await finalGate(wc); } catch (e) { gate = null; }
  // (2026-11-26) a walk that went into frames: the first place that needs the person may be in a
  // frame (its own pointer relayed to the top page), and an iCIMS Submit sits in its frame
  const gf = guideFramesFor(wc);
  let g = null;
  if (gf && !(await top(NEEDS_N_JS, 3000))) {
    for (const c of gf.ctxs) {
      if (!(await c.js(NEEDS_N_JS, 3000))) continue;
      await guided.syncSight(top, c);
      g = await c.js(GUIDE_END_JS, 8000);
      if (ok(g)) { await guided.bringIntoSight(top, c, g.ref); break; }
      g = null;
    }
  }
  if (!ok(g)) g = await top(GUIDE_END_JS);
  if (gf && ok(g) && g.where === "none") {
    for (const c of gf.ctxs) {
      await guided.syncSight(top, c);
      const g2 = await c.js(GUIDE_END_JS, 8000);
      if (ok(g2) && g2.where !== "none") { g = g2; break; }
    }
  }
  const guide = ok(g) ? { where: g.where, needs: g.n || 0, label: g.label || "", button: g.button || "", next: g.next || "" } : { where: "none", needs: 0, label: "", button: "" };
  // (2026-12-02) a field the fill handed over after two tries: why, and a likely answer (the needs line)
  if (ok(g) && g.where === "needs" && (g.why || g.suggest)) Object.assign(guide, { why: g.why || "", why_code: g.why_code || "", suggest: g.suggest || "" });
  if (ok(g) && g.where === "needs" && g.entry) guide.entry = String(g.entry);
  if (ok(g) && g.where === "needs" && g.reason) guide.reason = String(g.reason);
  // (2026-12-14, Turo on Workday) an empty file box: the bar names the document it takes
  if (ok(g) && g.where === "needs" && g.file) guide.file = String(g.file);
  // (2026-12-03, Intuit on Avature: "Username: this one's yours" on a page that also offers a first-time
  // way in) the sign-in box is never the person's question there: the first-time way is
  {
    const gp = await top("window.TailorAutofill && window.TailorAutofill.guestPath ? window.TailorAutofill.guestPath() : null", 2000);
    if (ok(gp) && gp && gp.choice && gp.button) {
      Object.assign(guide, { where: "guest", button: gp.button, needs: 0, label: "" });
      if (gate) { gate.needs = 0; gate.items = []; }
    }
  }
  // (2026-12-03, Intuit on Avature's Register) the application's questions all answered and the
  // account's password boxes still empty: the password is the person's, named once, pointed to
  if (guide.where !== "needs" && !(gate && gate.needs)) {
    const pw = await top("window.TailorAutofill && window.TailorAutofill.passwordStep ? window.TailorAutofill.passwordStep() : null", 2000);
    if (ok(pw) && pw && pw.ref) { guide.where = "password"; guide.label = pw.label || "Password"; guide.needs = 1; }
  }
  // (2026-12-03, Amazon's "Review & submit") a step that only shows the answers: the end line is
  // "check your answers, then press <its Submit>", never "nothing new to fill"
  if (guide.where !== "needs" && guide.where !== "password" && !(gate && gate.needs)) {
    const rv = await top("window.TailorAutofill && window.TailorAutofill.reviewReadOnly ? window.TailorAutofill.reviewReadOnly() : null", 2000);
    if (ok(rv) && rv && rv.review) { guide.review = true; if (!guide.button && rv.button) guide.button = rv.button; }
  }
  if (gate) {
    // the gate's numbers are the end message's: "Filled N" is N fields holding an answer now, and
    // never "check it, then submit" while a required field is empty or wrong
    guide.verified = gate.filled; guide.total = gate.total; guide.items = gate.items; guide.reasons = gate.reasons;
    guide.needs = Math.max(guide.needs, gate.needs);
    // (an assessment's step stays one: its own error is about the assessment, not a field)
    if (gate.needs && guide.where !== "needs" && guide.where !== "assessment") { guide.where = "needs"; guide.label = guide.label || gate.items[0] || ""; }
  }
  if (!ok(g) && !gate) return r;
  // (2026-12-02, U.S. Bank) what is left is what the page holds NOW: a field the fill saw empty
  // and the site (or the person) has since answered is never reported as needing them
  const live = gate ? { left: [...new Set(gate.items)] } : {};
  // the page the person now has questions on: leaving it ends them (needsPageLeft)
  _needsPage = guide.where && guide.where !== "none" ? { wc, path: pathOf(wc.getURL()) } : null;
  return Object.assign({}, r || {}, live, { guide });
}
// (2026-12-12, the owner: "leaving the page cancels any unanswered question") the page watch
// (watchWork) runs only while the app works; after Autofill hands the last questions to the
// person, the pane going to another page ends them: the app hears page_gone and Maud stops.
let _needsPage = null;
function needsPageLeft(wc, url) {
  if (!_needsPage || _needsPage.wc !== wc || appDriving()) return;
  if (pathOf(url) === _needsPage.path) return;
  _needsPage = null;
  console.log("[fill] the person left the page with questions on it: they end here");
  sendProgress({ record_id: null, page_gone: true, submitted: false, message: "The page moved on" });
}
// The bar / the Orb hear which item needs the person now. "All done" (n 0, from the place the
// person just finished: the page or one frame) is said only after the final check over the page
// AND every frame finds nothing left; else the pointer goes to what is left and the bar names it.
let _needsGateBusy = false;
async function sayNeeds(wc, d) {
  const send = (x) => { if (win && !win.isDestroyed()) win.webContents.send("assist:needs", x); };
  if (!d || d.n) { send(d || {}); return; }
  if (_needsGateBusy) return;
  _needsGateBusy = true;
  try {
    const gate = await finalGate(wc).catch(() => null);
    if (!gate || !gate.needs) { send(d); return; }
    const step = await guideStepIn(wc, 0);
    send(Object.assign({ n: gate.needs, i: 0, label: (step && step.label) || gate.items[0] || "" },
                       step && step.label && step.reason ? { reason: step.reason } : !(step && step.label) && gate.reasons[0] ? { reason: gate.reasons[0] } : {}));
  } finally { _needsGateBusy = false; }
}
// Next / Previous / Done on the status line: the pointer and the page go to each field that needs
// the person, in page order; Done takes the outlines and the pointer away.
ipcMain.handle("assist:guide-step", async (_e, dir) => {
  const wc = pane && !pane.webContents.isDestroyed() ? pane.webContents : null;
  if (!wc) return { n: 0 };
  return guideStepIn(wc, dir);
});
async function guideStepIn(wc, dir) {
  const d = dir === "done" ? "done" : Number(dir) || 0;
  const gf = guideFramesFor(wc);
  try {
    if (d === "done") {
      // the outlines go; the frames stay watched for the person's Submit (the site taking it)
      if (gf) for (const c of gf.ctxs) await c.js("window.TailorAutofill && window.TailorAutofill.clearNeeds()", 3000);
      return await wc.executeJavaScript("(window.TailorAutofill && window.TailorAutofill.clearNeeds(), { n: 0, done: true })", true);
    }
    // the place that holds the person's fields: the top page (with its same-origin frames), else a frame
    if (gf && !(await wc.executeJavaScript(NEEDS_N_JS, true))) {
      const top = (e, ms) => fillKeys.capped(wc.executeJavaScript(e, true).catch(() => null), ms || 2000);
      for (const c of gf.ctxs) {
        if (!(await c.js(NEEDS_N_JS, 3000))) continue;
        await guided.syncSight(top, c);                  // the frame scrolls the top page to it too
        const r = (await c.js(`window.TailorAutofill.needsStep(${d})`, 8000)) || { n: 0 };
        await guided.bringIntoSight(top, c, r.ref);
        return r;
      }
    }
    return await wc.executeJavaScript(`window.TailorAutofill ? window.TailorAutofill.needsStep(${d}) : { n: 0 }`, true);
  } catch (e) { return { n: 0 }; }
}

// After the fast Autofill: hand the page to the agent when it left required fields, more pages or
// a job page, and the month's agent finishes allow it (the broker keeps the count). The agent
// carries on from THIS page (samePage), never from the job again, under its own cost cap, and
// stops at Ready to send for the person's own Submit. Assisted only: no queue, no auto mode, no
// auto-submit, whatever is saved.
async function finishAfterAutofill(o, r) {
  const wc = pane && !pane.webContents.isDestroyed() ? pane.webContents : null;
  const done = (x) => x;                       // the pointer rests at the end (guideEnd)
  if (!wc || o.recordId === undefined || o.recordId === null || o.recordId === "" || agent.busy()) return done(r);
  let invalid = 0;
  try {
    // a field handed to the person is theirs: its own error mark never sends the agent in
    invalid = await wc.executeJavaScript(`[...document.querySelectorAll('[aria-invalid="true"]')].filter((e) => { const b = e.getBoundingClientRect();
      return b.width > 0 && b.height > 0 && !(window.TailorAutofill && window.TailorAutofill.isHanded && window.TailorAutofill.isHanded(e)); }).length`, true);
  } catch (e) { invalid = 0; }
  // what the walks handed over: the report's, and the page's memory (the same page, any walk)
  // (2026-12-03, Mass General Brigham) a Review step that only shows what was entered: nothing on
  // it is the agent's (no plan, no model, no check of its own); the end says it is ready to submit
  {
    const t0 = Date.now();
    const rv = await fillKeys.capped(wc.executeJavaScript("window.TailorAutofill && window.TailorAutofill.reviewReadOnly ? window.TailorAutofill.reviewReadOnly() : null", true).catch(() => null), 2000);
    if (rv && rv !== fillKeys.TIMED_OUT && rv.review) {
      console.log("[finish] a read-only review page (" + JSON.stringify(rv.name || rv.button || "") + "): no agent, read in " + (Date.now() - t0) + "ms");
      _readyReached.add(String(o.recordId));
      runlog.sendWith(postApp, () => {
        const run = _runs.current(o.recordId);
        run.decision = "skipped";
        return runlog.finishDecision(run, "skipped", { go: false, why: "review" }, { modal: !!(r && r.modal) },
                                     { url: wc.getURL() || o.url || "", cost: Number(r && r.cost) || 0, version: app.getVersion() });
      });
      return done(Object.assign({}, r || {}, { review: true }));
    }
  }
  const handed = [...new Set(((r && r.handed) || []).concat(handedOn(o.recordId, wc.getURL() || o.url || "")))];
  // a step of the form: one whose fields a walk already filled or handed over (its memory holds
  // them), or one the site names as a step. A job or overview page a walk found nothing on is not.
  let onForm = false;
  try {
    const u = wc.getURL() || o.url || "";
    const m = _walkSeen.get(memKeyOf(o.recordId, u));
    onForm = !!(m && (m.walked.size || m.values.size || m.notes.size || m.tries.size))
      || (await fillKeys.capped(wc.executeJavaScript("!!(window.TailorAutofill && window.TailorAutofill.pageName && window.TailorAutofill.pageName())", true), 1500)) === true;
  } catch (e) { onForm = false; }
  const d = finishRules.needsFinish(r, { invalid, handed, onForm });
  console.log("[finish] " + JSON.stringify({ go: d.go, why: d.why, left: ((r && r.left) || []).length, handed: handed.length, invalid, next: !!(r && r.next_page) }));
  const run = _runs.current(o.recordId);
  // (2026-12-10) the finish decision, for the run log (runlog.js): sent in, skipped, or refused
  const decided = (decision, refused) => {
    run.decision = decision;
    runlog.sendWith(postApp, () => runlog.finishDecision(run, decision, d,
      { left: ((r && r.left) || []).length, handed: handed.length, invalid, next: !!(r && r.next_page), modal: !!(r && r.modal) },
      { url: wc.getURL() || o.url || "", cost: Number(r && r.cost) || 0, version: app.getVersion(), refused: refused || "" }));
  };
  // (2026-11-26) the stop log (autoapply/stoplog.py): the fast fill met a sign-in or a captcha
  if (r && (r.reason === "blocked" || r.captcha)) {
    postApp("/api/autoapply/stoplog", { events: [{ type: r.blocker === "captcha" || r.captcha ? "captcha" : "sign_in_wall",
      url: wc.getURL() || o.url || "", page_kind: r.blocker === "auth" ? "sign_in" : "form", reason: "Autofill: " + (r.blocker || "captcha"),
      steps: 0, cost: Number(r.cost) || 0, version: app.getVersion(), run_id: run.id }] }).catch(() => null);
  }
  if (debugLine) debugLine("autofill finish: " + JSON.stringify({ go: d.go, why: d.why, left: ((r && r.left) || []).length, invalid, next: !!(r && r.next_page), reason: r && r.reason }));
  if (!d.go) { decided("skipped"); return done(r); }
  const claim = await postApp("/api/autoapply/finish/start", { record_id: o.recordId });
  if (!claim) { decided("refused", "no_answer"); return done(r); }
  if (claim.ok === false) {
    const refused = claim.reason === "paid_only" ? "paid_only" : "used_up";
    decided("refused", refused);
    const lft = ((r && r.left) || []).map((x) => (typeof x === "string" ? x : (x && x.label) || "")).filter(Boolean);
    postApp("/api/autoapply/stoplog", { events: [{ type: "required_left_empty", url: wc.getURL() || o.url || "", page_kind: d.why === "job-page" ? "job_page" : "form",
      question: lft[0] || "", reason: refused === "paid_only" ? "Autofill only: the agent finish comes with a paid plan"
        : "Autofill only: this month's agent finishes are used up", steps: 0, cost: Number(r && r.cost) || 0,
      version: app.getVersion(), run_id: run.id }] }).catch(() => null);
    return done(Object.assign({}, r || {}, { finish_note: claim.note || "" }));
  }
  decided("sent");
  _finishMsg.delete(String(o.recordId));
  let res = null;
  await holdLearn(wc);
  const work = watchWork(wc, o.recordId, "agent");
  try {
    res = await agent.run(o.recordId, {
      url: o.url || wc.getURL() || "", resumePath: o.resumePath || "", lane: "assisted", autonomous: false,
      company: o.company || "", finish: true, held: d.why !== "job-page", finishWhy: finishRules.WHY_WORDS[d.why] || "", startCost: Number(r && r.cost) || 0, runId: run.id,
      resume: { entry: null, state: null, samePage: true },
    });
  } catch (e) {
    res = { ok: false, reason: "error" };
  } finally {
    work.stop();
    await postApp("/api/autoapply/finish/end", {});
    if (!wc.isDestroyed()) armLearn(wc, o.recordId);
  }
  const last = _finishMsg.get(String(o.recordId)) || {};
  run.agentSteps = Number(last.step) || 0; run.agentPage = Number(last.page) || 0;     // for the run log
  // (2026-12-10) what the agent did, in plain words, and what the site showed after each forward
  // press: on the run (the run log) and on the report (the bar's "What I did")
  run.did = (res && Array.isArray(res.did)) ? res.did.slice() : [];
  run.replies = (res && Array.isArray(res.replies)) ? res.replies.slice() : [];
  // (2026-12-10, Walmart) the agent walked onto the email-first page and stopped there: the page is
  // the person's, the email step's own line stays on the bar, and the form fills once they move on
  if (res && res.reason === "email-step" && !wc.isDestroyed()) {
    const info = Object.assign({ host: hostOfPage(wc), state: "ask", tick: false }, res.email_step || {});
    const pg = Number(last.page) || 1;
    try { armPageWatch(wc, o.recordId, pg, await mainSignature(wc)); } catch (e) { /* the person presses Autofill again */ }
    sendProgress({ record_id: o.recordId, page: pg, filled: 0, left: [], email_step: info, message: personStepLine(info) });
    return Object.assign({}, r || {}, { ok: false, reason: "email-step", email_step: info, did: run.did,
                                        agent: { ok: false, ready: false, reason: "email-step", why: d.why, message: personStepLine(info), state: "handover", person: true } });
  }
  // the page went (the person moved on, or submitted): nothing more is said about it
  if (work.gone()) return { ok: false, reason: "page-gone", gone: work.gone() };
  if (res && res.ready && o.recordId != null) _readyReached.add(String(o.recordId));   // the run is over
  // (2026-12-14, C.H. Robinson on Workday: after the hand-back the person answered and pressed Save
  // and Continue, and the next page was never filled) the page watch follows the run to the page it
  // ended on (finish.js watchAfterFinish / anchorWatch): the person's own Next is followed by the
  // next page's fill; Back to a page the run was on, and anything after Review, stay theirs
  if (finishRules.watchAfterFinish(res) && !wc.isDestroyed()) {
    try {
      const sig = await mainSignature(wc);
      const pg = Number(last.page) || 1;
      if (sig) {
        const w = _pageWatch;
        if (w && w.wc === wc && String(w.recordId) === String(o.recordId)) {
          finishRules.anchorWatch(w, sig, pg);
          w.url = wc.getURL() || w.url; w.active = Date.now(); w.wallSaid = false;
        } else {
          armPageWatch(wc, o.recordId, pg, sig);
        }
        console.log("[watch] follows the finish to page " + pg + " (" + ((res && res.reason) || "ended") + ")");
      }
    } catch (e) { /* the person presses Autofill on the next page */ }
  }
  return done(Object.assign({}, r && r.ok !== false ? r : { filled: 0 }, {
    ok: true,
    did: run.did,
    agent: { ok: !!(res && res.ok), ready: !!(res && res.ready), reason: (res && res.reason) || "", why: d.why, person: !!(res && res.person),
             message: last.message || "", state: last.state || "", cost: last.cost == null ? null : last.cost,
             // (2026-12-14) the person's own fields the run handed back, by their plain names
             fields: (res && Array.isArray(res.fields) && res.fields.length ? res.fields : last.fields || []).slice(0, 5),
             left: claim.left, limit: claim.limit, counted: !!claim.counted },
  }));
}
const _finishMsg = new Map();        // record -> the finish run's last line, for the caller's note

ipcMain.handle("assist:apply", async (_e, opts) => {
  noteCompany(opts && opts.recordId, opts && opts.company);
  try { _runs.begin(opts && opts.recordId); } catch (e) { /* the log never stops a run */ }
  _fillBusy++;
  try { return await fillRun.run(() => assistApply(opts)); } finally { _fillBusy--; _lastFillEnd = Date.now(); }
});
// (2026-12-07) the person's Stop on the bar or the Orb's bubble: whatever is filling the page ends
// now (the walk, the finishing agent, a page the watch is filling) and the page is theirs
ipcMain.handle("assist:stop", async () => {
  const was = fillRun.stop();
  // (2026-12-08, Microsoft Careers: Stop did nothing) nothing tracked is no reason to do nothing:
  // a walk, the finishing agent, the watch and the pointer are all let go all the same
  if (!was) cutFill("stopped");
  return { ok: true, stopped: true, tracked: was };
});
// The last Autofill's options per application (its resume, its company, whether the agent may
// finish): the pages the shell fills by itself after the person's Next finish the same way.
const _assistOpts = new Map();
// (2026-12-19, the owner) The first-run tour runs the real Autofill on the practice form the app
// ships (ui/static/tour/apply-form.html, on the engine's own address and nowhere else): a quick
// walk ("flying through a form"), never the finishing agent, never Submit, and it ends with the
// pointer resting on the form's Submit for the person (opts.tourEnd, the words beside it).
const TOUR_FORM = "/static/tour/apply-form.html";
// (2026-12-19, the owner: "a fast boom boom boom run of the autofill feature filling the form")
// every field clearly lands, about half a second each, a choice as long as a typed box
const TOUR_WALK_TIMING = { min: 480, move: 60, scroll: 220, needs: 480, perChar: 9, gap: 420 };
const TOUR_READY_MS = 10000;
let _tourRun = false;
function isTourForm(url) {
  try { const u = new URL(url); return originGuard.sameOrigin(url, SERVER) && u.pathname === TOUR_FORM; } catch (e) { return false; }
}
// The walk stopped at a site window (report.modal): when it is the site's required terms and the
// person's standing yes covers them, the window's own agree button is pressed in sight and the walk
// runs again (at most twice). Anything else leaves the report as it was: the person's stop.
async function walkPastTerms(report, recordId, company, again) {
  if (!company && recordId != null) company = (_assistOpts.get(String(recordId)) || {}).company;
  for (let k = 0; k < 2 && report && report.modal && pane && !pane.webContents.isDestroyed(); k++) {
    const tm = await agent.acceptStandingTerms(pane.webContents, recordId == null ? null : recordId, company || "").catch(() => null);
    if (!tm || !tm.accepted) { console.log("[fill] the site's window (" + JSON.stringify(String(report.modal).slice(0, 60)) + ") stays the person's" + (tm ? ": " + JSON.stringify(Object.keys(tm).filter((k) => k !== "accepted")) : "")); break; }
    console.log("[fill] accepted the site's " + JSON.stringify(String(report.modal).slice(0, 60)) + " (standing yes): walking on");
    const more = await again();
    if (!more) break;
    report = Object.assign({}, more, { filled: (Number(report.filled) || 0) + (Number(more.filled) || 0),
                                       uploaded: (report.uploaded || 0) + (more.uploaded || 0) });
  }
  return report;
}
async function assistApply(opts) {
  // an Autofill the agent may finish never clicks the site's Submit, whatever else it says
  if (opts && opts.finish) opts = Object.assign({}, opts, { submit: false });
  // the tour's practice form: filled, never finished by the agent, never submitted
  _tourRun = !!(opts && opts.tour) && isTourForm((opts && opts.url) || "");
  if (_tourRun) opts = Object.assign({}, opts, { submit: false, finish: false, recordId: null, again: false });
  if (opts && opts.recordId != null && opts.recordId !== "") {
    _assistOpts.set(String(opts.recordId), { resumePath: opts.resumePath || "", company: opts.company || "", finish: !!opts.finish });
    _readyReached.delete(String(opts.recordId));      // the person's own Autofill: the run starts again
    while (_assistOpts.size > 40) _assistOpts.delete(_assistOpts.keys().next().value);
  }
  // (2026-12-02, U.S. Bank) ONE run per pane: a new Autofill ends whatever is still working on the
  // page (an earlier finish run is stopped; an earlier walk is superseded by this one's)
  if (agent.busy()) {
    console.log("[fill] a new Autofill: the finish still running is stopped");
    agent.stop();
    for (let i = 0; i < 40 && agent.busy(); i++) await new Promise((r) => setTimeout(r, 100));
  }
  const { url, recordId, resumePath, submit, here } = opts || {};
  let startUrl = url || "";
  if (here) {
    if (!pane) return { ok: false, reason: "no-page" };
    startUrl = pane.webContents.getURL() || "";
  }
  if (!/^https?:/i.test(startUrl)) return { ok: false, reason: here ? "no-page" : "bad-url" };
  try {
    if (/(^|\.)linkedin\.com$/i.test(new URL(startUrl).hostname)) {
      if (!here) openInPane(startUrl);           // they can still browse and apply by hand
      return { ok: false, reason: "linkedin" };
    }
  } catch (e) { return { ok: false, reason: "bad-url" }; }

  const before = await applyDecision(startUrl, "");
  if (!before.fill) {
    if (!here) openInPane(startUrl);
    return { ok: false, reason: "fill-by-hand" };
  }
  if (!here) newUploadRun();                       // a new application: its own upload log

  // ``loaded``: the caller opened the job first (pane:open-wait) to read where it is before filling
  if (!here && !(opts && opts.loaded && pane && (pane.webContents.getURL() || "").split("#")[0] === startUrl.split("#")[0])) {
    openInPane(startUrl);
    await new Promise((r) => setTimeout(r, _tourRun ? 150 : 400));   // navigation kickoff
    await waitPaneLoad();
    await new Promise((r) => setTimeout(r, _tourRun ? 150 : 1200));  // let the ATS form hydrate (the tour's form is plain HTML)
  }
  if (!pane) return { ok: false, reason: "no-page" };
  const wc = pane.webContents;

  // "Fill again" on an application already sent: a new send of it counts again
  if (opts && opts.again && recordId != null) sentDetect.shared().forget(recordId);
  // quiet: the bar's line for this page comes at the end (guideEnd, live from the page), never a
  // count from the moment the fill finished
  let report = await runAutoApplyOnPane(recordId, { pointer: true, guided: true, quiet: true });
  // (2026-12-25, PayPal) the site's terms window stopped the walk: accepted under the standing yes
  // (agent.js acceptStandingTerms), then the walk carries on from where it stopped
  report = await walkPastTerms(report, recordId, opts && opts.company,
                               () => runAutoApplyOnPane(recordId, { pointer: true, guided: true, quiet: true }));
  const filledOk = !!(report && report.ok !== false);
  if (report && report.reason === "stopped") return report;   // cut (Stop, no sign of life): nothing more on the page
  if (report && report.reason === "blocked") return report;   // never fight an auth wall
  if (report && report.reason === "email-step") return report; // the person's step (emailStepTurn)
  // a job page with no form: the application is this job's, and its Apply hands off (job_identity.js)
  if (report && report.reason === "not-a-form") noteFilled(recordId, wc.getURL() || startUrl, false);
  let attached = !!(report && report.uploaded);
  if (!attached && resumePath) attached = await attachResume(wc, resumePath);
  // (2026-11-26) an upload box that only takes a dropped file: dropped in sight (drop_upload.js)
  if (!attached && resumePath && filledOk) attached = await dropResume(wc, resumePath);
  if (!filledOk && !attached) return report || { ok: false, reason: "inject-failed" };
  await new Promise((r) => setTimeout(r, _tourRun ? 150 : 500));

  const base = Object.assign({}, report && report.ok !== false ? report : { filled: 0 },
                             { ok: true, resume_attached: attached });
  // every call on the page has an end (a page that never answers never holds the run)
  let wall = (report && report.captcha) ? "captcha" : await fillKeys.capped(wc.executeJavaScript(WALL_JS, true).catch(() => null), 5000);
  if (wall === fillKeys.TIMED_OUT) wall = null;
  if (wall) return { ...base, submitted: false, reason: wall };

  // Ask again with the page that is open NOW: a redirect to another host is judged on its own.
  const now = await applyDecision(startUrl, wc.getURL() || "");
  const mayClick = !!submit && now.click_submit === true;
  let res = await fillKeys.capped(wc.executeJavaScript(submitScript(mayClick), true).catch(() => null), 8000);
  if (res === fillKeys.TIMED_OUT) res = null;
  if (!mayClick || !res || !res.clicked) {
    return { ...base, submitted: false,
             reason: res && res.covered_by ? "submit-covered"
                   : !mayClick ? "your-click" : "no-submit-button",
             submit_highlighted: !!(res && res.highlighted) || !!base.submit_highlighted,
             covered_by: res && res.covered_by, seen: res && res.seen };
  }
  await new Promise((r) => setTimeout(r, 3500));    // let the POST land
  const confirmed = await wc.executeJavaScript(`(() => {
    const t = (document.body.innerText || '').toLowerCase();
    return /thank you|application (was )?(submitted|received)|we('| ha)?ve received/.test(t);
  })()`, true);
  return { ...base, submitted: true, confirmed: !!confirmed, clicked: res.label };
}
// Open a job in the pane and wait for it to load, without filling (the country check reads it first).
ipcMain.handle("pane:open-wait", async (_e, url) => {
  if (!/^https?:/i.test(url || "")) return { ok: false };
  try { if (/(^|\.)linkedin\.com$/i.test(new URL(url).hostname)) return { ok: false, reason: "linkedin" }; } catch (e) { return { ok: false }; }
  openInPane(url);
  await new Promise((r) => setTimeout(r, 400));
  await waitPaneLoad();
  await new Promise((r) => setTimeout(r, 1200));
  return { ok: !!pane, url: pane ? pane.webContents.getURL() : "" };
});


// Open the apply URL in the pane, let it settle, then AI-fill it.
ipcMain.handle("autoapply:run", async (_e, url, recordId) => {
  if (!/^https?:/i.test(url || "")) return { ok: false, reason: "bad-url" };
  try {
    if (/(^|\.)linkedin\.com$/i.test(new URL(url).hostname)) { openInPane(url); return { ok: false, reason: "linkedin" }; }
  } catch (e) { return { ok: false, reason: "bad-url" }; }
  newUploadRun();
  openInPane(url);
  await new Promise((r) => setTimeout(r, 400));   // navigation kickoff
  await waitPaneLoad();
  await new Promise((r) => setTimeout(r, 900));   // let SPA forms hydrate
  return runAutoApplyOnPane(recordId, { pointer: true, guided: true });
});

// ------------------------------------------------------------- the apply agent
// "Assisted apply" (docs/apply-agent.md): the agent drives the pane itself, from the job page to
// the review page, and stops at Submit; Send presses it (auto-submit sites with Autonomous on
// are pressed without asking). One run at a time.
const agent = createAgent({
  getPane: () => pane, openInPane: (url) => openInPane(url, true), waitPaneLoad, autofillCore, agentViewSource,
  ssoHeld: () => ssoGuard.lastHeld(),
  // (2026-12-14, The Home Depot) the link the agent is about to press opens a new tab: the window
  // it opens at that link's own address loads in the pane (popup_policy.decide, appLink)
  appLink: (l) => { _appLink = l && l.href ? { href: String(l.href), jobStage: !!l.jobStage, at: Date.now() } : null; },
  linkFollowable: (u) => popupPolicy.linkFollowable(u),
  runAutoApplyOnPane, fillPhase, postApp, getApp, sendProgress, acquireDebugger, frames, applyDecision,
  personActive,
  // (2026-12-02) what the walks of a page did, shared with the agent: one try count per field and
  // the fields handed to the person, across the whole run (walk + agent together)
  fieldMemory: (recordId, url) => walkSeen(memKeyOf(recordId, url)),
  isNewPage, attachResume, attachViaChooser, newUploadRun, setQuiet: setPaneQuiet, ensureViewport: ensureQuietViewport,
  fixPhone, checkPrefill,
  sign: (req) => postApp("/api/autoapply/agent/sign", req),
  version: app.getVersion(),
  pointerSource,
  stopSuccessWatch: () => disarmSuccessWatch("agent"),          // the agent's own watch recorded the send
  // (2026-12-03) "choose in this field": a Workday prompt or select button answered by the shell's
  // routine with the answer's words (wd_input.js), never an index into its open list
  choosePrompt: (wc, ref, intent) => {
    const real = wc && wc.__real ? wc.__real : wc;
    const url = real.getURL() || "";
    const rid = _appCtx ? _appCtx.recordId : null;
    const saved = savedPromptPath(url, intent && intent.question, intent && intent.want);
    return fillKeys.capped(choosePromptReal(real, ref, Object.assign({}, intent, saved ? { path: saved } : {}),
      { budgetMs: 15000, pick: promptPicker(url, rid) }), 20000)
      .then((r) => {
        if (r === fillKeys.TIMED_OUT) return { ok: false, why: "out of time" };
        if (r && r.ok && r.path && r.path.length) savePromptPath(url, intent && intent.question, r.path, intent && intent.want);
        return r;
      });
  },
  // (2026-12-02) a saved sign-in at a wall: {ok, why, site} or null. The agent never sees it.
  savedSignin: async (wc, url) => {
    const r = await savedSignin(wc && wc.__real ? wc.__real : wc, url);
    if (r && r.ok) await afterSavedSignin(wc && wc.__real ? wc.__real : wc);
    return r;
  },
});
ipcMain.handle("agent:run", async (_e, opts) => {
  const o = opts || {};
  noteCompany(o.recordId, o.company);
  return agent.run(o.recordId, { url: o.url, resumePath: o.resumePath, lane: o.lane, autonomous: !!o.autonomous,
                                 company: o.company || "" });
});
// Send: presses the site's Submit; when the page is gone (a batch, a restart) it fills the job
// again from the saved answers and submits only if nothing new came up (opts: the row's job).
ipcMain.handle("agent:send", async (_e, recordId, opts) => agent.send(recordId, opts && typeof opts === "object" ? {
  url: opts.url, resumePath: opts.resumePath, lane: opts.lane, autonomous: !!opts.autonomous, company: opts.company || "", sig: opts.sig || "" } : undefined));
// An answer to a paused job just came in on the bar: carry on with it now, not on the next poll.
ipcMain.handle("agent:poll", async () => agent.pollParked());
ipcMain.handle("agent:stop", async () => { agent.stop(); return { ok: true }; });
// Next on the bar during the guided ask: on to the next outlined field, this one stays flagged.
ipcMain.handle("agent:guide-next", async () => agent.guideNext());
// Several jobs, one after another; a job that needs the person parks and the next one goes on.
// opts.quiet (Auto mode): the same batch out of sight. Refused while the person has a page open
// in the Browser tab, so their own browsing is never taken over.
ipcMain.handle("agent:batch", async (_e, jobs, opts) => {
  const quiet = !!(opts && opts.quiet);
  if (quiet && paneOpen) return { ok: false, reason: "pane-in-use" };
  return agent.batch((Array.isArray(jobs) ? jobs : []).map((o) => ({
    recordId: o.recordId, url: o.url, resumePath: o.resumePath, lane: o.lane, autonomous: !!o.autonomous, company: o.company || "" })), { quiet });
});
// Send all: the person's one click for every application left at Ready to send, one at a time,
// through the same Send as the bar's; a captcha stops the list.
ipcMain.handle("agent:send-all", async (_e, jobs) => agent.sendAll((Array.isArray(jobs) ? jobs : []).map((o) => ({
  recordId: o.recordId, url: o.url, resumePath: o.resumePath, lane: o.lane, company: o.company || "", sig: o.sig || "" }))));
// "Continue" on a job parked at a captcha or a step on the page.
ipcMain.handle("agent:continue", async (_e, recordId) => agent.continueParked(recordId));
ipcMain.handle("agent:busy", async () => ({ busy: agent.busy(), quiet: agent.quiet() }));
// Parked jobs carry on by themselves once answered, also after a restart (the engine keeps them).
agent.startPolling();
ipcMain.handle("agent:ready", async (_e, recordId) => ({ ready: agent.isReady(recordId), answers: agent.readyList(recordId) }));

// AI-fill whatever page is CURRENTLY open in the pane (after the person navigated / signed in).
ipcMain.handle("autoapply:fill-current", async (_e, recordId) => runAutoApplyOnPane(recordId, { pointer: true, guided: true }));

// The page's Browser slot. When the page shows the panel again while the shell holds a closed
// pane (pane_view.js reopenOnSlot), that pane is opened again: a panel on screen always shows its
// page, never a black slot.
ipcMain.on("pane:set-bounds", (_e, rect) => {
  const before = paneBounds;
  paneBounds = rect;
  const live = !!pane && !pane.webContents.isDestroyed();
  if (paneView.reopenOnSlot({ before, slot: rect, hasPane: live, open: paneOpen, quiet: paneQuiet })) {
    clearTimeout(paneReap);
    paneReap = null;
    paneOpen = true;
    layoutPane();
    pushPaneState();
    return;
  }
  layoutPane();
});
// The person opens a page themselves while an Auto run works out of sight: the browser is
// theirs. The run stops (it picks the queue up again later) and their page opens in view.
function takePaneBack() {
  if (!paneQuiet) return;
  agent.stop();
  dropQuietDebugger();                                   // the pane is the person's again: its own size
  paneQuiet = false;
}
// The app window opening a URL: a call room becomes the pane's one media origin, anything else
// clears it (originGuard.paneMediaGrant).
ipcMain.on("pane:open", (e, url) => { if (fromApp(e)) paneMedia.openedByApp(url); openInPane(url); });
ipcMain.on("pane:close", () => {
  disarmSuccessWatch("closed"); disarmPageWatch(); closePane();
  // the tour's practice form never waits in the Browser for its next opening
  if (pane && isTourForm(pane.webContents.getURL() || "")) destroyPane();
});
ipcMain.on("pane:back", () => pane && pane.webContents.navigationHistory.goBack());
ipcMain.on("pane:forward", () => pane && pane.webContents.navigationHistory.goForward());
ipcMain.on("pane:reload", () => pane && pane.webContents.reload());
// The download page opens in the person's own browser. Only our releases page is accepted here.
ipcMain.on("update:open", (_e, url) => {
  if (typeof url === "string" && url.startsWith("https://github.com/KofiGilbert/sponsorjobs/releases/")) {
    shell.openExternal(url);
  }
});
// "Help and support" in the account menu: open the person's own mail app, addressed to our
// support inbox. Exactly mailto:support@sponsorjobs.ai (with an optional subject and body) is
// accepted; anything else is dropped (links.js).
ipcMain.on("support:mail", (_e, url) => {
  if (isSupportMailto(url)) shell.openExternal(url);
});
// "Open in Gmail" in the Help and support panel: Gmail's compose screen in the person's own
// browser (not the in-app pane), addressed to our support inbox and nothing else (links.js).
ipcMain.on("support:gmail", (_e, url) => {
  if (isSupportGmailCompose(url)) shell.openExternal(url);
});
// The Terms of Use the sign-in line links to: one fixed address, opened in the person's own
// browser (the pane would sit under the sign-in screen). The page sends no URL, so nothing else opens.
ipcMain.on("terms:open", () => { shell.openExternal("https://sponsorjobs.ai/terms.html#applying"); });
ipcMain.handle("app:version", () => app.getVersion());
// "Open in browser" on the bar (and "Open in your browser" after a site's Google sign-in): the
// page in the pane, never a sign-in service's own page.
ipcMain.on("pane:external", () => { ssoGuard.openJob(); });
// "Use email here": the bar's line goes and the keys go back to the page.
ipcMain.on("pane:focus", () => { if (pane && !pane.webContents.isDestroyed()) pane.webContents.focus(); });
// Typing an address creates the pane if needed. It used to require an existing pane, so the
// first address typed into a freshly opened Browser tab was silently dropped (2026-10-08).
ipcMain.on("pane:navigate", (_e, url) => openInPane(url));

// ---- Saved searches: open the same search on the other boards, in the person's own browser.
// One tab per URL, http(s) only, capped so a bad payload cannot spray windows. These are plain
// search pages the person reads themselves; the shell never loads them in the pane, never
// clicks, never reads them (CLAUDE.md section 7: LinkedIn and Handshake are browse-by-hand).
ipcMain.on("links:external", (_e, urls) => {
  const list = Array.isArray(urls) ? urls : [];
  for (const u of list.slice(0, 10)) {
    if (typeof u === "string" && /^https?:\/\//i.test(u)) shell.openExternal(u);
  }
});

// ---- Local desktop notification (saved-search digest). Click = bring the app forward.
ipcMain.on("notify:show", (_e, msg) => {
  try {
    if (!Notification.isSupported()) return;
    const title = String((msg && msg.title) || "SponsorJobs").slice(0, 120);
    const body = String((msg && msg.body) || "").slice(0, 400);
    const n = new Notification({ title, body, silent: false });
    n.on("click", () => { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
    n.show();
  } catch (e) { /* a notification is best-effort; the badge in the app still shows the count */ }
});
ipcMain.handle("pane:get-state", () => paneState());
// (2026-11-26) "Autofill this page" on a job the app does not know: the page's own words, read
// once from the page already open (its HTML, visible text and canonical link), so the engine can
// tell which job it is without fetching it again. A LinkedIn page is never read: only its address.
const READ_JOB_JS = `(() => {
  const q = (s) => document.querySelector(s);
  const canon = (q('link[rel="canonical"]') || {}).href || (q('meta[property="og:url"]') || {}).content || "";
  return { url: location.href, title: String(document.title || "").slice(0, 300),
           html: String(document.documentElement ? document.documentElement.outerHTML : "").slice(0, 2000000),
           text: String((document.body && document.body.innerText) || "").slice(0, 200000),
           canonical: String(canon || "") };
})()`;
ipcMain.handle("pane:read-job", async () => {
  if (!pane || pane.webContents.isDestroyed()) return null;
  const wc = pane.webContents;
  const url = wc.getURL() || "";
  if (!/^https?:/i.test(url)) return null;
  try {
    if (/(^|\.)linkedin\.com$/i.test(new URL(url).hostname)) return { url, linkedin: true };
  } catch (e) { return null; }
  try { return await wc.executeJavaScript(READ_JOB_JS, true); } catch (e) { return { url }; }
});

// (2026-12-31) with a question to Maud: the boxes the application open beside the app still asks for,
// by their labels (never an answer). null: no page, LinkedIn, or a page that did not answer in time
ipcMain.handle("pane:asks", async () => {
  if (!pane || pane.webContents.isDestroyed()) return null;
  const wc = pane.webContents, url = wc.getURL() || "";
  try { if (!/^https?:/i.test(url) || /(^|\.)linkedin\.com$/i.test(new URL(url).hostname)) return null; } catch (e) { return null; }
  try {
    const got = await fillKeys.capped(wc.executeJavaScript("window.TailorAutofill && window.TailorAutofill.pageAsks ? window.TailorAutofill.pageAsks() : null", true), 1500);
    return got && typeof got === "object" && Array.isArray(got.needs) ? got : null;
  } catch (e) { return null; }
});

// (2026-12-14, Kofi: "make the failure rare") A job link the engine could not fetch (the site busy,
// a 429, no answer) is opened in the app's own browser, out of sight, and read the way the pane
// reads a page: the same browser, the same name the pane gives sites (browser_identity.js), the
// page as the person would see it. One page at a time; nothing on it is clicked or typed, no
// window it opens is followed, and it is closed once read. LinkedIn is never opened. A page that
// shows no posting in about 20 s gives what it has (the engine then asks for the text).
let _linkReader = null;
ipcMain.handle("pane:read-url", async (_e, url) => {
  let u;
  try { u = new URL(String(url || "")); } catch (e) { return null; }
  if (!/^https?:$/.test(u.protocol) || /(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
  if (_linkReader) { try { if (!_linkReader.isDestroyed()) _linkReader.destroy(); } catch (e) { /* gone */ } _linkReader = null; }
  const w = new BrowserWindow({ show: false, width: 1280, height: 900, skipTaskbar: true,
                                webPreferences: { sandbox: true, backgroundThrottling: false } });
  _linkReader = w;
  const wc = w.webContents;
  try { wc.setAudioMuted(true); } catch (e) { /* fine */ }
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  siteIdentity().apply(wc, u.href);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let page = null;
  try {
    // a load that redirects or is cut short still leaves a page to read
    await Promise.race([wc.loadURL(u.href).catch(() => {}), wait(15000)]);
    // a page that draws its posting after loading (Workday): read until its words stop growing
    const until = Date.now() + 8000;
    let last = -1;
    while (Date.now() < until && !w.isDestroyed()) {
      try { page = await wc.executeJavaScript(READ_JOB_JS, true); } catch (e) { page = null; }
      const n = page ? String(page.text || "").length : 0;
      if (page && n === last && (n > 1500 || /JobPosting/.test(String(page.html || "")))) break;
      last = n;
      await wait(700);
    }
  } finally {
    if (_linkReader === w) _linkReader = null;
    try { if (!w.isDestroyed()) w.destroy(); } catch (e) { /* gone */ }
  }
  return page && page.url ? page : null;
});

// ---- the Orb (orb_view.js): its own small transparent view above the app and the pane. The app
// page says what it shows and where (orb:set); the Orb's page reports its size, drags and clicks,
// and each click is handed back to the app page, which decides what it means.
let orb = null;
function ensureOrb() {
  if (!orb && win && !win.isDestroyed()) {
    orb = orbView.createOrb({ win, WebContentsView, server: SERVER, preload: path.join(__dirname, "orb_preload.js"),
                              readPrefs, writePrefs, focusBack: orbFocusBack,
                              onReady: () => { if (win && !win.isDestroyed()) win.webContents.send("orb:event", { kind: "ready" }); } });
    orbIdleWatch();
    orbCursorTick();
  }
  return orb;
}
// (2026-12-02, Kofi: "go ahead with the eyes following my mouse") While the Orb shows, the mouse
// pointer is read about 12 times a second (screen.getCursorScreenPoint: one cheap call) and handed to
// the Orb, which tells its page only when it moved; orb.js turns his eyes toward it while he rests.
// Hidden Orb, or the window minimized or hidden: once a second, and nothing is read.
const ORB_CURSOR_MS = 80;
let _orbCursorTimer = null;
function orbCursorTick() {
  clearTimeout(_orbCursorTimer);
  _orbCursorTimer = null;
  if (!orb || !win || win.isDestroyed()) return;
  let live = false;
  try { live = orb.shownOnScreen() && win.isVisible() && !win.isMinimized(); } catch (e) { live = false; }
  if (live) { try { orb.setCursor(screen.getCursorScreenPoint()); } catch (e) { /* no screen yet */ } }
  _orbCursorTimer = setTimeout(orbCursorTick, live ? ORB_CURSOR_MS : 1000);
}
// (2026-12-02, Kofi) "the orb should never fall asleep when I am on the computer; only after about 5 mins
// of inactivity." Once a second the Orb is told how long the computer has had no keyboard or mouse
// input (powerMonitor.getSystemIdleTime, the signal Teams uses for Away) and whether the screen is
// locked; orb.js decides. Cheap: one system call and one small message a second.
let _orbIdleTimer = null, _screenLocked = false;
function orbIdleTick() {
  if (!orb) return;
  let idle = 0, locked = _screenLocked;
  try { idle = powerMonitor.getSystemIdleTime(); } catch (e) { return; }
  try { if (powerMonitor.getSystemIdleState(60) === "locked") locked = true; } catch (e) { /* not on this system */ }
  orb.setIdle({ idle, locked });
}
function orbIdleWatch() {
  if (_orbIdleTimer) return;
  try {
    powerMonitor.on("lock-screen", () => { _screenLocked = true; orbIdleTick(); });
    powerMonitor.on("unlock-screen", () => { _screenLocked = false; orbIdleTick(); });
  } catch (e) { /* no lock events here: the idle state still says "locked" */ }
  _orbIdleTimer = setInterval(orbIdleTick, 1000);
  orbIdleTick();
}
const fromApp = (e) => !!(win && !win.isDestroyed() && e.sender === win.webContents);
const fromOrb = (e) => !!(orb && orb.isOrb(e.sender));
// (2026-11-27) the celebration burst: its own click-through layer over the window (confetti_view.js)
const confettiView = require("./confetti_view");
let confetti = null;
ipcMain.on("orb:celebrate", (e, size) => {
  if (!fromApp(e)) return;
  if (!confetti) confetti = confettiView.createConfetti({ BrowserWindow, win, server: SERVER });
  confetti.burst(size === "big" ? "big" : "light");
});
ipcMain.on("orb:set", (e, payload) => { if (fromApp(e) && ensureOrb()) { orb.set(payload); orbAvoidWatch(); } });
// (2026-12-23) the tour holds the app (tour_shield.js): the page's lock, renewed while it lasts
ipcMain.on("tour:lock", (e, on) => { if (fromApp(e) && ensureTourShield()) tourShield.lock(!!on); });
// (2026-12-23) Tab on the app page during the tour: the keyboard goes to Maud's bubble (orb.js)
ipcMain.on("orb:focus-bubble", (e) => { if (fromApp(e) && orb && orb.focusBubble) orb.focusBubble(); });
// (2026-12-19) the tour's Tailor & apply asks when Maud's writing is on screen (orb_view.js workShown)
ipcMain.handle("orb:work-shown", (e, ms) => (fromApp(e) && orb && orb.workShown ? orb.workShown(ms) : { shown: false }));
// (2026-12-19) the tour's next page waits until Maud's computer is off screen (orb_view.js computerAway)
ipcMain.handle("orb:computer-away", (e, ms) => (fromApp(e) && orb && orb.computerAway ? orb.computerAway(ms) : true));
// (2026-12-03, Kofi: "stop shifting the orb around") nothing on the page moves the Orb: it stays in
// the window's bottom right, or where the person dragged it (orb_view.js). No avoid watch.
function orbAvoidWatch() {}
ipcMain.on("orb:size", (e, s) => { if (fromOrb(e)) orb.size(s); });
ipcMain.on("orb:drag", (e, d) => { if (fromOrb(e)) orb.drag(d && d.dx, d && d.dy); });
ipcMain.on("orb:drag-end", (e) => { if (fromOrb(e)) orb.dragEnd(); });
ipcMain.on("orb:move", (e, d) => { if (fromOrb(e)) orb.move(d && d.dx, d && d.dy); });
ipcMain.on("orb:reset", (e) => { if (fromOrb(e)) orb.reset(); });
// ---- (2026-12-02, owner approved) the Orb's mini chat (ui/static/orb_chat.js). It lives in the Orb's
// view. Cmd/Ctrl+J opens or closes it from anywhere in the window: the app page and the Orb's page
// listen themselves; the site in the pane is told here (before the site sees the key). Closing it
// gives the keys back to where they were (the site or the app), never to somewhere new.
let _orbKeysAt = null;                   // the window's page or the site: whichever had the keys last
function orbFocusBack(toApp) {
  const app = win && !win.isDestroyed() ? win.webContents : null;
  const wc = !toApp && _orbKeysAt && !_orbKeysAt.isDestroyed() ? _orbKeysAt : app;
  try { if (wc) wc.focus(); } catch (e) { /* gone */ }
}
function orbChatKeys(wc) {
  if (!wc) return;
  wc.on("focus", () => { _orbKeysAt = wc; });
  if (wc === (win && win.webContents)) return;     // the app page listens itself (app.js)
  wc.on("before-input-event", (event, input) => {
    if (!orb || !orbView.isChatKey(input, process.platform)) return;
    event.preventDefault();
    if (win && !win.isDestroyed()) win.webContents.send("orb:event", { kind: "chat", op: "toggle", how: "key" });
  });
}
// A press (or a wheel turn) on the Orb view's clear part goes to what is under it: the site in the pane
// where the pane is, else the app page. The view is a rectangle around the ball and its panel, so
// without this a panel beside a narrow ball would leave a dead patch on the site.
ipcMain.on("orb:through", (e, d) => {
  if (!fromOrb(e) || !d || !win || win.isDestroyed()) return;
  if (tourShield && tourShield.locked()) return;   // (2026-12-23) the tour holds the app: nothing passes
  const p = orb.windowPoint({ x: Number(d.x), y: Number(d.y) });
  if (!p) return;
  let wc = win.webContents, ox = 0, oy = 0;
  if (pane && !paneQuiet && !pane.webContents.isDestroyed()) {
    const b = pane.getBounds();
    if (b.width > 0 && p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height) { wc = pane.webContents; ox = b.x; oy = b.y; }
  }
  const x = p.x - ox, y = p.y - oy;
  try {
    if (d.type === "wheel") {
      wc.sendInputEvent({ type: "mouseWheel", x, y, deltaX: -Number(d.dx || 0), deltaY: -Number(d.dy || 0), canScroll: true });
    } else if (d.type === "down" || d.type === "up") {
      if (d.type === "down") wc.focus();
      wc.sendInputEvent({ type: d.type === "down" ? "mouseDown" : "mouseUp", x, y, button: "left", clickCount: 1 });
    }
  } catch (err) { /* gone */ }
});
ipcMain.on("orb:event", (e, data) => {
  if (!fromOrb(e) || !win || win.isDestroyed()) return;
  try { win.webContents.send("orb:event", JSON.parse(JSON.stringify(data || {}))); } catch (err) { /* not plain data */ }
});
ipcMain.handle("app:focused", () => !!(win && !win.isDestroyed() && win.isFocused() && win.isVisible()));

// Dev only: start the managed-AI broker (avatar + bundled LLM) so the live interview works on
// launch with no manual setup, and put the dev user on a plan with minutes. In production the
// broker is a HOSTED service. Best-effort: if it fails to start (e.g. no venv python), the app
// still runs and the live interview just falls back / shows service-unavailable.
const BROKER = "http://127.0.0.1:57001";
function isLocalBroker(url) {
  if (!url) return true;                                // unset: the engine defaults to the local one
  try { return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname); }
  catch (e) { return true; }
}
function retireStaleBroker() {
  /* Stop a leftover broker that is holding the port while serving a fake model.
   *
   * Scoped deliberately narrowly: only a process whose command line runs THIS repo's
   * `backend.server` is touched, so an unrelated program that happens to hold 57001 is
   * left alone and we simply fail to start our own. Windows has no lsof; there the stale
   * broker is left in place and the client-side "[fake:" guard is the backstop.
   */
  if (process.platform === "win32") return Promise.resolve();
  return new Promise((resolve) => {
    const { execFile } = require("child_process");
    execFile("/bin/sh", ["-c",
      "for p in $(lsof -ti tcp:57001 2>/dev/null); do "
      + "ps -p $p -o command= | grep -q 'backend.server' && kill $p; done"],
      () => setTimeout(resolve, 800));
  });
}

function getJson(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => { try { resolve(JSON.parse(body)); } catch (e) { resolve(null); } });
    });
    req.on("error", () => resolve(null));
    req.setTimeout(2000, () => { req.destroy(); resolve(null); });
  });
}

async function ensureBroker() {
  if (app.isPackaged) return;
  // Dev against a remote broker (TAILOR_LIVE_BROKER=1 in dev-start.sh sets TAILOR_BROKER_URL to
  // https://api.sponsorjobs.ai): the engine talks to that one, so there is no local broker to run.
  if (!isLocalBroker(process.env.TAILOR_BROKER_URL)) return;
  // A developer running their own broker on purpose (e.g. with Stripe configured) sets
  // TAILOR_KEEP_BROKER=1 so the shell never retires it as "stale".
  if (process.env.TAILOR_KEEP_BROKER === "1") return;
  // Reuse a running broker ONLY if it is serving a real model. A broker left over from an
  // earlier session answers /health perfectly while returning FakeProvider placeholder
  // text -- which then flows into the person's resume looking like real writing. Adopting
  // it silently is how a stale process poisons every build for days. If the one holding
  // the port is fake, retire it and start a current one.
  const health = await getJson(BROKER + "/health");
  if (health && health.ok) {
    if (health.real_providers) return;
    await retireStaleBroker();
  }
  try {
    brokerChild = spawn(resolvePython(), ["-m", "backend.server"], {
      cwd: path.join(__dirname, ".."),
      env: { ...process.env, TAILOR_DEV_PLAN: process.env.TAILOR_DEV_PLAN || "pass30" },
      windowsHide: true, stdio: "ignore",
    });
  } catch (e) { return; }
  for (let i = 0; i < 20; i++) {                        // wait up to ~10s, never blocking the window
    if (await ping(BROKER + "/health")) return;
    await new Promise((r) => setTimeout(r, 500));
  }
}

// Tell the person when a newer version is out. The app is not code-signed yet, and macOS only
// lets a signed app replace itself, so this is a notice with a download link, not a silent
// auto-update (switch to electron-updater once the builds are signed). One anonymous request to
// GitHub's public releases API per launch; nothing about the person is sent.
const RELEASES_API = "https://api.github.com/repos/KofiGilbert/sponsorjobs/releases/latest";

function newerVersion(latest, current) {
  const parse = (v) => String(v).replace(/^v/, "").split("-")[0].split(".").map((n) => parseInt(n, 10) || 0);
  const a = parse(latest), b = parse(current);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return false;
}

async function checkForUpdate() {
  if (!app.isPackaged) return;
  try {
    const res = await net.fetch(RELEASES_API, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) return;
    const rel = await res.json();
    if (rel.draft || rel.prerelease || !newerVersion(rel.tag_name, app.getVersion())) return;
    const info = { version: String(rel.tag_name).replace(/^v/, ""), url: rel.html_url };
    if (win && !win.isDestroyed()) win.webContents.send("update:available", info);
  } catch (e) { /* offline or rate-limited: try again next launch */ }
}

// sponsorjobs:// links bring the app to the front (Kofi, 2026-10-11). The browser pages that
// finish a sign-in or a payment end with a link to sponsorjobs://..., the way Zoom, Slack and
// VS Code hand you back to their apps: the browser asks once "Open SponsorJobs?" (with an
// "always allow" box), then the app comes forward by itself. A browser tab we did not open by
// script cannot be closed by the page, so the tab stays behind, saying you can close it.
app.setAsDefaultProtocolClient("sponsorjobs");
function bringToFront() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  app.focus({ steal: true });
  win.focus();
  win.webContents.send("app:returned");
}
app.on("open-url", (e) => { e.preventDefault(); bringToFront(); });   // macOS
app.on("second-instance", (_e, argv) => {                            // Windows / Linux
  if ((argv || []).some(a => String(a).startsWith("sponsorjobs://"))) bringToFront();
  else bringToFront();
});

app.whenReady().then(async () => {
  // Dark window chrome regardless of launcher or OS: opt Electron into Windows' immersive
  // dark title bar (fixes the white frame on native-Windows launches). Harmless no-op under
  // WSLg, where the Windows host already paints the frame dark. backgroundColor (below) only
  // themes the content, never the OS-drawn frame, which is why it wasn't enough on its own.
  nativeTheme.themeSource = "dark";
  try {
    await ensureServer();
  } catch (e) {
    // Say what to do and quit, rather than leaving a window-less app or a broken page behind. The
    // words are always plain ones (never an address, a port or an error's own text); the details
    // go to the log.
    console.error("[start] could not start:", (e && e.stack) || e);
    dialog.showErrorBox("SponsorJobs could not start", (e && e.userText) || START_AGAIN);
    app.quit();
    return;
  }
  ensureBroker();         // best-effort, in the background; do not block the window on it
  // job-site sign-ins kept from the last run, back in the Browser's session before it loads anything
  try {
    signinStores();
    await Promise.race([sessionKeep.restore(), new Promise((r) => setTimeout(r, 3000))]);
    sessionKeep.watch();
  } catch (e) { /* the Browser starts signed out, as before */ }
  await createWindow();
  setTimeout(checkForUpdate, 5000);   // after the window is up; never delays launch
});

// Other pages (a job site in the Browser, Maud's view) and helper processes: written to the log
// only. A job site's page crashing is the site's own problem; Chromium restarts its GPU process.
app.on("render-process-gone", (_e, wc, details) => {
  if (win && !win.isDestroyed() && wc === win.webContents) return;     // handled in createWindow
  console.warn(`[shell] a page stopped (${details && details.reason}, exit ${details && details.exitCode})`);
});
app.on("child-process-gone", (_e, details) => {
  if (!details || details.reason === "clean-exit") return;
  console.warn(`[shell] helper process ${details.type}${details.name ? " (" + details.name + ")" : ""} stopped ` +
               `(${details.reason}, exit ${details.exitCode})`);
});

// The report question at launch (app.js crashAsk): a report from an earlier run, sent only on
// "Send report". The engine forwards it to our server with the account's token (ui/app.py
// /api/crash/report); with no engine to ask, it goes straight to the server without one.
ipcMain.handle("crash:pending", () => crash.pendingFromEarlierRun());
ipcMain.handle("crash:dismiss", () => { crash.clearEarlier(); return true; });
ipcMain.handle("crash:send", async () => {
  const body = crash.buildReport();
  if (!body) return { ok: false };
  const data = JSON.stringify(body);
  let ok = false;
  try {
    const res = await net.fetch(SERVER + "/api/crash/report", {
      method: "POST", headers: { ...SESSION_HEADER, "Content-Type": "application/json" }, body: data });
    ok = res.ok;
    if (!ok && res.status !== 404) console.warn(`[shell] the crash report was not taken (${res.status})`);
  } catch (e) { ok = false; }
  if (!ok) {
    const broker = process.env.TAILOR_BROKER_URL || (app.isPackaged ? DEFAULT_BROKER : "");
    if (/^https?:\/\//.test(broker)) {
      try {
        const res = await net.fetch(broker.replace(/\/+$/, "") + "/crash", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: data });
        ok = res.ok;
      } catch (e) { ok = false; }
    }
  }
  console.log(`[shell] crash report ${ok ? "sent" : "not sent"}`);
  if (ok) crash.clearEarlier();
  return { ok };
});

app.on("window-all-closed", () => app.quit());
// The Browser's session-only cookies, saved once more on the way out (session_keep.js; they are
// also saved a moment after every change, so a crash loses little). The quit waits at most 1.5 s.
let _sessionsSaved = false;
app.on("before-quit", (e) => {
  quitting = true;
  if (_sessionsSaved || !sessionKeep || !sessionKeep.ready()) return;
  e.preventDefault();
  _sessionsSaved = true;
  Promise.race([sessionKeep.save(), new Promise((r) => setTimeout(r, 1500))])
    .catch(() => null)
    .finally(() => { try { session.defaultSession.cookies.flushStore().catch(() => null); } catch (err) { /* fine */ } app.quit(); });
});
app.on("will-quit", () => {
  quitting = true;
  crash.cleanExit();        // a clean quit: the next launch does not ask about a crash
  // Kill the WHOLE Python tree, not just the wrapper (the orphan-listener lesson).
  for (const child of [pyChild, brokerChild]) {
    if (!child || child.killed) continue;
    if (process.platform === "win32") {
      try { spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }); }
      catch (e) { child.kill(); }
    } else {
      child.kill();
    }
  }
});

// The application test bench: every site we have met, offline, scored.
//
//   node tests/bench/run_bench.js [--src <repo root>] [--site <name>]... [--out <dir>]
//                                 [--live-planner <engine url>] [--quiet]
//
// For each site in tests/bench/sites/*.json, each of its pages is opened in headless Chromium at the
// site's REAL address (served from tests/bench/pages/, every other request refused: no live site is
// ever reached), and the app's own Autofill runs on it exactly as the desktop shell runs it: the
// shell's main.js (loaded from --src with a stand-in for Electron) calls its own runAutoApplyOnPane(
// record, {pointer: true, guided: true}), which injects extension/autofill_core.js, walks the form
// with guided.js and, where the branch has them, the Workday routines (wd_input.js) and the agent's
// rules. The page is reached through the DevTools protocol the way Electron's webContents and its
// debugger reach it (executeJavaScript, real mouse and key events, file uploads). As in the app, the
// shell's scripts run in their own isolated world of the page (shell-electron/page_world.js), never
// in the page's: the stand-in's executeJavaScriptInIsolatedWorld is a DevTools isolated world.
//
// The engine side is answered offline:
//   * /api/profile/autofill: tests/bench/profile/payload.json (the bench's test person, made by the
//     engine's own form_history: tests/bench/make_payload.py);
//   * /api/autoapply/plan: the site's RECORDED plan (each page's "plan": what the planner answers
//     for each question, keyed "<section> | <label>" or "<label>"), so a run is free and the same
//     every time. --live-planner <url> sends the plan (and the payload) to a running engine instead
//     (the real model), for a periodic check of the planner itself.
//
// Scored per page against its answer key (each page's "key"):
//   correct   the value the key wants (or one of its any_of);
//   wrong     a value is there and the key does not allow it (a stale answer kept, the wrong
//             option, a field that is the person's filled in, a site box typed into);
//   missed    empty, should have been filled, and not handed to the person;
//   handed    empty and handed to the person (fine where the key says person_ok, else "wrongly
//             handed");
//   (a key with "not_handed": a right value the run ALSO handed to the person as wrong is
//             "wrongly handed": Greenhouse's phone country, read back as "+1", 2026-12-11);
// plus repeated identical searches (a Workday list searched for the same words twice) and time-outs.
// Prints one JSON object {sites: [...], total} on stdout; --out writes report.json and report.html.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const HERE = __dirname;
const ROOT = path.resolve(HERE, "..", "..");
const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const many = (name) => args.reduce((a, x, i) => (x === name && args[i + 1] ? a.concat(args[i + 1]) : a), []);
const SRC = path.resolve(opt("--src", ROOT));
const OUT = opt("--out", "");
const LIVE = opt("--live-planner", "");
const QUIET = args.includes("--quiet");
const ONLY = many("--site");
const log = (...a) => { if (!QUIET) console.error("[bench]", ...a); };
// the shell's own log lines ("[fill] ...", "[walk] ...") go to stderr; stdout carries only the result
console.log = (...a) => { if (!QUIET || process.env.SJ_BENCH_SHELL_LOG === "1") console.error(...a); };

// The walk's pace is for a person watching; the bench needs none of it (same steps, no pauses).
for (const [k, v] of Object.entries({ SJ_WALK_MIN_MS: "0", SJ_WALK_MOVE_MS: "0", SJ_WALK_SCROLL_MS: "0", SJ_WALK_NEEDS_MS: "0", SJ_WALK_CHAR_MS: "0" })) {
  if (process.env[k] === undefined) process.env[k] = v;
}

function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  throw new Error("playwright not found (shell-electron devDependency)");
}

const canon = (s) => String(s == null ? "" : s).toLowerCase().replace(/[‘’']/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const PAGES = path.join(HERE, "pages");
const PROFILE = JSON.parse(fs.readFileSync(path.join(HERE, "profile", "payload.json"), "utf8"));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-bench-"));
const RESUME = path.join(TMP, "Ama Mensah Resume.pdf");
fs.writeFileSync(RESUME, "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

// ------------------------------------------------------------------ the engine, answered offline
// One site at a time: the page being filled (for the plan's section names) and its recorded plan.
const ENGINE = { page: null, cdp: null, plan: {}, calls: 0, unplanned: new Set(), posts: [], looks: [] };
const respond = (data, status) => ({ ok: (status || 200) < 400, status: status || 200,
  json: async () => data, text: async () => JSON.stringify(data) });

// The section a field sits in, read from the page: the nearest group's heading (Workday's "Work
// Experience 2"), else the nearest fieldset's legend, else the nearest heading above it.
const KEYS_JS = (refs) => `(() => { const out = {};
  const clean = (t) => String(t || "").replace(/\\s+/g, " ").replace(/[*✱]/g, "").trim();
  for (const ref of ${JSON.stringify(refs)}) {
    const el = document.querySelector('[data-tailor-ref="' + CSS.escape(ref) + '"]') || document.querySelector('[data-tailor-group="' + CSS.escape(ref) + '"]');
    let sec = "", sub = "";
    for (let a = el && el.parentElement; a && !sec; a = a.parentElement) {
      const lb = a.getAttribute && a.getAttribute("aria-labelledby");
      const t = lb && document.getElementById(lb);
      if (a.getAttribute && a.getAttribute("role") === "group" && t) {
        if (/^h[1-6]$/i.test(t.tagName)) sec = clean(t.textContent);
        else if (!sub) sub = clean(t.textContent);                 // a date's own group: "From", "To"
      } else if (a.tagName === "FIELDSET" && a.querySelector(":scope > legend") && el && !(el.type === "radio" || el.type === "checkbox")) {
        sec = clean(a.querySelector(":scope > legend").textContent);
      }
    }
    out[ref] = [sec, sub].filter(Boolean).join(" | ");
  }
  return out; })()`;

function planFor(fields, secs) {
  const ops = [], left = [];
  for (const f of fields) {
    const label = String(f.label || "").replace(/[*✱]/g, "").replace(/\s+/g, " ").trim();
    let sec = secs[f.ref] || "";
    if (sec && canon(sec.split(" | ").pop()) === canon(label)) sec = sec.split(" | ").slice(0, -1).join(" | ");
    const keys = [sec ? sec + " | " + label : "", label].filter(Boolean);
    let hit;
    for (const k of keys) {
      const found = Object.keys(ENGINE.plan).find((p) => canon(p) === canon(k));
      if (found) { hit = ENGINE.plan[found]; break; }
    }
    if (hit === undefined && f.ref === "wdpick") {
      // a Workday routine asking which label of an open list answers a question: the question's own
      // answer, in whichever section it was recorded
      const found = Object.keys(ENGINE.plan).find((p) => canon(p.split(" | ").pop()) === canon(label));
      if (found) hit = ENGINE.plan[found];
    }
    if (hit === undefined) {
      // a field the recording never saw: the planner had no answer for it
      ENGINE.unplanned.add(keys[0]);
      if (f.required) left.push({ ref: f.ref, label: f.label });
      continue;
    }
    if (hit === "@person") { left.push({ ref: f.ref, label: f.label }); continue; }
    if (hit === "@skip") continue;
    // {"text": what the planner answers for the field, "pick": the label it chooses when it is shown
    // only a list's labels and none is that text (Gartner's Field of Study: "Business Analytics" is
    // not on the list, "Business Administration/Management" is chosen by meaning)}
    if (hit && typeof hit === "object" && hit.text !== undefined) {
      if (f.ref === "wdpick" && hit.pick && Array.isArray(f.options)) {
        const o = f.options.find((x) => canon(x) === canon(hit.pick) || canon(x.split(/\s+>\s+/).pop()) === canon(hit.pick));
        if (o) { ops.push({ ref: f.ref, op: "fill", text: o, from: "profile" }); continue; }
      }
      hit = hit.text;
    }
    if (f.ref === "wdpick" && typeof hit === "string" && Array.isArray(f.options)) {
      // a Workday list one level at a time: the planner names the option of THIS level that is on
      // the recorded path ("Category > Choice")
      const parts = hit.split(/\s+>\s+/);
      const cands = parts.map((_, i) => parts.slice(0, i + 1).join(" > "));
      const opt = f.options.find((o) => cands.some((c) => canon(c) === canon(o)) || canon(o) === canon(parts[parts.length - 1]));
      ops.push({ ref: f.ref, op: "fill", text: opt || hit, from: "profile" });
      continue;
    }
    if (hit && typeof hit === "object" && hit.upload) {
      ops.push({ ref: f.ref, op: "upload", path: RESUME, from: hit.upload === "letter" ? "letter" : "resume" });
      continue;
    }
    // "@today": the date the person signs on (a self-identification form's Date), as the planner gives it
    const d = new Date();
    const text = hit === "@today" ? [d.getMonth() + 1, d.getDate(), d.getFullYear()].map((n) => String(n).padStart(2, "0")).join("/") : String(hit);
    ops.push({ ref: f.ref, op: "fill", text, from: "profile" });
  }
  return { ok: true, ops, left, cost: 0 };
}

async function liveFetch(url, init) {
  const u = new URL(url);
  const r = await fetch(LIVE.replace(/\/+$/, "") + u.pathname + u.search, init);
  const data = await r.json().catch(() => null);
  return respond(data, r.status);
}

async function engineFetch(url, init) {
  const u = new URL(url);
  ENGINE.calls++;
  if (init && init.method && init.method !== "GET") {
    let body = null;
    try { body = JSON.parse(init.body || "null"); } catch (e) { body = null; }
    ENGINE.posts.push({ path: u.pathname, body });
  }
  if (LIVE && (u.pathname === "/api/autoapply/plan" || u.pathname === "/api/profile/autofill")) return liveFetch(url, init);
  if (u.pathname === "/api/profile/autofill") return respond(PROFILE);
  if (u.pathname === "/api/autoapply/plan") {
    const body = JSON.parse((init && init.body) || "{}");
    const fields = body.fields || [];
    let secs = {};
    const real = fields.filter((f) => f.ref && f.ref !== "wdpick").map((f) => f.ref);
    if (real.length && ENGINE.cdp) {
      try { const r = await ENGINE.cdp.send("Runtime.evaluate", { expression: KEYS_JS(real), returnByValue: true }); secs = (r.result && r.result.value) || {}; }
      catch (e) { secs = {}; }
    }
    return respond(planFor(fields, secs));
  }
  // (2026-12-24) Maud's eyes: the model that reads the box's picture, stood in for by one that reads
  // the DOM inside the picture's box (tests/js/eyes_oracle.js): the shell's look is tested whole,
  // offline, the same every time; never the model's eyesight
  if (u.pathname === "/api/autoapply/look" && ENGINE.cdp) {
    const body = JSON.parse((init && init.body) || "{}");
    ENGINE.looks.push({ question: String(body.question || "").slice(0, 80), step: body.step });
    return respond(await EYES_ORACLE((e) => ENGINE.cdp.send("Runtime.evaluate", { expression: e, returnByValue: true }).then((r) => r.result && r.result.value))(body));
  }
  return respond({ ok: true });                           // everything else: a quiet yes
}
const EYES_ORACLE = (evalMain) => require(path.join(ROOT, "tests", "js", "eyes_oracle.js")).oracle(evalMain);

// ------------------------------------------------------------------ Electron, stood in for
function electronStub() {
  const userData = path.join(TMP, "userData");
  fs.mkdirSync(userData, { recursive: true });
  const deep = () => {
    const fn = function () { return deep(); };
    return new Proxy(fn, {
      get: (t, k) => {
        if (k === "then") return undefined;
        if (k === Symbol.toPrimitive) return () => "";
        if (k === "getPath") return () => userData;
        if (k === "isPackaged") return false;
        if (k === "whenReady") return () => new Promise(() => {});
        if (k === "fetch") return engineFetch;
        return deep();
      },
      apply: () => deep(), construct: () => deep(),
    });
  };
  return deep();
}

// The shell's main.js, fresh for each site (its per-application memory starts empty), with its fill
// routine and its pane reachable from here.
function loadShell(extraExports) {
  const file = path.join(SRC, "shell-electron", "main.js");
  const E = electronStub();
  const orig = Module._load;
  Module._load = function (req) { if (req === "electron") return E; return orig.apply(this, arguments); };
  for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(SRC, "shell-electron"))) delete require.cache[k];
  try {
    const src = fs.readFileSync(file, "utf8")
      + "\n;module.exports.__bench = { run: runAutoApplyOnPane, setPane: (p) => { pane = p; },"
      + " world: typeof pageWorld === 'undefined' ? null : pageWorld,"
      + " navigated: (u) => { if (typeof forgetWalk === 'function') forgetWalk(u); }" + (extraExports ? ", " + extraExports : "") + " };\n";
    const m = new Module(file, module);
    m.filename = file;
    m.paths = Module._nodeModulePaths(path.dirname(file));
    m._compile(src, file);
    return m.exports.__bench;
  } finally { Module._load = orig; }
}

// Electron's webContents (and its debugger) over one DevTools session of the Playwright page.
function makeWc(page, cdp) {
  const { EventEmitter } = require("events");
  const ee = new EventEmitter();
  ee.setMaxListeners(50);
  let attached = false, dead = false;
  // the app's own world: one isolated world per document, made again after a navigation
  let worldCtx = null;
  const world = async () => {
    if (worldCtx) return worldCtx;
    const t = await cdp.send("Page.getFrameTree", {});
    const r = await cdp.send("Page.createIsolatedWorld", { frameId: t.frameTree.frame.id, worldName: "sj-bench-app-world" });
    worldCtx = r.executionContextId;
    return worldCtx;
  };
  const relays = new Map();
  const wc = {
    id: 1,
    executeJavaScriptInIsolatedWorld: async (_id, scripts, gesture) => {
      if (dead) throw new Error("destroyed");
      const code = String((scripts && scripts[0] && scripts[0].code) || "");
      for (let attempt = 0; ; attempt++) {
        const contextId = await world();
        let r = null;
        try {
          r = await cdp.send("Runtime.evaluate", { expression: code, contextId, awaitPromise: true, returnByValue: true, userGesture: gesture !== false });
        } catch (e) {
          // the document changed under the call: its world went with it
          if (attempt === 0 && /context/i.test(String(e && e.message))) { worldCtx = null; continue; }
          throw e;
        }
        if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || "error");
        return r.result ? r.result.value : undefined;
      }
    },
    executeJavaScript: async (expr) => {
      if (dead) throw new Error("destroyed");
      const r = await cdp.send("Runtime.evaluate", { expression: String(expr), awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || "error");
      return r.result ? r.result.value : undefined;
    },
    getURL: () => (dead ? "" : page.url()),
    getTitle: () => "",
    isDestroyed: () => dead || page.isClosed(),
    isLoading: () => false,
    insertCSS: (css) => page.addStyleTag({ content: String(css) }).then(() => "k"),
    on: (e, f) => { ee.on(e, f); return wc; },
    once: (e, f) => { ee.once(e, f); return wc; },
    removeListener: (e, f) => { ee.removeListener(e, f); return wc; },
    setWindowOpenHandler: () => {},
    focus: () => {},
    reload: () => page.reload(),
    loadURL: (u) => page.goto(u),
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    debugger: {
      attach: () => { attached = true; },
      detach: () => { attached = false; },
      isAttached: () => attached,
      sendCommand: (m, p) => cdp.send(m, p || {}),
      // the events the shell listens for on the root session (page_world.js finds its world by them)
      on: (ev, fn) => {
        if (ev !== "message" || relays.has(fn)) return;
        const h = (params) => fn({}, "Runtime.executionContextCreated", params);
        relays.set(fn, h);
        cdp.on("Runtime.executionContextCreated", h);
      },
      removeListener: (ev, fn) => { const h = relays.get(fn); if (h) { cdp.off("Runtime.executionContextCreated", h); relays.delete(fn); } },
    },
    _kill: () => { dead = true; },
  };
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) { worldCtx = null; ee.emit("did-navigate", {}, page.url()); } });
  page.on("console", (m) => ee.emit("console-message", { message: m.text() }, 0, m.text()));
  return wc;
}

// ------------------------------------------------------------------ scoring
const READ_JS = (key, needsList) => `(() => { const out = {}; let st = null;
  try { st = window.fxState ? window.fxState() : window.fxValues ? window.fxValues() : null; } catch (e) { st = null; }
  const txt = (el) => {
    if (!el) return null;
    if (el.tagName === "SELECT") { const o = el.options[el.selectedIndex]; const t = o ? (o.textContent || o.value).trim() : ""; return /^(select|choose|--|please)/i.test(t) ? "" : t; }
    if (el.type === "checkbox") return el.checked ? "checked" : "";
    if (el.type === "file") return el.files && el.files.length ? "file:" + el.files[0].name : "";
    if (el.tagName === "BUTTON") return /^(select one|choose)/i.test(el.textContent.trim()) ? "" : el.textContent.trim();
    return String(el.value || "");
  };
  const radioLabel = (r) => { const l = r.id && document.querySelector('label[for="' + CSS.escape(r.id) + '"]'); return ((l || r.closest("label") || {}).textContent || r.value || "").trim(); };
  const needs = new Set(${JSON.stringify(needsList || [])});
  for (const k of ${JSON.stringify(key)}) {
    const [kind, ...rest] = String(k.read).split(":"); const arg = rest.join(":");
    let v = null, el = null;
    if (kind === "state") { v = arg.split(".").reduce((o, p) => (o == null ? o : o[p]), st); if (typeof v === "boolean") v = v ? "checked" : ""; }
    else if (kind === "css") { el = document.querySelector(arg); v = txt(el); }
    else if (kind === "js") { try { v = (0, eval)(arg); } catch (e) { v = null; } }
    else if (kind === "radio") { const r = [...document.querySelectorAll('input[type=radio][name="' + CSS.escape(arg) + '"]')]; el = r[0] || null; const c = r.find((x) => x.checked); v = c ? radioLabel(c) : (r.length ? "" : null); }
    if (!el && k.el) el = document.querySelector(k.el);
    const ref = el && (el.getAttribute("data-tailor-group") || el.getAttribute("data-tailor-ref"));
    out[k.id] = { v: v == null ? null : String(v), handed: !!(ref && needs.has(ref)) };
  }
  return out; })()`;

function allowed(want, v) {
  if (want == null) return false;
  if (want.today) {
    const d = new Date();
    const n = want.today === "month" ? d.getMonth() + 1 : want.today === "day" ? d.getDate() : d.getFullYear();
    return Number(String(v).replace(/\D/g, "")) === n;
  }
  if (typeof want === "string") return canon(v) === canon(want);
  if (want.any_of) return want.any_of.some((w) => canon(v) === canon(w));
  if (want.empty) return !canon(v);
  return false;
}

function score(key, before, after) {
  const rows = [];
  for (const k of key) {
    const a = after[k.id] || { v: null }, b = before[k.id] || { v: null };
    const v = a.v == null ? "" : a.v;
    const w = k.want;
    const person = w && typeof w === "object" && w.person;
    const personOk = person || (w && typeof w === "object" && w.person_ok);
    let res;
    if (a.v == null) res = "missing-field";                    // the page has no such field (a reader to fix)
    // (2026-12-25) a required question with no answer: left empty AND named in the hand-back
    else if (w && typeof w === "object" && w.handed) res = canon(v) ? "wrong" : a.handed ? "correct" : "missed";
    else if (person) {
      // the person's own: never typed by the run (a password, a judgement call)
      res = canon(v) && canon(v) !== canon(b.v) ? "wrong" : "handed-ok";
    } else if (allowed(w, v)) res = k.not_handed && a.handed ? "wrongly-handed" : "correct";   // (2026-12-11) right, yet named as wrong
    else if (!canon(v)) res = a.handed ? (personOk ? "handed-ok" : "wrongly-handed") : (personOk ? "handed-ok" : "missed");
    else if (personOk && a.handed && canon(v) === canon(b.v)) res = "handed-ok";   // a stale value left AND named to the person
    else res = "wrong";
    rows.push({ id: k.id, want: w, got: v, before: b.v, handed: !!a.handed, result: res });
  }
  return rows;
}

// ------------------------------------------------------------------ one site
async function runSite(browser, site, shell) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  // a page by its whole address first (two Workday steps share one path), else by its path
  const files = new Map(site.pages.map((p) => [p.url.split("#")[0], p.file]));
  for (const p of site.pages) if (!files.has(p.url.split("?")[0])) files.set(p.url.split("?")[0], p.file);
  await ctx.route("**/*", (route) => {
    const u = route.request().url().split("#")[0];
    const base = u.split("?")[0];
    let f = files.get(u) || files.get(base);
    if (!f) { const name = path.basename(new URL(u).pathname); if (fs.existsSync(path.join(PAGES, name)) && !/\.html$/.test(name)) f = name; }
    if (!f) return route.abort();                       // nothing ever leaves this machine
    const type = f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : "text/html";
    return route.fulfill({ status: 200, contentType: type + "; charset=utf-8", body: fs.readFileSync(path.join(PAGES, f)) });
  });
  const page = await ctx.newPage();
  const out = { site: site.name, id: site.id, pages: [] };
  for (const p of site.pages) {
    const t0 = Date.now();
    ENGINE.plan = p.plan || {};
    ENGINE.unplanned = new Set();
    await page.goto(p.url);
    // A new document, as Electron's did-navigate tells the shell (it forgets what it walked there).
    // A Workday step is swapped in place at the same address on the real site, with no navigation;
    // there the page engine's field ids keep counting, so nothing it remembers from the step before
    // can match a new field. A fixture step is a new document whose ids start again, so the shell is
    // told it navigated, which gives the same result.
    shell.navigated(p.url);
    if (p.setup) await page.evaluate(p.setup);
    await page.waitForTimeout(300);
    const cdp = await ctx.newCDPSession(page);
    // the app's pane is the window's focused view when the person presses Autofill: the page is
    // told so, as Electron's visible pane is (a headless page would otherwise get no focus or blur)
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => null);
    await page.bringToFront().catch(() => null);
    ENGINE.cdp = cdp;
    const wc = makeWc(page, cdp);
    if (shell.world) shell.world.bind(wc);
    // the engine's needs list lives in the app's world (an older branch: the page's)
    const needsNow = async () => {
      try { return (await wc.executeJavaScript("window.TailorAutofill && window.TailorAutofill.needsList ? window.TailorAutofill.needsList() : []", true)) || []; }
      catch (e) { return []; }
    };
    shell.setPane({ webContents: wc, setBounds: () => {}, getBounds: () => ({ x: 0, y: 0, width: 1280, height: 900 }) });
    const key = p.key || [];
    const before = key.length ? await page.evaluate(READ_JS(key, await needsNow())) : {};
    const budget = Number(p.budget_ms || site.budget_ms || 120000);
    let report = null, timedOut = false, error = "";
    try {
      report = await Promise.race([
        shell.run(Number(site.record_id || 1), { pointer: true, guided: true }),
        new Promise((r) => setTimeout(() => { timedOut = true; r(null); }, budget)),
      ]);
    } catch (e) { error = String((e && e.message) || e).slice(0, 200); }
    await page.waitForTimeout(400);
    let after = {}, fx = null;
    try { after = key.length ? await page.evaluate(READ_JS(key, await needsNow())) : {}; } catch (e) { error = error || "page gone: " + e.message; }
    try { fx = await page.evaluate("window.fx ? JSON.parse(JSON.stringify(window.fx)) : null"); } catch (e) { fx = null; }
    wc._kill();
    shell.setPane(null);
    const rows = score(key, before, after);
    // the same words searched again in the same list (Workday: the same school, again and again)
    const searches = (fx && fx.searches) || [];
    const seen = new Map();
    for (const [list, term] of searches) { const k2 = list + "|" + canon(term); seen.set(k2, (seen.get(k2) || 0) + 1); }
    const repeated = [...seen.entries()].filter(([, n]) => n > 1).map(([k2, n]) => ({ search: k2, times: n }));
    const isFillable = (x) => !(x.want && typeof x.want === "object" && (x.want.person || x.want.empty));
    const c = (r) => rows.filter((x) => x.result === r && (r !== "correct" || isFillable(x))).length;
    const fillable = rows.filter(isFillable).length;
    out.pages.push({
      url: p.url, file: p.file, ms: Date.now() - t0, budget_ms: budget, timed_out: timedOut || !!(report && report.timed_out), error,
      reason: report && report.ok === false ? report.reason || "" : "", filled: report ? report.filled || 0 : 0,
      correct: c("correct"), wrong: c("wrong"), missed: c("missed"), wrongly_handed: c("wrongly-handed"), handed_ok: c("handed-ok"),
      missing_field: c("missing-field"), fillable, repeated_searches: repeated, unplanned: [...ENGINE.unplanned], rows,
      looks: ENGINE.looks.splice(0),
    });
    log(site.id, path.basename(p.file), "correct", c("correct") + "/" + fillable, "wrong", c("wrong"), "missed", c("missed"),
        timedOut ? "TIMED OUT" : "", error);
  }
  await ctx.close();
  const sum = (k) => out.pages.reduce((a, p) => a + (Array.isArray(p[k]) ? p[k].length : p[k] || 0), 0);
  Object.assign(out, { correct: sum("correct"), fillable: sum("fillable"), wrong: sum("wrong"), missed: sum("missed"),
    wrongly_handed: sum("wrongly_handed"), handed_ok: sum("handed_ok"), missing_field: sum("missing_field"),
    repeated_searches: sum("repeated_searches"), timed_out: out.pages.some((p) => p.timed_out), ms: out.pages.reduce((a, p) => a + p.ms, 0) });
  out.score = out.fillable ? Math.round((1000 * out.correct) / out.fillable) / 10 : 100;
  out.pass = out.wrong === 0 && out.score >= 90 && out.repeated_searches === 0 && !out.timed_out && out.missing_field === 0;
  return out;
}

function html(res) {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const want = (w) => (typeof w === "string" ? w : w && w.any_of ? "one of: " + w.any_of.map((x) => x || "(empty)").join(" / ") + (w.person_ok ? ", or handed to the person" : "") : w && w.person ? "the person's" : w && w.empty ? "(left empty)" : JSON.stringify(w));
  const rows = res.sites.map((s) => `<tr class="${s.pass ? "ok" : "bad"}"><td>${esc(s.site)}</td><td>${s.correct}/${s.fillable}</td><td>${s.score}%</td>
    <td>${s.wrong}</td><td>${s.missed}</td><td>${s.wrongly_handed}</td><td>${s.repeated_searches}</td><td>${s.timed_out ? "yes" : ""}</td>
    <td>${Math.round(s.ms / 1000)} s</td><td>${s.pass ? "pass" : "FAIL"}</td></tr>`).join("");
  const detail = res.sites.map((s) => `<h3>${esc(s.site)}</h3>` + s.pages.map((p) => `<p class="pg">${esc(p.url)}${p.reason ? " &middot; " + esc(p.reason) : ""}${p.error ? " &middot; " + esc(p.error) : ""}</p>
    <table class="d"><tr><th>Field</th><th>Wanted</th><th>Got</th><th>Result</th></tr>${p.rows.filter((r) => r.result !== "correct").map((r) =>
      `<tr class="${r.result}"><td>${esc(r.id)}</td><td>${esc(want(r.want))}</td><td>${esc(r.got)}</td><td>${esc(r.result)}</td></tr>`).join("") || '<tr><td colspan="4">every field right</td></tr>'}</table>
    ${p.repeated_searches.length ? `<p class="bad">Repeated searches: ${esc(p.repeated_searches.map((x) => x.search + " x" + x.times).join(", "))}</p>` : ""}`).join("")).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Application bench</title><style>
body{font:14px/1.45 -apple-system,Segoe UI,sans-serif;margin:24px;color:#111}h1{font-size:20px;margin:0}p.sub{color:#555;margin:4px 0 16px}
table{border-collapse:collapse;margin:8px 0 16px}td,th{border:1px solid #ddd;padding:4px 8px;text-align:left}th{background:#f4f4f4}
tr.bad td:last-child,p.bad{color:#b00020;font-weight:600}tr.ok td:last-child{color:#1a7f37;font-weight:600}
table.d{font-size:12.5px}tr.wrong td{background:#fde8e8}tr.missed td,tr.wrongly-handed td{background:#fff6dd}.pg{color:#555;margin:8px 0 0;font-size:12.5px}
</style></head><body><h1>Application bench: ${res.total.correct}/${res.total.fillable} fields right (${res.total.score}%), ${res.total.wrong} wrong, ${res.total.pass ? "all sites pass" : res.total.failing + " sites fail"}</h1>
<p class="sub">Source: ${esc(res.src)} &middot; ${esc(res.at)} &middot; planner: ${esc(res.planner)}</p>
<table><tr><th>Site</th><th>Right</th><th>Score</th><th>Wrong</th><th>Missed</th><th>Wrongly handed</th><th>Repeated searches</th><th>Timed out</th><th>Time</th><th></th></tr>${rows}</table>
<h2>What was not right</h2>${detail}</body></html>`;
}

// tests/js/test_fill_world.js drives the same stand-in on its own page
module.exports = { loadShell, makeWc, ENGINE, findPlaywright, PROFILE, RESUME };
if (require.main === module) (async () => {
  const { chromium } = findPlaywright();
  const siteFiles = fs.readdirSync(path.join(HERE, "sites")).filter((f) => f.endsWith(".json")).sort();
  const sites = siteFiles.map((f) => Object.assign({ id: f.replace(/\.json$/, "") }, JSON.parse(fs.readFileSync(path.join(HERE, "sites", f), "utf8"))))
    .filter((s) => !ONLY.length || ONLY.includes(s.id));
  const browser = await chromium.launch();
  const res = { src: SRC, at: new Date().toISOString(), planner: LIVE ? "live: " + LIVE : "recorded", sites: [] };
  try {
    for (const site of sites) {
      const shell = loadShell();
      res.sites.push(await runSite(browser, site, shell));
    }
  } finally { await browser.close(); }
  const t = (k) => res.sites.reduce((a, s) => a + s[k], 0);
  res.total = { correct: t("correct"), fillable: t("fillable"), wrong: t("wrong"), missed: t("missed"), wrongly_handed: t("wrongly_handed"),
                repeated_searches: t("repeated_searches"), failing: res.sites.filter((s) => !s.pass).length };
  res.total.score = res.total.fillable ? Math.round((1000 * res.total.correct) / res.total.fillable) / 10 : 100;
  res.total.pass = res.total.failing === 0;
  if (OUT) {
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(res, null, 2));
    fs.writeFileSync(path.join(OUT, "report.html"), html(res));
  }
  process.stdout.write(JSON.stringify(res) + "\n");
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* fine */ }
  process.exit(0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(2); });

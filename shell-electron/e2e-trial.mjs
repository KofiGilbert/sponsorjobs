/* End-to-end test in the REAL Electron app: the free trial gets the whole app, with caps (the owner,
 * 2026-12-08). Maud's chat and Autofill open during an active trial; ONE 5-minute live interview
 * that ends on the normal report with one plan line; a second one is the plan prompt; Maud's chat
 * used up is one line in her chat.
 *
 *   NC_PORT=57153 NC_BROKER=57154 NC_CDP=9265 SHOTS=1 node e2e-trial.mjs
 *
 * Everything is local and throwaway: the engine on the test model (RESUME_AGENT_FAKE_LLM=1) as the
 * official edition, the DEV broker (backend/broker.py with backend/dev_trial.py switched on, never
 * the hosted one), a temp data folder, its own Electron profile and its own ports (never the dev
 * app's 57010 / 9233 or the installed app's 57000 / 9223). The live call is faked in the page (a
 * stand-in for Daily's call object, as e2e-live-fallback.mjs fakes the avatar mint); the broker's
 * dev trial hands back a short dialogue when it ends. The "application" Autofill fills is a local
 * HTML form, never a live job site. It opens a second app window for about a minute.
 */
import { spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";
const MAIN_NM = "/Users/kofigilbert/sponsorjobs/shell-electron/node_modules";
const { _electron: electron } = await import("playwright").catch(() => import(process.env.PLAYWRIGHT_MJS || MAIN_NM + "/playwright/index.mjs"));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const PY = process.env.TAILOR_PYTHON || "/Users/kofigilbert/sponsorjobs/.venv/bin/python";
const PORT = Number(process.env.NC_PORT || 57153);
const BPORT = Number(process.env.NC_BROKER || 57154);
const FPORT = Number(process.env.NC_FORM || 57155);
const CDP = Number(process.env.NC_CDP || 9265);
const BASE = `http://127.0.0.1:${PORT}`;
const BROKER = `http://127.0.0.1:${BPORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(REPO, "docs", "design", "trial");
const W = 1893, H = 1183;                      // the owner's window
const SESSION = crypto.randomBytes(32).toString("hex");
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OWNER = [9233, 57010, 57000, 9223, 57001];
if ([PORT, BPORT, FPORT, CDP].some((p) => OWNER.includes(p))) { console.error("those ports belong to the dev app"); process.exit(2); }

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "sj-trial-"));
fs.writeFileSync(path.join(DATA, "credentials.env"), "");
const kids = [];
let app = null, formServer = null;
const cleanup = async () => {
  try { if (app) await app.close(); } catch {}
  for (const k of kids) { try { k.kill(); } catch {} }
  try { formServer && formServer.close(); } catch {}
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch {}
};
process.on("SIGINT", async () => { await cleanup(); process.exit(130); });

// ---- 1. the dev broker with the trial on, the engine as the official edition --------------------
const broker = spawn(PY, ["-c", `
import sys; sys.path.insert(0, ${JSON.stringify(REPO)})
from backend.broker import create_app
app = create_app()
# The official edition only talks to a broker that reports a real model. The ENGINE runs the test
# model here (RESUME_AGENT_FAKE_LLM), so nothing this broker serves reaches a resume.
app.config["BROKER_REAL_PROVIDERS"] = True
app.run(host="127.0.0.1", port=${BPORT})`], { cwd: REPO, stdio: "ignore" });
kids.push(broker);
const post = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Tailor-User": "local" },
                                        body: JSON.stringify(body) }).then((r) => r.json()).catch(() => null);
let bup = false;
for (let i = 0; i < 30 && !bup; i++) { bup = !!((await fetch(BROKER + "/health").catch(() => null))?.ok); if (!bup) await sleep(500); }
const trialOn = await post(BROKER + "/dev/trial", { state: "active" });
check("the dev broker is up with an active trial", bup && trialOn && trialOn.state === "active", JSON.stringify(trialOn));

const env = { ...process.env, RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_DEV: "1", RESUME_AGENT_FAKE_LLM: "1",
              RESUME_AGENT_CRED_FILE: path.join(DATA, "credentials.env"), RESUME_AGENT_DISABLE_STT: "1",
              TAILOR_EDITION: "official", TAILOR_BROKER_URL: BROKER, NOTIFY_OFFICIAL: "0",
              TAILOR_PORT: String(PORT), TAILOR_SESSION_TOKEN: SESSION };
const engine = spawn(PY, ["-m", "ui.app"], { cwd: REPO, env: { ...env, TAILOR_SERVER_ONLY: "1" }, stdio: ["ignore", "ignore", "pipe"] });
kids.push(engine);
let engineErr = "";
engine.stderr.on("data", (d) => { engineErr = (engineErr + d.toString()).slice(-4000); });
let up = false;
for (let i = 0; i < 60 && !up; i++) {
  up = !!((await fetch(BASE + "/api/health", { headers: { "X-Tailor-Session": SESSION } }).catch(() => null))?.ok);
  if (!up) await sleep(1000);
}
check("engine up on the test model, on its own port", up, up ? String(PORT) : engineErr.slice(-400));
if (!up) { await cleanup(); process.exit(1); }

// a local application form for Autofill (never a live job site)
formServer = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end(`<!doctype html><title>Apply: Data Analyst at Acme</title><body style="font:15px system-ui;max-width:640px;margin:40px auto">
    <h1>Data Analyst</h1><p>Acme Corp</p><form>
    <p><label>First name <input name="first_name"></label></p><p><label>Last name <input name="last_name"></label></p>
    <p><label>Email <input name="email" type="email"></label></p><p><label>Phone <input name="phone"></label></p>
    <p><button type="submit">Submit application</button></p></form></body>`);
}).listen(FPORT, "127.0.0.1");

const exe = fs.existsSync(path.join(HERE, "node_modules", "electron")) ? undefined
  : MAIN_NM + "/electron/dist/Electron.app/Contents/MacOS/Electron";
app = await electron.launch({
  executablePath: exe,
  args: [HERE, "--user-data-dir=" + path.join(DATA, "electron"),
         "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  cwd: HERE,
  env: { ...env, ELECTRON_RUN_AS_NODE: undefined, PATH: "/opt/homebrew/bin:" + process.env.PATH,
         TAILOR_PYTHON: PY, TAILOR_CDP_PORT: String(CDP), TAILOR_KEEP_BROKER: "1" },
});

// the Orb's page is its own CDP target on the shell's CDP port
async function orbEval(expr) {
  const list = await fetch("http://127.0.0.1:" + CDP + "/json/list").then((r) => r.json()).catch(() => []);
  const p = list.find((t) => /\/orb(\?|$)/.test(t.url));
  if (!p) return null;
  const ws = new WebSocket(p.webSocketDebuggerUrl);
  const call = (id, method, params) => new Promise((resolve) => {
    const on = (m) => { const d = JSON.parse(m.data); if (d.id === id) { ws.removeEventListener("message", on); resolve(d.result); } };
    ws.addEventListener("message", on);
    ws.send(JSON.stringify({ id, method, params }));
  });
  await new Promise((r) => { ws.onopen = r; });
  const res = await call(1, "Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  ws.close();
  return res && res.result ? res.result.value : null;
}
const ORB_STATE = `(() => { const p = document.querySelector("#orbChat"); const vis = (e) => !!e && !e.hidden && e.getClientRects().length > 0;
  return JSON.stringify({ open: vis(p), msgs: [...document.querySelectorAll("#ocList .oc-msg")].map((m) => (m.querySelector(".oc-text")?.textContent || "").trim()),
    btns: [...document.querySelectorAll("#ocList .oc-btn")].map((b) => b.textContent.trim()),
    // no empty bubbles: every text bubble has words in it
    empty: [...document.querySelectorAll("#ocList .oc-text, #ocList .oc-status")].filter((t) => !t.textContent.trim()).length }); })()`;
const orbState = async () => JSON.parse((await orbEval(ORB_STATE)) || "{}");

try {
  const win = await app.firstWindow();
  await win.waitForLoadState("domcontentloaded");
  await win.waitForFunction(() => !!document.querySelector(".sidebar") && !!window.SJWorkspace, null, { timeout: 90000 });
  // The owner's window: about 1893 x 1183 page pixels. On a screen too small to hold that window
  // it is the same page at his zoom (a 1440-point window at 76%), which is how he runs it.
  await app.evaluate(({ BrowserWindow, screen }, s) => {
    const w = BrowserWindow.getAllWindows()[0];
    const area = screen.getPrimaryDisplay().workAreaSize;
    const k = Math.min(1, area.width / s.W, (area.height - 28) / s.H);
    w.setContentSize(Math.round(s.W * k), Math.round(s.H * k)); w.center();
    const [cw] = w.getContentSize();                 // what the screen allowed
    w.webContents.setZoomFactor(cw / s.W);
  }, { W, H });
  await sleep(600);
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [cw, ch] = w.getContentSize();
    w.setContentSize(cw, ch - 1); w.setContentSize(cw, ch); });   // the shell lays its views out again
  await sleep(600);
  const vp = await win.evaluate(() => [innerWidth, innerHeight]);
  check("the page is the owner's window size", Math.abs(vp[0] - W) <= 12 && Math.abs(vp[1] - H) <= 40, vp.join(" x "));
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const out = path.join(SHOT_DIR, name + ".png");
    // every view of the window (the app page, the Browser pane, Maud's own view over it), stacked
    const parts = await app.evaluate(async ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      const [cw, ch] = w.getContentSize();
      const views = [{ wc: w.webContents, b: { x: 0, y: 0, width: cw, height: ch } }]
        .concat((w.contentView.children || []).filter((v) => v.webContents && (!v.getVisible || v.getVisible())).map((v) => ({ wc: v.webContents, b: v.getBounds() })));
      const out = [];
      for (const v of views) { try { const img = await v.wc.capturePage(); if (!img.isEmpty()) out.push({ png: img.toPNG().toString("base64"), b: v.b }); } catch {} }
      return out;
    });
    const tmp = path.join(DATA, "." + name + ".json");
    fs.writeFileSync(tmp, JSON.stringify(parts));
    const r = spawnSync(PY, ["-c", `
import sys, json, base64, io
from PIL import Image
parts = json.load(open(sys.argv[1]))
base = None
for p in parts:
    im = Image.open(io.BytesIO(base64.b64decode(p["png"]))).convert("RGBA")
    if base is None:
        sc = im.width / max(1, p["b"]["width"]); base = Image.new("RGBA", im.size, (0, 0, 0, 255))
    im = im.resize((round(p["b"]["width"] * sc), round(p["b"]["height"] * sc)))
    base.alpha_composite(im, (round(p["b"]["x"] * sc), round(p["b"]["y"] * sc)))
base.convert("RGB").save(sys.argv[2])`, tmp, out], { encoding: "utf8" });
    if (r.status !== 0 || !fs.existsSync(out)) { console.log("shot failed: " + (r.stderr || "").slice(-300)); await win.screenshot({ path: out }).catch(() => {}); }
  };
  const planPromptUp = () => win.evaluate(() => { const b = document.querySelector("#planPrompt"); return !!b && !b.hidden; });

  // the account is on the trial
  let acc = {};
  for (let i = 0; i < 30; i++) { acc = await win.evaluate(() => fetch("/api/account/status").then((r) => r.json()).catch(() => ({}))); if (acc.access) break; await sleep(500); }
  check("the account is on an active trial", acc.access === "trial" && acc.trial && acc.trial.state === "active", JSON.stringify({ access: acc.access, trial: acc.trial }));
  await win.reload(); await win.waitForFunction(() => !!document.querySelector(".sidebar") && !!window.SJWorkspace, null, { timeout: 60000 });
  await sleep(1500);
  // every heartbeat the page sends for a live call, to check the trial's call is metered
  await win.evaluate(() => {
    window.__beats = [];
    const real = window.fetch;
    window.fetch = (u, o) => { if (String(u).startsWith("/api/interviews/cvi/heartbeat")) window.__beats.push(JSON.parse((o && o.body) || "{}")); return real(u, o); };
  });

  // ---- (a) Maud's chat opens during the trial ------------------------------------------------------
  let orbOn = false;
  for (let i = 0; i < 40 && !orbOn; i++) { orbOn = await win.evaluate(() => !!(window.SJWsBridge && window.SJWsBridge.buildInfo().mini)); if (!orbOn) await sleep(500); }
  check("Maud's chat is on during the trial (not locked)", orbOn);
  await orbEval(`document.querySelector("#orb").click()`);
  await sleep(900);
  const orbPage = (await app.windows()).find((w) => /\/orb(\?|$)/.test(w.url()));
  if (orbPage) { await orbPage.fill("#ocIn", "What should I do next?"); await orbPage.press("#ocIn", "Enter"); }
  await sleep(3500);
  const a = await orbState();
  check("(a) Maud's chat opened and answered, no plan prompt", a.open && a.msgs.length >= 2 && !(await planPromptUp()), JSON.stringify(a).slice(0, 400));
  check("(a) Maud's chat draws no empty bubble", a.empty === 0, String(a.empty));
  await shot("a-maud-chat-trial");

  // ---- (e) the trial's chat is used up: one line in her chat, See plans, never a wall --------------
  // The engine runs the test model, so the broker's 402 trial_chat_used is played at the engine's
  // door for this one request (its body is the engine's own answer to that refusal).
  await win.evaluate(() => {
    const real = window.fetch;
    window.fetch = (u, o) => (String(u).startsWith("/api/agent/ask") && !window.__chatUsedOnce)
      ? (window.__chatUsedOnce = true, Promise.resolve(new Response(JSON.stringify({ error: "Chat is used up for this trial. Your resumes still work, and a plan keeps chat going.", reason: "trial_chat_used" }),
          { status: 402, headers: { "Content-Type": "application/json" } })))
      : real(u, o);
  });
  if (orbPage) { await orbPage.fill("#ocIn", "Find me data analyst jobs in Chicago"); await orbPage.press("#ocIn", "Enter"); }
  await sleep(1800);
  const e = await orbState();
  const wall = await win.evaluate(() => { const d = document.querySelector("#downModal"); return !!d && !d.hidden; });
  check("(e) Maud says chat is used up in one line with See plans, no wall, no plan prompt",
        e.msgs.some((m) => /Chat is used up for this trial/.test(m)) && e.btns.includes("See plans") && !wall && !(await planPromptUp()),
        JSON.stringify({ last: e.msgs.slice(-2), btns: e.btns, wall }));
  check("(e) Maud's chat draws no empty bubble", e.empty === 0, String(e.empty));
  await shot("e-maud-chat-used");
  await orbEval(`document.querySelector("#ocClose")?.click()`);
  await win.keyboard.press("Escape");
  await sleep(500);

  // ---- (b) Autofill is open during the trial -------------------------------------------------------
  await win.evaluate((u) => window.tailorShell.openBrowser(u), `http://127.0.0.1:${FPORT}/apply`);
  await win.waitForSelector("#bbFillHere:visible", { timeout: 20000 }).catch(() => {});
  await sleep(2500);
  const fillBtn = await win.evaluate(() => { const b = document.querySelector("#bbFillHere"); return b ? { vis: b.getClientRects().length > 0 && !b.hidden, dis: b.disabled, t: b.textContent.trim() } : null; });
  check("(b) Autofill this page shows on the application page", fillBtn && fillBtn.vis && !fillBtn.dis, JSON.stringify(fillBtn));
  await shot("b-autofill-trial");
  await win.click("#bbFillHere").catch(() => {});
  await sleep(1500);
  check("(b) pressing Autofill does not open the plan prompt during the trial", !(await planPromptUp()));
  await shot("b2-autofill-pressed");
  await win.evaluate(() => window.tailorShell.closeBrowser && window.tailorShell.closeBrowser());
  await sleep(800);

  // ---- (c) the live interview entry says it is a 5-minute trial interview --------------------------
  await win.click('.nav-item[data-nav="prep"]');
  await win.waitForSelector("#tileRound2", { timeout: 20000 });
  await sleep(1500);
  const tile = await win.evaluate(() => {
    const n = document.querySelector("#tileRound2Note");
    return { note: n && !n.hidden ? n.textContent.trim() : "", body: document.querySelector("#tileRound2 .prep-tile-d")?.textContent.trim(),
             tags: [...document.querySelectorAll("[data-pass-tag]")].filter((t) => !t.hidden && t.getClientRects().length).length };
  });
  check("(c) the Live tile says it once: five minutes, free in the trial, no Plan tags, no extra note",
        tile.body === "Five minutes with a live interviewer, free in your trial." && !tile.note && tile.tags === 0, JSON.stringify(tile));
  await shot("c1-interview-tile");
  await win.click("#tileRound2");
  await win.waitForSelector("#prepOpenRole", { timeout: 20000 });
  await win.fill("#prepOpenRole", "Data Analyst");
  await win.fill("#prepOpenJd", "Acme Corp is hiring a Data Analyst. SQL, Python, Tableau dashboards, A/B testing, stakeholder reporting.");
  await win.dispatchEvent("#prepOpenJd", "input");
  await win.click("#prepStart");
  await win.waitForSelector("#r2Act #r2Begin", { timeout: 60000 });
  await sleep(600);
  const intro = await win.evaluate(() => ({ left: document.querySelector("#r2Left")?.textContent.trim(),
    stats: [...document.querySelectorAll("#r2Facts .r1-stat")].map((s) => s.textContent.trim()) }));
  check("(c) the intro: one trial line and a 5-minute stat row", intro.left === "Free trial: one 5-minute interview" && /^5 min/.test(intro.stats[0] || ""), JSON.stringify(intro));
  await shot("c-live-interview-trial");

  // ---- (d) the call (faked), then the report with the plan line ------------------------------------
  await win.evaluate(() => {
    // A stand-in for Daily's call object: the interviewer appears as a drawn tile, nothing leaves
    // the computer. The engine and broker still mint, end and score the interview for real.
    window.Daily = { createCallObject() {
      const h = {}, emit = (ev, d) => (h[ev] || []).forEach((f) => f(d));
      const c = document.createElement("canvas"); c.width = 1280; c.height = 720;
      const g = c.getContext("2d");
      const draw = () => { g.fillStyle = "#23262b"; g.fillRect(0, 0, 1280, 720); g.fillStyle = "#8a8f98";
        g.beginPath(); g.arc(640, 300, 110, 0, 7); g.fill(); g.fillRect(470, 440, 340, 280); };
      draw(); const timer = setInterval(draw, 200);
      const vt = c.captureStream(5).getVideoTracks()[0];
      const call = {
        on: (ev, f) => { (h[ev] = h[ev] || []).push(f); return call; },
        sendAppMessage() {}, localAudio: () => true, localVideo: () => true, setLocalAudio() {}, setLocalVideo() {},
        getInputDevices: async () => ({}), setInputDevicesAsync: async () => ({}),
        join: async () => { setTimeout(() => { emit("track-started", { participant: { local: false, tracks: { video: { state: "playable", persistentTrack: vt } } } });
          emit("app-message", { data: { event_type: "conversation.started_speaking", properties: { role: "replica" } } }); }, 700); },
        leave: async () => { clearInterval(timer); }, destroy() {},
      };
      return call;
    } };
  });
  // (g) a call closed within a minute (camera trouble, by accident) does not count: the broker gives
  // the trial interview back, and the page says so in one line with Start again
  const joinAndEnd = async (wait) => {
    await win.click("#r2Begin");
    await win.waitForSelector("#liveBegin", { timeout: 20000 });
    await sleep(1200);
    await win.click("#liveBegin");
    await win.waitForSelector("#cviMins", { timeout: 20000 });
    await sleep(wait);
  };
  await joinAndEnd(2500);
  await win.click("#cviEnd"); await sleep(300); await win.click("#cviEndGo");
  await win.waitForSelector("#r2Again", { timeout: 60000 }).catch(() => {});
  await sleep(600);
  const short = await win.evaluate(() => ({ line: document.querySelector(".r2-nostart-sub")?.textContent.trim(),
    btn: document.querySelector("#r2Again")?.textContent.trim(), report: !!document.querySelector(".a2") }));
  check("(g) a call under a minute: too short to count, Start again, no report and no plan ending",
        short.line === "That call was too short to count. You can start your trial interview again." && short.btn === "Start again" && !short.report && !(await planPromptUp()),
        JSON.stringify(short));
  await shot("g-trial-call-too-short");
  const beats = await win.evaluate(() => window.__beats.slice());
  const dev = await fetch(BROKER + "/dev/trial", { headers: { "X-Tailor-User": "local" } }).then((r) => r.json());
  check("(g) the trial call sent its heartbeat (seconds counted from the interviewer's arrival), and the broker gave it back",
        beats.length >= 1 && beats.every((b) => b.interview_id && b.seconds > 0 && b.seconds < 60) && dev.given_back === 1,
        JSON.stringify({ beats, dev }));
  await win.click("#r2Again");
  await win.waitForSelector("#r2Act #r2Begin", { timeout: 30000 });
  const again = await win.evaluate(() => document.querySelector("#r2Left")?.textContent.trim());
  check("(g) Start again: the trial interview is there again", again === "Free trial: one 5-minute interview", again);
  // from here the dev broker counts every call (the faked call below is a few seconds long)
  await post(BROKER + "/dev/trial", { state: "active", min_seconds: 0 });

  await joinAndEnd(3500);
  const pill = await win.evaluate(() => document.querySelector("#cviMins")?.textContent.trim());
  check("(d) the call's clock counts down from 5 minutes", /^4:5\d$|^5:00$/.test(pill || ""), pill);
  await shot("d1-trial-call");
  await win.click("#cviEnd"); await sleep(300); await win.click("#cviEndGo");
  await win.waitForSelector(".a2 .a2-stats", { timeout: 90000 });
  await sleep(1200);
  const rep = await win.evaluate(() => {
    const stats = document.querySelector(".a2-stats"), plan = document.querySelector(".a2-plan");
    return { plan: plan ? plan.textContent.trim() : "", btn: !!document.querySelector("#a2Plans"),
             under: !!(stats && plan && stats.nextElementSibling === plan),
             score: document.querySelector(".a2-stats .a2-stat-v")?.textContent.trim(),
             qs: document.querySelectorAll(".a2-q").length };
  });
  check("(d) the report: score, the short answers, then one plan line and See plans right under the score band",
        rep.under && /Full 20-minute practice interviews come with a plan\.\s*See plans/.test(rep.plan) && rep.btn && rep.qs >= 1, JSON.stringify(rep));
  await shot("d-report-trial");
  await win.click("#a2Plans");
  await sleep(700);
  const upg = await win.evaluate(() => { const m = document.querySelector("#upgModal") || document.querySelector(".upg"); return !!m && !m.hidden; });
  check("(d) See plans opens the plans panel", upg);
  await win.evaluate(() => { document.querySelector("#upgClose")?.click(); });
  await sleep(500);

  // ---- (f) a second live interview in the trial: the plan prompt ----------------------------------
  // The intro already knows the trial interview is used.
  await win.click("#a2Again");
  await win.waitForSelector("#r2Act .r2-act-line", { timeout: 30000 });
  const used = await win.evaluate(() => document.querySelector("#r2Act .r2-act-line")?.textContent.trim());
  check("(f) the intro says the trial interview is used, with See plans", /used your trial interview/.test(used || ""), used);
  await shot("f1-trial-interview-used-intro");
  // A status a moment old (opened before the first interview ended) still offers it: the start is
  // refused (402: the engine's own check, or the broker's trial_interview_used), and the page shows
  // the same inline line, with no plan prompt on top.
  await win.evaluate(() => {
    const real = window.fetch;
    window.fetch = (u, o) => String(u).startsWith("/api/interview/round2/status")
      ? Promise.resolve(new Response(JSON.stringify({ available: true, reason: "ok", source: "trial", trial: true, minutes: 5, minutes_left: null, can_buy: false, packs: [], offer: "passes" }),
          { headers: { "Content-Type": "application/json" } }))
      : real(u, o);
  });
  await win.click("#r2NotNow");
  await win.waitForSelector("#tileRound2", { timeout: 20000 });
  await win.click("#tileRound2");
  await win.waitForSelector("#prepStart", { timeout: 20000 });
  await win.click("#prepStart");
  await win.waitForSelector("#r2Act #r2Begin", { timeout: 60000 });
  await win.click("#r2Begin");
  await win.waitForSelector("#liveBegin", { timeout: 20000 });
  await sleep(800);
  await win.click("#liveBegin");
  await win.waitForFunction(() => /used your trial interview/.test(document.querySelector("#r2Act .r2-act-line")?.textContent || ""), null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  const pp = await win.evaluate(() => ({ line: document.querySelector("#r2Act .r2-act-line")?.textContent.trim() || "",
    go: !!document.querySelector("#r2Act #r2Plans, #r2Act .btn-primary"), modal: !!document.querySelector("#planPrompt") && !document.querySelector("#planPrompt").hidden }));
  check("(f) a second trial interview says it once, inline, with no plan prompt on top",
        /used your trial interview/.test(pp.line) && pp.go && !pp.modal, JSON.stringify(pp));
  await shot("f-second-interview-plan-prompt");
} catch (err) {
  check("the run finished", false, String(err && err.stack || err).slice(0, 600));
}
await cleanup();
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
if (SHOTS) console.log("screenshots in " + SHOT_DIR);
process.exit(failed.length ? 1 : 0);

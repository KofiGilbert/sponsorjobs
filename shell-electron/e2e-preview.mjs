/* End-to-end check in the REAL Electron app: an account on the 10-job PREVIEW (no trial running, no
 * plan) sees the preview jobs on Jobs and Home, a plain line with Retry when the list cannot be read,
 * and its own Tracker cards, quickly, whatever the plan or the job list says.
 *
 *   NC_PORT=57163 NC_BROKER=57164 NC_CDP=9266 SHOTS=1 SHOT_DIR=/tmp/shots node e2e-preview.mjs
 *
 * Everything is local and throwaway: a FAKE broker in this script (it answers /me/usage with access
 * "preview", the job list's manifest and preview file, and 403 preview_only for the whole list, the
 * way worker/src/feed.ts does; never the hosted broker), the engine on the test model as the
 * official edition, a temp data folder with made-up tracker cards, its own Electron profile and its
 * own ports (never the dev app's 57010 / 9233 or the installed app's 57000 / 9223).
 *   SRC_DATA=<dir>  copy resume_agent.db (+ -wal/-shm), answers.db and applicant.db from <dir>
 *                   instead of the made-up cards (to time a real-sized Tracker; read-only copy)
 *   PREFIX=before   screenshot name prefix
 *   EXPECT=0        only measure and take screenshots (the run on the code before the fix)
 *   BROKER_START=down  the job list cannot be read (manifest, preview file and search answer 503):
 *                   Home and Jobs say so in one line with Retry, the Tracker still shows every card
 */
import { spawn, spawnSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";
const MAIN_NM = "/Users/kofigilbert/sponsorjobs/shell-electron/node_modules";
const { _electron: electron } = await import("playwright").catch(() => import(process.env.PLAYWRIGHT_MJS || MAIN_NM + "/playwright/index.mjs"));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, "..");
const PY = process.env.TAILOR_PYTHON || "/Users/kofigilbert/sponsorjobs/.venv/bin/python";
const PORT = Number(process.env.NC_PORT || 57163);
const BPORT = Number(process.env.NC_BROKER || 57164);
const CDP = Number(process.env.NC_CDP || 9266);
const BASE = `http://127.0.0.1:${PORT}`;
const BROKER = `http://127.0.0.1:${BPORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), "sj-preview-shots");
const PREFIX = process.env.PREFIX || "after";
const EXPECT = process.env.EXPECT !== "0";
const W = 1893, H = 1183;                      // the owner's window
const SESSION = crypto.randomBytes(32).toString("hex");
const results = [];
const check = (name, pass, detail = "") => {
  const ok = EXPECT ? !!pass : true;
  results.push({ name, pass: ok, detail });
  console.log(`${EXPECT ? (pass ? "PASS" : "FAIL") : "INFO"}  ${name}${detail ? "  - " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OWNER = [9233, 57010, 57000, 9223, 57001];
if ([PORT, BPORT, CDP].some((p) => OWNER.includes(p))) { console.error("those ports belong to the owner's apps"); process.exit(2); }

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "sj-preview-"));
fs.writeFileSync(path.join(DATA, "credentials.env"), "TAILOR_ACCOUNT_TOKEN=fake-preview-token\n");
if (process.env.SRC_DATA) {
  for (const f of ["resume_agent.db", "resume_agent.db-wal", "resume_agent.db-shm", "answers.db",
                   "applicant.db", "applicant.db-wal", "applicant.db-shm"]) {
    const src = path.join(process.env.SRC_DATA, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(DATA, f));
  }
}
const kids = [];
let app = null, fake = null;
const cleanup = async () => {
  try { if (app) await app.close(); } catch {}
  for (const k of kids) { try { k.kill(); } catch {} }
  try { fake && fake.close(); } catch {}
  try { fs.rmSync(DATA, { recursive: true, force: true }); } catch {}
};
process.on("SIGINT", async () => { await cleanup(); process.exit(130); });

// ---- 1. the fake broker: a preview account ------------------------------------------------------
const CO = ["Northwind Health", "Globex Data", "Initech Cloud", "Acme Robotics", "Umbrella Bio",
            "Stark Analytics", "Wayne Logistics", "Hooli", "Vandelay Imports", "Soylent Foods"];
const TI = ["Data Analyst", "Software Engineer", "Product Manager", "Machine Learning Engineer", "Research Scientist",
            "Financial Analyst", "Supply Chain Analyst", "Backend Engineer", "Operations Analyst", "Food Scientist"];
const previewRows = CO.map((c, i) => ({
  source_id: `greenhouse:fake-preview:${i}`, source: "greenhouse", company: c, title: TI[i],
  location: ["New York, NY", "Austin, TX", "Seattle, WA", "Boston, MA", "Chicago, IL"][i % 5], remote: i % 3 ? "hybrid" : "remote",
  url: `http://127.0.0.1:${BPORT}/posting/${i}`, posted_at: "2026-12-08", first_seen: "2026-12-08T09:00:00Z",
  us: true, sponsor_relevant: true, salary: `$${110 + i * 5},000 - $${140 + i * 5},000`, tags: ["Engineering"],
  visa: [{ code: "H1B", label: "H-1B" }], jd_text: `About the ${TI[i]} role at ${c}. We sponsor H-1B visas.`,
}));
const BROKER_STATE = { mode: process.env.BROKER_START === "down" ? "down" : "ok", log: [] };
const DOWN_RUN = BROKER_STATE.mode === "down";
const json = (res, status, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, { "content-type": "application/json", "content-length": b.length }); res.end(b); };
fake = http.createServer((req, res) => {
  const u = new URL(req.url, BROKER);
  const p = u.pathname;
  BROKER_STATE.log.push(req.method + " " + p);
  const down = BROKER_STATE.mode === "down";
  if (req.method === "POST" && p === "/fake/mode") {
    let b = ""; req.on("data", (d) => { b += d; }); req.on("end", () => { BROKER_STATE.mode = JSON.parse(b || "{}").mode || "ok"; json(res, 200, BROKER_STATE); });
    return;
  }
  if (p === "/health") return json(res, 200, { ok: true, real_providers: true });
  if (p === "/account/register") return json(res, 200, { token: "fake-preview-token" });
  if (p === "/me/usage") return json(res, 200, { plan: "free", tier: "free", access: "preview", trial: { state: "none" }, preview_size: 10, packages_left: 0 });
  if (p === "/me") return json(res, 200, { email: null, plan: "free" });
  if (p === "/v1/feed/manifest.json") {
    if (down) return json(res, 503, { error: "unavailable" });
    return json(res, 200, { feed_version: 2, count: 254813, sponsor_count: 120000, generated_at: "2026-12-08T09:00:00Z",
                            preview: { url: "preview.json.gz", count: 10 } });
  }
  if (p === "/v1/feed/preview.json.gz") {
    if (down) return json(res, 503, { error: "unavailable" });
    const b = zlib.gzipSync(JSON.stringify({ feed_version: 2, generated_at: "2026-12-08T09:00:00Z", count: 10, jobs: previewRows }));
    res.writeHead(200, { "content-type": "application/gzip", "content-length": b.length }); res.end(b);
    return;
  }
  if (p === "/v1/feed/jobs.json.gz" || p.startsWith("/v1/feed/parts/")) return json(res, 403, { error: "Start your free trial to see every job.", reason: "preview_only" });
  if (p.startsWith("/v1/feed/jd/")) return json(res, 429, { error: "Start your free trial to read more job descriptions.", reason: "preview_limit" });
  if (p === "/v1/jobs/search") {
    if (down) return json(res, 503, { error: "the search index is not loaded yet", reason: "no_index" });
    const jobs = previewRows.map(({ jd_text, ...r }) => r);
    return json(res, 200, { jobs, count: 254813, count_capped: true, next_cursor: null, index_version: "v1", preview: true });
  }
  if (p === "/v1/jobs/candidates") return json(res, 403, { error: "Start your free trial to see every job.", reason: "preview_only" });
  if (p.startsWith("/posting/")) { res.writeHead(200, { "content-type": "text/html" }); res.end("<title>Posting</title><h1>Open</h1>"); return; }
  return json(res, 404, { error: "not found" });
}).listen(BPORT, "127.0.0.1");
const setMode = (mode) => fetch(BROKER + "/fake/mode", { method: "POST", body: JSON.stringify({ mode }) }).then((r) => r.json());

// ---- 2. the engine, the official edition on the fake broker ---------------------------------------
const env = { ...process.env, RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_DEV: "1", RESUME_AGENT_FAKE_LLM: "1",
              RESUME_AGENT_CRED_FILE: path.join(DATA, "credentials.env"), RESUME_AGENT_DISABLE_STT: "1",
              TAILOR_EDITION: "official", TAILOR_BROKER_URL: BROKER, JOBS_FEED_URL: BROKER + "/v1/feed",
              NOTIFY_OFFICIAL: "0", JOBS_FIRST_CRAWL: "0", TAILOR_PORT: String(PORT), TAILOR_SESSION_TOKEN: SESSION };
delete env.JOBS_SEARCH;
const engine = spawn(PY, ["-m", "ui.app"], { cwd: REPO, env: { ...env, TAILOR_SERVER_ONLY: "1" }, stdio: ["ignore", "ignore", "pipe"] });
kids.push(engine);
let engineErr = "";
engine.stderr.on("data", (d) => { engineErr = (engineErr + d.toString()).slice(-6000); });
const hdr = { "X-Tailor-Session": SESSION, "Content-Type": "application/json" };
let up = false;
for (let i = 0; i < 90 && !up; i++) {
  up = !!((await fetch(BASE + "/api/health", { headers: hdr }).catch(() => null))?.ok);
  if (!up) await sleep(1000);
}
check("engine up on the test model, on its own port", up, up ? String(PORT) : engineErr.slice(-400));
if (!up) { await cleanup(); process.exit(1); }

// made-up Tracker cards (never real data): 6 applied, 2 interviewing, 1 offer, 3 to apply, 2 closed
if (!process.env.SRC_DATA) {
  const cards = [["applied", 6], ["interviewing", 2], ["offer", 1], ["saved", 2], ["approved", 1], ["rejected", 1], ["archived", 1]];
  let n = 0;
  for (const [stage, k] of cards) {
    for (let i = 0; i < k; i++, n++) {
      const job = { source_id: `greenhouse:fake-tracker:${n}`, source: "greenhouse", company: CO[(n + 3) % 10],
                    title: TI[(n + 5) % 10], location: "Remote, US", url: `http://127.0.0.1:${BPORT}/posting/t${n}` };
      await fetch(BASE + "/api/tracker/move", { method: "POST", headers: hdr,
        body: JSON.stringify({ source_id: job.source_id, stage, job }) }).catch(() => null);
    }
  }
}

const exe = fs.existsSync(path.join(HERE, "node_modules", "electron")) ? undefined
  : MAIN_NM + "/electron/dist/Electron.app/Contents/MacOS/Electron";
app = await electron.launch({
  executablePath: exe,
  args: [HERE, "--user-data-dir=" + path.join(DATA, "electron")],
  cwd: HERE,
  env: { ...env, ELECTRON_RUN_AS_NODE: undefined, PATH: "/opt/homebrew/bin:" + process.env.PATH,
         TAILOR_PYTHON: PY, TAILOR_CDP_PORT: String(CDP), TAILOR_KEEP_BROKER: "1" },
});

try {
  const win = await app.firstWindow();
  await win.waitForLoadState("domcontentloaded");
  await win.waitForFunction(() => !!document.querySelector(".sidebar"), null, { timeout: 90000 });
  await app.evaluate(({ BrowserWindow, screen }, s) => {
    const w = BrowserWindow.getAllWindows()[0];
    const area = screen.getPrimaryDisplay().workAreaSize;
    const k = Math.min(1, area.width / s.W, (area.height - 28) / s.H);
    w.setContentSize(Math.round(s.W * k), Math.round(s.H * k)); w.center();
    const [cw] = w.getContentSize();
    w.webContents.setZoomFactor(cw / s.W);
  }, { W, H });
  await sleep(800);
  const shot = async (name) => {
    if (!SHOTS) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const out = path.join(SHOT_DIR, `${PREFIX}-${name}.png`);
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const img = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
      return img.toPNG().toString("base64");
    });
    fs.writeFileSync(out, Buffer.from(png, "base64"));
    console.log("shot " + out);
  };
  // how long each engine call took, as the page saw it
  await win.evaluate(() => {
    window.__t = [];
    const real = window.fetch;
    window.fetch = async (u, o) => { const t = performance.now(); const r = await real(u, o); window.__t.push({ u: String(u), ms: Math.round(performance.now() - t), s: r.status }); return r; };
  });
  const nav = async (dest) => { await win.click(`.nav-item[data-nav="${dest}"]`); };

  // ---- Home: the preview jobs under "Today" --------------------------------------------------------
  await nav("dashboard");
  await win.waitForFunction(() => { const el = document.querySelector("#homeToday"); return !!el && !el.querySelector('[role="status"]') && el.textContent.trim().length > 0; }, null, { timeout: 30000 }).catch(() => {});
  await sleep(600);
  const home = await win.evaluate(() => ({ cards: document.querySelectorAll("#homeToday .today-card").length,
    text: (document.querySelector("#homeToday")?.textContent || "").trim().slice(0, 160) }));
  if (DOWN_RUN) {
    const r = await win.evaluate(() => !!document.querySelector("#homeToday [data-feed-retry]"));
    check("Home, list unreadable: one plain line with Retry", r && home.cards === 0, JSON.stringify(home));
  } else check("Home shows the preview jobs under Today", home.cards >= 1, JSON.stringify(home));
  check("Home never says to add sources", !/add sources/i.test(await win.evaluate(() => document.body.innerText)));
  await shot("home");

  // ---- Jobs: the 10 preview jobs, the count line, no "No roles match" -----------------------------
  await nav("jobs");
  await win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 0
    || /No roles match|Couldn't/.test(document.querySelector("#feedList")?.textContent || ""), null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  const jobs = await win.evaluate(() => ({ rows: document.querySelectorAll("#feedList .feed-row").length,
    note: (document.querySelector("#jobsNote")?.textContent || "").trim(), list: (document.querySelector("#feedList")?.textContent || "").trim().slice(0, 140) }));
  if (DOWN_RUN) {
    const retry = await win.evaluate(() => !!document.querySelector("#feedList [data-feed-retry]"));
    check("Jobs, list unreadable: one plain line with Retry, never No roles match", retry && !/No roles match/.test(jobs.list), JSON.stringify(jobs));
    await shot("jobs");
    await setMode("ok");
    if (retry) {
      await win.click("#feedList [data-feed-retry]");
      await win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 0, null, { timeout: 20000 }).catch(() => {});
      const back = await win.evaluate(() => document.querySelectorAll("#feedList .feed-row").length);
      check("Retry brings the preview jobs back", back === 10, String(back));
    }
    await setMode("down");
  } else {
    check("Jobs shows the 10 preview jobs", jobs.rows === 10, JSON.stringify(jobs));
    check("the count line reads Showing 10 of the board", /Showing 10 of 254,813/.test(jobs.note), jobs.note);
    await shot("jobs");
  }

  // ---- Tracker: the person's own cards, quickly ------------------------------------------------------
  const t0 = Date.now();
  await nav("tracker");
  await win.waitForFunction(() => document.querySelectorAll("#trkBoard .trk-card").length > 0, null, { timeout: 60000 }).catch(() => {});
  const shownMs = Date.now() - t0;
  const trk = await win.evaluate(() => ({ cards: document.querySelectorAll("#trkBoard .trk-card").length,
    cols: [...document.querySelectorAll("#trkBoard .trk-col")].map((c) => (c.querySelector(".trk-col-name")?.textContent || "") + " " + (c.querySelector(".trk-col-n")?.textContent || "")),
    stats: (document.querySelector("#trkMetrics")?.textContent || "").trim(),
    board: (window.__t || []).filter((x) => x.u.startsWith("/api/tracker/board")).map((x) => x.ms + "ms/" + x.s) }));
  check("Tracker shows the person's cards", trk.cards > 0, JSON.stringify(trk));
  check("Tracker cards show within 3 s of opening it", shownMs < 3000, shownMs + " ms");
  console.log("TRACKER_MS " + shownMs + " " + JSON.stringify(trk.board));
  await shot("tracker");

  // ---- the board call fails once (a busy engine): the cards stay, with one line and Retry ----------
  await nav("jobs");
  await win.reload();
  await win.waitForFunction(() => !!document.querySelector(".sidebar"), null, { timeout: 60000 });
  await sleep(1500);
  await win.evaluate(() => {
    let left = 1;
    const real = window.fetch;
    window.fetch = (u, o) => (String(u).startsWith("/api/tracker/board") && left-- > 0)
      ? Promise.resolve(new Response(JSON.stringify({ error: "database is locked" }), { status: 400, headers: { "Content-Type": "application/json" } }))
      : real(u, o);
  });
  await nav("tracker");
  await sleep(1500);
  const failed = await win.evaluate(() => ({ cards: document.querySelectorAll("#trkBoard .trk-card").length,
    line: (document.querySelector("#trkLoadErr:not([hidden])")?.textContent || "").trim() }));
  check("a failed board load keeps the cards on screen, with one line", failed.cards > 0 && /Couldn't load your tracker/.test(failed.line), JSON.stringify(failed));
  await shot("tracker-load-failed");
  await sleep(4000);
  const healed = await win.evaluate(() => ({ cards: document.querySelectorAll("#trkBoard .trk-card").length,
    line: !!document.querySelector("#trkLoadErr:not([hidden])") }));
  check("the board looks again on its own and the line goes", healed.cards > 0 && !healed.line, JSON.stringify(healed));

  // ---- the plan prompt (Maud's chat in the preview): no sparkle icon -------------------------------
  await win.evaluate(() => window.__planPrompt && window.__planPrompt("chat"));
  await sleep(500);
  const pp = await win.evaluate(() => { const b = document.querySelector("#planPrompt"); return { up: !!b && !b.hidden, svg: b ? b.querySelectorAll(".down-card > .down-mark svg").length : -1 }; });
  check("the plan prompt has no icon", pp.up && pp.svg === 0, JSON.stringify(pp));
  await shot("plan-prompt");
  await win.keyboard.press("Escape");

} catch (err) {
  check("the run finished", false, String(err && err.stack || err).slice(0, 600));
} finally {
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) console.log("engine stderr tail:\n" + engineErr.slice(-1500));
  await cleanup();
  process.exit(failed.length ? 1 : 0);
}

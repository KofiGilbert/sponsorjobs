/* End-to-end check in the REAL Electron app: the trial notice and the job list's load error
 * (2026-12-09, the owner disliked the grey "Your free trial has ended. See plans" line on Home and
 * the failure line at the top of the list).
 *
 *   TN_PORT=57121 TN_BROKER=57122 TN_CDP=9241 SHOTS=1 SHOT_DIR=/tmp/shots node e2e-trial-notice.mjs
 *
 * Two runs of the app, each on its own throwaway data folder:
 *   A. the job list reads fine
 *      1. a trial that ran out: ONE dialog on open ("Your free trial has ended", one line, See plans
 *         / Not now), centred; Home has no trial line
 *      2. Not now: gone, remembered for this account; the header shows "Upgrade" (the sidebar has
 *         no plan status since the same day's second pass); Home's 10 preview roles are there; a
 *         reload shows no dialog; Esc also counts as Not now; Upgrade opens the plans
 *      3. an account that had a plan before (paid_before): its own once-only dialog ("Your
 *         subscription was cancelled", Renew), then "Renew" in the header, "Renew plan" first in
 *         the profile menu and on the Jobs count line, "Subscription cancelled" in the menu card,
 *         never "trial ended" (2026-12-09)
 *      4. a running trial: "Free trial / 3 resumes left" in the profile menu
 *   B. the job list cannot be read (the fake broker answers 503)
 *      5. Home and Jobs show ONE centred block (icon, "Couldn't load jobs", one line, Try again),
 *         measured with getBoundingClientRect at 1893x1183 and at 76% zoom (2490x1556 CSS px),
 *         no count line on Jobs; Try again spins and disables while it retries
 *
 * Everything is local: a FAKE broker in this script (never the hosted one), the test model, a temp
 * data folder per run, its own Electron profile and its own ports (never 57010 / 9233 / 57000 / 9223).
 */
import { spawn } from "child_process";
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
const PORT = Number(process.env.TN_PORT || 57121);
const BPORT = Number(process.env.TN_BROKER || 57122);
const CDP = Number(process.env.TN_CDP || 9241);
const BASE = `http://127.0.0.1:${PORT}`;
const BROKER = `http://127.0.0.1:${BPORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), "sj-trial-notice-shots");
const TMP = process.env.TN_TMP || os.tmpdir();
const W = 1893, H = 1183;               // the owner's window, in CSS px
const W76 = 2490, H76 = 1556;           // the same window at 76% zoom
const EMAIL = "ended.trial@example.com";
const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OWNER = [9233, 57010, 57000, 9223, 57001];
if ([PORT, BPORT, CDP].some((p) => OWNER.includes(p))) { console.error("those ports belong to the owner's apps"); process.exit(2); }

// ---- the fake broker ------------------------------------------------------------------------------
const CO = ["Northwind Health", "Globex Data", "Initech Cloud", "Acme Robotics", "Umbrella Bio",
            "Stark Analytics", "Wayne Logistics", "Hooli", "Vandelay Imports", "Soylent Foods"];
const TI = ["Data Analyst", "Software Engineer", "Product Manager", "Machine Learning Engineer", "Research Scientist",
            "Financial Analyst", "Supply Chain Analyst", "Backend Engineer", "Operations Analyst", "Food Scientist"];
const today = new Date().toISOString().slice(0, 10);
const row = (i) => ({
  source_id: `greenhouse:fake-notice:${i}`, source: "greenhouse", company: CO[i % 10], title: TI[(i * 3) % 10],
  location: ["New York, NY", "Austin, TX", "Seattle, WA", "Boston, MA", "Chicago, IL"][i % 5], remote: i % 3 ? "hybrid" : "remote",
  url: `${BROKER}/posting/${i}`, posted_at: today, first_seen: today + "T09:00:00Z",
  us: true, sponsor_relevant: true, salary: `$${110 + (i % 10) * 5},000 - $${140 + (i % 10) * 5},000`, tags: ["Engineering"],
  visa: [{ code: "H1B", label: "H-1B" }], jd_text: `About the role at ${CO[i % 10]}. We sponsor H-1B visas.`,
});
const previewRows = Array.from({ length: 10 }, (_, i) => row(i));
const allRows = Array.from({ length: 30 }, (_, i) => row(i));
// mode: "ended" (time), "paid_before", "active"; feedDown: the job list routes answer 503
const B = { mode: "ended", feedDown: false };
const json = (res, status, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, { "content-type": "application/json", "content-length": b.length }); res.end(b); };
const usage = () => {
  const now = Math.floor(Date.now() / 1000);
  if (B.mode === "active") {
    return { plan: "free", tier: "free", access: "trial", preview_size: 10, packages_left: 3,
             trial: { state: "active", ends_at: now + 5 * 86400, resumes_left: 3, resumes_total: 3, ended_reason: null } };
  }
  const trial = B.mode === "paid_before"
    ? { state: "ended", ends_at: null, resumes_left: 0, resumes_total: 3, ended_reason: "paid_before" }
    : { state: "ended", ends_at: now - 86400, resumes_left: 0, resumes_total: 3, ended_reason: "time" };
  return { plan: B.mode === "paid_before" ? "pro_monthly" : "free", tier: "free", access: "preview", preview_size: 10, packages_left: 0, trial };
};
const fake = http.createServer((req, res) => {
  const u = new URL(req.url, BROKER);
  const p = u.pathname;
  const trial = B.mode === "active";
  if (p === "/health") return json(res, 200, { ok: true, real_providers: true });
  if (p === "/account/register") return json(res, 200, { token: "fake-anon-2" });
  if (p === "/account/me") return json(res, 200, { account_id: "acct-email", email: EMAIL });
  if (p === "/me/usage") return json(res, 200, usage());
  if (p === "/plans" || p === "/offers" || p.startsWith("/billing")) return json(res, 200, { plans: [], offers: [] });
  if (B.feedDown && (p.startsWith("/v1/feed/") || p.startsWith("/v1/jobs/"))) return json(res, 503, { error: "unavailable", reason: "no_index" });
  if (p === "/v1/feed/manifest.json") {
    return json(res, 200, { feed_version: 2, count: 254813, sponsor_count: 120000, generated_at: today + "T09:00:00Z",
                            preview: { url: "preview.json.gz", count: 10 } });
  }
  if (p === "/v1/feed/preview.json.gz") {
    const b = zlib.gzipSync(JSON.stringify({ feed_version: 2, generated_at: today + "T09:00:00Z", count: 10, jobs: previewRows }));
    res.writeHead(200, { "content-type": "application/gzip", "content-length": b.length }); res.end(b);
    return;
  }
  if (p === "/v1/feed/jobs.json.gz" || p.startsWith("/v1/feed/parts/")) {
    if (!trial) return json(res, 403, { error: "Start your free trial to see every job.", reason: "preview_only" });
    if (p !== "/v1/feed/jobs.json.gz") return json(res, 404, { error: "not found" });
    const b = zlib.gzipSync(JSON.stringify({ feed_version: 2, generated_at: today + "T09:00:00Z", count: allRows.length, jobs: allRows }));
    res.writeHead(200, { "content-type": "application/gzip", "content-length": b.length }); res.end(b);
    return;
  }
  if (p.startsWith("/v1/feed/jd/")) return json(res, trial ? 404 : 429, { error: "not here", reason: "preview_limit" });
  if (p === "/v1/jobs/search") {
    const jobs = (trial ? allRows : previewRows).map(({ jd_text, ...r }) => r);
    return json(res, 200, { jobs, count: 254813, count_capped: true, next_cursor: null, index_version: "v1", preview: !trial });
  }
  if (p === "/v1/jobs/candidates") return trial ? json(res, 200, { jobs: [] }) : json(res, 403, { reason: "preview_only" });
  if (p.startsWith("/posting/")) { res.writeHead(200, { "content-type": "text/html" }); res.end("<title>Posting</title><h1>Open</h1>"); return; }
  return json(res, 404, { error: "not found" });
}).listen(BPORT, "127.0.0.1");

// ---- one run of the app ---------------------------------------------------------------------------
let engineErr = "";
async function withApp(label, body) {
  const DATA = fs.mkdtempSync(path.join(TMP, `sj-trial-notice-${label}-`));
  const CREDS = path.join(DATA, "credentials.env");
  fs.writeFileSync(CREDS, "TAILOR_ACCOUNT_TOKEN=fake-email-token\nTAILOR_ACCOUNT_EMAIL_LINKED=1\n");
  const SESSION = crypto.randomBytes(32).toString("hex");
  const env = { ...process.env, RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_DEV: "1", RESUME_AGENT_FAKE_LLM: "1",
                RESUME_AGENT_CRED_FILE: CREDS, RESUME_AGENT_DISABLE_STT: "1",
                TAILOR_EDITION: "official", TAILOR_BROKER_URL: BROKER, JOBS_FEED_URL: BROKER + "/v1/feed",
                NOTIFY_OFFICIAL: "0", JOBS_FIRST_CRAWL: "0", TAILOR_PORT: String(PORT), TAILOR_SESSION_TOKEN: SESSION };
  delete env.JOBS_SEARCH; delete env.TAILOR_ACCOUNT_TOKEN; delete env.TAILOR_ACCOUNT_EMAIL_LINKED;
  const engine = spawn(PY, ["-m", "ui.app"], { cwd: REPO, env: { ...env, TAILOR_SERVER_ONLY: "1" }, stdio: ["ignore", "ignore", "pipe"] });
  engine.stderr.on("data", (d) => { engineErr = (engineErr + d.toString()).slice(-6000); });
  let app = null;
  try {
    const hdr = { "X-Tailor-Session": SESSION };
    let up = false;
    for (let i = 0; i < 90 && !up; i++) {
      up = !!((await fetch(BASE + "/api/health", { headers: hdr }).catch(() => null))?.ok);
      if (!up) await sleep(1000);
    }
    check(`${label}: engine up on the test model, on its own port`, up, up ? String(PORT) : engineErr.slice(-400));
    if (!up) return;
    // an account whose trial ran out has used the app: the first-run setup was shown long ago
    await fetch(BASE + "/api/apply-setup/state", { method: "POST", headers: { ...hdr, "Content-Type": "application/json" },
                                                   body: JSON.stringify({ seen: true }) }).catch(() => null);
    app = await electron.launch({
      executablePath: MAIN_NM + "/electron/dist/Electron.app/Contents/MacOS/Electron",
      args: [HERE, "--user-data-dir=" + path.join(DATA, "electron")],
      cwd: HERE,
      env: { ...env, ELECTRON_RUN_AS_NODE: undefined, PATH: "/opt/homebrew/bin:" + process.env.PATH,
             TAILOR_PYTHON: PY, TAILOR_CDP_PORT: String(CDP), TAILOR_KEEP_BROKER: "1" },
    });
    const win = await app.firstWindow();
    await win.waitForLoadState("domcontentloaded");
    await win.waitForFunction(() => !!document.querySelector(".sidebar"), null, { timeout: 90000 });
    // the window in CSS px: the owner's 1893x1183, or the same window at 76% zoom
    const view = (w, h) => app.evaluate(({ BrowserWindow, screen }, s) => {
      const bw = BrowserWindow.getAllWindows()[0];
      const area = screen.getPrimaryDisplay().workAreaSize;
      const k = Math.min(1, area.width / s.w, (area.height - 28) / s.h);
      bw.setContentSize(Math.round(s.w * k), Math.round(s.h * k)); bw.center();
      const [cw] = bw.getContentSize();
      bw.webContents.setZoomFactor(cw / s.w);
      return { k };
    }, { w, h });
    await view(W, H);
    await sleep(800);
    const ctx = {
      app, win, view,
      shot: async (name, w = W, h = H) => {
        if (!SHOTS) return;
        fs.mkdirSync(SHOT_DIR, { recursive: true });
        const out = path.join(SHOT_DIR, `${name}.png`);
        const png = await app.evaluate(async ({ BrowserWindow }, s) => {
          const img = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
          return img.resize({ width: s.w, height: s.h, quality: "best" }).toPNG().toString("base64");
        }, { w, h });
        fs.writeFileSync(out, Buffer.from(png, "base64"));
        console.log("shot " + out);
      },
      theme: (t) => win.evaluate((t) => document.documentElement.setAttribute("data-theme", t), t),
      nav: (dest) => win.click(`.nav-item[data-nav="${dest}"]`),
      reload: async () => {
        await win.reload();
        await win.waitForLoadState("domcontentloaded");
        await win.waitForFunction(() => !!document.querySelector(".sidebar"), null, { timeout: 30000 });
        await sleep(2500);
      },
    };
    await body(ctx);
  } catch (err) {
    check(`${label}: the run finished`, false, String(err && err.stack || err).slice(0, 800));
  } finally {
    try { if (app) await app.close(); } catch {}
    try { engine.kill(); } catch {}
    await sleep(800);
    try { fs.rmSync(DATA, { recursive: true, force: true }); } catch {}
  }
}

const dialog = (win) => win.evaluate(() => {
  const b = document.querySelector("#planPrompt");
  const card = b && b.querySelector(".down-card");
  const r = card ? card.getBoundingClientRect() : null;
  return { up: !!b && !b.hidden, kind: b ? b.dataset.kind : "", h: document.querySelector("#planPromptH")?.textContent.trim(),
           p: document.querySelector("#planPromptP")?.textContent.trim(),
           go: document.querySelector("#planPromptGo")?.textContent.trim(),
           later: document.querySelector("#planPromptLater")?.textContent.trim(),
           primaries: b ? b.querySelectorAll(".btn-primary").length : 0,
           dx: r ? Math.round((r.left + r.width / 2) - innerWidth / 2) : null,
           dy: r ? Math.round((r.top + r.height / 2) - innerHeight / 2) : null };
});
// The plan's way in (2026-12-09): "Upgrade" left of New Resume, "Upgrade plan" first in the
// profile menu, and the plan line in the menu's account card (no pill, no box).
const side = (win) => win.evaluate(() => {
  const up = document.querySelector("#homeUpgrade");
  const items = [...document.querySelectorAll("#acctMenu .acct-menu-item")].map((x) => x.innerText.trim());
  const lbl = document.querySelector("#acctPlan");
  return { up: !!up && !up.hidden, first: items[0] || "", word: lbl && !lbl.hidden ? lbl.textContent.trim() : "",
           rail: !!document.querySelector(".sidebar #sidePlan, .sidebar .side-plan") };
});
// A fresh data folder opens on Jobs; the owner's case is Home. A script click reaches the nav even
// under the dialog's scrim (the dialog itself is not touched).
const goHome = async (win) => {
  await win.evaluate(() => document.querySelector('.nav-item[data-nav="dashboard"]').click());
  await win.waitForFunction(() => document.querySelector("#view-dashboard")?.classList.contains("is-active"), null, { timeout: 10000 }).catch(() => {});
  await sleep(500);
};
const homeTrialText = (win) => win.evaluate(() => {
  const c = document.querySelector("#view-dashboard .home-center");
  return /trial/i.test(c ? c.querySelector(".home-fade")?.innerText || "" : "");
});

// ============ A. the job list reads fine ============
B.mode = "ended"; B.feedDown = false;
await withApp("ok", async ({ win, shot, theme, nav, reload }) => {
  await win.waitForFunction(() => !document.querySelector("#planPrompt")?.hidden, null, { timeout: 20000 }).catch(() => {});
  await goHome(win);
  await win.waitForFunction(() => document.querySelectorAll("#homeToday .today-card").length > 0, null, { timeout: 30000 }).catch(() => {});
  await sleep(600);
  let d = await dialog(win);
  check("ended: the dialog shows once on open, with its words and one primary",
    d.up && d.kind === "trial_notice" && d.h === "Your free trial has ended"
      && d.p === "Choose a plan to keep using SponsorJobs."
      && d.go === "See plans" && d.later === "Not now" && d.primaries === 1, JSON.stringify(d));
  check("ended: the dialog is centred in the window", Math.abs(d.dx) <= 1 && Math.abs(d.dy) <= 1, JSON.stringify({ dx: d.dx, dy: d.dy }));
  check("ended: Home has no trial line", !(await homeTrialText(win)));
  await theme("dark"); await sleep(300); await shot("1-ended-dialog-dark");
  await theme("light"); await sleep(300); await shot("1-ended-dialog-light");

  await win.click("#planPromptLater");
  await sleep(400);
  d = await dialog(win);
  const seen = await win.evaluate((e) => localStorage.getItem("sj.trialNoticeSeen." + e), EMAIL);
  check("Not now closes it and remembers it for this account", !d.up && seen === "1", JSON.stringify({ up: d.up, seen }));
  let s = await side(win);
  check("ended: Upgrade in the header, Upgrade plan first in the menu, Trial ended in the menu card",
    s.up && s.first === "Upgrade plan" && s.word === "Trial ended" && !s.rail, JSON.stringify(s));
  const cards = await win.evaluate(() => document.querySelectorAll("#homeToday .today-card").length);
  check("ended: Home's 10 preview roles are intact", cards === 10, String(cards));
  await theme("dark"); await sleep(300); await shot("2-ended-after-not-now-dark");
  await theme("light"); await sleep(300); await shot("2-ended-after-not-now-light");

  await reload();
  d = await dialog(win);
  check("ended: a reload never shows the dialog again", !d.up, JSON.stringify(d));

  // Esc counts as Not now (another account key, so it shows once more)
  await win.evaluate((e) => localStorage.removeItem("sj.trialNoticeSeen." + e), EMAIL);
  await reload();
  d = await dialog(win);
  await win.keyboard.press("Escape");
  await sleep(300);
  const d2 = await dialog(win);
  const seen2 = await win.evaluate((e) => localStorage.getItem("sj.trialNoticeSeen." + e), EMAIL);
  check("Esc closes it as Not now and remembers it", d.up && !d2.up && seen2 === "1", JSON.stringify({ before: d.up, after: d2.up, seen2 }));

  // Upgrade opens the plans
  await goHome(win);
  await win.click("#homeUpgrade");
  await sleep(600);
  const upg = await win.evaluate(() => !document.querySelector("#upgModal")?.hidden);
  check("Upgrade opens the plans", upg);
  await win.evaluate(() => document.querySelector("#upgClose")?.click());
  await sleep(300);

  // ---- an account that had a plan before: never "trial ended"; its own dialog, then Renew ----
  B.mode = "paid_before";
  await win.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("sj.trialNoticeSeen.")) localStorage.removeItem(k); });
  await reload();
  await sleep(1500);
  await goHome(win);
  d = await dialog(win);
  check("paid_before: its own dialog, Your subscription was cancelled / Renew",
    d.up && d.kind === "cancelled_notice" && d.h === "Your subscription was cancelled"
      && d.p === "Renew to keep using SponsorJobs." && d.go === "Renew" && d.later === "Not now", JSON.stringify(d));
  await win.click("#planPromptLater");
  await sleep(400);
  s = await side(win);
  check("paid_before: Renew, Renew plan first in the menu, Subscription cancelled in the menu card",
    s.up && s.first === "Renew plan" && s.word === "Subscription cancelled" && !s.rail, JSON.stringify(s));
  const hb = await win.evaluate(() => document.querySelector("#homeUpgrade")?.innerText.trim());
  check("paid_before: the header button says Renew", hb === "Renew", hb);
  const st = await win.evaluate(() => fetch("/api/account/status").then((r) => r.json()));
  check("paid_before: the engine passes the reason through", st.trial && st.trial.ended_reason === "paid_before", JSON.stringify(st.trial));
  const words = await win.evaluate(() => document.body.innerText);
  check("paid_before: nothing on Home says the trial ended", !/trial (has )?ended/i.test(words));
  await theme("dark"); await sleep(300); await shot("5-paid-before-home-dark");
  await theme("light"); await sleep(300); await shot("5-paid-before-home-light");
  await nav("jobs");
  await win.waitForFunction(() => /Renew plan|Showing/.test(document.querySelector("#jobsNote")?.innerText || ""), null, { timeout: 20000 }).catch(() => {});
  await sleep(600);
  const note = await win.evaluate(() => document.querySelector("#jobsNote")?.innerText || "");
  // (2026-12-09, one upgrade prompt) the count line is just the count: the job's Renew to apply asks
  check("paid_before: the Jobs count line is the count, no Renew plan link, nothing says the trial ended", /Showing/.test(note) && !/Renew plan/.test(note) && !/ended/i.test(note), note);
  await theme("dark"); await sleep(300); await shot("5b-paid-before-jobs-dark");
  await nav("dashboard");

  // ---- a running trial ----
  B.mode = "active";
  await reload();
  await sleep(1500);
  await goHome(win);
  s = await side(win);
  d = await dialog(win);
  check("active trial: Upgrade, Upgrade plan first, Free trial in the menu card, no dialog",
    s.up && s.first === "Upgrade plan" && s.word === "Free trial" && !d.up, JSON.stringify(s));
  await theme("dark"); await sleep(300); await shot("6-active-trial-home-dark");
  await theme("light");
});

// ============ B. the job list cannot be read ============
B.mode = "ended"; B.feedDown = true;               // before the app opens: its first account read
await withApp("fail", async ({ win, shot, theme, nav, view }) => {
  await win.waitForFunction(() => !document.querySelector("#planPrompt")?.hidden, null, { timeout: 20000 }).catch(() => {});
  if (!(await dialog(win)).up) check("fail: the dialog came up first", false);
  await win.click("#planPromptLater").catch(() => {});
  await goHome(win);
  await win.waitForFunction(() => !!document.querySelector("#homeToday .feed-fail"), null, { timeout: 40000 }).catch(() => {});
  await sleep(600);
  const homeGeo = () => win.evaluate(() => {
    const f = document.querySelector("#homeToday .feed-fail");
    if (!f) return { found: false, text: document.querySelector("#homeToday")?.innerText.slice(0, 160) };
    const r = f.getBoundingClientRect();
    const sc = document.querySelector(".home-roles-scroll").getBoundingClientRect();
    const col = document.querySelector("#view-dashboard .home-center").getBoundingClientRect();
    const head = document.querySelector(".home-block-head").getBoundingClientRect();
    const ic = f.querySelector(".feed-fail-ic");
    return { found: true, h: f.querySelector(".feed-fail-h")?.textContent, p: f.querySelector(".feed-fail-p")?.textContent,
             btn: f.querySelector("[data-feed-retry]")?.innerText.trim(),
             dxCol: Math.round((r.left + r.width / 2) - (col.left + col.width / 2)),
             dyArea: Math.round((r.top + r.height / 2) - (sc.top + sc.height / 2)),
             gapUnderHead: Math.round(ic.getBoundingClientRect().top - head.bottom),
             iconColor: getComputedStyle(ic).color, faint: getComputedStyle(document.documentElement).getPropertyValue("--faint").trim(),
             foot: !document.querySelector(".home-roles-foot") || document.querySelector(".home-roles-foot").hidden };
  });
  for (const [z, w, h] of [["100", W, H], ["76", W76, H76]]) {
    await view(w, h); await sleep(700);
    const g = await homeGeo();
    check(`Home @${z}%: one centred block with its words`,
      g.found && g.h === "Couldn't load jobs" && g.p === "Check your connection and try again." && g.btn === "Try again", JSON.stringify(g));
    check(`Home @${z}%: centred in the roles area under the heading`, g.found && Math.abs(g.dxCol) <= 1 && Math.abs(g.dyArea) <= 2 && g.gapUnderHead >= 40 && g.foot,
      JSON.stringify({ dxCol: g.dxCol, dyArea: g.dyArea, gap: g.gapUnderHead, foot: g.foot }));
    for (const t of ["dark", "light"]) { await theme(t); await sleep(300); await shot(`3-home-load-error-${t}${z === "76" ? "-zoom76" : ""}`, w, h); }
  }
  await view(W, H); await sleep(500);

  await nav("jobs");
  await win.waitForFunction(() => !!document.querySelector("#feedList .feed-fail"), null, { timeout: 40000 }).catch(() => {});
  await sleep(800);
  const jobsGeo = () => win.evaluate(() => {
    const f = document.querySelector("#feedList .feed-fail");
    if (!f) return { found: false, text: document.querySelector("#feedList")?.innerText.slice(0, 160) };
    const r = f.getBoundingClientRect();
    const list = document.querySelector("#feedList").getBoundingClientRect();
    const visBottom = Math.min(list.bottom, innerHeight);
    return { found: true, h: f.querySelector(".feed-fail-h")?.textContent,
             dxList: Math.round((r.left + r.width / 2) - (list.left + list.width / 2)),
             dyList: Math.round((r.top + r.height / 2) - (list.top + (visBottom - list.top) / 2)),
             fits: list.bottom <= innerHeight && (() => { const v = document.querySelector("#view-jobs"); return v.scrollHeight <= v.clientHeight + 1; })(),
             note: (document.querySelector("#jobsNote")?.innerText || "").trim(),
             zero: /\b0 (jobs|roles)\b|Showing 0/i.test(document.querySelector("#view-jobs").innerText),
             detail: getComputedStyle(document.querySelector("#feedDetail")).display };
  });
  for (const [z, w, h] of [["100", W, H], ["76", W76, H76]]) {
    await view(w, h); await sleep(700);
    const g = await jobsGeo();
    check(`Jobs @${z}%: one centred block in the list area`, g.found && g.h === "Couldn't load jobs" && Math.abs(g.dxList) <= 1 && Math.abs(g.dyList) <= 2 && g.fits,
      JSON.stringify(g));
    check(`Jobs @${z}%: no count line, nothing says 0 jobs, no empty detail pane`, g.found && g.note === "" && !g.zero && g.detail === "none", JSON.stringify(g));
    for (const t of ["dark", "light"]) { await theme(t); await sleep(300); await shot(`4-jobs-load-error-${t}${z === "76" ? "-zoom76" : ""}`, w, h); }
  }
  await view(W, H); await sleep(500);
  await theme("dark");
  // Try again: spins and disables at once, then the block comes back while the list is still down
  const busy = await win.evaluate(() => {
    const b = document.querySelector("#feedList [data-feed-retry]");
    b.click();
    const sp = b.querySelector(".spin");
    return { disabled: b.disabled, spin: !!sp && !sp.hidden && getComputedStyle(sp).display !== "none", aria: b.getAttribute("aria-busy") };
  });
  check("Try again: a small spinner and disabled while it retries", busy.disabled && busy.spin && busy.aria === "true", JSON.stringify(busy));
  await shot("4b-jobs-retrying-dark");
  await win.waitForFunction(() => !!document.querySelector("#feedList .feed-fail [data-feed-retry]:not([disabled])"), null, { timeout: 40000 }).catch(() => {});
  const back = await win.evaluate(() => !!document.querySelector("#feedList .feed-fail [data-feed-retry]:not([disabled])"));
  check("Try again: still down, the block comes back ready", back);
  // the list comes back once the broker does
  B.feedDown = false;
  await win.click("#feedList [data-feed-retry]");
  await win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 0, null, { timeout: 40000 }).catch(() => {});
  const rows = await win.evaluate(() => document.querySelectorAll("#feedList .feed-row").length);
  check("Try again: the list loads once the broker answers", rows > 0, String(rows));
});

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) console.log("engine stderr tail:\n" + engineErr.slice(-1500));
try { fake.close(); } catch {}
process.exit(failed.length ? 1 : 0);

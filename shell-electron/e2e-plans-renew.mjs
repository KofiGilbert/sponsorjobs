/* End-to-end check in the REAL Electron app: plans and renew wording (2026-12-09, the owner's
 * feedback on rc21).
 *
 *   PR_PORT=57151 PR_BROKER=57152 PR_CDP=9271 SHOTS=1 SHOT_DIR=/tmp/shots node e2e-plans-renew.mjs
 *
 * One run of the app per account state, each on its own throwaway data folder and a FAKE broker
 * (never the hosted one) whose offers list NO plans, as the live broker does today:
 *   trial ended, no trial here (this email had one), subscription cancelled (paid_before), a
 *   running trial, a paid plan. In each: the header button, the profile menu's line and first item,
 *   the Jobs count line's link, the job's main button, the saved-searches lock line, a locked
 *   part's prompt and the dialog on open. The words of every cell are printed as a table.
 *   Plans (trial ended), a full-window view like ChatGPT's and Claude's since 2026-12-09: title
 *   "Upgrade your plan", two equal 350px cards, each icon, name, "$29 / month", one "Get ..."
 *   button, features; no subtitle, terms, checkbox or field.
 *   "Get Standard" starts checkout at once (interval + consent: true) and a checkout that cannot
 *   start says so in one line under the button. "Get Student" swaps the cards for its own step
 *   ("< Plans", "Confirm you're a student", school email, Continue; then the code), then checkout
 *   on its own. Cancelled: a lapsed student price says "Confirm student email". Paid: an outlined
 *   "Manage plan" and "Renews <date>" under it, no badge or box. Shots at 100% and 76% zoom.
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
const PORT = Number(process.env.PR_PORT || 57151);
const BPORT = Number(process.env.PR_BROKER || 57152);
const CDP = Number(process.env.PR_CDP || 9271);
const BASE = `http://127.0.0.1:${PORT}`;
const BROKER = `http://127.0.0.1:${BPORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), "sj-plans-renew-shots");
const TMP = process.env.PR_TMP || os.tmpdir();
const W = 1893, H = 1183;               // the owner's window, in CSS px
const W76 = 2490, H76 = 1556;           // the same window at 76% zoom
const EMAIL = "renew.words@example.com";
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
const thisMonth = today.slice(0, 7);
const row = (i) => ({
  source_id: `greenhouse:fake-renew:${i}`, source: "greenhouse", company: CO[i % 10], title: TI[(i * 3) % 10],
  location: ["New York, NY", "Austin, TX", "Seattle, WA", "Boston, MA", "Chicago, IL"][i % 5], remote: i % 3 ? "hybrid" : "remote",
  url: `${BROKER}/posting/${i}`, posted_at: today, first_seen: today + "T09:00:00Z",
  us: true, sponsor_relevant: true, salary: `$${110 + (i % 10) * 5},000 - $${140 + (i % 10) * 5},000`, tags: ["Engineering"],
  visa: [{ code: "H1B", label: "H-1B" }], jd_text: `About the role at ${CO[i % 10]}. We sponsor H-1B visas.`,
});
const previewRows = Array.from({ length: 10 }, (_, i) => row(i));
const allRows = Array.from({ length: 30 }, (_, i) => row(i));
// mode: "ended" (time), "no_trial" (this email had one), "paid_before", "active", "paid"
const B = { mode: "ended", stu: null, studentStarts: [], subscribes: 0, subBodies: [], plan: "standard_monthly", switches: [] };
const json = (res, status, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, { "content-type": "application/json", "content-length": b.length }); res.end(b); };
const full = () => B.mode === "active" || B.mode === "paid";
const usage = () => {
  const now = Math.floor(Date.now() / 1000);
  if (B.mode === "paid") {
    return { plan: B.plan, tier: B.plan, access: "paid", preview_size: 10, packages_left: 60,
             pass_until: now + 20 * 86400, interviews_left: 3,
             trial: { state: "ended", ends_at: null, resumes_left: 0, resumes_total: 3, ended_reason: "time" } };
  }
  if (B.mode === "active") {
    return { plan: "free", tier: "free", access: "trial", preview_size: 10, packages_left: 3,
             trial: { state: "active", ends_at: now + 5 * 86400, resumes_left: 3, resumes_total: 3, ended_reason: null } };
  }
  const why = B.mode === "paid_before" ? "paid_before" : B.mode === "no_trial" ? "email" : "time";
  return { plan: "free", tier: "free", access: "preview", preview_size: 10, packages_left: 0,
           trial: { state: "ended", ends_at: why === "time" ? now - 86400 : null, resumes_left: 0, resumes_total: 3, ended_reason: why } };
};
const readBody = (req) => new Promise((ok) => { let d = ""; req.on("data", (c) => { d += c; }); req.on("end", () => { try { ok(JSON.parse(d || "{}")); } catch { ok({}); } }); });
const fake = http.createServer(async (req, res) => {
  const u = new URL(req.url, BROKER);
  const p = u.pathname;
  if (p === "/health") return json(res, 200, { ok: true, real_providers: true });
  if (p === "/account/register") return json(res, 200, { token: "fake-anon-3" });
  if (p === "/account/me") return json(res, 200, { account_id: "acct-email", email: EMAIL });
  if (p === "/me/usage") return json(res, 200, usage());
  // the live broker today: billing on a test key, no prices, so no plans listed
  if (p === "/billing/offers") {
    const now = Math.floor(Date.now() / 1000);
    const subscription = B.mode === "paid" ? { plan: B.plan, interval: "monthly", renews: true,
      renews_at: now + 20 * 86400, price_label: B.plan === "student_monthly" ? "$29" : "$49", payment_failed: false } : null;
    return json(res, 200, { plans: [], price_tier: B.stu && B.stu.eligible ? "student" : "standard", student: B.stu,
                            subscription, passes: [], packs: [], current: B.mode === "paid" ? { interviews_left: 3, packages_left: 60 } : null });
  }
  if (p === "/billing/subscription/switch") {
    const b = await readBody(req);
    B.switches.push(b);
    const now = Math.floor(Date.now() / 1000);
    if (b.preview === true) return json(res, 200, { preview: { amount_due: 1333, currency: "usd", proration_date: now } });
    if (b.tier === "student" && !(B.stu && B.stu.eligible)) return json(res, 403, { error: "confirm a school email first", reason: "student_required" });
    B.plan = `${b.tier}_monthly`;
    return json(res, 200, { subscription: { plan: B.plan, tier: b.tier, interval: "monthly", renews: true, renews_at: now + 20 * 86400,
                                            price_label: b.tier === "student" ? "$29" : "$49", payment_failed: false } });
  }
  if (p === "/billing/subscribe") { B.subscribes++; B.subBodies.push(await readBody(req)); return json(res, 503, { error: "billing is not configured" }); }
  if (p === "/account/student/verify") {
    await readBody(req);
    B.stu = { verified: true, eligible: true, school_domain: "uni.example.edu", grad_month: null, eligible_through: "2027-12" };
    return json(res, 200, B.stu);
  }
  if (p === "/account/student" && req.method === "GET") return json(res, 200, B.stu || { verified: false, eligible: false });
  if (p === "/account/student/start") {
    const b = await readBody(req);
    B.studentStarts.push(b);
    return json(res, 200, { sent: true, school_domain: String(b.email || "").split("@")[1] || "" });
  }
  if (p.startsWith("/billing") || p === "/plans" || p === "/offers") return json(res, 200, { plans: [], offers: [], packs: [] });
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
    if (!full()) return json(res, 403, { error: "Start your free trial to see every job.", reason: "preview_only" });
    if (p !== "/v1/feed/jobs.json.gz") return json(res, 404, { error: "not found" });
    const b = zlib.gzipSync(JSON.stringify({ feed_version: 2, generated_at: today + "T09:00:00Z", count: allRows.length, jobs: allRows }));
    res.writeHead(200, { "content-type": "application/gzip", "content-length": b.length }); res.end(b);
    return;
  }
  if (p.startsWith("/v1/feed/jd/")) return json(res, full() ? 404 : 429, { error: "not here", reason: "preview_limit" });
  if (p === "/v1/jobs/search") {
    const jobs = (full() ? allRows : previewRows).map(({ jd_text, ...r }) => r);
    return json(res, 200, { jobs, count: 254813, count_capped: true, next_cursor: null, index_version: "v1", preview: !full() });
  }
  if (p === "/v1/jobs/candidates") return full() ? json(res, 200, { jobs: [] }) : json(res, 403, { reason: "preview_only" });
  if (p.startsWith("/posting/")) { res.writeHead(200, { "content-type": "text/html" }); res.end("<title>Posting</title><h1>Open</h1>"); return; }
  return json(res, 404, { error: "not found" });
}).listen(BPORT, "127.0.0.1");

// ---- one run of the app ---------------------------------------------------------------------------
let engineErr = "";
async function withApp(label, body) {
  const DATA = fs.mkdtempSync(path.join(TMP, `sj-plans-renew-${label}-`));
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
  return { up: !!b && !b.hidden, kind: b ? b.dataset.kind : "", h: document.querySelector("#planPromptH")?.textContent.trim(),
           p: document.querySelector("#planPromptP")?.textContent.trim(), go: document.querySelector("#planPromptGo")?.textContent.trim(),
           later: document.querySelector("#planPromptLater")?.textContent.trim() };
});
const goto = async (win, dest) => {
  await win.evaluate((d) => document.querySelector(`.nav-item[data-nav="${d}"]`).click(), dest);
  await win.waitForFunction((d) => document.querySelector(`#view-${d}`)?.classList.contains("is-active"), dest, { timeout: 10000 }).catch(() => {});
  await sleep(500);
};
const closeMenu = async (win) => { await win.keyboard.press("Escape"); await win.evaluate(() => { document.body.click(); document.activeElement?.blur(); }); await sleep(300); };
// Every place a call to action lives, read in one state.
async function words(win, shot, theme, tag) {
  const w = {};
  const d0 = await dialog(win);
  w.dialog = d0.up ? `${d0.h} / ${d0.p} / ${d0.go}` : "(none)";
  if (d0.up) {
    if (tag === "cancelled") { for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`4-cancelled-dialog-${t}`); } }
    await win.evaluate(() => document.querySelector("#planPromptLater")?.click()); await sleep(400);
  }
  await goto(win, "dashboard");
  w.header = await win.evaluate(() => {
    const vis = [...document.querySelectorAll(".home-head-acts button")].filter((b) => !b.hidden && b.getBoundingClientRect().width > 0);
    return vis.map((b) => b.innerText.trim()).join(" | ");
  });
  await win.evaluate(() => document.querySelector("#acctBtn").click()); await sleep(500);
  const m = await win.evaluate(() => {
    const pl = document.querySelector("#acctPlan");
    const items = [...document.querySelectorAll("#acctMenu .acct-menu-item")].filter((x) => x.getClientRects().length).map((x) => x.innerText.trim());
    const up = document.querySelector("#menuUpgrade");
    const ic = [...up.querySelectorAll("svg")].filter((x) => x.getClientRects().length).map((x) => x.getAttribute("class"));
    return { line: pl && !pl.hidden ? pl.textContent.trim() : "(none)", first: items[0] || "", icon: ic.join(",") };
  });
  w.menuLine = m.line; w.menuItem = m.first; w.menuIcon = m.icon;
  if (tag === "cancelled") { for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`2-cancelled-menu-${t}`); } }
  await closeMenu(win);
  // a locked part's prompt (Maud's chat)
  const locked = await win.evaluate(async () => {
    if (!window.__planPrompt || !window.SJTrial) return null;
    const st = await fetch("/api/account/status").then((r) => r.json()).catch(() => null);
    if (!st || !window.SJTrial.paidLocked(st)) return null;          // not locked in this state
    window.__planPrompt("chat");
    const b = document.querySelector("#planPrompt");
    const r = { up: !b.hidden, h: document.querySelector("#planPromptH").textContent.trim(), go: document.querySelector("#planPromptGo").textContent.trim() };
    document.querySelector("#planPromptLater").click();
    return r;
  });
  w.lockPrompt = locked && locked.up ? `${locked.h} / ${locked.go}` : "(open)";
  await goto(win, "jobs");
  await win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 0, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  const hasMain = () => win.evaluate(() => !!document.querySelector("#feedDetail .fd-actions .btn-primary"));
  if (!(await hasMain())) { await win.evaluate(() => document.querySelector("#feedList .feed-row")?.click()); await sleep(900); }
  const j = await win.evaluate(() => {
    const go = document.querySelector("#jobsNote .pv-go");
    const side = document.querySelector("#jobsNote .pv-side");
    const lock = document.querySelector("#stratLocked");
    return { main: document.querySelector("#feedDetail .fd-actions .btn-primary")?.innerText.trim() || "",
             link: side ? side.innerText.trim() : "(none)", go: go ? go.innerText.trim() : "",
             lock: lock && !lock.hidden ? (lock.querySelector(".strat-lock-text")?.textContent.trim() || "") : "(open)",
             text: document.querySelector("#view-jobs").innerText };
  });
  w.jobsMain = j.main; w.jobsLink = j.link; w.alertsLock = j.lock;
  w._jobsText = j.text;
  return w;
}

const TABLE = {};
const pub = (w) => { const { _jobsText, ...rest } = w; return rest; };
const thisMonthLabel = thisMonth;
for (const [mode, tag] of [["ended", "trial_ended"], ["no_trial", "no_trial"], ["paid_before", "cancelled"], ["active", "trial"], ["paid", "paid"]]) {
  B.mode = mode;
  B.stu = mode === "paid_before" ? { verified: true, eligible: false, school_domain: "old.edu", grad_month: null, eligible_through: "2026-11" }
    : mode === "no_trial" ? { verified: true, eligible: true, school_domain: "mail.example.edu", grad_month: null, eligible_through: "2027-12" }
    : null;
  await withApp(tag, async ({ win, shot, theme, reload, view, app }) => {
    const shortView = (cssH) => app.evaluate(({ BrowserWindow }, cssH) => {
      const bw = BrowserWindow.getAllWindows()[0]; const [, ch] = bw.getContentSize();
      bw.webContents.setZoomFactor(ch / cssH);
    }, cssH);
    await win.waitForFunction(() => !document.querySelector("#planPrompt")?.hidden, null, { timeout: mode === "ended" || mode === "paid_before" ? 20000 : 4000 }).catch(() => {});
    await sleep(800);
    const w = await words(win, shot, theme, tag);
    TABLE[tag] = w;
    const sayEnded = /Plan ended/.test(w._jobsText);
    check(`${tag}: never "Plan ended" anywhere seen`, !sayEnded && !Object.values(w).some((v) => /Plan ended/.test(v)));
    if (tag === "cancelled") {
      check("cancelled: dialog Your subscription was cancelled / Renew to keep using SponsorJobs. / Renew",
        w.dialog === "Your subscription was cancelled / Renew to keep using SponsorJobs. / Renew", w.dialog);
      check("cancelled: header Renew, menu Subscription cancelled + Renew plan (circular arrow)",
        w.header === "Renew" && w.menuLine === "Subscription cancelled" && w.menuItem === "Renew plan" && w.menuIcon === "ic-renew", JSON.stringify(pub(w)));
      check("cancelled: Jobs says Renew to apply and Renew plan; the locks say renew",
        w.jobsMain === "Renew to apply" && w.jobsLink === "Renew plan" && /^Renew/.test(w.alertsLock) && /^Renew to chat with Maud \/ Renew$/.test(w.lockPrompt), JSON.stringify(pub(w)));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`3-cancelled-jobs-${t}`); }
      // plans: a lapsed student price: the button says "Confirm student email" and opens the form
      await goto(win, "dashboard");
      await win.evaluate(() => document.querySelector("#homeUpgrade").click());
      await win.waitForFunction(() => !!document.querySelector('#upgModal [data-tier="standard"] [data-get]'), null, { timeout: 15000 }).catch(() => {});
      await sleep(600);
      const stu = await win.evaluate(() => {
        const c = document.querySelector('#upgModal [data-tier="student"] [data-buy]');
        return { text: c.innerText.trim().replace(/\n+/g, "\n"), email: !!document.querySelector("#upgModal [data-stu-email]") };
      });
      check("cancelled: a lapsed student price shows one button, Confirm student email, and no form yet",
        stu.text === "Confirm student email" && !stu.email, JSON.stringify(stu));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`5-cancelled-plans-student-again-${t}`); }
      await win.evaluate(() => document.querySelector('#upgModal [data-stu-open]').click()); await sleep(400);
      check("cancelled: Confirm student email opens the student step",
        await win.evaluate(() => !document.querySelector("#upgStu").hidden && !!document.querySelector("#upgStu [data-stu-email]")));
    }
    if (tag === "trial_ended") {
      check("trial ended: Upgrade to apply on the job, Upgrade in the header, Upgrade plan in the menu",
        w.jobsMain === "Upgrade to apply" && w.header === "Upgrade" && w.menuItem === "Upgrade plan" && w.menuLine === "Trial ended", JSON.stringify(pub(w)));
      check("trial ended: no Sign up anywhere", !/Sign up/i.test(Object.values(w).join(" ")), JSON.stringify(pub(w)));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`6-trial-ended-jobs-${t}`); }
      // ---- the plans panel: lean cards ----
      await goto(win, "dashboard");
      await win.evaluate(() => document.querySelector("#homeUpgrade").click());
      await win.waitForFunction(() => !!document.querySelector('#upgModal [data-tier="standard"] [data-get]'), null, { timeout: 15000 }).catch(() => {});
      await sleep(600);
      const blockOf = () => {
        const m = document.querySelector("#upgModal");
        const parts = [...m.querySelectorAll(".upg-head, .upg-plans, #upgStu")].filter((n) => n.getClientRects().length);
        const top = Math.min(...parts.map((n) => n.getBoundingClientRect().top)), bottom = Math.max(...parts.map((n) => n.getBoundingClientRect().bottom));
        return { top: Math.round(top), bottom: Math.round(bottom), off: Math.round((top + bottom) / 2 - innerHeight / 2),
                 scrolls: m.scrollHeight > m.clientHeight, h: innerHeight, w: innerWidth };
      };
      const card = (tier) => {
        const c = document.querySelector(`#upgModal [data-tier="${tier}"]`);
        const hd = c.querySelector(".upg-plan-hd");
        return { name: c.querySelector(".upg-plan-name").innerText.trim(), price: c.querySelector(".upg-plan-price").innerText.replace(/\s+/g, " ").trim(),
                 buy: c.querySelector("[data-buy]").innerText.trim().replace(/\n+/g, "\n"), buttons: c.querySelectorAll("[data-buy] button").length,
                 boxes: c.querySelectorAll('input[type="checkbox"]').length, inputs: c.querySelectorAll("input").length,
                 feats: c.querySelectorAll("[data-feats] li").length, hdText: hd.innerText.replace(/\s+/g, " ").trim(),
                 order: ["upg-plan-ic", "upg-plan-name", "upg-plan-price", "upg-buy"].map((k) => [...hd.children].findIndex((x) => x.classList.contains(k))) };
      };
      const pl = await win.evaluate((cardSrc) => {
        const card = eval(cardSrc);
        const m = document.querySelector("#upgModal");
        const std = m.querySelector('[data-tier="standard"]'), stuC = m.querySelector('[data-tier="student"]');
        const r = (n) => n.getBoundingClientRect(), cs = (n) => getComputedStyle(n);
        const mr = r(m), sr = r(stuC), tr = r(std), h = m.querySelector("#upgH"), x = m.querySelector("#upgClose");
        return { std: card("standard"), stu: card("student"), onSale: /on sale/i.test(m.innerText),
                 full: Math.round(mr.width) === innerWidth && Math.round(mr.height) === innerHeight && cs(m).backgroundColor === cs(document.body).backgroundColor,
                 title: h.innerText.trim(), titlePx: parseFloat(cs(h).fontSize), titleCentred: Math.abs((r(h).left + r(h).right) / 2 - innerWidth / 2) < 2,
                 xTopRight: r(x).top < 40 && innerWidth - r(x).right < 40,
                 cardW: [Math.round(sr.width), Math.round(tr.width)], gap: Math.round(tr.left - sr.right), equalH: Math.round(sr.height) === Math.round(tr.height),
                 radius: cs(std).borderTopLeftRadius, pad: cs(std).paddingTop, iconPx: Math.round(r(std.querySelector(".upg-plan-ic svg")).width),
                 namePx: parseFloat(cs(std.querySelector(".upg-plan-name")).fontSize), pricePx: parseFloat(cs(std.querySelector(".upg-price-amt")).fontSize),
                 btnH: Math.round(r(std.querySelector("[data-get]")).height), btnRadius: cs(std.querySelector("[data-get]")).borderTopLeftRadius,
                 renewLine: !!m.querySelector("#upgRenew"),
                 subtitles: /For students|For everyone/.test(m.innerText), schoolEmail: /School email/.test(m.innerText),
                 stdIcon: std.querySelector(".upg-plan-ic svg").innerHTML.includes("<rect"),
                 stars: /[★☆✦✧✨⭐]/.test(document.body.innerText),
                 words: m.querySelector(".upg-card").innerText.split(/\s+/).filter(Boolean).length };
      }, `(${card.toString()})`);
      console.log(`plans panel words (trial ended): ${pl.words}`);
      check("plans: each card is icon, name, price, one Get button, 8 ticked features; no subtitle, checkbox or field",
        pl.std.name === "Standard" && pl.std.price === "$49 / month" && pl.std.buy === "Get Standard" && pl.std.buttons === 1
          && pl.stu.name === "Student" && pl.stu.price === "$29 / month" && pl.stu.buy === "Get Student" && pl.stu.buttons === 1
          && pl.std.boxes + pl.stu.boxes + pl.std.inputs + pl.stu.inputs === 0 && pl.std.feats === 8 && pl.stu.feats === 8
          && JSON.stringify(pl.std.order) === "[0,1,2,3]" && JSON.stringify(pl.stu.order) === "[0,1,2,3]"
          && !pl.subtitles && !pl.schoolEmail && !pl.onSale, JSON.stringify(pl));
      check("plans: a full-window view, X top right, one centred 30px title Upgrade your plan, no footer line",
        pl.full && pl.xTopRight && pl.title === "Upgrade your plan" && pl.titlePx === 30 && pl.titleCentred && !pl.renewLine, JSON.stringify(pl));
      check("plans: two equal 350px cards 18px apart, 16px radius, 28px padding, 40px icon, 20px name, 32px price, 40px button",
        JSON.stringify(pl.cardW) === "[350,350]" && pl.gap === 18 && pl.equalH && pl.radius === "16px" && pl.pad === "28px" && pl.iconPx === 40
          && pl.namePx === 20 && pl.pricePx === 32 && pl.btnH === 40 && pl.btnRadius === "10px", JSON.stringify(pl));
      check("plans: the Standard card wears a briefcase; no stars anywhere", pl.stdIcon && !pl.stars, JSON.stringify(pl));
      const c100 = await win.evaluate(blockOf);
      check("plans: the title and cards sit in the middle of the window (1893x1183)", Math.abs(c100.off) <= 40 && c100.top >= 48, JSON.stringify(c100));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(350); await shot(`1-plans-trial-ended-${t}`); }
      await view(W76, H76); await sleep(600);
      const c76 = await win.evaluate(blockOf);
      check("plans: centred at 76% zoom too", Math.abs(c76.off) <= 40 && c76.top >= 48, JSON.stringify(c76));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(350); await shot(`1z-plans-trial-ended-76pct-${t}`, W76, H76); }
      // A short window, about 700px tall in CSS px: zoom the real window in until it is (the
      // window itself keeps its size), so the view has to scroll.
      await shortView(700); await sleep(600);
      const cShort = await win.evaluate(blockOf);
      check("plans: a 700px-tall window still fits it, centred, clear of the X", Math.abs(cShort.off) <= 40 && cShort.top >= 48 && cShort.bottom <= cShort.h - 48,
        JSON.stringify(cShort));
      await theme("light"); await sleep(350); await shot("1y-plans-700px-window-light", cShort.w, cShort.h);
      // Shorter than the block: it starts 48px down and scrolls to the end of the cards, nothing clipped.
      await shortView(520); await sleep(600);
      const cTiny = await win.evaluate(blockOf);
      const tinyEnd = await win.evaluate(() => { const m = document.querySelector("#upgModal"); m.scrollTop = m.scrollHeight;
        const r = m.querySelector(".upg-plans").getBoundingClientRect(); const out = Math.round(r.bottom) <= innerHeight; m.scrollTop = 0; return out; });
      check("plans: a 520px-tall window starts 48px from the top and scrolls to the end of the cards",
        cTiny.top >= 47 && cTiny.top <= 52 && cTiny.scrolls && tinyEnd, JSON.stringify({ cTiny, tinyEnd }));
      await view(W, H); await sleep(600);
      check("plans: Esc closes the view", await win.evaluate(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await new Promise((r) => setTimeout(r, 200));
        const gone = document.querySelector("#upgModal").hidden;
        document.querySelector("#homeUpgrade").click();
        await new Promise((r) => setTimeout(r, 600));
        return gone && !document.querySelector("#upgModal").hidden;
      }));
      // Get Standard: checkout at once, no box to tick; without a price, one line under the button
      const before = await win.evaluate(() => !!document.querySelector("#upgModal .upg-buy-err"));
      await win.evaluate(() => document.querySelector('#upgModal [data-tier="standard"] [data-get]').click());
      await win.waitForFunction(() => !!document.querySelector("#upgModal .upg-buy-err"), null, { timeout: 10000 }).catch(() => {});
      const err = await win.evaluate(() => {
        const e = document.querySelector("#upgModal .upg-buy-err"), b = document.querySelector('#upgModal [data-tier="standard"] [data-get]');
        return e ? { text: e.textContent.trim(), under: e.previousElementSibling === b, in: !!e.closest('[data-tier="standard"]'), label: b.innerText.trim() } : null;
      });
      const body1 = B.subBodies[0] || null;
      check("plans: Get Standard starts checkout at once with the interval and consent: true",
        B.subscribes === 1 && !!body1 && body1.interval === "monthly" && body1.consent === true, JSON.stringify(B.subBodies));
      check("plans: no error up front; after the click one short line under Get Standard",
        !before && !!err && err.text === "Checkout isn't available right now. Try again in a little while." && err.under && err.in && err.label === "Get Standard",
        JSON.stringify({ before, err }));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(350); await shot(`1b-plans-checkout-unavailable-${t}`); }
      // Get Student: the cards give way to the student step (Spotify / Apple Music style)
      await win.evaluate(() => document.querySelector('#upgModal [data-tier="student"] [data-stu-open]').click()); await sleep(500);
      const stepOf = () => {
        const m = document.querySelector("#upgModal"), st = m.querySelector("#upgStu");
        const em = st.querySelector("[data-stu-email]"), code = st.querySelector("[data-stu-code]"), f = em || code;
        const vis = (n) => !!n && n.getClientRects().length > 0;
        return { on: !st.hidden, cards: vis(m.querySelector(".upg-plans")), head: vis(m.querySelector(".upg-head")),
                 back: st.querySelector("[data-stu-close]")?.innerText.trim(), title: st.querySelector(".upg-stu-h")?.innerText.trim(),
                 ph: f && f.placeholder, fieldW: f && Math.round(f.getBoundingClientRect().width), focused: document.activeElement === f,
                 centred: f && Math.abs((f.getBoundingClientRect().left + f.getBoundingClientRect().right) / 2 - innerWidth / 2) < 2,
                 month: !!st.querySelector('input[type="month"]'),
                 titleLines: (() => { const t = st.querySelector(".upg-stu-h"); return t ? Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight)) : 0; })(),
                 buttons: [...st.querySelectorAll("button")].map((b) => b.innerText.trim()), text: st.innerText.replace(/\s+/g, " ").trim() };
      };
      const s1 = await win.evaluate(stepOf);
      const cStep = await win.evaluate(blockOf);
      const backWithForm = await win.evaluate(() => {
        const st = document.querySelector("#upgStu"), b = st.querySelector("[data-stu-close]"), f = st.querySelector("[data-stu-email]");
        return b.parentElement === st && Math.abs(b.getBoundingClientRect().left + 4 - f.getBoundingClientRect().left) <= 6;
      });
      check("plans: the student step sits in the middle of the window, < Plans moving with its column",
        Math.abs(cStep.off) <= 40 && cStep.top >= 48 && backWithForm, JSON.stringify({ cStep, backWithForm }));
      check("plans: Get Student opens its own step in place of the cards: < Plans, Confirm you're a student, school email, Continue",
        s1.on && !s1.cards && !s1.head && s1.back === "Plans" && s1.title === "Confirm you're a student" && s1.ph === "School email"
          && s1.fieldW === 360 && s1.centred && !s1.month && JSON.stringify(s1.buttons) === '["Plans","Continue"]'
          && s1.text === "Plans Confirm you're a student Continue", JSON.stringify(s1));
      await win.fill('#upgModal [data-stu-email]', "ada@uni.example.edu");
      for (const t of ["light", "dark"]) { await theme(t); await sleep(350); await shot(`1a-student-step1-${t}`); }
      await win.evaluate(() => document.querySelector('#upgModal [data-stu-send]').click());
      await win.waitForFunction(() => !!document.querySelector("#upgModal [data-stu-code]"), null, { timeout: 10000 }).catch(() => {});
      const sent = B.studentStarts[B.studentStarts.length - 1] || null;
      check("plans: Continue sends the email (and this month for an older broker)",
        !!sent && sent.email === "ada@uni.example.edu" && sent.grad_month === thisMonthLabel, JSON.stringify(sent));
      const s2 = await win.evaluate(stepOf);
      check("plans: step 2 is Enter the code we sent to {email}, the code, Confirm, Use another email",
        s2.on && !s2.cards && s2.title === "Enter the code we sent to ada@uni.example.edu" && s2.ph === "Code" && s2.fieldW === 360
          && JSON.stringify(s2.buttons) === '["Plans","Confirm","Use another email"]' && s2.titleLines === 1, JSON.stringify(s2));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(350); await shot(`1c-student-step2-${t}`); }
      await win.fill('#upgModal [data-stu-code]', "123456");
      await win.evaluate(() => document.querySelector('#upgModal [data-stu-confirm]').click());
      await win.waitForFunction(() => !!document.querySelector('#upgModal [data-tier="student"] .upg-buy-err'), null, { timeout: 10000 }).catch(() => {});
      const after = await win.evaluate(() => {
        const c = document.querySelector('#upgModal [data-tier="student"] [data-buy]');
        return { get: c.querySelector("[data-get]")?.innerText.trim(), err: !!c.querySelector(".upg-buy-err"), stepOff: document.querySelector("#upgStu").hidden,
                 std: document.querySelector('#upgModal [data-tier="standard"] [data-buy]').innerText.trim() };
      });
      check("plans: after the code, checkout starts on its own at the student price (no second click)",
        B.subscribes === 2 && after.get === "Get Student" && after.err && after.stepOff && after.std === "You get the student price.", JSON.stringify({ after, subs: B.subscribes }));
    }
    if (tag === "no_trial") {
      check("no trial here: Upgrade to apply, Choose a plan, Upgrade", w.jobsMain === "Upgrade to apply" && /Choose a plan/.test(w.jobsLink) && w.header === "Upgrade", JSON.stringify(pub(w)));
    }
    if (tag === "trial") {
      check("trial: the full board (Tailor), Upgrade in the header, Free trial in the menu", /Tailor/.test(w.jobsMain) && w.header === "Upgrade" && w.menuLine === "Free trial", JSON.stringify(pub(w)));
    }
    if (tag === "paid") {
      check("paid: New Resume in the header, Manage plan in the menu, nothing locked", /New Resume/.test(w.header) && w.menuItem === "Manage plan" && w.lockPrompt === "(open)", JSON.stringify(pub(w)));
      await goto(win, "dashboard");
      await win.evaluate(() => document.querySelector("#homeUpgrade").click());
      await win.waitForFunction(() => !!document.querySelector('#upgModal [data-manage]'), null, { timeout: 15000 }).catch(() => {});
      await sleep(600);
      const pd = await win.evaluate(() => {
        const m = document.querySelector("#upgModal"), std = m.querySelector('[data-tier="standard"]'), stu = m.querySelector('[data-tier="student"]');
        const badge = getComputedStyle(std.querySelector(".upg-plan-hd"), "::after").content;
        const btn = std.querySelector("[data-manage]"), bs = getComputedStyle(btn);
        return { badge, sameBorder: getComputedStyle(std).borderTopColor === getComputedStyle(stu).borderTopColor && getComputedStyle(std).boxShadow === "none",
                 outlined: bs.backgroundColor === "rgba(0, 0, 0, 0)" && parseFloat(bs.borderTopWidth) > 0,   // 1px, scaled by the zoom
                 stdBuy: std.querySelector("[data-buy]").innerText.trim().replace(/\n+/g, "\n"), bg: bs.backgroundColor, bw: bs.borderTopWidth, stuBuy: stu.querySelector("[data-buy]").innerText.trim().replace(/\n+/g, "\n"),
                 boxAbove: !!m.querySelector("#upgMine, #upgCancel, #upgCard"),
                 featTops: [stu, std].map(c => Math.round(c.querySelector("[data-feats]").getBoundingClientRect().top)),
                 words: m.querySelector(".upg-card").innerText.split(/\s+/).filter(Boolean).length };
      });
      check("paid: an outlined Manage plan and Renews <date> under it; no badge, green border, info box or counts",
        (pd.badge === "none" || pd.badge === "normal") && pd.sameBorder && pd.outlined && /^Manage plan\nRenews [A-Z][a-z]{2} \d{1,2}$/.test(pd.stdBuy)
          && !pd.boxAbove && !/packages left|interviews left/.test(pd.stdBuy),
        JSON.stringify(pd));
      check("paid: both feature lists start on the same line (Claude's page keeps them level)",
        pd.featTops[0] === pd.featTops[1], JSON.stringify(pd.featTops));
      check("paid: the other card offers an outlined Switch to Student and the price from the renewal date",
        /^Switch to Student\n\$29 a month from [A-Z][a-z]{2} \d{1,2}$/.test(pd.stuBuy), JSON.stringify(pd.stuBuy));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(350); await shot(`7-plans-paid-${t}`); }

      // Switch to Student: no school email yet, so the student step first, then the switch on its own.
      const buyOf = (tier) => win.evaluate((tier) => document.querySelector(`#upgModal [data-tier="${tier}"] [data-buy]`).innerText.trim().replace(/\n+/g, "\n"), tier);
      await win.evaluate(() => document.querySelector('#upgModal [data-switch="student"]').click());
      await win.waitForFunction(() => !document.querySelector("#upgStu").hidden && !!document.querySelector("#upgStu [data-stu-email]"), null, { timeout: 8000 }).catch(() => {});
      const swStep = await win.evaluate(() => !document.querySelector("#upgStu").hidden);
      check("switch: Switch to Student without a school email opens the student step", swStep && B.switches.length === 0, JSON.stringify({ swStep, sw: B.switches }));
      await win.fill('#upgModal [data-stu-email]', "ada@uni.example.edu");
      await win.evaluate(() => document.querySelector('#upgModal [data-stu-send]').click());
      await win.waitForFunction(() => !!document.querySelector("#upgModal [data-stu-code]"), null, { timeout: 10000 }).catch(() => {});
      await win.fill('#upgModal [data-stu-code]', "123456");
      await win.evaluate(() => document.querySelector('#upgModal [data-stu-confirm]').click());
      await win.waitForFunction(() => !!document.querySelector('#upgModal [data-tier="student"] [data-manage]'), null, { timeout: 10000 }).catch(() => {});
      const toStu = { sw: B.switches.slice(), stu: await buyOf("student"), std: await buyOf("standard") };
      check("switch: after the code it switches to Student on its own; Student shows Manage plan, Standard offers Switch to Standard",
        toStu.sw.length === 1 && toStu.sw[0].tier === "student" && !toStu.sw[0].preview
          && /^Manage plan\nRenews /.test(toStu.stu) && toStu.std === "Switch to Standard", JSON.stringify(toStu));
      // Switch to Standard: Stripe's exact charge first, then Confirm and pay.
      await win.evaluate(() => document.querySelector('#upgModal [data-switch="standard"]').click());
      await win.waitForFunction(() => !!document.querySelector('#upgModal [data-switch-confirm]'), null, { timeout: 10000 }).catch(() => {});
      const conf = { std: await buyOf("standard"), sw: B.switches.slice(),
                     tops: await win.evaluate(() => [...document.querySelectorAll("#upgModal [data-feats]")].map((f) => Math.round(f.getBoundingClientRect().top))) };
      check("switch: Switch to Standard shows the charge before paying: Confirm and pay, $13.33 now for this month then $49 a month, Cancel; lists stay level",
        conf.std === "Confirm and pay\n$13.33 now for this month, then $49 a month\nCancel" && conf.sw.length === 2 && conf.sw[1].preview === true
          && conf.tops[0] === conf.tops[1], JSON.stringify(conf));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(350); await shot(`8-switch-confirm-${t}`); }
      await win.evaluate(() => document.querySelector('#upgModal [data-switch-confirm]').click());
      await win.waitForFunction(() => !!document.querySelector('#upgModal [data-tier="standard"] [data-manage]'), null, { timeout: 10000 }).catch(() => {});
      const toStd = { sw: B.switches.slice(), std: await buyOf("standard"), stu: await buyOf("student") };
      check("switch: Confirm and pay switches to Standard with the previewed proration date",
        toStd.sw.length === 3 && toStd.sw[2].tier === "standard" && Number.isInteger(toStd.sw[2].proration_date) && !toStd.sw[2].preview
          && /^Manage plan\nRenews /.test(toStd.std) && /^Switch to Student\n/.test(toStd.stu), JSON.stringify(toStd));
    }
  });
}

console.log("\nstate | header | menu line | menu item | Jobs main button | Jobs count line | alerts lock | locked part prompt | dialog on open");
for (const [tag, w] of Object.entries(TABLE)) {
  console.log([tag, w.header, w.menuLine, w.menuItem, w.jobsMain, w.jobsLink, w.alertsLock, w.lockPrompt, w.dialog].join(" | "));
}
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) console.log("engine stderr tail:\n" + engineErr.slice(-1500));
try { fake.close(); } catch {}
process.exit(failed.length ? 1 : 0);

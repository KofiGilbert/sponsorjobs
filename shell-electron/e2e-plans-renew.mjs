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
 *   Plans (trial ended): no "aren't on sale"; Standard shows its terms, consent and Subscribe; a
 *   Subscribe that cannot start says so in one line under the button; the student check is the
 *   school email only (no month field) and sends only the email (the engine adds this month for
 *   an older broker). Cancelled: a lapsed student check asks to confirm the school email again,
 *   with the email form shown.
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
const B = { mode: "ended", stu: null, studentStarts: [], subscribes: 0 };
const json = (res, status, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, { "content-type": "application/json", "content-length": b.length }); res.end(b); };
const full = () => B.mode === "active" || B.mode === "paid";
const usage = () => {
  const now = Math.floor(Date.now() / 1000);
  if (B.mode === "paid") {
    return { plan: "standard_monthly", tier: "standard_monthly", access: "paid", preview_size: 10, packages_left: 60,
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
    return json(res, 200, { plans: [], price_tier: B.stu && B.stu.eligible ? "student" : "standard", student: B.stu,
                            subscription: null, passes: [], packs: [], current: null });
  }
  if (p === "/billing/subscribe") { B.subscribes++; return json(res, 503, { error: "billing is not configured" }); }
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
  await withApp(tag, async ({ win, shot, theme, reload }) => {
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
      // plans: the lapsed student check asks for the school email again, with the form shown
      await goto(win, "dashboard");
      await win.evaluate(() => document.querySelector("#homeUpgrade").click());
      await win.waitForFunction(() => !!document.querySelector('#upgModal [data-tier="standard"] [data-subscribe]'), null, { timeout: 15000 }).catch(() => {});
      await sleep(600);
      const stu = await win.evaluate(() => {
        const c = document.querySelector('#upgModal [data-tier="student"] [data-buy]');
        return { text: c.innerText, email: !!c.querySelector("[data-stu-email]"), month: !!c.querySelector('input[type="month"]') };
      });
      check("cancelled: a lapsed student price asks to confirm the school email again, the email form shown, no month",
        /Confirm your school email again to keep the student price\./.test(stu.text) && stu.email && !stu.month, JSON.stringify(stu));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`5-cancelled-plans-student-again-${t}`); }
    }
    if (tag === "trial_ended") {
      check("trial ended: Upgrade to apply on the job, Upgrade in the header, Upgrade plan in the menu",
        w.jobsMain === "Upgrade to apply" && w.header === "Upgrade" && w.menuItem === "Upgrade plan" && w.menuLine === "Trial ended", JSON.stringify(pub(w)));
      check("trial ended: no Sign up anywhere", !/Sign up/i.test(Object.values(w).join(" ")), JSON.stringify(pub(w)));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`6-trial-ended-jobs-${t}`); }
      // ---- the plans panel ----
      await goto(win, "dashboard");
      await win.evaluate(() => document.querySelector("#homeUpgrade").click());
      await win.waitForFunction(() => !!document.querySelector('#upgModal [data-tier="standard"] [data-subscribe]'), null, { timeout: 15000 }).catch(() => {});
      await sleep(600);
      const pl = await win.evaluate(() => {
        const m = document.querySelector("#upgModal");
        const std = m.querySelector('[data-tier="standard"]'), stu = m.querySelector('[data-tier="student"]');
        return { onSale: /on sale/i.test(m.innerText), terms: !!std.querySelector(".upg-terms"), consent: !!std.querySelector("[data-consent]"),
                 sub: !!std.querySelector("[data-subscribe]"), stuOpen: !!stu.querySelector("[data-stu-open]"),
                 stdIcon: std.querySelector(".upg-plan-ic svg").innerHTML.includes("<rect"),
                 stars: /[★☆✦✧✨⭐]/.test(document.body.innerText) };
      });
      check("plans: no aren't on sale; Standard shows the terms, the consent and Subscribe", !pl.onSale && pl.terms && pl.consent && pl.sub, JSON.stringify(pl));
      check("plans: the Standard card wears a briefcase; no stars anywhere", pl.stdIcon && !pl.stars, JSON.stringify(pl));
      await win.evaluate(() => document.querySelector('#upgModal [data-stu-open]').click()); await sleep(500);
      const form = await win.evaluate(() => {
        const c = document.querySelector('#upgModal [data-tier="student"] [data-buy]');
        return { labels: [...c.querySelectorAll("label")].map((l) => l.innerText.trim()), month: !!c.querySelector('input[type="month"]'),
                 email: !!c.querySelector("[data-stu-email]"), send: c.querySelector("[data-stu-send]")?.innerText.trim() };
      });
      check("plans: the student check is the school email only, no graduation month", form.email && !form.month
        && JSON.stringify(form.labels) === JSON.stringify(["School email"]) && form.send === "Send code", JSON.stringify(form));
      await win.fill('#upgModal [data-stu-email]', "ada@uni.example.edu");
      for (const t of ["light", "dark"]) { await theme(t); await sleep(350); await shot(`1-plans-trial-ended-student-email-${t}`); }
      await win.evaluate(() => document.querySelector('#upgModal [data-stu-send]').click());
      await win.waitForFunction(() => !!document.querySelector("#upgModal [data-stu-code]"), null, { timeout: 10000 }).catch(() => {});
      const sent = B.studentStarts[B.studentStarts.length - 1] || null;
      check("plans: Send code goes out with the email (and this month for an older broker), then asks for the code",
        !!sent && sent.email === "ada@uni.example.edu" && sent.grad_month === thisMonthLabel
          && (await win.evaluate(() => !!document.querySelector("#upgModal [data-stu-code]"))), JSON.stringify(sent));
      // Subscribe without a price: one short line under the button, after the click
      const before = await win.evaluate(() => !!document.querySelector("#upgModal .upg-buy-err"));
      await win.evaluate(() => { const c = document.querySelector('#upgModal [data-tier="standard"] [data-consent]'); c.click(); });
      await sleep(200);
      await win.evaluate(() => document.querySelector('#upgModal [data-tier="standard"] [data-subscribe]').click());
      await win.waitForFunction(() => !!document.querySelector("#upgModal .upg-buy-err"), null, { timeout: 10000 }).catch(() => {});
      const err = await win.evaluate(() => {
        const e = document.querySelector("#upgModal .upg-buy-err"), b = document.querySelector('#upgModal [data-tier="standard"] [data-subscribe]');
        return e ? { text: e.textContent.trim(), under: e.previousElementSibling === b, in: !!e.closest('[data-tier="standard"]') } : null;
      });
      check("plans: no error up front; after the click one short line under Subscribe",
        !before && !!err && err.text === "Checkout isn't available right now. Try again in a little while." && err.under && err.in && B.subscribes === 1,
        JSON.stringify({ before, err, subs: B.subscribes }));
      for (const t of ["light", "dark"]) { await theme(t); await sleep(350); await shot(`1b-plans-checkout-unavailable-${t}`); }
    }
    if (tag === "no_trial") {
      check("no trial here: Upgrade to apply, Choose a plan, Upgrade", w.jobsMain === "Upgrade to apply" && /Choose a plan/.test(w.jobsLink) && w.header === "Upgrade", JSON.stringify(pub(w)));
    }
    if (tag === "trial") {
      check("trial: the full board (Tailor), Upgrade in the header, Free trial in the menu", /Tailor/.test(w.jobsMain) && w.header === "Upgrade" && w.menuLine === "Free trial", JSON.stringify(pub(w)));
    }
    if (tag === "paid") {
      check("paid: New Resume in the header, Manage plan in the menu, nothing locked", /New Resume/.test(w.header) && w.menuItem === "Manage plan" && w.lockPrompt === "(open)", JSON.stringify(pub(w)));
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

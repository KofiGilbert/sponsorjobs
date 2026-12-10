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
 *   part's prompt and the dialog on open. Since the Jobs tidy-up (2026-12-09, one upgrade prompt)
 *   the count line has no plan link and there is no lock line once a trial or a plan is over: the
 *   job's own button is the one prompt, and Save search opens the plan prompt when pressed. The words of every cell are printed as a table.
 *   Plans (trial ended), a full-window view like ChatGPT's and Claude's since 2026-12-09: title
 *   "Choose the plan that fits your needs", two equal 350px cards, each a name, "$29 / month", one "Get ..."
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
const B = { mode: "ended", stu: null, studentStarts: [], subscribes: 0, subBodies: [], plan: "standard_monthly", switches: [],
            // v2: the broker after the pricing change (2026-12-09): Pro, credit packs, the wallet, out_of_credit
            v2: false, credit: 0, pkg: "ok", cause: "", tokens: "", creditBuys: [], packageCalls: [], avatar: "ok",
            avatarCause: "", avatarStarts: 0, secs: 0, llmCalls: 0 };
const creditObj = () => ({ balance_cents: B.credit, next_expiry: Math.floor(Date.now() / 1000) + 330 * 86400,
                           resume_cents: 150, interview_cents: 1200 });
const V2_PLANS = [
  { id: "student_monthly", tier: "student", interval: "monthly", months: 1, price_label: "$29", interviews: 3, packages: 40, auto_renew: true },
  { id: "standard_monthly", tier: "standard", interval: "monthly", months: 1, price_label: "$49", interviews: 3, packages: 60, auto_renew: true },
  { id: "pro_monthly", tier: "pro", interval: "monthly", months: 1, price_label: "$119", interviews: 5, packages: 100, auto_renew: true }];
const V2_PACKS = [{ id: "credit_15", cents: 1500, label: "$15" }, { id: "credit_30", cents: 3000, label: "$30" }, { id: "credit_60", cents: 6000, label: "$60" }];
const priceOf = (plan) => plan === "student_monthly" ? "$29" : plan === "pro_monthly" ? "$119" : "$49";
const json = (res, status, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, { "content-type": "application/json", "content-length": b.length }); res.end(b); };
const full = () => B.mode === "active" || B.mode === "paid";
const usage = () => {
  const u = usage0();
  if (B.v2) { u.credit = creditObj(); u.avatar_seconds_left = B.secs; u.trial_interview_seconds = 0; }
  return u;
};
const usage0 = () => {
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
      renews_at: now + 20 * 86400, price_label: priceOf(B.plan), payment_failed: false } : null;
    if (B.v2) {
      return json(res, 200, { plans: V2_PLANS, price_tier: B.stu && B.stu.eligible ? "student" : "standard", student: B.stu,
                              subscription, passes: [], packs: [], credit_packs: V2_PACKS,
                              current: { tier: B.mode === "paid" ? B.plan : "free", interviews_left: 3, packages_left: 60, credit: creditObj() } });
    }
    return json(res, 200, { plans: [], price_tier: B.stu && B.stu.eligible ? "student" : "standard", student: B.stu,
                            subscription, passes: [], packs: [], current: B.mode === "paid" ? { interviews_left: 3, packages_left: 60 } : null });
  }
  if (p === "/billing/subscription/switch") {
    const b = await readBody(req);
    B.switches.push(b);
    const now = Math.floor(Date.now() / 1000);
    if (b.preview === true) return json(res, 200, { preview: { amount_due: 1333, currency: "usd", proration_date: now } });
    if (b.tier === "student" && !(B.stu && B.stu.eligible)) return json(res, 403, { error: "confirm a school email first", reason: "student_required" });
    // Pro to Standard starts at the renewal: the plan stays Pro until then
    if (!(B.plan === "pro_monthly" && b.tier !== "pro")) B.plan = `${b.tier}_monthly`;
    return json(res, 200, { subscription: { plan: B.plan, tier: B.plan.split("_")[0], interval: "monthly", renews: true, renews_at: now + 20 * 86400,
                                            price_label: priceOf(B.plan), payment_failed: false } });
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
  if (p.startsWith("/billing/credits/") && p.endsWith("/checkout")) {
    B.creditBuys.push(p.split("/")[3]);
    return json(res, 200, { url: `${BROKER}/pay/credit` });
  }
  if (p === "/pay/credit") { res.writeHead(200, { "content-type": "text/html" }); res.end("<title>Pay</title><h1>Test checkout</h1>"); return; }
  if (p === "/llm/package") {
    await readBody(req);
    B.packageCalls.push(B.pkg);
    if (B.pkg === "out") return json(res, 402, { error: "Add credit to keep going.", reason: "out_of_credit", cause: B.cause, what: "resume",
                                                 balance_cents: B.credit, price_cents: 150, credit: creditObj() });
    if (B.pkg === "credit") { B.credit -= 150; return json(res, 200, { ok: true, paid_with: "credit", credit: creditObj() }); }
    return json(res, 200, { ok: true, tier: "standard_monthly", packages_left: 50 });
  }
  if (p === "/llm/complete") {
    await readBody(req);
    B.llmCalls++;
    if (B.tokens === "used") return json(res, 402, { error: "used", reason: "credit_tokens_used", credit: creditObj() });
    return json(res, 200, { text: "", stop_reason: "end_turn" });
  }
  if (p === "/avatar/session/start") {
    await readBody(req);
    B.avatarStarts++;
    if (B.avatar === "out") return json(res, 402, { error: "Add credit to keep going.", reason: "out_of_credit", cause: B.avatarCause, what: "interview",
                                                    balance_cents: B.credit, price_cents: 1200, credit: creditObj() });
    if (B.avatar === "credit") B.credit -= 1200;
    return json(res, 200, { session_url: `${BROKER}/call?t=x`, provider_session_id: "c-credit", remaining: 1200,
                            paid_with: B.avatar === "credit" ? "credit" : undefined });
  }
  if (p === "/avatar/session/end") { await readBody(req); return json(res, 200, { ok: true, transcript: [] }); }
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
  if (p.startsWith("/posting/")) {
    // a readable posting (the tailoring reads the description from its link in the preview)
    const i = Number(p.split("/")[2]) || 0;
    const para = (t) => `<p>${t}</p>`;
    const body = [`<h1>${TI[(i * 3) % 10]}</h1>`, `<h2>${CO[i % 10]}</h2>`,
      para(`${CO[i % 10]} is hiring a ${TI[(i * 3) % 10]} to join our analytics team in New York. We sponsor H-1B visas.`),
      "<h3>Responsibilities</h3><ul>" + ["Build SQL models and Tableau dashboards for operations reporting",
        "Design and analyse A/B tests with product managers", "Automate weekly reporting pipelines in Python",
        "Present findings to stakeholders and leadership", "Own data quality checks for core business metrics"].map((x) => `<li>${x}</li>`).join("") + "</ul>",
      "<h3>Requirements</h3><ul>" + ["3+ years of experience in analytics or data science", "Strong SQL and Python skills",
        "Experience with Tableau or Looker", "Clear written and spoken communication", "A degree in a quantitative field"].map((x) => `<li>${x}</li>`).join("") + "</ul>",
      para("We offer a competitive salary, health benefits, a learning budget and a hybrid schedule. Apply with your resume.")].join("");
    res.writeHead(200, { "content-type": "text/html" }); res.end(`<!doctype html><title>${TI[(i * 3) % 10]}</title><main>${body}</main>`); return;
  }
  return json(res, 404, { error: "not found" });
}).listen(BPORT, "127.0.0.1");

// ---- one run of the app ---------------------------------------------------------------------------
let engineErr = "";
async function withApp(label, body, opts = {}) {
  const DATA = fs.mkdtempSync(path.join(TMP, `sj-plans-renew-${label}-`));
  const CREDS = path.join(DATA, "credentials.env");
  fs.writeFileSync(CREDS, "TAILOR_ACCOUNT_TOKEN=fake-email-token\nTAILOR_ACCOUNT_EMAIL_LINKED=1\n");
  const SESSION = crypto.randomBytes(32).toString("hex");
  const env = { ...process.env, RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_DEV: "1", RESUME_AGENT_FAKE_LLM: opts.realAi ? "0" : "1",
                RESUME_AGENT_CRED_FILE: CREDS, RESUME_AGENT_DISABLE_STT: "1",
                TAILOR_EDITION: "official", TAILOR_BROKER_URL: BROKER, JOBS_FEED_URL: BROKER + "/v1/feed",
                NOTIFY_OFFICIAL: "0", JOBS_FIRST_CRAWL: "0", TAILOR_PORT: String(PORT), TAILOR_SESSION_TOKEN: SESSION };
  delete env.JOBS_SEARCH; delete env.TAILOR_ACCOUNT_TOKEN; delete env.TAILOR_ACCOUNT_EMAIL_LINKED;
  const engine = spawn(PY, ["-m", "ui.app"], { cwd: REPO, env: { ...env, TAILOR_SERVER_ONLY: "1" }, stdio: ["ignore", "ignore", "pipe"] });
  engine.stderr.on("data", (d) => { engineErr = (engineErr + d.toString()).slice(-6000);
    if (process.env.PR_ENGINE_LOG) fs.appendFileSync(process.env.PR_ENGINE_LOG, d.toString()); });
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
      args: [HERE, "--user-data-dir=" + path.join(DATA, "electron"), "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
      cwd: HERE,
      env: { ...env, ELECTRON_RUN_AS_NODE: undefined, PATH: "/opt/homebrew/bin:" + process.env.PATH,
             TAILOR_PYTHON: PY, TAILOR_CDP_PORT: String(CDP), TAILOR_KEEP_BROKER: "1" },
    });
    const win = await app.firstWindow();
    await win.waitForLoadState("domcontentloaded");
    await win.waitForFunction(() => !!document.querySelector(".sidebar"), null, { timeout: 90000 });
    // the window in CSS px: the owner's 1893x1183, or the same window at 76% zoom
    const view = (w, h) => app.evaluate(async ({ BrowserWindow, screen }, s) => {
      const bw = BrowserWindow.getAllWindows()[0];
      // the shell may open full screen: leave it, or a smaller window cannot be set
      if (bw.isFullScreen()) {
        await new Promise((ok) => { bw.once("leave-full-screen", ok); bw.setFullScreen(false); setTimeout(ok, 3000); });
        await new Promise((ok) => setTimeout(ok, 700));
      }
      const area = screen.getPrimaryDisplay().workAreaSize;
      const k = Math.min(1, area.width / s.w, (area.height - 40) / s.h);
      bw.setContentSize(Math.round(s.w * k), Math.round(s.h * k)); bw.center();
      await new Promise((ok) => setTimeout(ok, 300));
      const [cw, ch] = bw.getContentSize();
      bw.webContents.setZoomFactor(Math.min(cw / s.w, ch / s.h));
      return { k, got: [cw, ch], fs: bw.isFullScreen(), area };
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
             lock: lock && !lock.hidden ? (lock.querySelector(".strat-lock-text")?.textContent.trim() || "") : "(none)",
             text: document.querySelector("#view-jobs").innerText };
  });
  w.jobsMain = j.main; w.jobsLink = j.link; w.alertsLock = j.lock;
  w._jobsText = j.text;
  return w;
}

const TABLE = {};
const pub = (w) => { const { _jobsText, ...rest } = w; return rest; };
const thisMonthLabel = thisMonth;
// PR_ONLY_V2=1 runs only the v2 section below (the broker after the pricing change)
const OLD_RUNS = [["ended", "trial_ended"], ["no_trial", "no_trial"], ["paid_before", "cancelled"], ["active", "trial"], ["paid", "paid"]];
for (const [mode, tag] of process.env.PR_ONLY_V2 === "1" ? [] : OLD_RUNS) {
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
      check("cancelled: Jobs says Renew to apply and nothing else asks (no Renew plan link, no alerts lock); the locks say renew",
        w.jobsMain === "Renew to apply" && w.jobsLink === "(none)" && w.alertsLock === "(none)" && /^Renew to chat with Maud \/ Renew$/.test(w.lockPrompt), JSON.stringify(pub(w)));
      // Save search, pressed, still leads to the plans: the alerts prompt, worded for renewing
      await goto(win, "jobs");
      await win.evaluate(() => document.querySelector("#jfSavesSummary").click()); await sleep(400);
      const ap = await dialog(win);
      check("cancelled: Save search opens the plan prompt: Renew to get daily job alerts / Renew",
        ap.up && ap.h === "Renew to get daily job alerts" && ap.go === "Renew" && !(await win.evaluate(() => document.querySelector("#jfSavesDD").open)), JSON.stringify(ap));
      await win.evaluate(() => document.querySelector("#planPromptLater")?.click()); await sleep(300);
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
      check("trial ended: Upgrade to apply is the one prompt on Jobs (no See plans link, no alerts lock)",
        w.jobsLink === "(none)" && w.alertsLock === "(none)", JSON.stringify(pub(w)));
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
                 order: ["upg-plan-name", "upg-plan-price", "upg-buy"].map((k) => [...hd.children].findIndex((x) => x.classList.contains(k))) };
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
                 radius: cs(std).borderTopLeftRadius, pad: cs(std).paddingTop,
                 namePx: parseFloat(cs(std.querySelector(".upg-plan-name")).fontSize), pricePx: parseFloat(cs(std.querySelector(".upg-price-amt")).fontSize),
                 btnH: Math.round(r(std.querySelector("[data-get]")).height), btnRadius: cs(std.querySelector("[data-get]")).borderTopLeftRadius,
                 renewLine: !!m.querySelector("#upgRenew"),
                 subtitles: /For students|For everyone/.test(m.innerText), schoolEmail: /School email/.test(m.innerText),
                 icons: m.querySelectorAll(".upg-plan-hd svg, .upg-plan-ic").length,
                 stars: /[★☆✦✧✨⭐]/.test(document.body.innerText),
                 words: m.querySelector(".upg-card").innerText.split(/\s+/).filter(Boolean).length };
      }, `(${card.toString()})`);
      console.log(`plans panel words (trial ended): ${pl.words}`);
      check("plans: each card is name, price, one Get button, 8 ticked features; no subtitle, checkbox or field",
        pl.std.name === "Standard" && pl.std.price === "$49 / month" && pl.std.buy === "Get Standard" && pl.std.buttons === 1
          && pl.stu.name === "Student" && pl.stu.price === "$29 / month" && pl.stu.buy === "Get Student" && pl.stu.buttons === 1
          && pl.std.boxes + pl.stu.boxes + pl.std.inputs + pl.stu.inputs === 0 && pl.std.feats === 8 && pl.stu.feats === 8
          && JSON.stringify(pl.std.order) === "[0,1,2]" && JSON.stringify(pl.stu.order) === "[0,1,2]"
          && !pl.subtitles && !pl.schoolEmail && !pl.onSale, JSON.stringify(pl));
      const old = await win.evaluate(() => {
        const vis = (n) => !!n && !n.hidden && n.getClientRects().length > 0;
        const m = document.querySelector("#upgModal");
        return { credit: vis(m.querySelector('[data-tier="credit"]')), pro: vis(m.querySelector('[data-tier="pro"]')),
                 strip: vis(m.querySelector("#upgStuStrip")), n: m.querySelector(".upg-plans").dataset.n || "" };
      });
      check("old server (no Pro, no credit packs): the two cards exactly as before, no credit card, no Pro, no student line",
        !old.credit && !old.pro && !old.strip && old.n !== "3", JSON.stringify(old));
      check("plans: a full-window view, X top right, one centred 30px title Choose the plan that fits your needs, no footer line",
        pl.full && pl.xTopRight && pl.title === "Choose the plan that fits your needs" && pl.titlePx === 30 && pl.titleCentred && !pl.renewLine, JSON.stringify(pl));
      check("plans: two equal 350px cards 18px apart, 16px radius, 28px padding, 20px name, 32px price, 40px button",
        JSON.stringify(pl.cardW) === "[350,350]" && pl.gap === 18 && pl.equalH && pl.radius === "16px" && pl.pad === "28px"
          && pl.namePx === 20 && pl.pricePx === 32 && pl.btnH === 40 && pl.btnRadius === "10px", JSON.stringify(pl));
      check("plans: no icons on the cards; no stars anywhere", pl.icons === 0 && !pl.stars, JSON.stringify(pl));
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
      check("no trial here: Upgrade to apply is the one prompt on Jobs (no Choose a plan link), Upgrade in the header",
        w.jobsMain === "Upgrade to apply" && w.jobsLink === "(none)" && w.alertsLock === "(none)" && w.header === "Upgrade", JSON.stringify(pub(w)));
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
                     tops: await win.evaluate(() => [...document.querySelectorAll("#upgModal [data-feats]")].filter((f) => f.getClientRects().length).map((f) => Math.round(f.getBoundingClientRect().top))) };
      check("switch: Switch to Standard shows the charge before paying: Confirm and pay, $13.33 now for this month then $49 a month, Cancel; lists stay level",
        conf.std === "Confirm and pay\n$13.33 now for this month, then $49 a month\nCancel" && conf.sw.length === 2 && conf.sw[1].preview === true
          && conf.tops.length === 2 && conf.tops[0] === conf.tops[1], JSON.stringify(conf));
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


// ==== v2: the broker after the pricing change (2026-12-09) ==========================================
// Pay as you go, Standard, Pro; the student line; the wallet; buying credit; switching to and from
// Pro; the top-up pop-up for a tailoring and for a live interview; a credit-only account tailoring,
// chatting and starting a live interview. Shots at 1893x1183 and 1440x806, at 100% and 76%, light
// and dark, into SHOT_DIR (docs/design/plans-credits).
const SIZES = [["1893x1183", 1893, 1183], ["1440x806", 1440, 806], ["1893x1183-76pct", 2490, 1556], ["1440x806-76pct", 1895, 1061]];
const levelOf = () => {
  const cards = [...document.querySelectorAll("#upgModal .upg-plan")].filter((c) => !c.hidden && c.getClientRects().length);
  const top = (sel) => cards.map((c) => Math.round(c.querySelector(sel).getBoundingClientRect().top));
  const same = (a) => a.length > 0 && Math.max(...a) - Math.min(...a) <= 1;
  const r = { tiers: cards.map((c) => c.dataset.tier), price: top(".upg-plan-price"), buy: top("[data-buy]"), feats: top("[data-feats]"),
              h: cards.map((c) => Math.round(c.getBoundingClientRect().height)), w: cards.map((c) => Math.round(c.getBoundingClientRect().width)) };
  r.level = same(r.price) && same(r.buy) && same(r.feats) && same(r.h) && same(r.w);
  return r;
};
const fitOf = () => {
  const m = document.querySelector("#upgModal");
  const parts = [...m.querySelectorAll(".upg-head, .upg-plans, #upgStuStrip, #upgStu")].filter((n) => !n.hidden && n.getClientRects().length);
  const top = Math.min(...parts.map((n) => n.getBoundingClientRect().top)), bottom = Math.max(...parts.map((n) => n.getBoundingClientRect().bottom));
  return { fits: m.scrollHeight <= m.clientHeight + 1 && top >= 0 && bottom <= innerHeight, top: Math.round(top), bottom: Math.round(bottom),
           h: innerHeight, w: innerWidth, sh: m.scrollHeight, ch: m.clientHeight };
};
const cardText = (tier) => {
  const c = document.querySelector(`#upgModal [data-tier="${tier}"]`);
  return { on: !c.hidden && c.getClientRects().length > 0, name: c.querySelector(".upg-plan-name").innerText.trim(),
           price: c.querySelector(".upg-plan-price").innerText.replace(/\s+/g, " ").trim(),
           buy: c.querySelector("[data-buy]").innerText.trim().replace(/\n+/g, "\n"),
           feats: [...c.querySelectorAll("[data-feats] li")].map((l) => l.innerText.trim()),
           filled: [...c.querySelectorAll("[data-buy] .upg-cta")].filter((b) => !b.classList.contains("is-ghost")).length };
};
const stripText = () => { const s = document.querySelector("#upgStuStrip"); return s && !s.hidden ? s.innerText.replace(/\s+/g, " ").trim() : "(none)"; };
const topupOf = () => {
  const b = document.querySelector("#topupModal");
  return { up: !!b && !b.hidden, h: document.querySelector("#topupH")?.innerText.trim(), p: document.querySelector("#topupP")?.innerText.trim(),
           amts: [...document.querySelectorAll("#topupAmts [data-credit-pack]")].map((x) => x.innerText.trim()),
           buy: document.querySelector("#topupBuy")?.innerText.trim(), plans: document.querySelector("#topupPlans")?.innerText.trim() };
};
const toastText = (win) => win.evaluate(() => { const t = document.querySelector("#toast"); return t && t.classList.contains("show") ? t.innerText.trim() : ""; });
const openPlans = async (win, waitSel) => {
  await win.evaluate(() => { if (!document.querySelector("#upgModal").hidden) return; (document.querySelector("#homeUpgrade") || document.querySelector("#menuUpgrade")).click(); });
  await win.waitForFunction((sel) => !!document.querySelector(sel), waitSel, { timeout: 15000 }).catch(() => {});
  await sleep(700);
};
// every size, light and dark: the shot, and the fit and the level at each
async function shotsAt(ctx, name, { fit = true, level = true } = {}) {
  const { win, view, theme, shot } = ctx;
  const out = [];
  for (const [tag, w, h] of SIZES) {
    await view(w, h); await sleep(500);
    const f = fit ? await win.evaluate(fitOf) : { fits: true };
    const l = level ? await win.evaluate(levelOf) : { level: true };
    out.push({ tag, fits: f.fits, level: l.level, f, l });
    for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`${name}-${tag}-${t}`, w, h); }
  }
  await view(W, H); await theme("light"); await sleep(400);
  return out;
}
const allOk = (rows, k) => rows.every((r) => r[k]);
const brief = (rows) => JSON.stringify(rows.map((r) => ({ t: r.tag, fits: r.fits, level: r.level, f: r.f, l: r.l && { price: r.l.price, buy: r.l.buy, feats: r.l.feats, h: r.l.h } })));
const goPrepLive = async (win) => {
  await win.evaluate(() => document.querySelector('.nav-item[data-nav="prep"]').click());
  await win.waitForSelector("#tileRound2", { timeout: 20000 });
  await sleep(1200);
  await win.click("#tileRound2");
  await win.waitForSelector("#prepOpenRole", { timeout: 20000 });
  await win.fill("#prepOpenRole", "Data Analyst");
  await win.fill("#prepOpenJd", "Acme Corp is hiring a Data Analyst. SQL, Python, Tableau dashboards, A/B testing, stakeholder reporting.");
  await win.dispatchEvent("#prepOpenJd", "input");
  await win.click("#prepStart");
  await win.waitForSelector("#r2Act button", { timeout: 30000 }).catch(async (e) => {
    const why = await win.evaluate(() => ({ msg: document.querySelector("#prepSetupMsg")?.innerText, live: !document.querySelector("#prepLive")?.hidden,
      act: document.querySelector("#r2Act")?.innerHTML?.slice(0, 300), prompt: !document.querySelector("#planPrompt")?.hidden && document.querySelector("#planPromptH")?.innerText }));
    throw new Error("no Round 2 action: " + JSON.stringify(why));
  });
  await sleep(800);
};
const stubDaily = (win) => win.evaluate(() => {
  window.Daily = { createCallObject() {
    const h = {}, call = { on: (ev, f) => { (h[ev] = h[ev] || []).push(f); return call; }, sendAppMessage() {}, localAudio: () => true,
      localVideo: () => true, setLocalAudio() {}, setLocalVideo() {}, getInputDevices: async () => ({}), setInputDevicesAsync: async () => ({}),
      join: async () => {}, leave: async () => {}, destroy() {} };
    return call;
  } };
});

B.v2 = true;
const want = (n) => !process.env.PR_V2_RUNS || process.env.PR_V2_RUNS.split(",").includes(String(n));
// ---- (1) trial over, no credit: the three cards, the student line, buying credit, Get Pro ----------
B.mode = "ended"; B.stu = null; B.credit = 0; B.subscribes = 0; B.subBodies = [];
if (want(1)) await withApp("v2-ended", async (ctx) => {
  const { win } = ctx;
  await sleep(2500);
  await win.evaluate(() => document.querySelector("#planPromptLater")?.click()); await sleep(300);
  await goto(win, "dashboard");
  await openPlans(win, '#upgModal [data-tier="pro"] [data-get]');
  const c = { credit: await win.evaluate(cardText, "credit"), std: await win.evaluate(cardText, "standard"), pro: await win.evaluate(cardText, "pro"),
              stu: await win.evaluate(cardText, "student"), strip: await win.evaluate(stripText),
              seg: await win.evaluate(() => { const s = document.querySelector("#upgSeg"); return !!s && !s.hidden && s.getClientRects().length > 0; }) };
  check("v2: three cards in order Pay as you go, Standard, Pro; Student is not a card",
    c.credit.on && c.std.on && c.pro.on && !c.stu.on && JSON.stringify((await win.evaluate(levelOf)).tiers) === '["credit","standard","pro"]', JSON.stringify(c));
  check("v2: Pay as you go: $1.50 / resume, the three amounts, Buy $15 credit, what it costs, 12 months, and what needs a plan",
    c.credit.price === "$1.50 / resume" && c.credit.buy === "$15\n$30\n$60\nBuy $15 credit"
      && JSON.stringify(c.credit.feats) === JSON.stringify(["Tailored resumes, $1.50 each", "Live interviews of 20 minutes, $12 each",
        "Use your credit within 12 months", "The full job board, alerts and Autofill come with a plan"]), JSON.stringify(c.credit));
  check("v2: Standard $49 / month, Get Standard, its 8 features; Pro $119 / month, Get Pro, Everything in Standard plus 100 and 5 from the plan data",
    c.std.price === "$49 / month" && c.std.buy === "Get Standard" && c.std.feats.length === 8
      && c.pro.price === "$119 / month" && c.pro.buy === "Get Pro"
      && JSON.stringify(c.pro.feats) === JSON.stringify(["Everything in Standard, plus:", "100 tailored applications a month", "5 live interviews of 20 minutes a month"]),
    JSON.stringify({ std: c.std, pro: c.pro }));
  check("v2: one filled button on the screen (Get Standard); the others outlined",
    c.std.filled === 1 && c.pro.filled === 0 && c.credit.filled === 0, JSON.stringify([c.credit.filled, c.std.filled, c.pro.filled]));
  check("v2: the student line under the cards: Students get Standard for $29 a month. Confirm student email; no interval switch",
    c.strip === "Students get Standard for $29 a month. Confirm student email" && !c.seg, JSON.stringify(c));
  check("v2: no never expire, no Cancel anytime, no sparkle on the plans view",
    await win.evaluate(() => { const t = document.querySelector("#upgModal").innerText; return !/never expire|cancel any ?time|[★☆✦✧✨⭐]/i.test(t); }));
  const r1 = await shotsAt(ctx, "v2-1-plans-no-plan");
  check("v2: fits without scrolling at 1893x1183 and 1440x806, 100% and 76%", allOk(r1, "fits"), brief(r1));
  check("v2: cards level at every size (price, button, features, height, width)", allOk(r1, "level"), brief(r1));
  // pick $30: the button follows, the cards do not move
  const lv0 = await win.evaluate(levelOf);
  await win.evaluate(() => document.querySelector('#upgModal [data-credit-pack="credit_30"]').click()); await sleep(300);
  const pick = { buy: (await win.evaluate(cardText, "credit")).buy, lv: await win.evaluate(levelOf) };
  check("v2: picking $30 says Buy $30 credit and nothing moves",
    /Buy \$30 credit$/.test(pick.buy) && JSON.stringify(pick.lv.feats) === JSON.stringify(lv0.feats) && pick.lv.level, JSON.stringify({ pick, lv0 }));
  // Buy: the broker's credit checkout for $30, then Stripe's payment lands and the balance shows
  await win.evaluate(() => document.querySelector("#upgModal [data-credit-buy]").click());
  await win.waitForFunction(() => document.querySelector("#upgModal").hidden, null, { timeout: 10000 }).catch(() => {});
  const t1 = await toastText(win);
  check("v2: Buy starts the credit checkout for the picked amount, closes the plans and says where to finish",
    JSON.stringify(B.creditBuys) === '["credit_30"]' && /Finish paying in your browser\. Your credit shows up here on its own\./.test(t1), JSON.stringify({ buys: B.creditBuys, t1 }));
  await sleep(2000);          // the app reads the balance it starts from first, then Stripe's payment lands
  B.credit = 3000;
  await win.waitForFunction(() => /Credit added/.test(document.querySelector("#toast")?.innerText || ""), null, { timeout: 15000 }).catch(() => {});
  const t2 = await toastText(win);
  check("v2: after the payment the app says Credit added. Your balance is $30.", t2 === "Credit added. Your balance is $30.", t2);
  await win.evaluate(() => window.tailorShell && window.tailorShell.closeBrowser && window.tailorShell.closeBrowser()); await sleep(600);
  await openPlans(win, '#upgModal [data-tier="credit"] .upg-sub-line');
  const bal = await win.evaluate(cardText, "credit");
  check("v2: the credit card shows Balance $30 under Buy", /\nBalance \$30$/.test(bal.buy), bal.buy);
  const r2 = await shotsAt(ctx, "v2-2-plans-with-balance");
  check("v2: with a balance the cards stay level and fit", allOk(r2, "level") && allOk(r2, "fits"), brief(r2));
  // Get Pro: checkout names the tier "pro"; a checkout that cannot start says so under the button
  await win.evaluate(() => document.querySelector('#upgModal [data-get="pro"]').click());
  await win.waitForFunction(() => !!document.querySelector('#upgModal [data-tier="pro"] .upg-buy-err'), null, { timeout: 10000 }).catch(() => {});
  const lvErr = await win.evaluate(levelOf);
  check("v2: Get Pro asks for checkout with tier pro (interval and consent as before); the lists stay level",
    B.subBodies.length === 1 && B.subBodies[0].tier === "pro" && B.subBodies[0].consent === true && lvErr.level, JSON.stringify({ b: B.subBodies, lvErr }));
  // the student line: confirm a school email, then the Standard card wears the student price
  await win.evaluate(() => document.querySelector("#upgModal .upg-buy-err")?.remove());
  await win.evaluate(() => document.querySelector("#upgStuStrip [data-stu-open]").click()); await sleep(500);
  const step = await win.evaluate(() => !document.querySelector("#upgStu").hidden && !!document.querySelector("#upgStu [data-stu-email]"));
  check("v2: Confirm student email opens the school email step", step);
  await win.fill('#upgModal [data-stu-email]', "ada@uni.example.edu");
  await win.evaluate(() => document.querySelector('#upgModal [data-stu-send]').click());
  await win.waitForFunction(() => !!document.querySelector("#upgModal [data-stu-code]"), null, { timeout: 10000 }).catch(() => {});
  await win.fill('#upgModal [data-stu-code]', "123456");
  await win.evaluate(() => document.querySelector('#upgModal [data-stu-confirm]').click());
  await win.waitForFunction(() => /Student price confirmed/.test(document.querySelector("#upgStuStrip")?.innerText || ""), null, { timeout: 10000 }).catch(() => {});
  await sleep(600);
  await win.evaluate(() => document.querySelector("#upgModal .upg-buy-err")?.remove());
  const sv = { std: await win.evaluate(cardText, "standard"), strip: await win.evaluate(stripText), stripHidden: await win.evaluate(() => document.querySelector("#upgStuStrip").hidden), subs: B.subBodies.length };
  check("v2: verified: Standard shows $29 with no tag, the line says Student price confirmed., checkout starts on its own",
    /^\$29 \/ month$/.test(sv.std.price) && sv.strip === "Student price confirmed." && sv.subs === 2 && !B.subBodies[1].tier,
    JSON.stringify(sv));
  const r3 = await shotsAt(ctx, "v2-3-plans-student-price");
  check("v2: the student price keeps the cards level and fitting", allOk(r3, "level") && allOk(r3, "fits"), brief(r3));
});

// ---- (2) a credit-only account: tailoring on credit, Maud's chat, then out of credit ---------------
B.mode = "ended"; B.stu = null; B.credit = 450; B.pkg = "credit"; B.tokens = "used"; B.packageCalls = []; B.llmCalls = 0;
if (want(2)) await withApp("v2-credit-only", async (ctx) => {
  const { win, shot, theme, view } = ctx;
  await sleep(2500);
  await win.evaluate(() => document.querySelector("#planPromptLater")?.click()); await sleep(300);
  await goto(win, "jobs");
  await win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 0, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  if (!(await win.evaluate(() => !!document.querySelector("#feedDetail [data-fd-tailor]")))) { await win.evaluate(() => document.querySelector("#feedList .feed-row")?.click()); await sleep(900); }
  const main = await win.evaluate(() => document.querySelector("#feedDetail .fd-actions .btn-primary")?.innerText.trim() || "");
  check("v2 credit only: the preview job's button is Tailor resume", main === "Tailor resume →", main);
  for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`v2-4-credit-only-jobs-1893x1183-${t}`); }
  await theme("light");
  await win.evaluate(() => document.querySelector("#feedDetail [data-fd-tailor]").click());
  for (let k = 0; k < 40 && !B.packageCalls.length; k++) await sleep(500);
  await sleep(1500);
  const tp1 = await win.evaluate(topupOf);
  check("v2 credit only: Tailor resume starts the tailoring, paid from the credit ($4.50 to $3), with no pop-up",
    JSON.stringify(B.packageCalls) === '["credit"]' && B.credit === 300 && !tp1.up, JSON.stringify({ calls: B.packageCalls, credit: B.credit, tp1 }));
  for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`v2-5-credit-only-tailoring-started-1893x1183-${t}`); }
  await theme("light");
  // the balance shown follows (the engine's credit_spent moment)
  await goto(win, "dashboard");
  await openPlans(win, '#upgModal [data-tier="credit"] .upg-sub-line');
  const bal = await win.evaluate(cardText, "credit");
  check("v2 credit only: the plans show the new balance, $3", /Balance \$3$/.test(bal.buy), bal.buy);
  await win.evaluate(() => document.querySelector("#upgClose").click()); await sleep(400);
  // Maud's chat runs on credit (no plan prompt); the AI for the last resume is used, so her reply in
  // the chat says so in one line, and no toast
  await win.evaluate(() => { const t = document.querySelector("#toast"); if (t) t.classList.remove("show"); });
  await win.fill("#homePrompt", "find me data analyst jobs in Boston that sponsor visas");
  await win.press("#homePrompt", "Enter");
  const said = "The AI for this resume is used up. Starting a new tailored resume uses $1.50.";
  await win.waitForFunction((said) => [...document.querySelectorAll(".msg.agent")].some((m) => m.textContent.trim() === said), said, { timeout: 30000 }).catch(() => {});
  await sleep(600);
  // (the chat lives in Maud's small chat window; the page keeps the same messages)
  const chat = await win.evaluate((said) => ({ reply: [...document.querySelectorAll(".msg.agent")].some((m) => m.textContent.trim() === said),
    prompt: !document.querySelector("#planPrompt")?.hidden, toast: document.querySelector("#toast")?.classList.contains("show") || false }), said);
  check("v2 credit only: Maud's chat runs on credit (no plan prompt) and says the AI is used as her reply, not a toast",
    chat.reply && !chat.prompt && !chat.toast, JSON.stringify(chat));
  // Maud's small chat is its own window: capture the screen as the person sees it (the app's
  // window with Maud's chat over it)
  for (const t of ["light", "dark"]) {
    await theme(t); await sleep(500);
    if (SHOTS) {
      // Maud and her small chat are a transparent view over the window: both captured and laid
      // together the way the screen shows them
      const within = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(what + " timed out")), ms))]);
      try {
      const png = await within(ctx.app.evaluate(async ({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows()[0];
        const out = { main: (await main.webContents.capturePage()).toDataURL(), views: [], cw: main.getContentBounds().width };
        for (const v of main.contentView.children || []) {
          const wc = v.webContents; if (!wc || !/\/orb(\?|$)/.test(wc.getURL())) continue;
          const b = v.getBounds(); if (!b.width || !b.height) continue;
          out.views.push({ url: (await wc.capturePage()).toDataURL(), b });
        }
        return out;
      }), 20000, "capture");
      const merged = await within(win.evaluate(async (png) => {
        const load = (u) => new Promise((ok) => { const im = new Image(); im.onload = () => ok(im); im.src = u; });
        const m = await load(png.main), k = m.width / png.cw;
        const c = document.createElement("canvas"); c.width = m.width; c.height = m.height;
        const g = c.getContext("2d"); g.drawImage(m, 0, 0);
        for (const v of png.views) { const im = await load(v.url); g.drawImage(im, v.b.x * k, v.b.y * k, v.b.width * k, v.b.height * k); }
        return { url: c.toDataURL("image/png"), n: png.views.length, k };
      }, png), 20000, "compose");
      fs.mkdirSync(SHOT_DIR, { recursive: true });
      fs.writeFileSync(path.join(SHOT_DIR, `v2-5b-credit-tokens-used-in-maud-chat-1893x1183-${t}.png`), Buffer.from(merged.url.split(",")[1], "base64"));
      console.log("shot maud chat, views: " + merged.n);
      } catch (e) { console.log("maud chat composite failed: " + e.message); await shot(`v2-5b-credit-tokens-used-in-maud-chat-1893x1183-${t}`); }
    }
  }
  await theme("light");
  await win.keyboard.press("Escape"); await sleep(300);
  // out of credit for a tailoring: the top-up pop-up, worded for no plan (the trial ended)
  B.pkg = "out"; B.cause = "trial_ended"; B.credit = 100;
  await goto(win, "jobs");
  await win.evaluate(() => { const rows = document.querySelectorAll("#feedList .feed-row"); rows[1]?.click(); }); await sleep(900);
  await win.evaluate(() => document.querySelector("#feedDetail [data-fd-tailor]")?.click());
  await win.waitForFunction(() => !document.querySelector("#topupModal").hidden, null, { timeout: 20000 }).catch(() => {});
  await sleep(500);
  const tp = await win.evaluate(topupOf);
  check("v2: out of credit for a tailoring: Your free trial has ended / Add credit... $1.50. You have $1. / $15 $30 $60 / Buy / See plans",
    tp.up && tp.h === "Your free trial has ended" && tp.p === "$1.50 per resume. You have $1."
      && JSON.stringify(tp.amts) === '["$15","$30","$60"]' && tp.buy === "Buy $15 credit" && tp.plans === "See plans", JSON.stringify(tp));
  for (const [tag, w, h] of SIZES) {
    await view(w, h); await sleep(400);
    const fit = await win.evaluate(() => { const r = document.querySelector(".topup-card").getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
    if (!fit) check(`v2: the top-up pop-up fits at ${tag}`, false);
    for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`v2-6-topup-tailoring-no-plan-${tag}-${t}`, w, h); }
  }
  await view(W, H); await theme("light");
  // Buy from the pop-up, then See plans
  await win.evaluate(() => document.querySelector('#topupAmts [data-credit-pack="credit_60"]').click()); await sleep(200);
  const buy60 = await win.evaluate(() => document.querySelector("#topupBuy").innerText.trim());
  await win.evaluate(() => document.querySelector("#topupBuy").click()); await sleep(1200);
  check("v2: the pop-up's Buy starts the checkout for the picked amount and closes",
    buy60 === "Buy $60 credit" && B.creditBuys[B.creditBuys.length - 1] === "credit_60" && !(await win.evaluate(topupOf)).up, JSON.stringify({ buy60, buys: B.creditBuys }));
  await win.evaluate(() => window.tailorShell && window.tailorShell.closeBrowser && window.tailorShell.closeBrowser()); await sleep(500);
  await win.evaluate(() => window.__topup({ what: "resume", cause: "trial_ended", balance_cents: 100, price_cents: 150 })); await sleep(400);
  await win.evaluate(() => document.querySelector("#topupPlans").click()); await sleep(800);
  check("v2: See plans in the pop-up opens the plans", await win.evaluate(() => !document.querySelector("#upgModal").hidden && document.querySelector("#topupModal").hidden));
}, { realAi: true });

// ---- (3) credit-only live interview: short of credit, then enough ---------------------------------
B.mode = "ended"; B.credit = 300; B.pkg = "ok"; B.tokens = ""; B.avatar = "credit"; B.avatarStarts = 0;
if (want(3)) await withApp("v2-credit-interview", async (ctx) => {
  const { win, shot, theme, view } = ctx;
  if (process.env.PR_DEBUG_VIEW) {
    for (const [w, h] of [[1893, 1183], [1440, 806], [1895, 1061]]) {
      const r = await view(w, h); await sleep(600);
      console.log("VIEW", w, h, JSON.stringify(r), JSON.stringify(await win.evaluate(() => [innerWidth, innerHeight])));
    }
  }
  await sleep(2500);
  await win.evaluate(() => document.querySelector("#planPromptLater")?.click()); await sleep(300);
  await goPrepLive(win);
  const g = await win.evaluate(() => ({ line: document.querySelector("#r2Act")?.innerText.replace(/\s+/g, " ").trim(),
                                         btn: [...document.querySelectorAll("#r2Act button")].map((b) => b.innerText.trim()) }));
  check("v2 interview: $3 of credit: $12 per live interview. and Add credit", /^\$12 per live interview\./.test(g.line) && g.btn[0] === "Add credit", JSON.stringify(g));
  await win.click("#r2Credit"); await sleep(600);
  const tp = await win.evaluate(topupOf);
  check("v2 interview: Add credit opens the pop-up: Add credit / $12 per interview. You have $3.",
    tp.up && tp.h === "Add credit" && tp.p === "$12 per interview. You have $3.", JSON.stringify(tp));
  for (const [tag, w, h] of SIZES) {
    await view(w, h); await sleep(400);
    for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`v2-7-topup-interview-no-plan-${tag}-${t}`, w, h); }
  }
  await view(W, H); await theme("light");
  await win.evaluate(() => document.querySelector("#topupClose").click()); await sleep(300);
  // credit enough: the intro says what it takes, and the start goes through the broker on credit
  B.credit = 1500;
  await win.evaluate(() => window.dispatchEvent(new Event("focus")));
  await win.waitForSelector("#r2Begin", { timeout: 15000 }).catch(() => {});
  await sleep(500);
  const left = await win.evaluate(() => document.querySelector("#r2Left")?.textContent.trim());
  check("v2 interview: with $15 the intro says Uses $12 of your $15 credit and Get started", left === "Uses $12 of your $15 credit"
    && await win.evaluate(() => !!document.querySelector("#r2Begin")), left);
  for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`v2-8-interview-on-credit-1893x1183-${t}`); }
  await theme("light");
  await stubDaily(win);
  await win.click("#r2Begin");
  await win.waitForSelector("#liveBegin", { timeout: 20000 }); await sleep(1000);
  await win.click("#liveBegin");
  await win.waitForFunction(() => !document.querySelector("#liveBegin"), null, { timeout: 20000 }).catch(() => {});
  await sleep(1500);
  check("v2 interview: a credit-only account starts a live interview (the broker charged $12)", B.avatarStarts === 1 && B.credit === 300,
    JSON.stringify({ starts: B.avatarStarts, credit: B.credit }));
});

// ---- (4) Standard: switch to Pro (preview, then pay), Pro to Standard at renewal; a used-up month ---
B.mode = "paid"; B.plan = "standard_monthly"; B.stu = null; B.credit = 0; B.switches = []; B.avatar = "out"; B.avatarCause = "no_interviews";
B.secs = 3600; B.avatarStarts = 0;
if (want(4)) await withApp("v2-standard", async (ctx) => {
  const { win, shot, theme } = ctx;
  await sleep(2000);
  await goto(win, "dashboard");
  await openPlans(win, '#upgModal [data-tier="standard"] [data-manage]');
  const s0 = { std: await win.evaluate(cardText, "standard"), pro: await win.evaluate(cardText, "pro"), credit: await win.evaluate(cardText, "credit"),
               strip: await win.evaluate(stripText) };
  check("v2 standard: Standard is Manage plan + Renews; Pro offers Switch to Pro (the one filled button); credit stays to buy",
    /^Manage plan\nRenews [A-Z][a-z]{2} \d{1,2}$/.test(s0.std.buy) && s0.pro.buy === "Switch to Pro" && s0.pro.filled === 1 && s0.std.filled === 0
      && /Buy \$15 credit/.test(s0.credit.buy) && s0.strip === "Students get Standard for $29 a month. Confirm student email", JSON.stringify(s0));
  const r1 = await shotsAt(ctx, "v2-9-plans-on-standard");
  check("v2 standard: level and fitting at every size", allOk(r1, "level") && allOk(r1, "fits"), brief(r1));
  await win.evaluate(() => document.querySelector('#upgModal [data-switch="pro"]').click());
  await win.waitForFunction(() => !!document.querySelector('#upgModal [data-switch-confirm="pro"]'), null, { timeout: 10000 }).catch(() => {});
  const conf = { pro: (await win.evaluate(cardText, "pro")).buy, sw: B.switches.slice(), lv: await win.evaluate(levelOf) };
  check("v2 standard: Switch to Pro shows the charge first: Confirm and pay, $13.33 now for this month, then $119 a month, Cancel",
    conf.pro === "Confirm and pay\n$13.33 now for this month, then $119 a month\nCancel" && conf.sw.length === 1 && conf.sw[0].tier === "pro" && conf.sw[0].preview === true
      && conf.lv.level, JSON.stringify(conf));
  const r2 = await shotsAt(ctx, "v2-10-switch-to-pro-confirm");
  check("v2 standard: the confirm step keeps the cards level and fitting", allOk(r2, "level") && allOk(r2, "fits"), brief(r2));
  await win.evaluate(() => document.querySelector('#upgModal [data-switch-confirm="pro"]').click());
  await win.waitForFunction(() => !!document.querySelector('#upgModal [data-tier="pro"] [data-manage]'), null, { timeout: 10000 }).catch(() => {});
  await sleep(500);
  const onPro = { sw: B.switches.slice(), pro: (await win.evaluate(cardText, "pro")).buy, std: (await win.evaluate(cardText, "standard")).buy, toast: await toastText(win) };
  check("v2 pro: Confirm and pay switches with the previewed date; Pro is Manage plan; Standard offers Switch to Standard from the renewal at $49",
    onPro.sw.length === 2 && onPro.sw[1].tier === "pro" && Number.isInteger(onPro.sw[1].proration_date) && /^Manage plan\nRenews /.test(onPro.pro)
      && /^Switch to Standard\n\$49 a month from [A-Z][a-z]{2} \d{1,2}$/.test(onPro.std), JSON.stringify(onPro));
  const proHead = await win.evaluate(() => document.querySelector("#upgH")?.textContent || "");
  check("v2 pro: the heading on Pro is Your plan", proHead === "Your plan", proHead);
  const r3 = await shotsAt(ctx, "v2-11-plans-on-pro");
  check("v2 pro: level and fitting at every size", allOk(r3, "level") && allOk(r3, "fits"), brief(r3));
  await win.evaluate(() => document.querySelector('#upgModal [data-switch="standard"]').click());
  await sleep(1500);
  const down = { sw: B.switches.slice(), toast: await toastText(win) };
  check("v2 pro: Switch to Standard is a downgrade at the renewal: no preview, no charge, Switched to Standard. Your new price starts <date>.",
    down.sw.length === 3 && down.sw[2].tier === "standard" && !down.sw[2].preview && /^Switched to Standard\. Your new price starts [A-Z][a-z]{2} \d{1,2}\.$/.test(down.toast),
    JSON.stringify(down));
  await win.evaluate(() => document.querySelector("#upgClose").click()); await sleep(400);
  // a month whose live interviews are used: the broker refuses the start, the pop-up in its words
  await goPrepLive(win);
  await stubDaily(win);
  await win.click("#r2Begin");
  await win.waitForSelector("#liveBegin", { timeout: 20000 }); await sleep(1000);
  await win.click("#liveBegin");
  await win.waitForFunction(() => !document.querySelector("#topupModal").hidden, null, { timeout: 20000 }).catch(() => {});
  await sleep(500);
  const tp = await win.evaluate(topupOf);
  check("v2 plan: the month's live interviews used: Interviews used this month / $12 per interview.",
    B.avatarStarts === 1 && tp.up && tp.h === "Interviews used this month" && tp.p === "$12 per interview.", JSON.stringify(tp));
  for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`v2-12-topup-interview-month-used-1893x1183-${t}`); }
  await ctx.view(1440, 806); await sleep(400);
  for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await shot(`v2-12-topup-interview-month-used-1440x806-${t}`, 1440, 806); }
});

console.log("\nstate | header | menu line | menu item | Jobs main button | Jobs count line | alerts lock | locked part prompt | dialog on open");
for (const [tag, w] of Object.entries(TABLE)) {
  console.log([tag, w.header, w.menuLine, w.menuItem, w.jobsMain, w.jobsLink, w.alertsLock, w.lockPrompt, w.dialog].join(" | "));
}
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) console.log("engine stderr tail:\n" + engineErr.slice(-1500));
try { fake.close(); } catch {}
process.exit(failed.length ? 1 : 0);

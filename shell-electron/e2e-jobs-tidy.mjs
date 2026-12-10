/* End-to-end check in the REAL Electron app: the tidied Jobs board (2026-12-09, owner approved).
 *
 *   PR_PORT=57161 PR_BROKER=57162 PR_CDP=9281 SHOTS=1 SHOT_DIR=/tmp/shots node e2e-jobs-tidy.mjs
 *
 * Research basis: Simplify's and LinkedIn's boards. One filter row of a few controls (search,
 * Location, Sponsorship, Any time, Filters N), the rest in one Filters menu; sort and an All | Saved
 * switch on the results header beside the count; one "Save search" menu at the end of the row in
 * place of the saved-searches row; on the job card at most four plain grey pills in sentence case,
 * the sponsorship signal the only coloured badge, the category in the grey meta line, one compact
 * skills block, a quiet "Ad too short to score", "Tailored 2 days ago · Open" beside the buttons,
 * and the highlight legend only when highlights exist. One upgrade prompt: a lapsed plan keeps
 * "Renew to apply" on the job and nothing else advertises the plan (no side link, no lock pill);
 * Save search while locked still leads to the plans.
 *
 * Two runs, each on its own throwaway data folder and a FAKE broker: a paid plan and a cancelled
 * one (lapsed). Shots at the owner's 1893x1183 window at 100% and 76% zoom, light and dark: the
 * list with the job card, the Filters menu open and the Save search menu open.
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
const PORT = Number(process.env.PR_PORT || 57161);
const BPORT = Number(process.env.PR_BROKER || 57162);
const CDP = Number(process.env.PR_CDP || 9281);
const BASE = `http://127.0.0.1:${PORT}`;
const BROKER = `http://127.0.0.1:${BPORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), "sj-jobs-tidy-shots");
const TMP = process.env.PR_TMP || os.tmpdir();
const W = 1893, H = 1183;               // the owner's window, in CSS px
const W76 = 2490, H76 = 1556;           // the same window at 76% zoom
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
const TI = ["Supply Chain Analyst", "Data Analyst", "Software Engineer", "Product Manager", "Machine Learning Engineer",
            "Research Scientist", "Financial Analyst", "Backend Engineer", "Operations Analyst", "Food Scientist"];
const TAGS = [["Supply Chain & Logistics", "Operations"], ["Data & Analytics"], ["Software Engineering"], ["Product"],
              ["Machine Learning", "Data & Analytics"], ["Research"], ["Finance"], ["Software Engineering"], ["Operations"], ["Food Science"]];
const today = new Date().toISOString().slice(0, 10);
const row = (i) => ({
  source_id: `greenhouse:fake-tidy:${i}`, source: "greenhouse", company: CO[i % 10], title: TI[i % 10],
  location: ["New York, NY", "Austin, TX", "Seattle, WA", "Boston, MA", "Chicago, IL"][i % 5], remote: i % 3 ? "hybrid" : "remote",
  // newest first, so the board lists them in order (row 0 is job 0); rows 0-2 are under a day old
  url: `${BROKER}/posting/${i}`, posted_at: new Date(Date.now() - (i + 1) * 60000 - i * 9 * 3600000).toISOString().replace(/\.\d+Z$/, "Z"), first_seen: today + "T09:00:00Z",
  us: true, sponsor_relevant: true, salary: `$${110 + (i % 10) * 5},000 - $${140 + (i % 10) * 5},000`, tags: TAGS[i % 10],
  entry_level: i % 2 === 0,
  visa: i % 2 === 0 ? [{ code: "STEM-OPT", label: "STEM OPT" }, { code: "H-1B", label: "H-1B" }] : [{ code: "H-1B", label: "H-1B" }],
  jd_text: `About the role at ${CO[i % 10]}. We use SQL, Python, Tableau and A/B testing every day. We sponsor H-1B visas.`,
});
const previewRows = Array.from({ length: 10 }, (_, i) => row(i));
const allRows = Array.from({ length: 30 }, (_, i) => row(i));
const B = { mode: "paid" };   // "paid" or "paid_before" (a cancelled plan)
const json = (res, status, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, { "content-type": "application/json", "content-length": b.length }); res.end(b); };
const full = () => B.mode === "paid";
const usage = () => {
  const now = Math.floor(Date.now() / 1000);
  if (B.mode === "paid") {
    return { plan: "standard_monthly", tier: "standard_monthly", access: "paid", preview_size: 10, packages_left: 60,
             pass_until: now + 20 * 86400, interviews_left: 3,
             trial: { state: "ended", ends_at: null, resumes_left: 0, resumes_total: 3, ended_reason: "time" } };
  }
  return { plan: "free", tier: "free", access: "preview", preview_size: 10, packages_left: 0,
           trial: { state: "ended", ends_at: null, resumes_left: 0, resumes_total: 3, ended_reason: "paid_before" } };
};
const fake = http.createServer(async (req, res) => {
  const u = new URL(req.url, BROKER);
  const p = u.pathname;
  if (p === "/health") return json(res, 200, { ok: true, real_providers: true });
  if (p === "/account/register") return json(res, 200, { token: "fake-anon-3" });
  if (p === "/account/me") return json(res, 200, { account_id: "acct-email", email: "jobs.tidy@example.com" });
  if (p === "/me/usage") return json(res, 200, usage());
  if (p === "/billing/offers") return json(res, 200, { plans: [], price_tier: "standard", student: null, subscription: null, passes: [], packs: [], current: null });
  if (p.startsWith("/billing") || p === "/plans" || p === "/offers") return json(res, 200, { plans: [], offers: [], packs: [] });
  if (p === "/account/student") return json(res, 200, { verified: false, eligible: false });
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
  if (p.startsWith("/posting/")) { res.writeHead(200, { "content-type": "text/html" }); res.end("<title>Posting</title><p>A posting.</p>"); return; }
  return json(res, 404, { error: "not found" });
}).listen(BPORT, "127.0.0.1");

// What the engine would say with a saved profile and an earlier tailoring (both need a real
// profile and a session, so the page's own answers are dressed here, the way they arrive).
const JD = [
  "About the role",
  "We are hiring an analyst to own our supply chain reporting. We sponsor H-1B visas.",
  "",
  "What you will do",
  "• Build SQL models and Tableau dashboards for operations reporting",
  "• Design and analyse A/B testing with product managers",
  "• Automate weekly reporting in Python",
].join("\n");
const MATCH_THIN = { score: null, total: 4, covered: 0, ratio: 0, present: [], missing: ["SQL", "Tableau", "A/B testing", "Python"],
  required_missing: ["SQL", "Tableau"], optional_missing: ["A/B testing", "Python"], required_total: 2, required_covered: 0,
  verdict: "thin", thin: true, seniority: null };
const MATCH_GOOD = { score: 72, total: 6, covered: 4, ratio: 0.667, present: ["SQL", "Python", "Tableau", "Excel"], missing: ["A/B testing", "Looker"],
  required_missing: ["A/B testing"], optional_missing: ["Looker"], required_total: 4, required_covered: 3,
  verdict: "good", thin: false, seniority: null };
// job 0 has a thin ad (and an earlier tailoring), job 2 no reading, the rest a good fit
async function dressRoutes(win) {
  await win.route(/\/api\/jobs\?/, async (route) => {
    const r = await route.fetch();
    let body = await r.json().catch(() => null);
    const first = body && Array.isArray(body.jobs) ? body.jobs.find((j) => /:0$/.test(j.source_id)) : null;
    if (first) {
      first.my_session = { id: 7, updated_at: Math.floor(Date.now() / 1000) - 2 * 86400, keywords: 10,
                                  applied_at: null, closed_at: null, status: "draft" };
    }
    await route.fulfill({ response: r, json: body });
  });
  await win.route(/\/api\/jobs\/detail\?/, async (route) => {
    const r = await route.fetch();
    let body = await r.json().catch(() => ({}));
    const sid = new URL(route.request().url()).searchParams.get("source_id") || "";
    const i = Number(sid.split(":").pop());
    body = body || {};
    body.jd = body.jd && body.jd.length > 200 ? body.jd : JD;
    body.jd_limited = false;
    body.match = i === 0 ? MATCH_THIN : i === 2 ? null : MATCH_GOOD;
    // odd jobs come with the employer's public filings record (the header's grey fact is its industry)
    if (i % 2 === 1 && body.job && !(body.job.sponsor || {}).industry) {
      body.job.sponsor = { ...(body.job.sponsor || {}), industry: "Professional, Scientific & Technical Services", state: "MA",
                           h1b_approvals: 120, fy_range: "FY2021-FY2025" };
    }
    await route.fulfill({ response: r, json: body });
  });
}

// ---- one run of the app ---------------------------------------------------------------------------
let engineErr = "";
async function withApp(label, body) {
  const DATA = fs.mkdtempSync(path.join(TMP, `sj-jobs-tidy-${label}-`));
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
    const view = (w, h) => app.evaluate(async ({ BrowserWindow, screen }, s) => {
      const bw = BrowserWindow.getAllWindows()[0];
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
      return { k, got: [cw, ch] };
    }, { w, h });
    await view(W, H);
    await sleep(800);
    await dressRoutes(win);
    // the page may have read a job's detail before the routes were on (Home's lists): start clean
    await win.reload();
    await win.waitForLoadState("domcontentloaded");
    await win.waitForFunction(() => !!document.querySelector(".sidebar"), null, { timeout: 30000 });
    await sleep(1500);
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
      hdr,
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

const goto = async (win, dest) => {
  await win.evaluate((d) => document.querySelector(`.nav-item[data-nav="${d}"]`).click(), dest);
  await win.waitForFunction((d) => document.querySelector(`#view-${d}`)?.classList.contains("is-active"), dest, { timeout: 10000 }).catch(() => {});
  await sleep(500);
};
const closePrompt = (win) => win.evaluate(() => { const b = document.querySelector("#planPrompt"); if (b && !b.hidden) document.querySelector("#planPromptLater")?.click(); });
const openJob = async (win, i) => {
  await win.evaluate((i) => {
    const rows = [...document.querySelectorAll("#feedList .feed-row")];
    (rows.find((r) => r.dataset.sid.endsWith(":" + i)) || rows[i])?.click();
  }, i);
  await win.waitForFunction(() => !!document.querySelector("#feedDetail #fdMatch") && !/Loading/.test(document.querySelector("#fdJd")?.textContent || "Loading"), null, { timeout: 15000 }).catch(() => {});
  await sleep(500);
};
// Everything the checks read, in one pass.
const readBoard = (win) => win.evaluate(() => {
  const vis = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const bar = document.querySelector("#jobsFilters");
  const kids = [...bar.children].filter(vis);
  const tops = kids.map((k) => Math.round(k.getBoundingClientRect().top));
  const det = document.querySelector("#feedDetail");
  const pills = [...det.querySelectorAll(".fd-head .fd-pill")].filter(vis);
  const upper = [...det.querySelectorAll(".fd-head *, .fd-match *")].filter((el) => vis(el) && el.children.length === 0 && el.textContent.trim()
    && getComputedStyle(el).textTransform === "uppercase").map((el) => el.textContent.trim());
  const coloured = [...det.querySelectorAll(".fd-head .vbadge")].filter(vis).map((b) => b.textContent.trim());
  const head = document.querySelector("#feedHead");
  // the header, top to bottom: logo with two single lines inside its height, title, meta, pills
  const hd = (() => {
    const h = det.querySelector(".fd-head"); if (!h) return null;
    const logo = h.querySelector(".fd-headrow > *:first-child"), co = h.querySelector(".fd-coname"), sub = h.querySelector(".fd-cosub");
    const t = h.querySelector(".fd-title"), m = h.querySelector(".fd-metaline"), p = h.querySelector(".fd-pills");
    if (![logo, co, t, m, p].every(vis)) return { ok: false, why: "missing part" };
    const R = (e) => e.getBoundingClientRect(), L = R(logo);
    const lines = [co, sub].filter(vis);
    const oneLine = (e) => R(e).height < parseFloat(getComputedStyle(e).lineHeight || "20") * 1.6 && e.scrollWidth <= e.clientWidth + 1;
    const within = lines.every((e) => R(e).top >= L.top - 1 && R(e).bottom <= L.bottom + 1);
    const order = [L.bottom, R(t).top, R(t).bottom, R(m).top, R(m).bottom, R(p).top];
    return { ok: lines.length === 2 && lines.every(oneLine) && within && order.every((v, i) => !i || v >= order[i - 1] - 1),
             lines: lines.map((e) => e.textContent.trim()), within, order: order.map(Math.round) };
  })();
  // the list cards: company, title, place line, pay/posted line; one tag at most, no category pills
  const rows = [...document.querySelectorAll("#feedList .feed-row")].filter(vis).slice(0, 8).map((row) => ({
    sid: row.dataset.sid,
    co: row.querySelector(".fr-co-name")?.textContent.trim() || "",
    title: row.querySelector(".fr-role")?.textContent.trim() || "",
    place: row.querySelector(".fr-loc-t")?.textContent.trim() || "",
    facts: row.querySelector(".fr-facts:not(.fr-place) .fr-facts-t")?.textContent.trim() || "",
    tags: [...row.querySelectorAll(".vbadge")].map((b) => b.textContent.trim()),
    cats: row.querySelectorAll(".fr-tag").length,
    upper: [...row.querySelectorAll("*")].some((el) => getComputedStyle(el).textTransform === "uppercase" && el.textContent.trim()),
    isNew: !!row.querySelector(".fr-new"),
    active: row.classList.contains("is-active"),
    saved: !!row.querySelector(".fr-saved"),
    oneLine: [...row.querySelectorAll(".fr-co-name, .fr-facts-t")].every((e) => e.getBoundingClientRect().height < 24),
    cut: [...row.querySelectorAll(".fr-facts:not(.fr-place) .fr-facts-t")].some((e) => e.scrollWidth > e.clientWidth + 1),
  }));
  const fc = det.querySelector("#fdCompany");
  return {
    hd, rows,
    emptyBar: vis(fc) && !fc.innerText.trim(),
    rowOrder: kids.map((k) => k.id || k.className),
    oneRow: new Set(tops).size === 1,
    rail: vis(document.querySelector("#stratRail")),
    lock: vis(document.querySelector("#stratLocked")),
    side: vis(document.querySelector("#jobsNote .pv-side")) ? document.querySelector("#jobsNote .pv-side").innerText.trim() : "",
    main: det.querySelector(".fd-actions .btn-primary")?.innerText.trim() || "",
    pills: pills.map((p) => p.textContent.trim()),
    upper, coloured,
    meta: det.querySelector(".fd-metaline")?.innerText.trim() || "",
    tagPills: det.querySelectorAll(".fd-head .fr-tag").length,
    skills: det.querySelector(".fd-skills-n")?.innerText.trim() || "",
    chips: [...det.querySelectorAll(".fd-skill")].map((c) => [c.textContent.trim(), c.classList.contains("is-have") ? "have" : "miss"]),
    gapsLink: det.querySelector(".fd-match [data-upskill]")?.innerText.trim() || "",
    labelWall: /Nice-to-haves to weave in|Missing must-haves/.test(det.innerText),
    thin: (() => { const t = det.querySelector(".fd-skills-verdict"); return t ? { text: t.innerText.trim(), bg: getComputedStyle(t).backgroundColor, color: getComputedStyle(t).color } : null; })(),
    mine: det.querySelector(".fd-mine")?.innerText.replace(/\s+/g, " ").trim() || "",
    mineBeside: (() => { const m = det.querySelector(".fd-mine"), a = det.querySelector(".fd-actions"); return !!m && !!a && a.contains(m); })(),
    legend: vis(det.querySelector(".jd-legend")) ? det.querySelector(".jd-legend").innerText.replace(/\s+/g, " ").trim() : "",
    legendLines: (() => { const l = det.querySelector(".jd-legend"); if (!vis(l)) return 0; return l.getBoundingClientRect().height <= 22 ? 1 : 2; })(),
    marks: det.querySelectorAll("#fdJd mark.jd-have, #fdJd mark.jd-gap").length,
    tabs: head ? [...head.querySelectorAll("[role=tab]")].map((t) => [t.textContent.trim(), t.getAttribute("aria-selected")]) : [],
    sortInHead: !!head && head.contains(document.querySelector("#jfSort")),
    countInHead: !!head && head.contains(document.querySelector("#jobsNote")),
    filtersLabel: [...(document.querySelector("#jfMoreSummary")?.children || [])].filter(vis).map((x) => x.textContent.trim()).filter(Boolean).join(" "),
    saveLabel: document.querySelector("#jfSavesLabel")?.textContent.trim() || "",
    overflowX: document.documentElement.scrollWidth > innerWidth + 1,
  };
});
// Nothing inside the job card or the bar clipped or spilling past its box.
const readClip = (win) => win.evaluate(() => {
  const bad = [];
  const box = (el) => el.getBoundingClientRect();
  const det = document.querySelector("#feedDetail"), d = box(det);
  for (const el of det.querySelectorAll(".fd-head *, .fd-match *, .fd-actions *")) {
    const r = box(el);
    if (!r.width) continue;
    if (r.right > d.right + 1 || r.left < d.left - 1) bad.push((el.className || el.tagName) + " " + Math.round(r.left) + "-" + Math.round(r.right));
  }
  const bar = document.querySelector("#jobsFilters"), b = box(bar);
  for (const el of bar.children) { const r = box(el); if (r.width && r.right > b.right + 1) bad.push("bar:" + (el.id || el.className)); }
  for (const p of document.querySelectorAll("#feedDetail .fd-pill, #feedDetail .vbadge, #feedDetail .fd-skill")) {
    if (p.scrollWidth > p.clientWidth + 1 || box(p).height > 40) bad.push("pill:" + p.textContent.trim());
  }
  return bad.slice(0, 8);
});

async function boardShots(ctx, tag) {
  const { win, shot, theme, view } = ctx;
  for (const [zw, zh, z] of [[W, H, "100"], [W76, H76, "76"]]) {
    await view(zw, zh); await sleep(700);
    for (const t of ["light", "dark"]) {
      await theme(t); await sleep(350);
      await openJob(win, 0);
      await shot(`${tag}-jobs-${z}-${t}`, zw, zh);
      const clip = await readClip(win);
      check(`${tag} ${z}% ${t}: nothing clipped or spilling in the bar or the job card`, !clip.length, clip.join(", "));
      await openJob(win, 1);
      await shot(`${tag}-jobs-good-fit-${z}-${t}`, zw, zh);
      await win.evaluate(() => { document.querySelector("#jfMoreDD").open = true; });
      await sleep(300);
      await shot(`${tag}-filters-open-${z}-${t}`, zw, zh);
      await win.evaluate(() => { document.querySelector("#jfMoreDD").open = false; });
      if (tag === "paid") {
        await win.evaluate(() => { document.querySelector("#jfSavesDD").open = true; });
        await sleep(300);
        await shot(`${tag}-save-search-open-${z}-${t}`, zw, zh);
        await win.evaluate(() => { document.querySelector("#jfSavesDD").open = false; });
      }
    }
  }
  await view(W, H); await theme("light"); await sleep(500);
}

// Just the job card's header (logo down to the hairline, plus the buttons when they follow it), for
// side-by-side review. HEADER_ONLY=1 takes these and nothing else; it also runs against older code.
async function headerShots(ctx, tag) {
  const { app, win, theme, view } = ctx;
  for (const [zw, zh, z] of [[W, H, "100"], [W76, H76, "76"]]) {
    await view(zw, zh); await sleep(700);
    for (const t of ["light", "dark"]) {
      await theme(t); await sleep(350);
      for (const i of [1, 0]) {
        await openJob(win, i);
        const r = await win.evaluate(() => {
          const d = document.querySelector("#feedDetail"), h = d.querySelector(".fd-head");
          const nx = h.nextElementSibling;
          const end = nx && nx.classList.contains("fd-actions") ? nx : h;
          const a = d.getBoundingClientRect(), b = h.getBoundingClientRect(), e = end.getBoundingClientRect();
          return { x: a.left, y: Math.max(0, b.top - 16), w: a.width, h: e.bottom + 16 - Math.max(0, b.top - 16) };
        });
        fs.mkdirSync(SHOT_DIR, { recursive: true });
        const out = path.join(SHOT_DIR, `header-${tag}-job${i}-${z}-${t}.png`);
        const png = await app.evaluate(async ({ BrowserWindow }, r) => {
          const wc = BrowserWindow.getAllWindows()[0].webContents, k = wc.getZoomFactor();
          const img = await wc.capturePage({ x: Math.round(r.x * k), y: Math.round(r.y * k), width: Math.round(r.w * k), height: Math.round(r.h * k) });
          return img.toPNG().toString("base64");
        }, r);
        fs.writeFileSync(out, Buffer.from(png, "base64"));
        console.log("shot " + out);
      }
    }
  }
  await view(W, H); await theme("light"); await sleep(500);
}
if (process.env.HEADER_ONLY === "1") {
  B.mode = "paid";
  await withApp("header", async (ctx) => {
    await sleep(2500); await closePrompt(ctx.win);
    await goto(ctx.win, "jobs");
    await ctx.win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 0, null, { timeout: 30000 }).catch(() => {});
    await sleep(800);
    await headerShots(ctx, process.env.HEADER_TAG || "after");
  });
  try { fake.close(); } catch {}
  process.exit(results.some((r) => !r.pass) ? 1 : 0);
}

// ---- paid --------------------------------------------------------------------------------------------
B.mode = "paid";
await withApp("paid", async (ctx) => {
  const { win, hdr } = ctx;
  await sleep(2500); await closePrompt(win);
  // a saved search, the way Save this search stores one
  await fetch(BASE + "/api/strategies", { method: "POST", headers: { ...hdr, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Analyst roles in Boston", filters: { q: "analyst", loc: "Boston" }, is_default: false }) }).catch(() => null);
  await goto(win, "jobs");
  await win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 0, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  await openJob(win, 0);
  let b = await readBoard(win);
  check("paid: one filter row: search, Location, Sponsorship, Any time, Filters, then Save search",
    b.oneRow && JSON.stringify(b.rowOrder) === JSON.stringify(["jf-search", "jfLocation", "jfVisaDD", "jfDate", "jfMoreDD", "jfSavesDD"]), JSON.stringify(b.rowOrder));
  check("paid: no saved-searches row, no lock pill", !b.rail && !b.lock);
  check("paid: Filters shows no count with nothing on", !!b.filtersLabel && !/\d/.test(b.filtersLabel), b.filtersLabel);
  check("paid: the results header holds All | Saved, the count and the sort",
    JSON.stringify(b.tabs) === '[["All","true"],["Saved","false"]]' && b.sortInHead && b.countInHead, JSON.stringify(b.tabs));
  check("paid: at most 4 plain pills on the card, none in caps", b.pills.length >= 3 && b.pills.length <= 4 && !b.upper.length, JSON.stringify({ p: b.pills, up: b.upper }));
  check("paid: the sponsorship signal is the only coloured badge, in sentence case", b.coloured.length > 0 && b.coloured.some((t) => /STEM OPT/.test(t)), JSON.stringify(b.coloured));
  check("paid: the category sits in the grey meta line with the posted time, not in a pill",
    /Supply Chain & Logistics/.test(b.meta) && /ago|today/.test(b.meta) && b.tagPills === 0, b.meta);
  check("paid: the header: logo with company and one fact beside it (single lines, inside the logo's height), then title, meta, pills",
    !!b.hd && b.hd.ok, JSON.stringify(b.hd));
  check("paid: list cards: company, title, place line, pay and posted line, each one line",
    b.rows.length >= 5 && b.rows.every((x) => x.co && x.title && x.place && x.facts && x.oneLine && !x.cut), JSON.stringify(b.rows.slice(0, 3)));
  check("paid: list cards: no category pills, no caps, one sponsorship tag at most",
    b.rows.every((x) => !x.cats && !x.upper && x.tags.length <= 1) && b.rows.some((x) => x.tags.length === 1), JSON.stringify(b.rows.map((x) => x.tags)));
  check("paid: list cards: New only on jobs posted in the last day",
    b.rows.filter((x) => /:(0|1|2)$/.test(x.sid)).every((x) => x.isNew) && b.rows.filter((x) => !/:(0|1|2)$/.test(x.sid)).every((x) => !x.isNew),
    JSON.stringify(b.rows.map((x) => [x.sid.split(":").pop(), x.isNew, x.facts])));
  check("paid: list cards: the selected row is marked", b.rows.filter((x) => x.active).length === 1 && /:0$/.test(b.rows.find((x) => x.active)?.sid || ""));
  check("paid: list cards: the resume marker stays one quiet line on the company line",
    await win.evaluate(() => { const m = document.querySelector('#feedList .feed-row[data-sid$=":0"] .fr-top .fr-mark'); return !!m && m.getBoundingClientRect().height < 20; }));
  check("paid: no empty grey strip under the ad when there is no employer record", !b.emptyBar);
  check("paid: one compact skills block: 0 of 4 skills on your resume, chips, the gaps link",
    /\b0\b.*\b4\b/.test(b.skills) && b.chips.length === 4 && b.chips.every((c) => c[1] === "miss") && !!b.gapsLink && !b.labelWall,
    JSON.stringify({ s: b.skills, c: b.chips, l: b.gapsLink }));
  check("paid: Ad too short to score is quiet grey text, no pill",
    !!b.thin && !!b.thin.text && (b.thin.bg === "rgba(0, 0, 0, 0)" || b.thin.bg === "transparent"), JSON.stringify(b.thin));
  check("paid: prior activity is one short line beside the buttons, no keyword % or not sent yet",
    b.mineBeside && /2 days ago/.test(b.mine) && !/%/.test(b.mine), b.mine);
  check("paid: the legend shows only with highlights, as one line", b.marks > 0 ? (!!b.legend && b.legendLines <= 1) : !b.legend, JSON.stringify({ l: b.legend, n: b.marks, lines: b.legendLines }));
  check("paid: no sideways page scroll", !b.overflowX);
  // a good fit: on-resume chips and missing ones read differently
  await openJob(win, 1);
  b = await readBoard(win);
  check("paid: a good fit: 4 of 6 skills, on-resume and missing chips distinguishable, no Tailored line",
    /\b4\b.*\b6\b/.test(b.skills) && b.chips.filter((c) => c[1] === "have").length === 4 && b.chips.filter((c) => c[1] === "miss").length === 2 && !b.mine,
    JSON.stringify({ s: b.skills, c: b.chips, m: b.mine }));
  check("paid: with a filings record, the grey fact beside the logo is the employer's industry",
    !!b.hd && b.hd.ok && /Professional, Scientific/.test(b.hd.lines[1] || ""), JSON.stringify(b.hd));
  check("paid: the legend names both colours when both kinds are marked", /On your resume/.test(b.legend) && /not on your resume/i.test(b.legend), b.legend);
  check("paid: with a filings record the employer strip shows", !b.emptyBar && await win.evaluate(() => !!document.querySelector("#fdCompany .fd-company-h")));
  // Save on the job card marks its list card with the bookmark, and unsave clears it
  await win.evaluate(() => document.querySelector("#feedDetail [data-fd-save]")?.click()); await sleep(900);
  b = await readBoard(win);
  const savedOn = b.rows.find((x) => /:1$/.test(x.sid));
  await win.evaluate(() => document.querySelector("#feedDetail [data-fd-save]")?.click()); await sleep(900);
  const b2 = await readBoard(win);
  check("paid: Save marks the list card with the bookmark, and unsave clears it", !!savedOn && savedOn.saved && !b2.rows.find((x) => /:1$/.test(x.sid))?.saved,
    JSON.stringify({ on: savedOn && savedOn.saved }));
  // a job with no match (no profile reading): no legend of colours that are not there
  await openJob(win, 2);
  b = await readBoard(win);
  check("paid: no green/red legend without green/red marks", !/On your resume/.test(b.legend), b.legend);
  // Filters: the menu holds Work type, Pay, Entry-level, Ad offers sponsorship; the count follows
  await win.evaluate(() => { document.querySelector("#jfMoreDD").open = true; });
  await sleep(200);
  const menu = await win.evaluate(() => [...document.querySelectorAll("#jfMoreDD .jf-dd-panel select, #jfMoreDD .jf-dd-panel input")].map((x) => x.id));
  check("paid: the Filters menu holds work type, pay, Entry-level and Ad offers sponsorship",
    JSON.stringify(menu) === JSON.stringify(["jfRemote", "jfPay", "jfEntry", "jfSponsored"]), JSON.stringify(menu));
  const asked = [];
  win.on("request", (r) => { if (/\/api\/jobs\?/.test(r.url())) asked.push(r.url()); });
  await win.selectOption("#jfRemote", "remote"); await sleep(500);
  await win.click("#jfEntry"); await sleep(500);
  b = await readBoard(win);
  const last = asked[asked.length - 1] || "";
  check("paid: Filters 2 after two picks, and both reach the query", /\b2$/.test(b.filtersLabel) && /remote=remote/.test(last) && /level=entry/.test(last), b.filtersLabel + " " + last);
  await win.evaluate(() => { document.querySelector("#jfMoreDD").open = false; });
  // the sort on the header still sorts
  await win.selectOption("#jfSort", "pay"); await sleep(500);
  check("paid: the header's sort still sorts", /sort=pay/.test(asked[asked.length - 1] || ""), asked[asked.length - 1]);
  await win.selectOption("#jfSort", ""); await sleep(300);
  // clear them through the chips, as before
  await win.evaluate(() => document.querySelector('#activeFilters [data-clear="all"]')?.click()); await sleep(600);
  b = await readBoard(win);
  check("paid: Clear all clears the Filters count", !!b.filtersLabel && !/\d/.test(b.filtersLabel), b.filtersLabel);
  // Saved tab
  await win.click("#jfSaved"); await sleep(600);
  b = await readBoard(win);
  check("paid: the Saved tab is selected and asks for saved jobs", JSON.stringify(b.tabs) === '[["All","false"],["Saved","true"]]' && /saved=1/.test(asked[asked.length - 1] || ""), JSON.stringify(b.tabs));
  await win.click("#jfAll"); await sleep(600);
  b = await readBoard(win);
  check("paid: All goes back", JSON.stringify(b.tabs) === '[["All","true"],["Saved","false"]]' && !/saved=1/.test(asked[asked.length - 1] || ""), asked[asked.length - 1]);
  // Save search menu: Save this search, then the saved one; a click applies it
  await win.evaluate(() => { document.querySelector("#jfSavesDD").open = true; });
  await sleep(300);
  const sm = await win.evaluate(() => ({
    first: document.querySelector("#jfSavesDD #stratSaveBtn")?.innerText.trim(),
    items: [...document.querySelectorAll("#jfSavesDD #stratList [data-strat]")].map((x) => x.querySelector(".strat-item-name")?.textContent.trim()),
    del: document.querySelectorAll("#jfSavesDD #stratList [data-strat-del]").length }));
  check("paid: Save search opens Save this search plus the saved searches, each with a delete",
    !!sm.first && JSON.stringify(sm.items) === '["Analyst roles in Boston"]' && sm.del === 1, JSON.stringify(sm));
  await win.evaluate(() => document.querySelector("#jfSavesDD #stratList [data-strat]").click()); await sleep(800);
  const applied = await win.evaluate(() => ({ q: document.querySelector("#jfSearch").value, loc: document.querySelector("#jfLocation").value,
    open: document.querySelector("#jfSavesDD").open, label: document.querySelector("#jfSavesSummary").innerText.trim() }));
  check("paid: a saved search applies in one click and the menu closes", applied.q === "analyst" && applied.loc === "Boston" && !applied.open && /search=|q=analyst/.test(asked[asked.length - 1] || ""), JSON.stringify(applied));
  // Save this search: the name form inside the menu stores one
  await win.evaluate(() => { document.querySelector("#jfSavesDD").open = true; });
  await win.click("#stratSaveBtn"); await sleep(200);
  await win.fill("#stratName", "Second search");
  await win.press("#stratName", "Enter"); await sleep(900);
  const after = await win.evaluate(() => [...document.querySelectorAll("#stratList [data-strat] .strat-item-name")].map((x) => x.textContent.trim()));
  check("paid: Save this search stores a new one", after.includes("Second search"), JSON.stringify(after));
  // delete it from the menu
  await win.evaluate(() => { document.querySelector("#jfSavesDD").open = true; });
  await win.evaluate(() => { window.confirm = () => true; });
  await win.evaluate(() => { const it = [...document.querySelectorAll("#stratList [data-strat]")].find((x) => /Second search/.test(x.textContent)); it?.querySelector("[data-strat-del]")?.click(); });
  await sleep(900);
  const after2 = await win.evaluate(() => [...document.querySelectorAll("#stratList [data-strat] .strat-item-name")].map((x) => x.textContent.trim()));
  check("paid: delete on a saved search removes it", !after2.includes("Second search") && after2.includes("Analyst roles in Boston"), JSON.stringify(after2));
  await win.evaluate(() => { document.querySelector("#jfSavesDD").open = false; document.querySelector("#stratClear")?.click(); });
  await sleep(800);
  await boardShots(ctx, "paid");
  if (SHOTS) await headerShots(ctx, "after");
});

// ---- a cancelled plan (lapsed) -------------------------------------------------------------------------
B.mode = "paid_before";
await withApp("lapsed", async (ctx) => {
  const { win } = ctx;
  await win.waitForFunction(() => !document.querySelector("#planPrompt")?.hidden, null, { timeout: 20000 }).catch(() => {});
  await sleep(600); await closePrompt(win); await sleep(300);
  await goto(win, "jobs");
  await win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 0, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  await openJob(win, 0);
  const b = await readBoard(win);
  check("lapsed: the job's main button still says Renew to apply", b.main === "Renew to apply", b.main);
  check("lapsed: no empty grey strip under the ad", !b.emptyBar);
  check("lapsed: list cards keep one tag at most and no category pills", b.rows.length > 0 && b.rows.every((x) => !x.cats && x.tags.length <= 1));
  check("lapsed: no Renew plan link above the card and no alerts lock pill", !b.side && !b.lock && !b.rail, JSON.stringify({ side: b.side, lock: b.lock }));
  check("lapsed: no other plan prompt on the Jobs page", await win.evaluate(() => !/Renew plan|Renew to get daily alerts|come with a plan/.test(document.querySelector("#view-jobs").innerText)));
  check("lapsed: prior activity reads Tailored 2 days ago · Open, beside the buttons", b.mineBeside && /2 days ago/.test(b.mine) && (await win.evaluate(() => !!document.querySelector("#feedDetail .fd-mine [data-fd-open]"))), b.mine);
  check("lapsed: one filter row with Save search at its end", b.oneRow && b.rowOrder[b.rowOrder.length - 1] === "jfSavesDD", JSON.stringify(b.rowOrder));
  // Save search while locked leads to the plans (the plan prompt for alerts, Renew)
  await win.evaluate(() => document.querySelector("#jfSavesSummary").click());
  await sleep(500);
  const pp = await win.evaluate(() => ({ up: !document.querySelector("#planPrompt").hidden, h: document.querySelector("#planPromptH").textContent.trim(),
    go: document.querySelector("#planPromptGo").textContent.trim(), menu: document.querySelector("#jfSavesDD").open }));
  check("lapsed: Save search opens the plan prompt (Renew), not the menu", pp.up && /Renew/.test(pp.go) && !pp.menu, JSON.stringify(pp));
  await closePrompt(win); await sleep(300);
  await boardShots(ctx, "lapsed");
});

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) console.log("engine stderr tail:\n" + engineErr.slice(-1500));
try { fake.close(); } catch {}
process.exit(failed.length ? 1 : 0);

/* End-to-end check in the REAL Electron app (2026-12-09, second pass): the header's "Upgrade", the
 * profile menu's "Choose a plan", the bottom fade on Home and Jobs, and the right rail in the
 * sidebar's colours.
 *
 *   UF_PORT=57131 UF_BROKER=57132 UF_CDP=9251 SHOTS=1 SHOT_DIR=/tmp/shots node e2e-upgrade-fade-rail.mjs
 *
 *   1. an account that never could have a trial here (paid_before): "Upgrade" with a sparkle left
 *      of New Resume, the same height and top, a ghost (not the accent); "Plan ended" in one line
 *      under the avatar, in the nav labels' type
 *   2. Home's roles fade at the bottom mid-scroll and stop fading at the end
 *   3. Jobs: the page and the list fade while there is more; at the very end nothing fades the
 *      last card; the list's fade sits above its sticky pager
 *   4. the profile menu: its top line is the email alone, small and muted (no name, no plan, no
 *      box); "Upgrade plan" with a sparkle first and alone ("Manage plan" with a card on a plan),
 *      then My profile, Settings, Language, Help, then Sign out (Lock app only with a passcode).
 *      The plan word sits under the avatar per state: "Free trial", "Trial ended", "Plan ended",
 *      "Standard"; never "No plan" or "Free plan"
 *   5. a running trial: Upgrade shows, "Free trial" under the avatar
 *   6. the right rail has the left sidebar's background in light and dark
 *   7. at 76% zoom (2490x1556 CSS px) the header buttons still sit side by side
 *
 * Everything is local: a FAKE broker in this script (never the hosted one), the test model, a temp
 * data folder, its own Electron profile and its own ports (never 57010 / 9233 / 57000 / 9223).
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
const PORT = Number(process.env.UF_PORT || 57131);
const BPORT = Number(process.env.UF_BROKER || 57132);
const CDP = Number(process.env.UF_CDP || 9251);
const BASE = `http://127.0.0.1:${PORT}`;
const BROKER = `http://127.0.0.1:${BPORT}`;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), "sj-ufr-shots");
const TMP = process.env.UF_TMP || os.tmpdir();
const W = 1893, H = 1183;               // the owner's window, in CSS px
const W76 = 2490, H76 = 1556;           // the same window at 76% zoom
const EMAIL = "free.account@example.com";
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
  source_id: `greenhouse:fake-ufr:${i}`, source: "greenhouse", company: CO[i % 10], title: TI[(i * 3) % 10],
  location: ["New York, NY", "Austin, TX", "Seattle, WA", "Boston, MA", "Chicago, IL"][i % 5], remote: i % 3 ? "hybrid" : "remote",
  url: `${BROKER}/posting/${i}`, posted_at: today, first_seen: today + "T09:00:00Z",
  us: true, sponsor_relevant: true, salary: `$${110 + (i % 10) * 5},000 - $${140 + (i % 10) * 5},000`, tags: ["Engineering"],
  visa: [{ code: "H1B", label: "H-1B" }], jd_text: `About the role at ${CO[i % 10]}. We sponsor H-1B visas.`,
});
const previewRows = Array.from({ length: 10 }, (_, i) => row(i));
const allRows = Array.from({ length: 30 }, (_, i) => row(i));
// mode: "paid_before", "ended" (time), "active" (a running trial) or "paid"; feedDown stays false here
const B = { mode: "ended", feedDown: false };
const json = (res, status, obj) => { const b = Buffer.from(JSON.stringify(obj)); res.writeHead(status, { "content-type": "application/json", "content-length": b.length }); res.end(b); };
const usage = () => {
  const now = Math.floor(Date.now() / 1000);
  if (B.mode === "paid") {
    return { plan: "standard_monthly", tier: "standard_monthly", access: "paid", packages_left: 40, interviews_left: 4, pass_until: now + 20 * 86400,
             trial: { state: "ended", ended_reason: "time" } };
  }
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
  const trial = B.mode === "active" || B.mode === "paid";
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
  const DATA = fs.mkdtempSync(path.join(TMP, `sj-ufr-${label}-`));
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
      // A close crop (CSS px rect) at the window's real pixels, to read small type.
      crop: async (name, r) => {
        if (!SHOTS) return;
        fs.mkdirSync(SHOT_DIR, { recursive: true });
        const css = await win.evaluate(() => window.innerWidth);
        const out = path.join(SHOT_DIR, `${name}.png`);
        const png = await app.evaluate(async ({ BrowserWindow }, a) => {
          const img = await BrowserWindow.getAllWindows()[0].webContents.capturePage();
          const k = img.getSize().width / a.css;
          return img.crop({ x: Math.round(a.r.x * k), y: Math.round(a.r.y * k), width: Math.round(a.r.w * k), height: Math.round(a.r.h * k) })
            .toPNG().toString("base64");
        }, { css, r });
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

const goHome = async (win) => {
  await win.evaluate(() => document.querySelector('.nav-item[data-nav="dashboard"]').click());
  await win.waitForFunction(() => document.querySelector("#view-dashboard")?.classList.contains("is-active"), null, { timeout: 10000 }).catch(() => {});
  await sleep(500);
};

const goto = async (win, dest) => {
  await win.evaluate((d) => document.querySelector(`.nav-item[data-nav="${d}"]`).click(), dest);
  await win.waitForFunction((d) => document.querySelector(`#view-${d}`)?.classList.contains("is-active"), dest, { timeout: 10000 }).catch(() => {});
  await sleep(700);
};
const header = (win) => win.evaluate(() => {
  const u = document.querySelector("#homeUpgrade"), n = document.querySelector("#newCvBtn");
  const a = u.getBoundingClientRect(), b = n.getBoundingClientRect();
  const cs = getComputedStyle(u), ns = getComputedStyle(n);
  return { up: !u.hidden && a.width > 0, text: u.innerText.trim(), dTop: Math.round(a.top - b.top), dH: Math.round(a.height - b.height),
           gap: Math.round(b.left - a.right), oneLine: u.scrollWidth <= u.clientWidth + 1 && a.height < 44,
           ghost: cs.backgroundColor !== ns.backgroundColor && u.classList.contains("btn-ghost"),
           spark: (() => { const sv = u.querySelector("svg.ic-spark"); if (!sv) return null; const r = sv.getBoundingClientRect();
             return { w: Math.round(r.width), before: r.right <= u.querySelector("span").getBoundingClientRect().left, color: getComputedStyle(sv).color,
                      ink: getComputedStyle(u).color }; })(),
           avatarTip: document.querySelector("#acctBtn").title };
});
// The plan word under the avatar, measured against a nav label of the same rail.
const label = (win) => win.evaluate(() => {
  const l = document.querySelector("#acctPlan"), ava = document.querySelector("#acctAva");
  const nav = document.querySelector('.nav-item:not(.is-active) .nav-label');
  const ls = getComputedStyle(l), ns = getComputedStyle(nav);
  const r = l.getBoundingClientRect(), a = ava.getBoundingClientRect(), side = document.querySelector(".sidebar").getBoundingClientRect();
  return { text: l.hidden ? "" : l.innerText.trim(), shown: !l.hidden && r.width > 0,
           under: r.top >= a.bottom, centred: Math.abs((r.left + r.right) / 2 - (a.left + a.right) / 2) <= 2,
           oneLine: l.scrollWidth <= l.clientWidth + 1 && r.height <= parseFloat(ls.lineHeight) + 1,
           inside: r.left >= side.left && r.right <= side.right,
           same: ls.fontSize === ns.fontSize && ls.fontWeight === ns.fontWeight && ls.color === ns.color && ls.fontFamily === ns.fontFamily,
           font: [ls.fontSize, ls.fontWeight, ls.color].join(" "), nav: [ns.fontSize, ns.fontWeight, ns.color].join(" "),
           tip: document.querySelector("#acctBtn").title };
});
const rail = (win) => win.evaluate(() => {
  const r = getComputedStyle(document.querySelector(".panel-rail")), s = getComputedStyle(document.querySelector(".sidebar"));
  return { same: r.backgroundColor === s.backgroundColor, rail: r.backgroundColor, side: s.backgroundColor, edge: r.borderLeftColor };
});
const fadeOf = (win, sel) => win.evaluate((sel) => {
  const el = document.querySelector(sel);
  return { more: el.classList.contains("fade-more"), mask: getComputedStyle(el).webkitMaskImage || getComputedStyle(el).maskImage,
           foot: el.style.getPropertyValue("--fade-foot"), atEnd: el.scrollHeight - el.clientHeight - el.scrollTop <= 2 };
}, sel);
const scrollTo = (win, sel, y) => win.evaluate(([sel, y]) => { const el = document.querySelector(sel); el.scrollTop = y === "end" ? el.scrollHeight : y; }, [sel, y]);
const menu = (win) => win.evaluate(() => {
  const m = document.querySelector("#acctMenu");
  const items = [...m.querySelectorAll(".acct-menu-item")].filter((x) => x.getClientRects().length).map((x) => x.innerText.trim());
  const seps = [...m.querySelectorAll(".acct-menu-sep")].filter((x) => x.getClientRects().length).length;
  const em = document.querySelector("#acctMenuEmail"), es = getComputedStyle(em);
  // what sits above the first item: only the email line
  const top = [];
  for (const c of m.children) { if (c.classList.contains("acct-menu-item")) break; if (c.getClientRects().length) top.push(c.innerText.trim()); }
  const up = document.querySelector("#menuUpgrade");
  const ic = [...up.querySelectorAll("svg")].filter((x) => x.getClientRects().length).map((x) => x.getAttribute("class"));
  return { open: !m.hidden, first: items[0], items, seps, top,
           email: em.hidden ? "" : em.textContent.trim(), emailSize: es.fontSize, emailWeight: es.fontWeight,
           emailMuted: es.color === getComputedStyle(document.querySelector(".nav-item:not(.is-active) .nav-label")).color,
           icon: ic, lock: !document.querySelector("#menuLock").hidden, photoItem: /photo/i.test(m.innerText),
           planWords: /trial|ended|resumes left|Standard|Student/i.test(top.join(" ")),
           noPlan: /\b(No plan|Free plan)\b/i.test(document.body.innerText + m.textContent) };
});
const both = async (theme, shot, name, w, h) => {
  for (const t of ["light", "dark"]) { await theme(t); await sleep(350); await shot(`${name}-${t}`, w, h); }
};

B.mode = "paid_before";
await withApp("ufr", async ({ win, shot, crop, theme, view, reload }) => {
  await goHome(win);
  await win.waitForFunction(() => document.querySelectorAll("#homeToday .today-card").length > 0, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  // 1. the header
  let h = await header(win);
  check("free: Upgrade left of New Resume, same top and height, a ghost", h.up && h.text === "Upgrade" && h.dTop === 0 && Math.abs(h.dH) <= 1
    && h.gap >= 8 && h.gap <= 12 && h.oneLine && h.ghost, JSON.stringify(h));
  check("Upgrade: a sparkle before the word, softly tinted", h.spark && h.spark.w === 14 && h.spark.before && h.spark.color !== h.spark.ink, JSON.stringify(h.spark));
  let lb = await label(win);
  check("had a plan: Plan ended under the avatar, one line, the nav labels' type; the tooltip is the email",
    lb.shown && lb.text === "Plan ended" && lb.under && lb.centred && lb.oneLine && lb.inside && lb.same && lb.tip === EMAIL, JSON.stringify(lb));
  // 6. the rail
  for (const t of ["light", "dark"]) {
    await theme(t); await sleep(250);
    const r = await rail(win);
    check(`rail (${t}): the left sidebar's background`, r.same, JSON.stringify(r));
  }
  // 2. Home's fade, mid-scroll and at the end
  await scrollTo(win, ".home-roles-scroll", 260); await sleep(400);
  let f = await fadeOf(win, ".home-roles-scroll");
  check("Home mid-scroll: the roles fade at the bottom", f.more && /gradient/.test(f.mask), JSON.stringify(f));
  await both(theme, shot, "1-home-free-midscroll");
  await scrollTo(win, ".home-roles-scroll", "end"); await sleep(400);
  f = await fadeOf(win, ".home-roles-scroll");
  check("Home at the end: no bottom fade", !f.more && f.atEnd, JSON.stringify(f));
  await scrollTo(win, ".home-roles-scroll", 0);
  // 4. the menu: the email alone on top, small and muted
  await win.click("#acctBtn"); await sleep(500);
  let m = await menu(win);
  check("menu top line: only the email, small, muted, not bold", JSON.stringify(m.top) === JSON.stringify([EMAIL]) && m.email === EMAIL
    && parseFloat(m.emailSize) <= 12 && Number(m.emailWeight) < 600 && m.emailMuted, JSON.stringify(m));
  await win.keyboard.press("Escape"); await win.evaluate(() => { document.body.click(); document.activeElement?.blur(); }); await sleep(300);
  // with a name saved, the top line is still the email alone
  const saved = await win.evaluate(() => fetch("/api/profile/identity", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Ama Mensah", email: "free.account@example.com" }) }).then((r) => r.status));
  await reload(); await goHome(win);
  await win.click("#acctBtn"); await sleep(500);
  m = await menu(win);
  check("with a name: the top line is still the email alone", saved === 200 && JSON.stringify(m.top) === JSON.stringify([EMAIL]), JSON.stringify({ saved, top: m.top }));
  check("free: six items in three groups, Upgrade plan first and alone, no photo, no Lock app without a passcode",
    m.open && JSON.stringify(m.items) === JSON.stringify(["Upgrade plan", "My profile", "Settings", "Language", "Help", "Sign out"]) && m.seps === 2 && !m.lock && !m.photoItem, JSON.stringify(m));
  check("had a plan: Upgrade plan with a sparkle, no plan words in the menu",
    JSON.stringify(m.icon) === JSON.stringify(["ic-spark"]) && !m.planWords && !m.noPlan, JSON.stringify(m));
  await both(theme, shot, "4-avatar-menu");
  await theme("light"); await sleep(300); await shot("4c-menu-plan-ended-light");
  await win.keyboard.press("Escape"); await win.evaluate(() => { document.body.click(); document.activeElement?.blur(); }); await sleep(300);
  // 7. 76% zoom
  await view(W76, H76); await sleep(900);
  h = await header(win);
  check("76%: Upgrade and New Resume side by side, one line, aligned", h.up && h.dTop === 0 && Math.abs(h.dH) <= 1 && h.gap >= 8 && h.oneLine, JSON.stringify(h));
  lb = await label(win);
  check("76%: the plan word still one line under the avatar", lb.shown && lb.oneLine && lb.under && lb.inside, JSON.stringify(lb));
  // every language's plan words fit the rail on one line (measured in the label's own font)
  const fits = await win.evaluate(async () => {
    const l = document.querySelector("#acctPlan"), cs = getComputedStyle(l);
    const room = document.querySelector("#acctBtn").clientWidth - 4;
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const keys = ["rail.trial", "rail.trialEnded", "rail.planEnded", "rail.standard", "rail.student", "rail.jobHunt", "rail.season"];
    let widest = { w: 0 }; const over = [];
    for (const lang of ["en", "de", "es", "fr", "pt"]) {
      const d = await fetch(`/static/locales/${lang}.json`).then((r) => r.json());
      for (const k of keys) { const w = Math.ceil(ctx.measureText(d[k]).width); if (w > widest.w) widest = { w, lang, word: d[k] }; if (w > room) over.push(`${lang}:${d[k]}`); }
    }
    return { room, widest, over };
  });
  check("76%: every language's plan word fits the rail", fits.over.length === 0, JSON.stringify(fits));
  await win.mouse.move(900, 500); await sleep(300);
  const foot = await win.evaluate(() => { const r = document.querySelector(".sidebar-foot").getBoundingClientRect();
    return { x: 0, y: Math.max(0, Math.round(r.top - 140)), w: 300, h: Math.round(window.innerHeight - Math.max(0, r.top - 140)) }; });
  for (const t of ["light", "dark"]) { await theme(t); await sleep(300); await crop(`6b-sidebar-bottom-zoom76-${t}`, foot); }
  await scrollTo(win, ".home-roles-scroll", 260); await sleep(400);
  await theme("light"); await sleep(300); await shot("6-home-free-zoom76-light", W76, H76);
  await scrollTo(win, ".home-roles-scroll", 0);
  await view(W, H); await sleep(700);
  // 3. Jobs
  await goto(win, "jobs");
  await win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 3, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  await scrollTo(win, "#view-jobs", 120); await scrollTo(win, "#feedList", 300); await sleep(400);
  const pv = await fadeOf(win, "#view-jobs"), lv = await fadeOf(win, "#feedList");
  check("Jobs mid-scroll: the page and the list fade", pv.more && lv.more, JSON.stringify({ pv, lv }));
  await both(theme, shot, "2-jobs-free-midscroll");
  await scrollTo(win, "#view-jobs", "end"); await scrollTo(win, "#feedList", "end"); await sleep(400);
  const pe = await fadeOf(win, "#view-jobs"), le = await fadeOf(win, "#feedList");
  check("Jobs at the very end: nothing fades the last card", !pe.more && !le.more && pe.atEnd && le.atEnd && le.mask === "none", JSON.stringify({ pe, le }));
  await both(theme, shot, "3-jobs-free-end");

  // 5. a running trial
  B.mode = "active";
  await reload();
  await goHome(win);
  await win.waitForFunction(() => document.querySelectorAll("#homeToday .today-card").length > 0, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  h = await header(win);
  check("trial: Upgrade shows during a running trial", h.up && h.text === "Upgrade" && h.dTop === 0, JSON.stringify(h));
  lb = await label(win);
  check("trial: Free trial under the avatar, one line", lb.text === "Free trial" && lb.oneLine && lb.same, JSON.stringify(lb));
  await scrollTo(win, ".home-roles-scroll", 260); await sleep(400);
  await both(theme, shot, "5-home-trial");
  await win.click("#acctBtn"); await sleep(500);
  m = await menu(win);
  check("trial: Upgrade plan first, the menu top is the email alone", m.first === "Upgrade plan" && JSON.stringify(m.top) === JSON.stringify([EMAIL])
    && !m.planWords, JSON.stringify(m));
  await both(theme, shot, "5b-avatar-menu-trial");
  await win.keyboard.press("Escape"); await win.evaluate(() => { document.body.click(); document.activeElement?.blur(); }); await sleep(300);
  await goto(win, "jobs");
  await win.waitForFunction(() => document.querySelectorAll("#feedList .feed-row").length > 10, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  await scrollTo(win, "#view-jobs", "end"); await scrollTo(win, "#feedList", 900); await sleep(400);
  const lt = await fadeOf(win, "#feedList");
  const pagerH = await win.evaluate(() => document.querySelector("#feedList > .feed-pager")?.offsetHeight || 0);
  check("trial Jobs: the list's fade sits above its sticky pager", lt.more && pagerH > 0 && lt.foot === pagerH + "px", JSON.stringify({ lt, pagerH }));
  await both(theme, shot, "2b-jobs-trial-midscroll-pager");
  await scrollTo(win, "#feedList", "end"); await sleep(400);
  const lte = await fadeOf(win, "#feedList");
  check("trial Jobs at the end: no fade", !lte.more && lte.atEnd, JSON.stringify(lte));
  await both(theme, shot, "3b-jobs-trial-end");

  // a trial that ran out: "Trial ended", Choose a plan first
  B.mode = "ended";
  await reload();
  await win.evaluate(() => document.querySelector("#planPromptLater")?.click());
  await goHome(win);
  await win.click("#acctBtn"); await sleep(500);
  m = await menu(win);
  lb = await label(win);
  check("trial over: Trial ended under the avatar; Upgrade plan first, the email alone on top",
    lb.text === "Trial ended" && lb.oneLine && m.first === "Upgrade plan" && JSON.stringify(m.top) === JSON.stringify([EMAIL]) && !m.noPlan, JSON.stringify({ lb, m }));
  await theme("light"); await sleep(300); await shot("4b-menu-trial-ended-light");
  await win.keyboard.press("Escape"); await win.evaluate(() => { document.body.click(); document.activeElement?.blur(); }); await sleep(300);

  // a plan: no Upgrade, "Your plan" back after My profile
  B.mode = "paid";
  await reload();
  await goHome(win);
  h = await header(win);
  await win.click("#acctBtn"); await sleep(500);
  m = await menu(win);
  lb = await label(win);
  check("plan: no Upgrade; Standard under the avatar; Manage plan with a card first; the email alone on top",
    !h.up && lb.text === "Standard" && lb.oneLine && m.first === "Manage plan" && JSON.stringify(m.icon) === JSON.stringify(["ic-manage"])
    && m.items.length === 6 && m.seps === 2 && JSON.stringify(m.top) === JSON.stringify([EMAIL]), JSON.stringify({ up: h.up, lb, m }));
  await theme("light"); await sleep(300); await shot("4d-menu-paid-plan-light");
  await theme("dark"); await sleep(300); await shot("4d-menu-paid-plan-dark");
  await win.keyboard.press("Escape"); await win.evaluate(() => { document.body.click(); document.activeElement?.blur(); }); await sleep(300);
  await both(theme, shot, "8-home-paid");
  await win.keyboard.press("Escape"); await win.evaluate(() => { document.body.click(); document.activeElement?.blur(); }); await sleep(300);
  // My profile: the photo is changed there
  await win.evaluate(() => document.querySelector("#acctBtn").click()); await sleep(300);
  await win.click("#menuProfile"); await sleep(1200);
  const ph = await win.evaluate(() => { const b = document.querySelector("#memPhoto"); const r = b?.getBoundingClientRect();
    return { up: !!b && r.width > 0, text: b?.innerText.trim(), input: !!document.querySelector("#view-profile #acctPhotoFile") }; });
  check("My profile: a Change photo action with the picture", ph.up && ph.text === "Change photo" && ph.input, JSON.stringify(ph));
  await shot("7-my-profile-photo-light");
});

try { fake.close(); } catch {}
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) console.log("ENGINE STDERR (tail):\n" + engineErr.slice(-1500));
process.exit(failed.length ? 1 : 0);

/* End-to-end check in the REAL Electron app (2026-12-09, second pass): the header's "Upgrade", the
 * profile menu's "Choose a plan", the bottom fade on Home and Jobs, and the right rail in the
 * sidebar's colours.
 *
 *   UF_PORT=57131 UF_BROKER=57132 UF_CDP=9251 SHOTS=1 SHOT_DIR=/tmp/shots node e2e-upgrade-fade-rail.mjs
 *
 *   1. an account that had a plan (paid_before, "Subscription cancelled" since 2026-12-09): "Renew"
 *      (just the word) in New Resume's place, the same height and top
 *   2. Home's roles fade at the bottom mid-scroll and stop fading at the end
 *   3. Jobs: the page and the list fade while there is more; at the very end nothing fades the
 *      last card; the list's fade sits above its sticky pager
 *   4. under the avatar: the first name in the nav labels' type, one line ("Account" without a
 *      name), updated the moment My profile saves it. A long name fades at its right edge and
 *      scrolls once on hover or focus (not under reduced motion). The tooltip is the full name.
 *   5. the menu's account card: the picture (the photo, else the person icon, as in the sidebar), the email (13px, ink), the plan (12px, muted) per
 *      state ("Free trial", "Trial ended", "Subscription cancelled", "Standard plan", none before any trial);
 *      items: Upgrade plan (up arrow), Renew plan (circular arrow) or Manage plan (card), My profile, Settings, Language, Help,
 *      Sign out (Lock app only with a passcode)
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
// mode: "paid_before", "ended" (time), "active" (a running trial), "paid" or "never" (no trial yet)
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
  if (B.mode === "never") {
    return { plan: "free", tier: "free", access: "preview", preview_size: 10, packages_left: 0, trial: { state: "none" } };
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
        // a hover-scrolled name has settled before a still (the menu is opened by a click)
        await win.waitForFunction(() => !document.querySelector("#acctRailNameIn")?.getAnimations().length, null, { timeout: 8000 }).catch(() => {});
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
// Save the name the way a person does: My profile, Name, Edit, Save. The sidebar must follow at once.
const saveName = async (win, name) => {
  await win.evaluate(() => document.querySelector("#menuProfile").click());
  await win.waitForSelector("#view-profile.is-active #memAboutRows", { timeout: 15000 }); await sleep(800);
  const has = await win.evaluate(() => !!document.querySelector('[data-id="contact:name"] [data-mem="edit"]'));
  const row = has ? '[data-id="contact:name"]' : '[data-id="add-contact"]';
  if (has) await win.evaluate(() => document.querySelector('[data-id="contact:name"] [data-mem="edit"]').click());
  else await win.evaluate(() => document.querySelector("#memAboutAdd").click());   // the first name: "Add" a detail
  await win.waitForSelector(`${row} [data-mem-in]`, { timeout: 5000 });
  if (!has) await win.selectOption(`${row} [data-mem-field]`, "name");
  await win.fill(`${row} [data-mem-in]`, name);
  await win.evaluate((r) => document.querySelector(`${r} [data-mem="save"], ${r} [data-mem="add-save"]`).click(), row);
  await win.waitForFunction((n) => document.querySelector("#acctBtn").title === n, name, { timeout: 8000 }).catch(() => {});
  await goHome(win);
};
// The top-right header: ONE button, never two. "Upgrade" (filled, the plain word) in New Resume's
// exact place without a paid plan; "+ New Resume" on one.
const header = (win) => win.evaluate(() => {
  const u = document.querySelector("#homeUpgrade"), n = document.querySelector("#newCvBtn");
  const acts = document.querySelector(".home-head-acts");
  const shownEls = [...acts.querySelectorAll("button")].filter((b) => !b.hidden && b.getBoundingClientRect().width > 0);
  const vis = shownEls[0];
  // where New Resume sits (measured even while it is swapped out)
  const wasHidden = n.hidden; n.hidden = false; u.hidden = true;
  const nr = n.getBoundingClientRect(), ns = getComputedStyle(n), nBg = ns.backgroundColor;
  n.hidden = wasHidden; u.hidden = vis !== u;
  const r = vis ? vis.getBoundingClientRect() : null, vs = vis ? getComputedStyle(vis) : null;
  return { count: shownEls.length, which: vis ? vis.id : "", text: vis ? vis.innerText.trim() : "",
           up: !!vis && vis === u, icons: vis ? vis.querySelectorAll("svg").length : -1,
           filled: !!vis && vs.backgroundColor === nBg && vis.classList.contains("btn-primary"),
           sameSpot: !!r && Math.round(r.right) === Math.round(nr.right) && Math.round(r.top) === Math.round(nr.top) && Math.abs(r.height - nr.height) <= 1,
           oneLine: !!vis && vis.scrollWidth <= vis.clientWidth + 1 && r.height < 44,
           avatarTip: document.querySelector("#acctBtn").title };
});
// Without a paid plan a new resume still starts from Home's paste box and the Resumes templates.
const newResumeDoors = async (win) => {
  const home = await win.evaluate(() => { const t = document.querySelector("#view-dashboard textarea"), b = [...document.querySelectorAll("#view-dashboard button")].find((x) => /Start tailoring/.test(x.innerText));
    return !!t && t.getBoundingClientRect().width > 0 && !!b && b.getBoundingClientRect().width > 0; });
  await goto(win, "cvs");
  await win.waitForFunction(() => document.querySelectorAll("#cvsTplStrip > *").length > 0, null, { timeout: 15000 }).catch(() => {});
  const cvs = await win.evaluate(() => ({ tpls: document.querySelectorAll("#cvsTplStrip > *").length,
    more: document.querySelector("#cvsMoreTpl")?.getBoundingClientRect().width > 0 }));
  // "More templates" opens the template picker, the same place New Resume opens
  await win.evaluate(() => document.querySelector("#cvsMoreTpl").click()); await sleep(900);
  const picker = await win.evaluate(() => { const v = document.querySelector(".view.is-active"); return v ? v.id : ""; });
  await goHome(win);
  return { home, ...cvs, picker };
};
// The first name under the avatar, measured against a nav label of the same rail.
const label = (win) => win.evaluate(() => {
  const l = document.querySelector("#acctRailName"), inn = document.querySelector("#acctRailNameIn"), ava = document.querySelector("#acctAva");
  const nav = document.querySelector('.nav-item:not(.is-active) .nav-label');
  const ls = getComputedStyle(l), ns = getComputedStyle(nav), is = getComputedStyle(inn);
  const r = l.getBoundingClientRect(), a = ava.getBoundingClientRect(), side = document.querySelector(".sidebar").getBoundingClientRect();
  const ir = inn.getBoundingClientRect();
  const tx = is.transform === "none" ? 0 : new DOMMatrix(is.transform).m41;
  return { text: inn.textContent.trim(), shown: r.width > 0,
           under: r.top >= a.bottom, centred: Math.abs((ir.left + ir.right) / 2 - (a.left + a.right) / 2) <= 2,
           oneLine: r.height <= parseFloat(ls.lineHeight) + 1, inside: r.left >= side.left && r.right <= side.right,
           same: ls.fontSize === ns.fontSize && ls.fontWeight === ns.fontWeight && ls.color === ns.color && ls.fontFamily === ns.fontFamily,
           long: l.classList.contains("is-long"), moving: l.classList.contains("is-moving"),
           mask: ls.webkitMaskImage || ls.maskImage, ellipsis: ls.textOverflow === "ellipsis",
           tx: Math.round(tx), room: l.clientWidth, width: inn.offsetWidth, anims: inn.getAnimations().length,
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
  const card = document.querySelector("#acctMenuCard"), em = document.querySelector("#acctMenuEmail"), pl = document.querySelector("#acctPlan");
  const ava = card.querySelector(".acct-menu-ava"), es = getComputedStyle(em), ps = getComputedStyle(pl);
  const probe = (v) => { const d = document.createElement("span"); d.style.color = `var(${v})`; m.appendChild(d); const c = getComputedStyle(d).color; d.remove(); return c; };
  // what sits above the first item: only the card
  const top = [];
  for (const c of m.children) { if (c.classList.contains("acct-menu-item")) break; if (c.getClientRects().length) top.push(c.id || c.className); }
  const up = document.querySelector("#menuUpgrade");
  const ic = [...up.querySelectorAll("svg")].filter((x) => x.getClientRects().length).map((x) => x.getAttribute("class"));
  return { open: !m.hidden, first: items[0], items, seps, top,
           email: em.textContent.trim(), emailFont: [es.fontSize, es.fontWeight].join(" "), emailInk: es.color === probe("--ink"),
           plan: pl.hidden ? "" : pl.textContent.trim(), planFont: ps.fontSize, planMuted: ps.color === probe("--muted"),
           ava: Math.round(ava.getBoundingClientRect().width), 
           cardText: card.innerText.split("\n").map((x) => x.trim()).filter(Boolean),
           icon: ic, lock: !document.querySelector("#menuLock").hidden, photoItem: /photo/i.test(m.innerText),
           noPlan: /\b(No plan|Free plan)\b/i.test(document.body.innerText + m.textContent) };
});
// What each avatar shows (sidebar, menu card): "photo" or "icon" (never a letter). They must match.
const avas = (win) => win.evaluate(() => ["#acctAva", ".acct-menu-ava"].map((sel) => {
  const a = document.querySelector(sel), img = a.querySelector("img.acct-photo"), svg = a.querySelector(".acct-ph");
  const shown = (el) => !!el && !el.hidden && getComputedStyle(el).display !== "none";
  const letters = [...a.querySelectorAll("*")].some((el) => el.children.length === 0 && /\S/.test(el.textContent) && shown(el));
  return [shown(img) && "photo", shown(svg) && "icon", letters && "letter"].filter(Boolean).join("+");
}));
const closeMenu = async (win) => { await win.keyboard.press("Escape"); await win.evaluate(() => { document.body.click(); document.activeElement?.blur(); }); await sleep(300); };
// the card is the picture, the email over the plan line, nothing else
const cardOk = (m, plan) => JSON.stringify(m.top) === JSON.stringify(["acctMenuCard"]) && m.email === EMAIL && m.emailFont === "13px 400" && m.emailInk
  && m.plan === plan && (!plan || (m.planFont === "12px" && m.planMuted)) && m.ava === 36
  && JSON.stringify(m.cardText) === JSON.stringify([EMAIL, plan].filter(Boolean));
const both = async (theme, shot, name, w, h) => {
  for (const t of ["light", "dark"]) { await theme(t); await sleep(350); await shot(`${name}-${t}`, w, h); }
};

B.mode = "paid_before";
await withApp("ufr", async ({ app, win, shot, crop, theme, view, reload }) => {
  // a cancelled plan's once-only dialog comes up first (2026-12-09): Not now
  await win.waitForFunction(() => !document.querySelector("#planPrompt")?.hidden, null, { timeout: 20000 }).catch(() => {});
  await win.evaluate(() => document.querySelector("#planPromptLater")?.click());
  await goHome(win);
  await win.waitForFunction(() => document.querySelectorAll("#homeToday .today-card").length > 0, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  // 1. the header
  let h = await header(win);
  check("cancelled: ONE button, Renew, filled, the plain word, in New Resume's place", h.count === 1 && h.up && h.text === "Renew"
    && h.icons === 0 && h.filled && h.sameSpot && h.oneLine, JSON.stringify(h));
  let av = await avas(win);
  check("no name, no photo: the person icon in both avatars", JSON.stringify(av) === JSON.stringify(["icon", "icon"]), JSON.stringify(av));
  let lb = await label(win);
  check("no name yet: Account under the avatar, one line, the nav labels' type; the tooltip is the email",
    lb.shown && lb.text === "Account" && !lb.long && lb.under && lb.centred && lb.oneLine && lb.inside && lb.same && lb.tip === EMAIL, JSON.stringify(lb));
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
  // 5. the menu's card: the email, then "Subscription cancelled"
  await win.click("#acctBtn"); await sleep(500);
  let m = await menu(win);
  check("had a plan: the card is the picture, the email (13px ink) and Subscription cancelled (12px muted)", cardOk(m, "Subscription cancelled"), JSON.stringify(m));
  check("cancelled: six items in three groups, Renew plan first and alone, no photo, no Lock app without a passcode",
    m.open && JSON.stringify(m.items) === JSON.stringify(["Renew plan", "My profile", "Settings", "Language", "Help", "Sign out"]) && m.seps === 2 && !m.lock && !m.photoItem, JSON.stringify(m));
  check("Renew plan has the neutral circular arrow; never No plan or Free plan", JSON.stringify(m.icon) === JSON.stringify(["ic-renew"]) && !m.noPlan, JSON.stringify(m.icon));
  await theme("light"); await sleep(300); await shot("4c-menu-cancelled-light");
  await closeMenu(win);

  // 4. the first name: saved on My profile, it shows at once (no reload)
  const rest = await win.evaluate(() => { const r = document.querySelector(".sidebar-foot").getBoundingClientRect();
    return { x: 0, y: Math.max(0, Math.round(r.top - 120)), w: 240, h: Math.round(window.innerHeight - Math.max(0, r.top - 120)) }; });
  await saveName(win, "Kofi Mensah");
  await win.mouse.move(900, 500); await sleep(400);
  lb = await label(win);
  check("short name: Kofi under the avatar, centred, no fade; the tooltip is the full name",
    lb.text === "Kofi" && !lb.long && lb.centred && lb.oneLine && lb.same && /none/.test(lb.mask) && lb.tip === "Kofi Mensah", JSON.stringify(lb));
  av = await avas(win);
  check("a name, no photo: still the person icon in both avatars, no letter", JSON.stringify(av) === JSON.stringify(["icon", "icon"]), JSON.stringify(av));
  await theme("light"); await sleep(300); await crop("9a-sidebar-short-name-light", rest);
  await saveName(win, "Bartholomew-Alexander Mensah");
  await win.mouse.move(900, 500); await sleep(400);
  lb = await label(win);
  check("long name: one line, its right edge fades (a mask, no ellipsis), nothing moves at rest",
    lb.text === "Bartholomew-Alexander" && lb.long && lb.oneLine && lb.inside && /gradient/.test(lb.mask) && !lb.ellipsis && lb.tx === 0 && lb.anims === 0
    && lb.tip === "Bartholomew-Alexander Mensah", JSON.stringify(lb));
  await crop("9b-sidebar-long-name-rest-light", rest);
  // hover: it scrolls slowly to the end, holds, then comes back
  const d = lb.width - lb.room;
  await win.hover("#acctBtn"); await sleep(1200);
  lb = await label(win);
  check("long name on hover: it scrolls (about 30px a second), both edges fade while it moves",
    lb.moving && lb.tx < -20 && lb.tx > -d && /gradient/.test(lb.mask), JSON.stringify({ d, lb }));
  await crop("9c-sidebar-long-name-midscroll-light", rest);
  await sleep(Math.round((d / 30) * 1000) - 1200 + 500);
  lb = await label(win);
  check("long name: it reaches the end and holds", Math.abs(lb.tx + d) <= 1, JSON.stringify({ d, tx: lb.tx }));
  await sleep(1000 + 450 + 600);
  lb = await label(win);
  check("long name: back at the start, scrolled once only", lb.tx === 0 && !lb.moving && lb.anims === 0 && lb.long, JSON.stringify(lb));
  await win.mouse.move(900, 500); await sleep(300);
  // keyboard focus scrolls it too
  await win.evaluate(() => document.activeElement?.blur()); await sleep(200);
  await win.focus("#acctBtn"); await sleep(800);
  lb = await label(win);
  check("long name on keyboard focus: it scrolls", lb.moving && lb.tx < 0, JSON.stringify(lb));
  await win.evaluate(() => { document.querySelector("#acctRailNameIn").getAnimations().forEach((a) => a.cancel()); document.activeElement?.blur(); });
  // reduced motion: it never moves; the tooltip has the full name
  await win.emulateMedia({ reducedMotion: "reduce" });
  await win.hover("#acctBtn"); await sleep(1500);
  lb = await label(win);
  check("reduced motion: no scroll on hover, the tooltip carries the full name",
    lb.tx === 0 && lb.anims === 0 && !lb.moving && lb.tip === "Bartholomew-Alexander Mensah", JSON.stringify(lb));
  await win.emulateMedia({ reducedMotion: "no-preference" });
  await win.mouse.move(900, 500); await sleep(300);
  await theme("dark"); await sleep(300); await crop("9b-sidebar-long-name-rest-dark", rest);
  await theme("light"); await sleep(200);

  // 7. 76% zoom
  await view(W76, H76); await sleep(900);
  h = await header(win);
  check("76%: still one button, Upgrade in New Resume's place, one line", h.count === 1 && h.up && h.sameSpot && h.oneLine, JSON.stringify(h));
  lb = await label(win);
  check("76%: the long name still one line under the avatar, fading at the right", lb.shown && lb.oneLine && lb.under && lb.inside && lb.long
    && /gradient/.test(lb.mask), JSON.stringify(lb));
  // "Account" fits the rail on one line in every language (measured in the label's own font)
  const fits = await win.evaluate(async () => {
    const l = document.querySelector("#acctRailName"), cs = getComputedStyle(l), room = l.clientWidth;
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const out = {};
    for (const lang of ["en", "de", "es", "fr", "pt"]) {
      const d = await fetch(`/static/locales/${lang}.json`).then((r) => r.json());
      out[lang] = Math.ceil(ctx.measureText(d["acct.account"]).width);
    }
    return { room, out, over: Object.entries(out).filter(([, w]) => w > room) };
  });
  check("76%: Account fits the rail in every language", fits.over.length === 0, JSON.stringify(fits));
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
  check("trial: ONE button, Upgrade, filled, in New Resume's place", h.count === 1 && h.up && h.filled && h.sameSpot && h.icons === 0, JSON.stringify(h));
  await both(theme, shot, "11-home-trial-header");
  const doors = await newResumeDoors(win);
  check("trial: a new resume still starts from Home's paste box and the Resumes templates",
    doors.home && doors.tpls > 0 && doors.more && /template|tpl/i.test(doors.picker), JSON.stringify(doors));
  lb = await label(win);
  check("trial: the first name stays under the avatar (no plan word)", lb.text === "Bartholomew-Alexander" && lb.oneLine && lb.same, JSON.stringify(lb));
  await scrollTo(win, ".home-roles-scroll", 260); await sleep(400);
  await both(theme, shot, "5-home-trial");
  await win.click("#acctBtn"); await sleep(500);
  m = await menu(win);
  check("trial: Upgrade plan first; the card says Free trial", m.first === "Upgrade plan" && cardOk(m, "Free trial"), JSON.stringify(m));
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
  check("trial over: Upgrade plan first; the card says Trial ended", m.first === "Upgrade plan" && cardOk(m, "Trial ended") && !m.noPlan, JSON.stringify(m));
  await theme("light"); await sleep(300); await shot("4b-menu-trial-ended-light");
  await win.keyboard.press("Escape"); await win.evaluate(() => { document.body.click(); document.activeElement?.blur(); }); await sleep(300);
  h = await header(win);
  check("trial over: ONE button, Upgrade, filled, in New Resume's place", h.count === 1 && h.up && h.filled && h.sameSpot, JSON.stringify(h));
  await both(theme, shot, "11-home-trial-ended-header");
  // the plan is bought: back from checkout, the button switches to New Resume without a reload
  B.mode = "paid";
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send("app:returned"));
  await win.waitForFunction(() => document.querySelector("#homeUpgrade").hidden && !document.querySelector("#newCvBtn").hidden, null, { timeout: 15000 }).catch(() => {});
  h = await header(win);
  check("bought a plan: the one button switches to + New Resume (no reload)", h.count === 1 && h.which === "newCvBtn" && /New Resume/.test(h.text), JSON.stringify(h));

  // a plan: no Upgrade, "Your plan" back after My profile
  B.mode = "paid";
  await reload();
  await goHome(win);
  h = await header(win);
  check("paid: ONE button, + New Resume, exactly as on main", h.count === 1 && h.which === "newCvBtn" && h.text === "New Resume" && h.icons === 1 && h.filled,
    JSON.stringify(h));
  await both(theme, shot, "11-home-paid-header");
  await win.click("#acctBtn"); await sleep(500);
  m = await menu(win);
  check("plan: no Upgrade; Manage plan with a card icon first; the card says Standard plan",
    !h.up && m.first === "Manage plan" && JSON.stringify(m.icon) === JSON.stringify(["ic-manage"])
    && m.items.length === 6 && m.seps === 2 && cardOk(m, "Standard plan"), JSON.stringify({ up: h.up, m }));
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

  // never had a trial: the card is the email alone, no plan line
  B.mode = "never";
  await reload();
  await win.evaluate(() => document.querySelector("#planPromptLater")?.click());
  await goHome(win);
  await win.evaluate(() => document.querySelector("#acctBtn").click()); await sleep(500);
  m = await menu(win);
  check("never a trial: the card is the email alone, no plan line", cardOk(m, "") && m.first === "Upgrade plan", JSON.stringify(m));
  await closeMenu(win);
  h = await header(win);
  check("never a trial: ONE button, Upgrade", h.count === 1 && h.up && h.filled && h.sameSpot, JSON.stringify(h));
  // a photo: it shows in both avatars (uploaded the way My profile does)
  await win.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = c.height = 96; const x = c.getContext("2d");
    const g = x.createLinearGradient(0, 0, 96, 96); g.addColorStop(0, "#7aa6c2"); g.addColorStop(1, "#c29a7a"); x.fillStyle = g; x.fillRect(0, 0, 96, 96);
    const b = await new Promise((r) => c.toBlob(r, "image/png"));
    const dt = new DataTransfer(); dt.items.add(new File([b], "me.png", { type: "image/png" }));
    const inp = document.querySelector("#acctPhotoFile"); inp.files = dt.files; inp.dispatchEvent(new Event("change"));
  });
  await win.waitForFunction(() => !document.querySelector("#acctPhoto").hidden, null, { timeout: 8000 }).catch(() => {});
  await sleep(500);
  av = await avas(win);
  check("a photo: the photo in both avatars", JSON.stringify(av) === JSON.stringify(["photo", "photo"]), JSON.stringify(av));
  await win.evaluate(() => document.querySelector("#acctBtn").click()); await sleep(500);
  await theme("light"); await sleep(300); await shot("10-menu-photo-light");
  await closeMenu(win);
});

try { fake.close(); } catch {}
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) console.log("ENGINE STDERR (tail):\n" + engineErr.slice(-1500));
process.exit(failed.length ? 1 : 0);

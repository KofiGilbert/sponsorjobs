/* PR #537 check: Stop frees the Autofill button and ends the asks a fill waits on.
 * The real app page (ui/templates/index.html + ui/static/app.js) served by the engine on the test
 * model, server only, throwaway data folder, its own port; a stand-in desktop shell (window.tailorShell)
 * whose assistApply is under the test's control; the engine's sent-state / browser-job / country-note
 * answers are stood in by Playwright routes. Nothing reaches a job site.
 *   SF_PORT=57191 node e2e-stop-frees.mjs        (SHOT_DIR=... keeps two screenshots)
 */
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.SF_PORT || 57191);
if ([9233, 57010, 57000, 9223].includes(PORT)) { console.error("that port belongs to the dev app"); process.exit(2); }
// playwright from this folder's node_modules, else the main checkout's (worktrees have none)
const { chromium } = await import("playwright").catch(() =>
  import(process.env.PLAYWRIGHT_MJS || path.join(os.homedir(), "sponsorjobs", "shell-electron", "node_modules", "playwright", "index.mjs")));
const PY = process.env.TAILOR_PYTHON || path.join(os.homedir(), "sponsorjobs", ".venv", "bin", "python");
const SCRATCH = process.env.SHOT_DIR || "";
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "sj-stopfrees-"));
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, pass, detail = "") => { results.push(!!pass); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); };

const env = { ...process.env, RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_DEV: "1", RESUME_AGENT_FAKE_LLM: "1", TAILOR_DEV_NO_SESSION: "1",
              RESUME_AGENT_CRED_FILE: path.join(DATA, "credentials.env"), TAILOR_SERVER_ONLY: "1", TAILOR_PORT: String(PORT) };
const engine = spawn(PY, ["-c", `
import sys; sys.path.insert(0, ${JSON.stringify(REPO)})
import ui.app as A
A.app.run(host="127.0.0.1", port=${PORT}, debug=False, use_reloader=False)
`], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
let engineOut = "";
engine.stdout.on("data", (d) => { engineOut += d; });
engine.stderr.on("data", (d) => { engineOut += d; });
let browser = null;
const cleanup = async () => { try { if (browser) await browser.close(); } catch {} try { engine.kill(); } catch {} fs.rmSync(DATA, { recursive: true, force: true }); };
process.on("uncaughtException", async (e) => { console.error(e); await cleanup(); process.exit(1); });
process.on("unhandledRejection", async (e) => { console.error(e); await cleanup(); process.exit(1); });
let up = false;
for (let i = 0; i < 60 && !up; i++) { up = !!(await fetch(BASE + "/api/health").catch(() => null))?.ok; if (!up) await sleep(1000); }
check("engine up on the test model, server only, port " + PORT, up, up ? "" : engineOut.slice(-400));
if (!up) { await cleanup(); process.exit(1); }

browser = await chromium.launch({ headless: true });

async function openApp(applied) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await ctx.addInitScript(() => {
    // the desktop shell's bridge: assistApply's runs are held open until the test ends them
    window.__runs = []; window.__prog = null; window.__stops = 0;
    const noop = () => Promise.resolve(null);
    const own = {
      platform: "darwin",
      assistApply: (opts) => new Promise((resolve) => { window.__runs.push({ opts, resolve }); }),
      readPage: async () => ({ url: "https://jobs.example.test/apply/123", title: "Apply", html: "<html></html>", text: "Apply" }),
      getState: async () => ({ url: "https://jobs.example.test/apply/123" }),
      fillStop: async () => { window.__stops++; return { tracked: false }; },
      onAutoApplyProgress: (cb) => { window.__prog = cb; return () => {}; },
    };
    window.tailorShell = new Proxy(own, {
      get: (t, k) => (k in t ? t[k] : (typeof k === "string" && /^on[A-Z]/.test(k) ? () => () => {} : noop)) });
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  await page.route("**/api/browser/job", (r) => r.fulfill({ json: { ok: true, known: true, record_id: 7, cv_path: "" } }));
  await page.route("**/api/autofill/sent-state**", (r) => r.fulfill({ json: applied ? { applied: true, applied_at: "2026-12-10T15:00:00Z", label: "the site's confirmation page" } : { applied: false } }));
  await page.route("**/api/autoapply/country-note**", (r) => r.fulfill({ json: { note: "" } }));
  await page.goto(BASE + "/");
  await page.waitForFunction(() => !!document.getElementById("bbFillHere"), null, { timeout: 20000 });
  await sleep(1500);
  // the Browser tab open, where the person presses "Autofill this page" in the app
  await page.evaluate(() => { try { window.Panel && window.Panel.open("browser"); } catch {} });
  await sleep(500);
  return { ctx, page, errs };
}
const btn = (page) => page.evaluate(() => { const b = document.getElementById("bbFillHere"); return { dis: b.disabled, t: b.textContent.trim() }; });
const bar = (page) => page.evaluate(() => (document.getElementById("bbFill") || {}).textContent || "");
const press = (page) => page.evaluate(() => document.getElementById("bbFillHere").click());
async function waitFor(page, fn, ms = 5000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(100); } return false; }
async function stopOnBar(page) {
  const sel = "#bbFill button:has-text('Stop')";
  const ok = await waitFor(page, async () => (await page.$(sel)) && (await page.isVisible(sel)), 6000);
  if (!ok) return false;
  await page.click(sel);
  return true;
}

// ---- A. a run that never ends: Stop frees the button at once
{
  const { ctx, page, errs } = await openApp(false);
  const idle = (await btn(page)).t;
  await press(page);
  const started = await waitFor(page, async () => (await page.evaluate(() => window.__runs.length)) === 1);
  check("A: Autofill pressed, the shell's run started and never ends", started);
  check("A: the button says Filling while it runs", /Filling/.test((await btn(page)).t), JSON.stringify(await btn(page)));
  const stopped = await stopOnBar(page);
  check("A: the bar's Stop pressed (real click)", stopped, (await bar(page)).slice(0, 80));
  await sleep(300);
  const b = await btn(page);
  check("A: the button is free at once (enabled, its own label back)", !b.dis && b.t === idle, JSON.stringify(b) + " idle=" + idle);
  check("A: the shell was told to stop", (await page.evaluate(() => window.__stops)) >= 1);
  if (SCRATCH) await page.screenshot({ path: path.join(SCRATCH, "A-after-stop.png") });
  check("A: no page errors", !errs.length, errs.join(" | "));
  await ctx.close();
}

// ---- B. a fill waiting on "Fill it again?" whose line another line replaced: Stop ends the ask
{
  const { ctx, page, errs } = await openApp(true);
  const idle = (await btn(page)).t;
  await press(page);
  const asked = await waitFor(page, async () => /Fill it again/i.test(await bar(page)));
  check("B: the fill waits on the bar's question 'Fill it again?'", asked, (await bar(page)).slice(0, 100));
  check("B: the button says Filling while the question waits", /Filling/.test((await btn(page)).t), JSON.stringify(await btn(page)));
  // another line takes the bar (the fill's trail, as on Walmart): the question's buttons are gone
  await page.evaluate(() => window.__prog && window.__prog({ message: "x", trail: { kind: "read", op: "step", page: 1, name: "My Information" } }));
  const replaced = await waitFor(page, async () => !/Fill it again/i.test(await bar(page)), 5000);
  check("B: another line replaced the question on the bar", replaced, (await bar(page)).slice(0, 100));
  const stopped = await stopOnBar(page);
  check("B: Stop pressed on the bar (real click)", stopped, (await bar(page)).slice(0, 100));
  await sleep(500);
  const b = await btn(page);
  check("B: the button is free (enabled, its own label back)", !b.dis && b.t === idle, JSON.stringify(b));
  check("B: the waiting question was answered 'no': no fill ever started", (await page.evaluate(() => window.__runs.length)) === 0);
  // the next press works and asks again (the old question is not left hanging)
  await press(page);
  const again = await waitFor(page, async () => /Fill it again/i.test(await bar(page)));
  check("B: the next Autofill press works (asks again)", again && /Filling/.test((await btn(page)).t));
  if (SCRATCH) await page.screenshot({ path: path.join(SCRATCH, "B-next-press.png") });
  check("B: no page errors", !errs.length, errs.join(" | "));
  await ctx.close();
}

// ---- C. a late end from the stopped run never frees a newer press's button
{
  const { ctx, page, errs } = await openApp(false);
  await press(page);
  await waitFor(page, async () => (await page.evaluate(() => window.__runs.length)) === 1);
  await stopOnBar(page);
  await sleep(300);
  await press(page);
  const second = await waitFor(page, async () => (await page.evaluate(() => window.__runs.length)) === 2);
  check("C: Stop, then a new Autofill press starts a second run", second);
  if (second) await page.evaluate(() => window.__runs[0].resolve({ ok: false, reason: "stopped" }));   // the old run ends late
  await sleep(600);
  check("C: the old run's late end leaves the new press's button on Filling", /Filling/.test((await btn(page)).t) && (await btn(page)).dis, JSON.stringify(await btn(page)));
  if (second) await page.evaluate(() => window.__runs[1].resolve({ ok: true, filled: 0 }));
  const freed = await waitFor(page, async () => !(await btn(page)).dis, 5000);
  check("C: the new run's own end frees it", freed, JSON.stringify(await btn(page)));
  check("C: no page errors", !errs.length, errs.join(" | "));
  await ctx.close();
}

await cleanup();
const failed = results.filter((x) => !x).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

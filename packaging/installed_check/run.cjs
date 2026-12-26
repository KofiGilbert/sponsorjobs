/* The INSTALLED app, opened and used the way a person would, before a release may go out (2026-12-26).
 *
 *   node packaging/installed_check/run.cjs <the installed app's program> [arguments before the flags]
 *
 * Every other test runs from source; this one opens what people download. Anna signs in, saves her
 * details, asks Maud something, has a form filled, and signs out; Ben signs in on the same computer and
 * must see nothing of hers in any page or file, then meets the app as a new person does: his resume is
 * read behind a bar that only moves on, and Maud's hello is silent until he starts the tour; Anna signs in again and finds everything; deleting her
 * account leaves nothing. The company server is a stand-in on this computer (broker.py): no AI is used
 * and nothing is sent. Its own data folder, profile and ports, so an app that is open is not touched.
 * Never submits: the form says so if anybody presses its button.
 */
"use strict";
const { spawn } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path"), net = require("net"), crypto = require("crypto");
const ROOT = path.join(__dirname, "..", "..");
const { chromium } = require(process.env.PLAYWRIGHT_DIR || path.join(ROOT, "shell-electron", "node_modules", "playwright"));
const [exe, ...pre] = process.argv.slice(2);
if (!exe || !fs.existsSync(exe)) { console.error("no such program: " + exe); process.exit(2); }

const PY = process.env.CHECK_PYTHON || "python";
const RUN = fs.mkdtempSync(path.join(os.tmpdir(), "sj-installed-"));
const DATA = path.join(RUN, "data"), PROFILE = path.join(RUN, "profile"), SHOTS = process.env.SHOT_DIR || path.join(RUN, "shots");
for (const d of [DATA, PROFILE, SHOTS]) fs.mkdirSync(d, { recursive: true });
const TOKEN = crypto.randomBytes(32).toString("hex");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  | " + detail : ""}`); };

let PORT, CDP, E, broker, b = null, page = null;

const call = async (u, body) => {
  const r = await fetch(E + u, { method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(40000),
    headers: { "X-Tailor-Session": TOKEN, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, text: Buffer.from(await r.arrayBuffer()).toString("latin1") };
};
const json = async (u, body) => { const r = await call(u, body); if (r.status !== 200) throw new Error(`${u} answered ${r.status}: ${r.text.slice(0, 200)}`); return JSON.parse(r.text); };
const pages = () => (b ? b.contexts().flatMap((c) => c.pages()) : []);

async function attach(what) {                         // the app's window, once it shows
  const until = Date.now() + 120000;
  while (Date.now() < until) {
    try {
      b = await chromium.connectOverCDP("http://127.0.0.1:" + CDP, { timeout: 5000 });
      page = pages().find((q) => q.url().startsWith(E) && !/\/(orb|confetti)/.test(q.url()));
      if (page && (await call("/api/lock/status")).status === 200) return;
      await b.close();
    } catch (e) { /* not up yet */ }
    b = page = null;
    await wait(500);
  }
  throw new Error("the app did not open: " + what);
}
async function restarted(what) {                      // the app closes itself and opens again
  const gone = Date.now() + 40000;
  while (Date.now() < gone) { try { await fetch(`http://127.0.0.1:${CDP}/json/version`, { signal: AbortSignal.timeout(2000) }); await wait(50); } catch (e) { break; } }
  if (Date.now() >= gone) throw new Error("the app did not restart: " + what);
  try { await b.close(); } catch (e) { /* it went away */ }
  await attach(what);
}
const shot = (n) => page.screenshot({ path: path.join(SHOTS, n + ".png"), timeout: 10000 }).catch(() => {});
async function signIn(email) {
  await page.waitForSelector("#signinEmail", { state: "visible", timeout: 60000 });
  await page.fill("#signinEmail", email);
  await page.click("#signinEmailGo");
  await page.waitForSelector("#signinCode .signin-digit", { state: "visible", timeout: 20000 });
  const before = activeKey();
  await page.click("#signinCode .signin-digit");
  await page.keyboard.type("123456", { delay: 60 });
  for (let i = 0; i < 60; i++) {
    await wait(250);
    if (activeKey() !== before) { await restarted("signing in as " + email); break; }
    const s = await call("/api/account/status").catch(() => null);
    if (s && s.status === 200 && JSON.parse(s.text).email === email && activeKey() === before) break;
  }
  const s = await json("/api/account/status");
  check(`${email} is signed in`, s.email === email, s.email || "nobody");
}
const stateFile = path.join(PROFILE, "account.json");
const activeKey = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")).active; } catch (e) { return ""; } };
async function signOut() { const r = await json("/api/account/signout", {}); check("signing out restarts the app", r.restart === true); await restarted("signing out"); }

async function readAll(routes) {
  for (let i = 0; i < 120 && (await json("/api/jobs")).loading; i++) await wait(250);
  const out = {}, list = [...routes, "/api/jobs?saved=1"];
  await Promise.all([0, 1, 2, 3].map(async (k) => { for (let i = k; i < list.length; i += 4) { try { out[list[i]] = await call(list[i]); } catch (e) { out[list[i]] = { status: 0, text: String(e.message) }; } } }));
  return out;
}
const has = (t, words) => words.some((w) => t.toLowerCase().includes(w.toLowerCase()));
const hits = (o, words) => Object.keys(o).filter((r) => has(o[r].text, words)).sort();
const broken = (o) => Object.keys(o).filter((r) => o[r].status === 0 || (o[r].status >= 500 && o[r].status !== 503)).map((r) => `${r} ${o[r].status}`);
function filesWith(dir, words, skip) {
  const out = [];
  const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name);
    if (n.isDirectory()) { if (!skip.includes(p)) walk(p); } else if (n.isFile()) { let t = ""; try { t = fs.readFileSync(p).toString("latin1"); } catch (e) { continue; } if (has(t, words) || has(t.replace(/\0/g, ""), words)) out.push(path.relative(dir, p)); } } };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

async function chat(answer) {                         // Maud's own window, typed into
  const orb = pages().find((q) => /\/orb(\?|$)/.test(q.url()));
  if (!orb) { check("Maud is on screen", false); return; }
  const open = () => orb.evaluate(() => { const c = document.querySelector("#orbChat"); return !!c && !c.hidden && c.getClientRects().length > 0; });
  for (let i = 0; i < 6 && !(await open()); i++) { await orb.evaluate(() => document.querySelector("#orb").click()); await wait(2500); }
  if (!(await open())) { await orb.screenshot({ path: path.join(SHOTS, "maud.png"), timeout: 10000 }).catch(() => {}); check("Maud's chat opens", false, await orb.evaluate(() => document.body.innerText.slice(0, 300))); return; }
  await orb.evaluate(() => { const i = document.querySelector("#ocIn"); i.value = "How do I save a job?"; i.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("#ocAsk").requestSubmit(); });
  let said = [];
  for (let i = 0; i < 60; i++) { await wait(500); said = await orb.evaluate(() => [...document.querySelectorAll("#ocList .oc-text")].map((x) => x.textContent.trim())); if (said.some((t) => t.includes(answer))) break; }
  await orb.screenshot({ path: path.join(SHOTS, "maud.png"), timeout: 10000 }).catch(() => {});
  check("Maud answers a message", said.some((t) => t.includes(answer)), said.slice(-1).join(""));
}

async function autofill(form) {
  const r = await Promise.race([page.evaluate((u) => window.tailorShell.assistApply({ url: u, submit: false }), form), wait(90000).then(() => "no end")]).catch((e) => "error " + e.message.slice(0, 200));
  await wait(1500);
  const q = pages().find((x) => x.url().startsWith(form));
  const v = q ? await q.evaluate(() => ({ title: document.title, v: Object.fromEntries([...document.querySelectorAll("input")].map((i) => [i.name, i.value])) })) : null;
  if (q) await q.screenshot({ path: path.join(SHOTS, "autofill.png"), timeout: 10000 }).catch(() => {});
  check("Autofill fills name, e-mail and phone", !!v && !!v.v.first_name && !!v.v.last_name && /@/.test(v.v.email) && /555/.test(v.v.phone), v ? JSON.stringify(v.v) : JSON.stringify(r).slice(0, 200));
  check("nothing was sent", !!v && v.title !== "SENT");
}

const skip = async () => { const k = page.locator("#onboard button:visible", { hasText: /^Skip$/ }).first(); if (!(await k.count())) return false; await k.click(); await wait(500); return true; };
const step = () => page.evaluate(() => { const s = [...document.querySelectorAll(".ob-step")].find((x) => !x.hidden); return s ? s.dataset.obStep : ""; });

async function addResume(file, employer) {            // the first questions, and his resume
  await page.waitForSelector("#onboard:not([hidden])", { timeout: 30000 });
  for (let i = 0; i < 6 && (await step()) !== "resume"; i++) if (!(await skip())) await wait(700);
  await page.setInputFiles("#obFile", file);
  const w = [], said = new Set();
  for (let i = 0; i < 300; i++) {
    const s = await page.evaluate(() => { const h = document.querySelector("#obRead"), e = document.querySelector("#obResumeErr"), f = h.querySelector("i"), t = h.querySelector(".imp-bar-say");
      return { on: !h.hidden, w: f ? parseFloat(f.style.width || "-1") : -1, say: t ? t.textContent : "", err: e.hidden ? "" : e.innerText }; });
    if (s.on) { w.push(s.w); if (s.say && !said.has(s.say)) { said.add(s.say); if (said.size === 2) await shot("4a-reading"); } }
    if (s.err) { check("the resume is read", false, s.err); await shot("failed-resume"); return; }
    if ((await step()) !== "resume") break;
    await wait(150);
  }
  await wait(800); await shot("4b-details");
  check("a bar shows while the resume is read, and only moves on", w.length > 5 && Math.max(...w) > 30 && w.every((v, i) => !i || v >= w[i - 1]), `${Math.min(...w)} to ${Math.max(...w)}: ${[...said].join(" / ")}`);
  const kept = await call("/api/profile");
  check("the resume is read into his profile", (await step()) !== "resume" && kept.text.includes(employer), await step());
}

async function hello() {                              // Maud's hello: silent until he starts the tour
  for (let i = 0; i < 12 && (await skip()); i++);
  const go = page.locator("#obDoneGo");
  await go.waitFor({ state: "visible", timeout: 20000 }); await go.click();
  let orb = null;
  for (let i = 0; i < 60 && !orb; i++) { orb = pages().find((q) => /\/orb(\?|$)/.test(q.url())); if (!orb) await wait(500); }
  if (!orb) { await shot("failed-hello"); check("Maud is on screen for the hello", false); return; }
  const up = await orb.waitForSelector("#orbBubble .bb-hello", { timeout: 60000 }).then(() => true, () => false);
  if (!up) { await shot("failed-hello"); check("Maud says hello", false); return; }
  await wait(4000);
  const voice = () => page.evaluate(() => (window.__maudVoice || []).map((x) => x.line + ":" + x.ev));
  const cfg = () => json("/api/orb/config");
  await orb.screenshot({ path: path.join(SHOTS, "maud-hello.png"), timeout: 10000 }).catch(() => {});
  const quiet = await voice();
  check("Maud's hello is silent", quiet.length === 0, quiet.join(" "));
  await orb.evaluate(() => { const r = document.querySelector("#orbBubble input[type=range]"); r.value = "30"; for (const e of ["input", "change"]) r.dispatchEvent(new Event(e, { bubbles: true })); });
  await wait(1500);
  const v = (await cfg()).volume;
  check("the volume slider is there and is kept", v === 30, "" + v);
  await orb.locator("#orbBubble button", { hasText: "Start the tour" }).click();
  let on = [];
  for (let i = 0; i < 40; i++) { await wait(500); on = await voice(); if (on.length) break; }
  check("she speaks once Start the tour is pressed", on[0] === "welcome:playing", on.join(" "));
  const first = await orb.waitForSelector("#orbBubble .bb-tourbar", { timeout: 30000 }).then(() => true, () => false);
  await wait(1500);
  await orb.screenshot({ path: path.join(SHOTS, "maud-tour.png"), timeout: 10000 }).catch(() => {});
  await shot("4c-tour");
  on = await voice();
  check("the tour starts, with sound", first && on.includes("home:playing"), on.join(" "));
  await orb.locator("#orbBubble .bb-mute").click(); await wait(800);
  check("the speaker turns her off mid-tour", (await cfg()).muted === true);
}

(async () => {
  PORT = await freePort(); CDP = await freePort(); E = "http://127.0.0.1:" + PORT;
  broker = spawn(PY, [path.join(__dirname, "broker.py")], { cwd: ROOT, stdio: ["ignore", "pipe", "inherit"] });
  const B = await new Promise((res, rej) => { let s = ""; broker.stdout.on("data", (d) => { s += d; if (s.includes("\n")) res(JSON.parse(s.split("\n")[0])); }); broker.on("exit", (c) => rej(new Error("the stand-in server ended " + c))); });
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(TAILOR_|RESUME_AGENT_|JOBS_|SJ_|ANTHROPIC|OPENAI|ELECTRON_RUN|PYTHON)/.test(k)) env[k] = v;
  Object.assign(env, { TAILOR_PORT: "" + PORT, TAILOR_CDP_PORT: "" + CDP, TAILOR_SESSION_TOKEN: TOKEN, TAILOR_BROKER_URL: B.url,
    RESUME_AGENT_DATA_DIR: DATA, RESUME_AGENT_CRED_FILE: path.join(DATA, "credentials.env"),
    JOBS_FEED_URL: B.url + "/feed", JOBS_FIRST_CRAWL: "0", TAILOR_NO_WARMUP: "1" });
  if (process.env.CHECK_ENGINE_PYTHON) Object.assign(env, { TAILOR_PYTHON: process.env.CHECK_ENGINE_PYTHON, TAILOR_EDITION: "official" });   // a run from source
  const log = fs.openSync(path.join(RUN, "app.log"), "a");
  spawn(exe, [...pre, "--user-data-dir=" + PROFILE, "--use-mock-keychain", "--mute-audio", ...(process.platform === "linux" ? ["--disable-gpu"] : [])],
    { env, stdio: ["ignore", log, log], detached: process.platform !== "win32" }).unref();
  const M = [B.mark, B.anna];
  try {
    await attach("the first time");
    check("the installed app opens", true);
    await shot("1-first");
    await signIn(B.anna);
    const annaKey = activeKey();
    await json("/api/profile/identity", { name: `Anna ${B.mark}`, email: B.anna, phone: "312 555 0142", location: "Chicago, IL", country: "United States" });
    await json("/api/answers", { question: "What is your notice period?", answer: `Two weeks ${B.mark}` });
    await json("/api/jobs/save", { source_id: "greenhouse:x:1", saved: true, job: { source_id: "greenhouse:x:1", source: "greenhouse", company: `${B.mark} Robotics`, title: "Data Analyst", location: "Chicago", url: "https://boards.greenhouse.io/x/jobs/1" } });
    await json("/api/folders", { add: `${B.mark} folder` });
    await json("/api/onboarding/state", { seen: true, done: true });
    await json("/api/orb/settings", { muted: true });                       // no voice on a build machine
    await page.evaluate(() => localStorage.setItem("sj_orb_welcome", "1")); // the welcome tour, already taken
    await page.reload(); await wait(3000);
    await shot("2-anna");
    await chat(B.answer);
    await autofill(B.form);
    const anna = await readAll(B.routes);
    check("every page of the app answers", broken(anna).length === 0, broken(anna).join(", ") || Object.keys(anna).length + " pages");
    check("Anna's data is found where it should be", hits(anna, M).length >= 5, hits(anna, M).length + " pages");
    await signOut();
    const out = await readAll(B.routes);
    // the last e-mail is filled in on "Welcome back", on purpose
    check("signed out: nothing of Anna's", hits(out, [B.mark]).length === 0 && hits(out, [B.anna]).every((r) => ["/", "/api/account/status"].includes(r)), hits(out, M).join(", "));
    await shot("3-out");
    await signIn(B.ben);
    const benKey = activeKey();
    check("Ben has his own folder", !!benKey && benKey !== annaKey);
    const ben = await readAll(B.routes);
    check("Ben sees nothing of Anna's in any page", hits(ben, M).length === 0, hits(ben, M).join(", "));
    const words = await page.evaluate(() => document.body.innerText);
    check("Ben's window shows nothing of Anna's", !has(words, M));
    await shot("4-ben");
    const theirs = [path.join(DATA, "accounts", annaKey), path.join(PROFILE, "accounts", annaKey)];
    const left = [...filesWith(DATA, M, theirs), ...filesWith(PROFILE, M, theirs)];
    check("no file outside Anna's folder mentions her", left.length === 0, left.join(", "));
    await addResume(B.resume, B.employer);
    await hello();
    await signOut();
    await signIn(B.anna);
    check("Anna is back in her own folder", activeKey() === annaKey);
    const back = await readAll(B.routes), lost = hits(anna, M).filter((r) => !hits(back, M).includes(r));
    check("Anna finds everything again", lost.length === 0, lost.join(", "));
    check("Anna sees nothing of Ben's in any page", hits(back, [B.employer]).length === 0, hits(back, [B.employer]).join(", "));
    await shot("5-anna-back");
    const del = await json("/api/account/delete", { email: B.anna, erase_local: true });
    check("the account is deleted", del.deleted === true && del.restart === true);
    await restarted("deleting the account");
    await wait(1500);
    const trace = [...filesWith(DATA, M, []), ...filesWith(PROFILE, M, [])];
    check("deleting leaves nothing of Anna's", trace.length === 0, trace.join(", "));
    await shot("6-deleted");
  } catch (e) { check("the check ran to its end", false, String(e && e.message).slice(0, 600)); if (page) await shot("failed"); }
  // close: the app started itself again, so it is asked over its own port, never by name
  try { const c = await b.newBrowserCDPSession(); await Promise.race([c.send("Browser.close"), wait(5000)]); } catch (e) { /* already gone */ }
  await wait(3000);
  let logs = "";
  const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else if (/^(app|engine|main|shell)\.log$/.test(n.name)) { try { logs += fs.readFileSync(p, "utf8"); } catch (e) { /* in use */ } } } };
  walk(RUN);
  const missing = [...new Set(logs.match(/(ModuleNotFoundError|ImportError): .*/g) || [])];
  check("no part of the app is missing", missing.length === 0, missing.join("; "));
  if (failed) console.log("--- app log\n" + logs.slice(-6000) + "\n---");
  broker.kill();
  if (!process.env.KEEP_RUN && !failed) { try { fs.rmSync(RUN, { recursive: true, force: true, maxRetries: 5 }); } catch (e) { /* a file still closing */ } } else console.log("kept: " + RUN);
  console.log(failed ? `${failed} FAILED` : "ALL PASSED");
  process.exit(failed ? 1 : 0);
})();

// Job-site sign-ins (2026-12-02, the owner): stay signed in across restarts, and saved sign-ins.
//   A. session_keep.js: session cookies kept encrypted and put back with their flags; no expiry of
//      our own (the owner: "why should it ever expire"); a site's sign-out (its cookie deleted) and
//      "Sign out of all job sites" clear them; the app's own cookie never kept; no encryption, no file.
//   B. signin_vault.js: encrypted on disk (no username or password in the file's bytes), the list
//      never carries a password, a changed password replaces the saved one, Remove.
//   C. signin_auto.js lines and verdicts; origin_guard's pane-only channel.
//   D. headless Chromium on tests/fixtures/forms/workday_signin_saved.html (made-up account):
//      the saved sign-in leaves the Create Account page by its own Sign In link, types for real,
//      presses Sign In (through Workday's click_filter), and reads the result; a wrong password,
//      a code, a captcha or a locked account is one try and a handover; Forgot and Create Account
//      are never pressed; the honeypot is never typed in; the agent's page view hides the password;
//      the pane's preload (pane_preload.js) notices the person's own sign-in and nothing else.
//      A sign-in chooser (Apple / Google / LinkedIn / email) is passed by its email way only.
// Made-up values only. tests/test_remember_signins.py runs it.
"use strict";
const os = require("os");
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { EventEmitter } = require("events");

const SHELL = path.join(__dirname, "..", "..", "shell-electron");
const keep = require(path.join(SHELL, "session_keep.js"));
const vaultMod = require(path.join(SHELL, "signin_vault.js"));
const auto = require(path.join(SHELL, "signin_auto.js"));
const originGuard = require(path.join(SHELL, "origin_guard.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sj-signins-"));

// safeStorage stand-in: real AES-GCM under a key held in memory (as the Keychain holds it)
function fakeSafe(on = true) {
  const key = crypto.randomBytes(32);
  return {
    on,
    isEncryptionAvailable() { return this.on; },
    encryptString(s) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([c.update(String(s), "utf8"), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    decryptString(b) {
      const d = crypto.createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
    },
  };
}
// Electron's session.cookies stand-in
function fakeCookies() {
  const jar = new Map();
  const em = new EventEmitter();
  const host = (u) => new URL(u).hostname;
  const k = (c) => [c.domain, c.path, c.name].join("|");
  return {
    jar,
    on: (ev, fn) => em.on(ev, fn),
    async get() { return [...jar.values()].map((c) => Object.assign({}, c)); },
    async set(d) {
      const c = { name: d.name, value: d.value, domain: d.domain || host(d.url), hostOnly: !d.domain, path: d.path || "/",
                  secure: !!d.secure, httpOnly: !!d.httpOnly, sameSite: d.sameSite || "unspecified",
                  session: d.expirationDate == null };
      if (d.expirationDate != null) c.expirationDate = d.expirationDate;
      jar.set(k(c), c);
      em.emit("changed", {}, c, "explicit", false);
    },
    async remove(url, name) {
      for (const [key, c] of jar) {
        if (c.name === name && (c.domain.replace(/^\./, "") === host(url))) { jar.delete(key); em.emit("changed", {}, c, "explicit", true); }
      }
    },
  };
}
const SITE = "https://acme.wd1.myworkdayjobs.com/";
const WD = { url: SITE, name: "wd-browser-id", value: "made-up-session-1", path: "/", secure: true, httpOnly: true, sameSite: "no_restriction" };

async function partA() {
  const file = path.join(TMP, "a", "job-site-sessions.bin");
  const safe = fakeSafe();
  let clock = Date.parse("2026-12-02T10:00:00Z");
  // run 1: the person signs in; Workday's session cookie, a persistent cookie, the app's own cookie
  const c1 = fakeCookies();
  const k1 = keep.createSessionKeep({ cookies: c1, safe, file, now: () => clock });
  await k1.restore();
  await c1.set(WD);
  await c1.set({ url: "https://acme.wd1.myworkdayjobs.com/", domain: ".myworkdayjobs.com", name: "PLAY_SESSION", value: "made-up-2", path: "/", secure: true, httpOnly: false, sameSite: "lax" });
  await c1.set({ url: SITE, name: "remember", value: "x", expirationDate: clock / 1000 + 86400 });   // persistent: Chromium keeps it
  await c1.set({ url: "http://127.0.0.1:57000/", name: "tailor_session", value: "made-up-app-token" });
  assert(await k1.save() === 2, "two session cookies kept");
  const bytes = fs.readFileSync(file).toString("latin1");
  assert(!/made-up-session-1|wd-browser-id|myworkdayjobs/.test(bytes), "the file is encrypted");
  // run 2, 60 days later (no expiry of our own): put back with their flags, before anything loads
  clock += 60 * 24 * 3600 * 1000;
  const c2 = fakeCookies();
  const k2 = keep.createSessionKeep({ cookies: c2, safe, file, now: () => clock });
  assert(await k2.restore() === 2, "both restored after 60 days");
  const back = await c2.get();
  const wd = back.find((c) => c.name === "wd-browser-id");
  assert(wd && wd.value === "made-up-session-1" && wd.hostOnly && wd.secure && wd.httpOnly && wd.sameSite === "no_restriction" && wd.session,
         "host-only, Secure, HttpOnly, SameSite kept, still a session cookie: " + JSON.stringify(wd));
  const play = back.find((c) => c.name === "PLAY_SESSION");
  assert(play && play.domain === ".myworkdayjobs.com" && !play.hostOnly && play.sameSite === "lax", "a domain cookie keeps its domain");
  assert(!back.some((c) => c.name === "tailor_session"), "never the app's own cookie");
  // the site replaces its cookie: the new value follows; the site signs out: gone from the file
  k2.watch();
  await c2.set(Object.assign({}, WD, { value: "made-up-session-2" }));
  await k2.save();
  const c3 = fakeCookies();
  await keep.createSessionKeep({ cookies: c3, safe, file, now: () => clock }).restore();
  assert((await c3.get()).find((c) => c.name === "wd-browser-id").value === "made-up-session-2", "the site's new value is what is kept");
  await c2.remove(SITE, "wd-browser-id");
  await k2.save();
  const c4 = fakeCookies();
  await keep.createSessionKeep({ cookies: c4, safe, file, now: () => clock }).restore();
  assert(!(await c4.get()).some((c) => c.name === "wd-browser-id"), "signed out on the site: not restored");
  // Sign out of all job sites: every web cookie and the file; the app's own cookie stays
  await c2.set({ url: "http://127.0.0.1:57000/", name: "tailor_session", value: "made-up-app-token" });
  const origins = await k2.clearAll();
  const left = await c2.get();
  assert(left.length === 1 && left[0].name === "tailor_session", "only the app's own cookie left: " + JSON.stringify(left));
  assert(!fs.existsSync(file) && origins.includes("https://myworkdayjobs.com"), "the file is gone; the sites' origins for their storage: " + origins);
  k2.stop();
  // nothing is saved before restore() ran (an early save would wipe the file)
  const early = keep.createSessionKeep({ cookies: fakeCookies(), safe, file, now: () => clock });
  assert(await early.save() === 0, "no save before restore");
  // no encryption: nothing written, an old file removed
  fs.writeFileSync(file, "old");
  const off = fakeSafe(false);
  const c5 = fakeCookies();
  const k5 = keep.createSessionKeep({ cookies: c5, safe: off, file, now: () => clock });
  await k5.restore();
  await c5.set(WD);
  await k5.save();
  assert(!fs.existsSync(file), "without encryption no sign-in is kept on disk");
  console.log("A. session cookies: kept, restored, followed the site, cleared");
}

function partB() {
  const file = path.join(TMP, "b", "job-site-signins.bin");
  const safe = fakeSafe();
  let clock = 1000;
  const v = vaultMod.createVault({ safe, file, now: () => clock });
  assert(v.save("https://usbank.wd1.myworkdayjobs.com/en-US/US_Bank_Careers", { username: "pat@example.com", password: "Made-up-Pass1!", site: "U.S. Bank" }), "saved");
  const raw = fs.readFileSync(file);
  for (const s of ["pat@example.com", "Made-up-Pass1!", "usbank", "U.S. Bank"]) {
    assert(!raw.includes(Buffer.from(s)) && !raw.toString("latin1").includes(s), "never in plain text on disk: " + s);
  }
  const list = v.list();
  assert(list.length === 1 && list[0].host === "usbank.wd1.myworkdayjobs.com" && list[0].username === "pat@example.com" && list[0].site === "U.S. Bank",
         "the list: " + JSON.stringify(list));
  assert(!JSON.stringify(list).includes("Made-up-Pass1!") && !("password" in list[0]) && !("password_enc" in list[0]), "the list never carries a password");
  const g = v.get("usbank.wd1.myworkdayjobs.com");
  assert(g && g.password === "Made-up-Pass1!" && g.username === "pat@example.com", "decrypted for the sign-in");
  assert(v.same("usbank.wd1.myworkdayjobs.com", "pat@example.com", "Made-up-Pass1!") && !v.same("usbank.wd1.myworkdayjobs.com", "pat@example.com", "other"), "same()");
  clock = 5000; v.touch("usbank.wd1.myworkdayjobs.com");
  assert(v.list()[0].last_used === 5000, "last used");
  // a changed password replaces the saved one (saved by itself, no prompt)
  assert(v.save("usbank.wd1.myworkdayjobs.com", { username: "pat@example.com", password: "Made-up-Pass2!" }), "updated");
  assert(v.get("usbank.wd1.myworkdayjobs.com").password === "Made-up-Pass2!" && v.list()[0].site === "U.S. Bank" && v.list().length === 1,
         "the new password, the company name kept, still one entry");
  assert(v.remove("usbank.wd1.myworkdayjobs.com") && !v.has("usbank.wd1.myworkdayjobs.com") && v.list().length === 0, "removed");
  // another app (another key) cannot read the file
  const other = vaultMod.createVault({ safe: fakeSafe(), file });
  assert(other.list().length === 0, "unreadable without the key");
  const off = vaultMod.createVault({ safe: fakeSafe(false), file: path.join(TMP, "b", "off.bin") });
  assert(!off.save("acme.example.com", { username: "a@example.com", password: "x" }) && !fs.existsSync(path.join(TMP, "b", "off.bin")), "no encryption, nothing saved");
  assert(vaultMod.hostKey("http://www.Example.com/x") === "example.com" && vaultMod.hostKey("not a host") === "", "host keys");
  console.log("B. vault: encrypted, no password in the list, update, remove");
}

function partC() {
  assert(auto.failLine("U.S. Bank", "wrong") === "Your saved U.S. Bank password didn't work. Sign in here and I'll update it.", "wrong line");
  assert(auto.failLine("U.S. Bank", "timeout") === "I couldn't finish signing in to U.S. Bank. Press Sign In here, then Autofill.", "timeout line");
  assert(auto.verdict({ pw: 1, errors: ["Wrong email address or password."] }, []) === "wrong", "a new error with the box still there");
  assert(auto.verdict({ pw: 1, errors: ["Old notice"] }, ["Old notice"]) === "wait", "an error that was already there is not the answer");
  assert(auto.verdict({ pw: 0, errors: [] }, []) === "gone", "no password box: signed in");
  assert(auto.verdict({ pw: 0, code: true, errors: [] }, []) === "code" && auto.verdict({ pw: 1, captcha: true }, []) === "captcha"
         && auto.verdict({ pw: 0, verify: true }, []) === "verify" && auto.verdict({ pw: 1, locked: true }, []) === "locked", "handovers");
  // the pane-only IPC channel: refused from anything but the pane
  const ipc = new EventEmitter();
  ipc.handle = () => {};
  originGuard.guardIpc(ipc, "http://127.0.0.1:57000", () => {});
  const pane = { id: 7 };
  const got = [];
  ipc.onFrom("signins:attempt", (e) => e.sender === pane, (_e, d) => got.push(d));
  ipc.emit("signins:attempt", { sender: { id: 8 }, senderFrame: { url: "https://evil.example/" } }, { username: "a", password: "b" });
  ipc.emit("signins:attempt", { sender: pane, senderFrame: { url: SITE } }, { username: "pat", password: "made-up" });
  assert(got.length === 1 && got[0].username === "pat", "only the pane's own message: " + JSON.stringify(got));
  console.log("C. lines, verdicts, pane-only channel");
}

// ---------------------------------------------------------------------------- D. headless
function findPlaywright() {
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(SHELL, "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) return require(c);
  }
  return null;
}
function serve(dir) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const f = path.join(dir, path.normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^[/\\]+/, ""));
      if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "Content-Type": f.endsWith(".html") ? "text/html; charset=utf-8" : "text/javascript" });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

async function partD() {
  const pw = findPlaywright();
  if (!pw) { console.log("D. skipped: no playwright"); return; }
  const srv = await serve(path.resolve(__dirname, "..", "fixtures", "forms"));
  const base = "http://127.0.0.1:" + srv.address().port + "/workday_signin_saved.html";
  const browser = await pw.chromium.launch();
  const CRED = { username: "pat@example.com", password: "Made-up-Pass1!" };
  const run = async (query, cred, o) => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    await page.goto(base + query);
    const cdp = await page.context().newCDPSession(page);
    const lines = [];
    const r = await auto.signIn({ evalJs: (e) => page.evaluate(e), send: (m, p) => cdp.send(m, p) }, cred,
                                Object.assign({ waitMs: 5000, pollMs: 150, log: (l) => lines.push(l) }, o || {}));
    const clicks = await page.evaluate("window.__clicks");
    const bee = await page.evaluate("(document.getElementById('bee-1') || {}).value || ''");
    const title = await page.title();
    return { r, clicks, bee, title, page, lines };
  };
  const never = (clicks) => !clicks.some((c) => /forgotPassword|createAccount|utilityButtonSignIn/.test(c));
  try {
    // 1. the Create Account page -> its Sign In link -> signed in -> the application
    {
      const { r, clicks, bee, title, page, lines } = await run("?start=create", CRED);
      assert(r.ok, "signed in: " + JSON.stringify(r));
      assert(title === "My Information", "the application page after it: " + title);
      assert(clicks.join(",") === "signInLink,email,password,click_filter:Sign In", "the Sign In link, a click into each box, then Sign In (a real click on Workday's filter): " + clicks.join(","));
      assert(never(clicks) && bee === "", "never Forgot or Create, the honeypot untouched");
      assert(!lines.join(" ").includes(CRED.password) && !JSON.stringify(r).includes(CRED.password), "the password in no log line or result");
      await page.close();
    }
    // 1b. (2026-12-02, live on U.S. Bank) a Sign In that ignores a press right after the last key:
    //     the box is left with Tab and the form settles first, so the first press is taken
    {
      const { r, page, lines } = await run("?start=signin&lag=300", CRED, { waitMs: 8000 });
      const presses = await page.evaluate("window.__presses"), blurred = await page.evaluate("window.__blurred");
      assert(r.ok && presses === 1 && blurred, "signed in with one press, the password box left first: " + JSON.stringify(r) + " presses " + presses + " blurred " + blurred);
      assert(!lines.some((l) => /once more/.test(l)), "no second press needed");
      await page.close();
    }
    // 1c. a press that got no answer at all: Sign In once more after 3 s, never a third time
    {
      const { r, clicks, page, lines } = await run("?start=signin&drop=1", CRED, { waitMs: 8000, retryMs: 1500 });
      const signinPresses = clicks.filter((c) => /click_filter/.test(c)).length;
      assert(r.ok && signinPresses === 2 && never(clicks), "the second press signed in: " + JSON.stringify(r) + " " + clicks.join(","));
      assert(lines.some((l) => /pressed once more/.test(l)), "the log says it pressed once more");
      await page.close();
    }
    {
      // a Sign In that never answers: two presses in all, then the honest timeout
      const { r, clicks, page } = await run("?start=signin&lag=999999", CRED, { waitMs: 3500, retryMs: 1000 });
      const signinPresses = clicks.filter((c) => /click_filter/.test(c)).length;
      assert(!r.ok && r.why === "timeout" && signinPresses === 2, "two presses at most, then timeout: " + JSON.stringify(r) + " " + signinPresses);
      await page.close();
    }
    // 1d. (2026-12-02, live) the Create Account page's Sign In link below the fold and still moving:
    //     clicked only once it rests, so one click switches the form
    {
      const { r, clicks, page, lines } = await run("?start=create&move=300", CRED, { waitMs: 8000 });
      assert(r.ok && clicks.filter((c) => c === "signInLink").length === 1 && never(clicks), "one click on the link, signed in: " + JSON.stringify(r) + " " + clicks.join(","));
      assert(!lines.some((l) => /once more/.test(l)), "no second click needed");
      await page.close();
    }
    // 1e. a link that did not answer the first click: once more, then signed in; never a third
    {
      const { r, clicks, page } = await run("?start=create&deaf=1", CRED, { waitMs: 8000, linkRetryMs: 800 });
      assert(r.ok && clicks.filter((c) => c === "signInLink").length === 2 && never(clicks), "the second click switched the form: " + JSON.stringify(r) + " " + clicks.join(","));
      await page.close();
    }
    {
      const { r, clicks, page } = await run("?start=create&deaf=9", CRED, { linkRetryMs: 500, linkMs: 800 });
      const typed = await page.evaluate("document.getElementById('input-4').value + document.getElementById('input-5').value");
      assert(!r.ok && r.why === "stuck" && clicks.filter((c) => c === "signInLink").length === 2 && never(clicks) && typed === "",
             "two clicks at most, then stuck, nothing typed into the create form: " + JSON.stringify(r) + " " + clicks.join(","));
      assert(auto.failLine("U.S. Bank", r.why) === "I couldn't finish signing in to U.S. Bank. Press Sign In here, then Autofill.", "the stuck line");
      await page.close();
    }
    // 1g. the pane left the site the sign-in belongs to: nothing is typed; and it left mid-way
    //     through the password: the rest of the password is never typed
    {
      const { r, page } = await run("?start=signin", CRED, { onHost: () => false });
      const typed = await page.evaluate("document.getElementById('input-4').value + document.getElementById('input-5').value");
      assert(!r.ok && r.why === "moved" && typed === "", "not on the site: nothing typed: " + JSON.stringify(r) + " " + typed.length);
      await page.close();
    }
    {
      let asked = 0;
      const { r, page } = await run("?start=signin", CRED, { onHost: () => ++asked < 6 });
      const n = await page.evaluate("document.getElementById('input-5').value.length");
      assert(!r.ok && r.why === "moved" && n < CRED.password.length, "moved while typing: the password is cut off: " + JSON.stringify(r) + " " + n);
      assert(auto.failLine("U.S. Bank", r.why) === "I couldn't finish signing in to U.S. Bank. Press Sign In here, then Autofill.", "the moved line");
      await page.close();
    }
    // 1f. (2026-12-03, live on Tyson Foods' Workday) a sign-in chooser: Apple / Google / LinkedIn,
    //     "OR", "Sign in with email", no password box until email is chosen. Email is chosen,
    //     never a company's sign-in, never the job page's "Email" share link, never Create Account.
    const noOther = (clicks) => !clicks.some((c) => /SignInWith(Apple|Google|LinkedIn)|jobPostingMail|createAccount|forgotPassword|utilityButtonSignIn/.test(c));
    {
      const { r, clicks, page } = await run("?start=chooser", CRED, { waitMs: 8000 });
      assert(r.ok && clicks.join(",") === "chooserEmail,email,password,click_filter:Sign In" && noOther(clicks),
             "Sign in with email, then the form, signed in: " + JSON.stringify(r) + " " + clicks.join(","));
      await page.close();
    }
    {
      // the other order: the Create Account page's Sign In link leads to the chooser
      const { r, clicks, page } = await run("?start=create&via=chooser", CRED, { waitMs: 8000 });
      assert(r.ok && clicks.join(",") === "signInLink,chooserEmail,email,password,click_filter:Sign In" && noOther(clicks),
             "Sign In link, then email, signed in: " + JSON.stringify(r) + " " + clicks.join(","));
      await page.close();
    }
    {
      // a bare "Email" among the ways is taken; the page's "Email" share link above never
      const { r, clicks, page } = await run("?start=chooser&bare=1", CRED, { waitMs: 8000 });
      assert(r.ok && clicks[0] === "chooserEmail" && noOther(clicks), "the ways' own Email: " + JSON.stringify(r) + " " + clicks.join(","));
      await page.close();
    }
    {
      // "Sign in with email" did not answer the first click: once more, then signed in
      const { r, clicks, page, lines } = await run("?start=chooser&mute=1", CRED, { waitMs: 8000, chooserMs: 800 });
      assert(r.ok && clicks.filter((c) => c === "chooserEmail").length === 2 && noOther(clicks), "two clicks on email: " + JSON.stringify(r) + " " + clicks.join(","));
      assert(lines.some((l) => /Sign in with email got no answer, clicked once more/.test(l)), "the log says so");
      await page.close();
    }
    {
      // never answers: two clicks, then stuck (said), nothing typed anywhere
      const { r, clicks, page } = await run("?start=chooser&mute=9", CRED, { chooserMs: 600 });
      assert(!r.ok && r.why === "stuck" && clicks.join(",") === "chooserEmail,chooserEmail", "two clicks, then stuck: " + JSON.stringify(r) + " " + clicks.join(","));
      await page.close();
    }
    {
      // only Apple / Google / LinkedIn: no way the app may take; nothing pressed (the #389 stop)
      const { r, clicks, page } = await run("?start=chooser&ways=providers", CRED);
      assert(!r.ok && r.why === "no-form" && clicks.length === 0, "no email way: nothing pressed: " + JSON.stringify(r) + " " + clicks.join(","));
      await page.close();
    }
    // 2. wrong password: one press, then the person's
    {
      const { r, clicks, page } = await run("?start=signin&pw=Another-Made-up9", CRED);
      assert(!r.ok && r.why === "wrong", "wrong: " + JSON.stringify(r));
      assert(clicks.filter((c) => /click_filter/.test(c)).length === 1 && never(clicks), "one press, nothing else: " + clicks.join(","));
      await page.close();
    }
    // 3. a code after the password; a locked account; a captcha before anything is typed
    for (const [mode, why] of [["code", "code"], ["locked", "locked"], ["verify", "verify"]]) {
      const { r, clicks, page } = await run("?start=signin&mode=" + mode, CRED);
      assert(!r.ok && r.why === why, mode + ": " + JSON.stringify(r));
      assert(never(clicks), mode + ": never Forgot or Create");
      await page.close();
    }
    {
      const { r, clicks, page } = await run("?start=signin&mode=captcha", CRED);
      const typed = await page.evaluate("document.getElementById('input-4').value + document.getElementById('input-5').value");
      assert(!r.ok && r.why === "captcha" && typed === "" && clicks.length === 0, "captcha: handed over, nothing typed or pressed: " + JSON.stringify(r) + " " + clicks.join(","));
      await page.close();
    }
    // 4. the agent's page view never shows the password, even while it is in the box
    {
      const page = await browser.newPage();
      await page.goto(base + "?start=signin");
      await page.fill("#input-4", "pat@example.com");
      await page.fill("#input-5", "Made-up-Pass1!");
      await page.evaluate(fs.readFileSync(path.resolve(__dirname, "..", "..", "extension", "agent_view.js"), "utf8"));
      const view = await page.evaluate("window.TailorAgent.view({ indexBase: 1 }).text");
      assert(/password/i.test(view) && !view.includes("Made-up-Pass1!"), "the view names the box, never its value");
      await page.close();
    }
    // 5. the pane's preload: the person's own sign-in, and nothing else
    {
      const pre = fs.readFileSync(path.join(SHELL, "pane_preload.js"), "utf8");
      const page = await browser.newPage();
      await page.goto(base + "?start=signin&pw=Made-up-Pass1!");
      await page.evaluate(pre);
      await page.fill("#input-4", "pat@example.com");
      await page.fill("#input-5", "Made-up-Pass1!");
      await page.click('[data-automation-id="forgotPasswordLink"]');
      assert(!(await page.evaluate("window.__sjSigninAttempts")), "Forgot your password is no sign-in");
      await page.goto(base + "?start=signin&pw=Made-up-Pass1!");
      await page.evaluate(pre);
      await page.fill("#input-4", "pat@example.com");
      await page.fill("#input-5", "Made-up-Pass1!");
      await page.mouse.click(...(await page.evaluate("(() => { const r = document.querySelector('[data-automation-id=\"signInSubmitButton\"]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()")));
      const got = await page.evaluate("window.__sjSigninAttempts");
      assert(got && got.length === 1 && got[0].username === "pat@example.com" && got[0].password === "Made-up-Pass1!" && got[0].create === false,
             "the person's sign-in noticed once (the honeypot is no username): " + JSON.stringify(got && got.map((x) => x.username)));
      // the page's own script (a click from script, a requestSubmit, a made-up Enter) is never the person
      await page.goto(base + "?start=signin&pw=Made-up-Pass1!");
      await page.evaluate(pre);
      await page.fill("#input-4", "pat@example.com");
      await page.fill("#input-5", "Made-up-Pass1!");
      await page.evaluate(() => {
        document.querySelector('[data-automation-id="signInSubmitButton"]').click();
        const f = document.querySelector("#input-5").form;
        if (f && f.requestSubmit) { f.addEventListener("submit", (e) => e.preventDefault()); f.requestSubmit(); }
        document.querySelector("#input-5").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      assert(!(await page.evaluate("window.__sjSigninAttempts")), "a page script's sign-in events are never taken");
      // a create form: taken only with both passwords the same
      await page.goto(base + "?start=create");
      await page.evaluate(pre);
      await page.fill("#input-4", "pat@example.com");
      await page.fill("#input-5", "Made-up-Pass1!");
      await page.fill("#input-6", "Different-Made-up2");
      await page.click('[data-automation-id="click_filter"]');
      assert(!(await page.evaluate("window.__sjSigninAttempts")), "two different passwords: not taken");
      await page.fill("#input-6", "Made-up-Pass1!");
      await page.click('[data-automation-id="click_filter"]');
      const made = await page.evaluate("window.__sjSigninAttempts");
      assert(made && made.length === 1 && made[0].create === true, "the person's own new account: taken, marked create");
      await page.close();
    }
    console.log("D. headless: signed in through the Create Account page, one try on wrong/code/locked/verify, captcha untouched, preload notices");
  } finally {
    await browser.close();
    srv.close();
  }
}

(async () => {
  await partA();
  partB();
  partC();
  await partD();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log("remember signins ok");
  process.exit(0);
})().catch((e) => { console.error(e); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (x) { /* fine */ } process.exit(1); });

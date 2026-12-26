// Signing in with a saved sign-in (signin_vault.js), the way a person does it (the owner,
// 2026-12-02): at a job site's sign-in wall, the email or username and the password are typed
// with real keys, the form's own Sign In button is pressed with a real click, and the page is
// watched for the result.
//
// The hard lines (CLAUDE.md section 7):
//   * one try: one Sign In press, and one more only when the first got no answer at all (the box
//     still there after 3 s with no error, captcha or code). Anything the site says ends it: a
//     wrong password, a captcha, a code or MFA step, a "verify your email" step or a locked
//     account hands the page to the person with an honest line, never a second try;
//   * never Forgot password, never Create Account, never Sign up or a "Continue with Google";
//     a Create Account page is left only through its own "Sign In" link, a sign-in chooser
//     ("Sign in with Apple / Google / ... / email") only through its email way;
//   * the password is never put in a script, a log line or a result: it reaches the page only as
//     key presses (Input.dispatchKeyEvent). Only its LENGTH is read back;
//   * it is typed only while the pane is still on the site it was saved for (o.onHost, asked
//     before the boxes are filled and before every key of the password): a page that moved
//     elsewhere mid-way gets nothing more.
//
// Driver (the same shape as fill_keys.js, so the tests run it in headless Chromium):
//   driver.evalJs(expr) -> Promise<value>      evaluate in the page's main frame
//   driver.send(method, params) -> Promise     one DevTools command (Input.dispatch...)
// The page-side parts are plain functions, sent as their source (FORM_JS, STATE_JS).
"use strict";

const { ownPoint } = require("./own_target");

const CALL_MS = 3000;
const WAIT_MS = 15000;            // the result of pressing Sign In
const LINK_MS = 4000;             // the sign-in form after the Create Account page's "Sign In" link
const POLL_MS = 400;
const SETTLE_MS = 500;            // after Tab out of the password box, before Sign In
const STABLE_MS = 1500;           // at most, for a part to stop moving before it is clicked
const STABLE_STEP_MS = 100;
const LINK_RETRY_MS = 1500;       // the Sign In link got no answer by then: clicked once more
const CHOOSER_MS = 3000;          // "Sign in with email": the form by then, else clicked once more
const RETRY_MS = 3000;            // no answer at all to Sign In by then: pressed once more

const TIMED_OUT = Symbol("timed out");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function capped(p, ms) {
  let t = null;
  const timer = new Promise((resolve) => { t = setTimeout(() => resolve(TIMED_OUT), Math.max(1, ms)); });
  return Promise.race([Promise.resolve(p).catch(() => null), timer]).finally(() => clearTimeout(t));
}

// ---------------------------------------------------------------------------- in the page
// The sign-in form on the page: what kind it is and where its parts are. The parts are marked
// (data-sj-signin = user | pass | submit | link | email) so the steps below can find them again.
// kind: "signin" (a password box), "create" (Create Account: two password boxes, or Workday's own
// button), "chooser" (no password box yet, a "Sign in with email" choice among the sign-in ways),
// or "none".
function signinFormPage() {
  const shown = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) !== 0;
  };
  const words = (el) => String(el.innerText || el.value || el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim();
  const aid = (el) => String((el.getAttribute && el.getAttribute("data-automation-id")) || "");
  // never pressed: Forgot, Create, Sign up, another company's sign-in, Cancel, Show password
  const BAD = /forgot|reset|create|sign ?up|register|new account|join|google|apple|microsoft|linkedin|facebook|indeed|cancel|back|close|show|hide|trouble/i;
  const GOOD = /^(sign ?in|log ?in|login|log on|sign on|continue|next|submit|go)[.!]?$/i;
  document.querySelectorAll("[data-sj-signin]").forEach((e) => e.removeAttribute("data-sj-signin"));
  const captcha = [...document.querySelectorAll("iframe")].some((f) => {
    const src = String(f.getAttribute("src") || "").toLowerCase();
    if (!/recaptcha|hcaptcha|captcha|turnstile|arkoselabs|funcaptcha|challenges\.cloudflare/.test(src)) return false;
    if (/[?&]size=invisible\b/.test(src) || (f.closest && f.closest(".grecaptcha-badge, .grecaptcha-logo"))) return false;
    return shown(f);
  });
  const text = String((document.body && document.body.innerText) || "").slice(0, 20000);
  const otp = [...document.querySelectorAll('input[autocomplete="one-time-code"]')].some(shown);
  const pws = [...document.querySelectorAll('input[type="password"]')].filter((p) => shown(p) && !p.disabled);
  const out = { kind: "none", pw: pws.length, user: false, pass: false, submit: false, link: false, captcha, code: otp };
  const createBtn = [...document.querySelectorAll('[data-automation-id="createAccountSubmitButton"]')].some(shown);
  if (!pws.length) {
    out.code = otp || (/verification code|enter (the|your) code|one.?time (pass)?code|security code|we (sent|emailed|texted) (you )?a code|two.?step|two.?factor|authenticator/i.test(text)
      && [...document.querySelectorAll('input:not([type]), input[type="text"], input[type="tel"], input[type="number"]')].some(shown));
    if (out.code) return out;
    // (2026-12-03, Tyson Foods on Workday) a sign-in step that first asks HOW: "Sign in with Apple /
    // Google / LinkedIn", "OR", "Sign in with email", with no password box until email is chosen.
    // The email way is taken, by its own words ("Sign in with email", "Continue with email", "Use
    // email") or Workday's id; a bare "Email" only beside other sign-in ways (never a job page's
    // "Email this job"). Never a company's sign-in (Apple, Google, ...), never Create or Forgot.
    const PROVIDER = /apple|google|microsoft|linkedin|facebook|indeed|twitter|github|yahoo|amazon|okta|\bsso\b|single sign/i;
    const NEVER = /forgot|reset|create|sign ?up|register|new account|join|cancel|back|close|share|send|alert|newsletter|refer|friend|link/i;
    const STRONG = /^(sign ?in|log ?in|login|continue|use)( with| using| via)?( your| an?)? e-?mail( address)?( and password)?$/i;
    const BARE = /^e-?mail( address)?$/i;
    const cands = [...document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')].filter(shown);
    const said = (b) => words(b).slice(0, 80);
    const fine = (b) => !PROVIDER.test(said(b) + " " + aid(b)) && !NEVER.test(said(b) + " " + aid(b));
    const ways = cands.filter((b) => /^(sign ?in|log ?in|login|continue)( with| using| via)\b/i.test(said(b)) && PROVIDER.test(said(b) + " " + aid(b)));
    // a bare "Email" counts only inside the block that holds the other sign-in ways
    const nearWays = (b) => { let p = b.parentElement;
      for (let i = 0; p && i < 4 && p !== document.body && p !== document.documentElement; i++, p = p.parentElement) {
        if (ways.some((w) => w !== b && p.contains(w))) return true;
      }
      return false; };
    const email = cands.find((b) => fine(b) && STRONG.test(said(b)))
      || cands.find((b) => fine(b) && /sign_?in_?with_?email|email_?sign_?in|use_?email/i.test(aid(b)))
      || (ways.length ? cands.find((b) => fine(b) && BARE.test(said(b)) && nearWays(b)) : null);
    if (email) { email.setAttribute("data-sj-signin", "email"); out.kind = "chooser"; out.email = true; }
    return out;
  }
  if (pws.length >= 2 || createBtn) {
    out.kind = "create";
    const cands = [...document.querySelectorAll('[data-automation-id="signInLink"], button, a, [role="button"]')].filter(shown);
    const link = cands.find((b) => aid(b) === "signInLink")
      || cands.find((b) => /^(sign ?in|log ?in)$/i.test(words(b)) && !BAD.test(words(b)) && !/utilityButton/i.test(aid(b)))
      || cands.find((b) => /^(sign ?in|log ?in)$/i.test(words(b)));
    if (link) { link.setAttribute("data-sj-signin", "link"); out.link = true; }
    return out;
  }
  out.kind = "signin";
  const pass = pws[0];
  pass.setAttribute("data-sj-signin", "pass");
  out.pass = true;
  // the email or username box: the nearest one before the password, in its form when it has one;
  // never a box marked for robots (a honeypot) or a search box
  const SKIP_TYPES = /^(hidden|password|checkbox|radio|submit|button|file|image|reset|search|range|color|date|number)$/i;
  const robot = (el) => /robot|honeypot|bee|website|url/i.test([el.name, el.id, aid(el), el.getAttribute("aria-label"),
    el.labels && el.labels[0] && el.labels[0].textContent].join(" "));
  const inScope = (el) => !pass.form || el.form === pass.form;
  const before = [...document.querySelectorAll("input")].filter((el) => !SKIP_TYPES.test(el.type || "text") && shown(el)
    && !el.disabled && !el.readOnly && inScope(el) && !robot(el)
    && (pass.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING));
  const named = (el) => /user|email|e-mail|login|account|sign/i.test([el.type, el.name, el.id, el.autocomplete, aid(el)].join(" "));
  const user = before.filter(named).pop() || before.pop() || null;
  if (user) { user.setAttribute("data-sj-signin", "user"); out.user = true; }
  // the form's own Sign In: Workday's automation id first, then a submit button with sign-in words,
  // then any button with them, after the password, inside the password's form or its nearest block
  let scope = pass.form || null;
  if (!scope) {
    scope = pass.parentElement;
    for (let i = 0; scope && i < 8; i++, scope = scope.parentElement) {
      if ([...scope.querySelectorAll('button, input[type="submit"], [role="button"]')].some((b) => shown(b) && GOOD.test(words(b)))) break;
    }
  }
  scope = scope || document;
  const btns = [...scope.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"], a[role="button"]')]
    .filter((b) => shown(b) && !BAD.test(words(b)) && !BAD.test(aid(b)));
  const submit = btns.find((b) => aid(b) === "signInSubmitButton")
    || btns.find((b) => (b.type === "submit") && GOOD.test(words(b)))
    || btns.find((b) => GOOD.test(words(b)))
    || null;
  if (submit) { submit.setAttribute("data-sj-signin", "submit"); out.submit = true; }
  return out;
}

// After Sign In: what the page shows now. Never a value.
function signinStatePage() {
  const shown = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) !== 0;
  };
  const text = String((document.body && document.body.innerText) || "").slice(0, 20000);
  const pw = [...document.querySelectorAll('input[type="password"]')].filter(shown).length;
  const captcha = [...document.querySelectorAll("iframe")].some((f) => {
    const src = String(f.getAttribute("src") || "").toLowerCase();
    if (!/recaptcha|hcaptcha|captcha|turnstile|arkoselabs|funcaptcha|challenges\.cloudflare/.test(src)) return false;
    if (/[?&]size=invisible\b/.test(src) || (f.closest && f.closest(".grecaptcha-badge, .grecaptcha-logo"))) return false;
    return shown(f);
  }) || /are you (a )?human|verify you are human|i'?m not a robot|complete the captcha|press (and|&) hold/i.test(text);
  const otp = [...document.querySelectorAll('input[autocomplete="one-time-code"]')].some(shown);
  const code = otp || (!pw && /verification code|enter (the|your) code|one.?time (pass)?code|security code|we (sent|emailed|texted) (you )?a code|two.?step|two.?factor|authenticator/i.test(text));
  const verify = /verify your email|confirm your email|check your (email|inbox)|verification (email|link)|activate your account|we('ve| have)? sent (you )?an? (email|link)/i.test(text);
  const locked = /account (is |has been )?(locked|disabled|suspended)|too many (failed |unsuccessful |sign.?in |login )?attempts/i.test(text);
  const errors = [];
  const sel = '[role="alert"], [aria-live="assertive"], [data-automation-id*="error" i], [class*="error" i], [id*="error" i]';
  for (const el of document.querySelectorAll(sel)) {
    if (!shown(el)) continue;
    const t = String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (t && !errors.includes(t)) errors.push(t);
    if (errors.length >= 6) break;
  }
  return { pw, captcha, code, verify, locked, errors };
}

const FORM_JS = "(" + signinFormPage.toString() + ")()";
const STATE_JS = "(" + signinStatePage.toString() + ")()";

// One reading of the page after Sign In -> "gone" (no password box, nothing asked), "wait", or a
// reason to hand over: "captcha" | "locked" | "code" | "verify" | "wrong".
function verdict(s, baseErrors) {
  if (!s || typeof s !== "object") return "wait";
  if (s.captcha) return "captcha";
  if (s.locked) return "locked";
  if (s.code) return "code";
  if (s.verify && !s.pw) return "verify";
  const base = new Set(baseErrors || []);
  const fresh = (s.errors || []).filter((e) => !base.has(e));
  if (fresh.length && s.pw) return "wrong";
  if (!s.pw) return "gone";
  return "wait";
}

// ---------------------------------------------------------------------------- the steps
const mark = (which) => `document.querySelector('[data-sj-signin="${which}"]')`;
const scrollJs = (which) => `(() => { const el = ${mark(which)}; if (!el) return false;
  try { el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); } catch (e) { el.scrollIntoView(); } return true; })()`;
const rectJs = (which) => `(() => { const el = ${mark(which)}; if (!el) return null;
  const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height,
    inView: r.top >= 0 && r.bottom <= window.innerHeight }; })()`;

// A real click on a marked part. (2026-12-02, live on U.S. Bank: the Create Account page's Sign In
// link sat below the fold, and a click right after the scroll missed it while the page was still
// moving.) Scrolled into view, then measured until two reads ~100 ms apart agree (at most
// STABLE_MS), scrolled again if it ended out of view, and only then clicked where it IS.
async function realClick(driver, which) {
  if ((await capped(driver.evalJs(scrollJs(which)), CALL_MS)) !== true) return false;
  let at = null, prev = null;
  const until = Date.now() + STABLE_MS;
  for (;;) {
    at = await capped(driver.evalJs(rectJs(which)), CALL_MS);
    if (!at || at === TIMED_OUT) return false;
    const same = prev && Math.abs(at.x - prev.x) < 1 && Math.abs(at.y - prev.y) < 1 && Math.abs(at.w - prev.w) < 1 && Math.abs(at.h - prev.h) < 1;
    if (same && at.inView) break;
    if (Date.now() >= until) break;
    if (same && !at.inView) { await capped(driver.evalJs(scrollJs(which)), CALL_MS); prev = null; }
    else prev = at;
    await sleep(STABLE_STEP_MS);
  }
  if (!(at.w > 0 && at.h > 0)) return false;
  // only the page's own control, never another site's frame drawn over it (own_target.js)
  if ((await capped(ownPoint({ js: (e) => driver.evalJs(e), send: (m, p) => driver.send(m, p) }, at.x, at.y), CALL_MS)) !== true) return false;
  await capped(driver.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y }), CALL_MS);
  await capped(driver.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1 }), CALL_MS);
  await capped(driver.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1 }), CALL_MS);
  return true;
}

async function pressKey(driver, key, code, vk) {
  await capped(driver.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk }), CALL_MS);
  await capped(driver.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk }), CALL_MS);
}

// Into a marked box: a real click, select all and delete, then the text one key at a time.
// ``still()``: asked before each key; false stops the typing at once.
async function typeInto(driver, which, text, still) {
  if (!(await realClick(driver, which))) return false;
  const focused = await capped(driver.evalJs(`(() => { const el = ${mark(which)}; if (!el) return false; el.focus();
    try { el.select(); } catch (e) {} return document.activeElement === el; })()`), CALL_MS);
  if (focused !== true) return false;
  const mod = process.platform === "darwin" ? 4 : 2;
  await capped(driver.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: mod, commands: ["selectAll"] }), CALL_MS);
  await capped(driver.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: mod }), CALL_MS);
  await capped(driver.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }), CALL_MS);
  await capped(driver.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }), CALL_MS);
  // a box that kept text through that (a site's own key handling) is emptied the way a delete does
  await capped(driver.evalJs(`(() => { const el = ${mark(which)}; if (!el || !String(el.value || "")) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "");
    try { el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" })); } catch (e) {} })()`), CALL_MS);
  for (const ch of String(text)) {
    if (still && !(await still())) return false;
    if ((await capped(driver.evalJs(`document.activeElement === ${mark(which)}`), CALL_MS)) !== true) return false;
    const a = await capped(driver.send("Input.dispatchKeyEvent", { type: "keyDown", key: ch, text: ch, unmodifiedText: ch }), CALL_MS);
    if (a === TIMED_OUT) return false;
    await capped(driver.send("Input.dispatchKeyEvent", { type: "keyUp", key: ch }), CALL_MS);
  }
  return true;
}

// cred: { username, password }. o: { waitMs?, linkMs?, linkRetryMs?, chooserMs?, pollMs?, settleMs?, retryMs?, log?,
//   onHost?() -> bool: the pane is still on the site the sign-in belongs to }.
// -> { ok, why, ms }  why: "" | "no-form" | "captcha" | "code" | "verify" | "locked" | "wrong" | "timeout" | "stuck" | "typing" | "moved"
async function signIn(driver, cred, o) {
  o = o || {};
  const t0 = Date.now();
  const log = o.log || (() => {});
  const done = (ok, why) => { log("saved sign-in: " + (ok ? "signed in" : why) + " in " + (Date.now() - t0) + "ms"); return { ok, why: ok ? "" : why, ms: Date.now() - t0 }; };
  const u = String((cred && cred.username) || ""), p = String((cred && cred.password) || "");
  if (!u || !p) return done(false, "no-form");
  let f = await capped(driver.evalJs(FORM_JS), CALL_MS);
  if (!f || f === TIMED_OUT) return done(false, "no-form");
  if (f.captcha) return done(false, "captcha");
  if (f.code) return done(false, "code");
  // To the sign-in form: a Create Account page by its own "Sign In" link (never Create Account), a
  // sign-in chooser by its "Sign in with email" (never Apple, Google, ...), in either order, each
  // way at most once. Each is clicked, and once more if the page did not change (two clicks at
  // most); a click the page took that is still loading is waited for, not repeated. A way that was
  // there and did not answer is "stuck": the person is told, never a silent pass.
  const WAYS = { create: "link", chooser: "email" };
  const used = new Set();
  for (let hop = 0; hop < 4 && f.kind !== "signin"; hop++) {
    const which = WAYS[f.kind];
    if (!which || !f[which]) return done(false, hop ? "stuck" : "no-form");
    if (used.has(which)) return done(false, "stuck");
    used.add(which);
    const from = f.kind;
    const moved = (x) => !!x && x !== TIMED_OUT && (x.captcha || x.code || (x.kind !== from && !!WAYS[x.kind]) || x.kind === "signin");
    const first = which === "link" ? (o.linkRetryMs || LINK_RETRY_MS) : (o.chooserMs || CHOOSER_MS);
    const second = which === "link" ? (o.linkMs || LINK_MS) : (o.chooserMs || CHOOSER_MS);
    if (which === "email") log("saved sign-in: a sign-in chooser, choosing email");
    for (let n = 1; n <= 2 && !moved(f); n++) {
      const still = !!f && f !== TIMED_OUT && f.kind === from && !!f[which];
      if (n === 1 || still) {
        if (n === 2) log("saved sign-in: " + (which === "link" ? "the Sign In link" : "Sign in with email") + " got no answer, clicked once more");
        await realClick(driver, which);
      }
      const until = Date.now() + (n === 1 ? first : second);
      do {
        await sleep(o.pollMs || POLL_MS);
        f = await capped(driver.evalJs(FORM_JS), CALL_MS);
      } while (!moved(f) && Date.now() < until);
    }
    if (!moved(f)) return done(false, "stuck");
    if (f.captcha) return done(false, "captcha");
    if (f.code) return done(false, "code");
  }
  // no form to type into: nothing was done (no-form, the #389 stop) or a way was taken (stuck, said)
  if (f.kind !== "signin" || !f.pass || !f.user) return done(false, used.size ? "stuck" : "no-form");
  const onSite = async () => { try { return !o.onHost || (await o.onHost()) === true; } catch (e) { return false; } };
  if (!(await onSite())) return done(false, "moved");
  if (!(await typeInto(driver, "user", u))) return done(false, "typing");
  if (!(await onSite())) return done(false, "moved");
  if (!(await typeInto(driver, "pass", p, onSite))) return done(false, (await onSite()) ? "typing" : "moved");
  // read back: the username itself, the password only by its length
  const back = await capped(driver.evalJs(`(() => { const a = ${mark("user")}, b = ${mark("pass")};
    return { user: a ? String(a.value || "") : "", n: b ? String(b.value || "").length : -1 }; })()`), CALL_MS);
  if (!back || back === TIMED_OUT || back.user.trim() !== u.trim() || back.n !== p.length) return done(false, "typing");
  // (2026-12-02, live on U.S. Bank's Workday) leave the password box the way a person does (Tab)
  // and let the form settle: Workday checks the boxes on blur and draws its Sign In again, and a
  // press that came straight after the last key was lost (the run waited out 15 s with the form
  // still filled). The parts are found again after it, in case they were drawn anew.
  await pressKey(driver, "Tab", "Tab", 9);
  await sleep(o.settleMs || SETTLE_MS);
  const f2 = await capped(driver.evalJs(FORM_JS), CALL_MS);
  if (f2 && f2 !== TIMED_OUT && f2.kind === "signin") f = f2;
  if (f.captcha) return done(false, "captcha");
  const before = await capped(driver.evalJs(STATE_JS), CALL_MS);
  const base = before && before !== TIMED_OUT ? before.errors : [];
  const press = async () => {
    if (f.submit) return realClick(driver, "submit");
    // no button of its own (a form sent with Enter): Enter in the password box
    await capped(driver.evalJs(`(() => { const el = ${mark("pass")}; if (el) el.focus(); })()`), CALL_MS);
    await capped(driver.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }), CALL_MS);
    await capped(driver.send("Input.dispatchKeyEvent", { type: "char", key: "Enter", text: "\r", unmodifiedText: "\r" }), CALL_MS);
    await capped(driver.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }), CALL_MS);
    return true;
  };
  if (!(await press())) return done(false, "stuck");
  const t1 = Date.now();
  const until = t1 + (o.waitMs || WAIT_MS);
  let gone = 0, again = false;
  while (Date.now() < until) {
    await sleep(o.pollMs || POLL_MS);
    const s = await capped(driver.evalJs(STATE_JS), CALL_MS);      // a navigation in between: read again
    const v = verdict(s === TIMED_OUT ? null : s, base);
    if (v === "gone") { if (++gone >= 2) return done(true, ""); continue; }
    gone = 0;
    if (v !== "wait") return done(false, v);
    // nothing happened at all (the box still there, no error, captcha or code): Sign In once more,
    // only if the boxes still hold what was typed. One extra press, never more.
    if (!again && Date.now() - t1 >= (o.retryMs || RETRY_MS)) {
      again = true;
      const f3 = await capped(driver.evalJs(FORM_JS), CALL_MS);
      if (!f3 || f3 === TIMED_OUT || f3.kind !== "signin") continue;
      f = f3;
      const still = await capped(driver.evalJs(`(() => { const a = ${mark("user")}, b = ${mark("pass")};
        return { user: a ? String(a.value || "") : "", n: b ? String(b.value || "").length : -1 }; })()`), CALL_MS);
      if (!still || still === TIMED_OUT || still.user.trim() !== u.trim() || still.n !== p.length) continue;
      log("saved sign-in: no answer to Sign In after " + (Date.now() - t1) + "ms, pressed once more");
      await press();
    }
  }
  return done(false, "timeout");
}

// ---------------------------------------------------------------------------- the words
// The bar's line when the saved sign-in did not get through (site: the company's name, else the
// site's host). Each hands the page to the person.
function failLine(site, why) {
  const s = String(site || "").trim() || "this site";
  switch (why) {
    case "captcha": return s + " wants to check you're a person. Do that here, then press Autofill and I'll fill in the rest.";
    case "code": return s + " sent you a code. Enter it here, then press Autofill and I'll fill in the rest.";
    case "verify": return s + " wants you to verify your email first. Do that, then press Autofill and I'll fill in the rest.";
    case "locked": return s + " says your account is locked. Sign in here once it's open again, and I'll update your saved sign-in.";
    case "timeout":
    case "stuck":
    case "moved":
    case "typing": return "I couldn't finish signing in to " + s + ". Press Sign In here, then Autofill.";
    default: return "Your saved " + s + " password didn't work. Sign in here and I'll update it.";
  }
}
const SIGNED_IN_LINE = "Signed in ✓";

module.exports = { signIn, typeInto, verdict, failLine, FORM_JS, STATE_JS, SIGNED_IN_LINE, signinFormPage, signinStatePage };

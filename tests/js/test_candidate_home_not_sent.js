// Candidate Home is not a confirmation (a real Workday tenant, 2026-12-01), under node with a fake
// page (tests/test_after_submit.py runs it).
//
// The person struggled with sign-in and account creation, never reached the application's Review
// page and never submitted. They landed on Workday's Candidate Home: "Welcome | My Tasks | You have
// no tasks. | My Applications | Active (0) | Inactive (1) | <an older job> | Declined. Thank You
// For Applying". The app said "Sent, and the site confirmed it." on two separate grounds:
//  1. detectSuccess: the Workday recipe's text marker "Thank you for applying" counted because the
//     form was gone; it was the OLD application's status label.
//  2. sent_watch.js: a Submit-worded button pressed during sign-in / account setup had been noted,
//     so Candidate Home "right after a Submit press" read as sent.
// The real success cases (the completed-application URL; the "Application Submitted" dialog over
// Candidate Home; Candidate Home with an active application after the Review page's own Submit)
// must still count. Everyone and every site here is made up.
"use strict";
const path = require("path");
const ROOT = path.join(__dirname, "..", "..");
const { sentVerdict, SENT_PROBE_JS } = require(path.join(ROOT, "shell-electron", "sent_watch.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

const HOST = "brightwater.wd5.myworkdayjobs.com";
const BASE = "https://" + HOST + "/en-US/BrightwaterCareers";
const APPLY = BASE + "/job/Remote/Data-Analyst_R-2201/apply/applyManually";
const DONE = BASE + "/jobTasks/completed/application";
const HOME = BASE + "/userHome";
const LOGIN = BASE + "/login";

const HOME_TEXT_0 = "Welcome, Dana Rivers My Tasks You have no tasks. My Applications Active (0) Inactive (1) "
  + "Inventory Planner Declined. Thank You For Applying Suggested Jobs Data Analyst Field Technician "
  + "Thank you for your interest in careers at Brightwater. By creating your candidate account, you can check the status of your application.";
const HOME_TEXT_1 = HOME_TEXT_0.replace("You have no tasks.", "You have no more tasks.").replace("Active (0)", "Active (1) Data Analyst Submitted");

// ---- 1. detectSuccess on a fake page ---------------------------------------------------------
{
  const page = { text: "", dialogs: [], submit: false, items: [] };
  const body = { get textContent() { return page.text; }, querySelectorAll: () => [], querySelector: () => null };
  const dialogEl = (text) => ({ textContent: text, getAttribute: () => null, ownerDocument: null,
                                getBoundingClientRect: () => ({ width: 400, height: 200 }) });
  const itemEl = (text) => ({ textContent: text, getAttribute: () => null, contains: () => false });
  const btn = { textContent: "Submit", getAttribute: () => null, disabled: false, readOnly: false,
                getBoundingClientRect: () => ({ width: 80, height: 30, left: 10, top: 10, right: 90, bottom: 40 }) };
  global.window = { getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }), addEventListener() {},
                    innerWidth: 1280, innerHeight: 900, scrollX: 0, scrollY: 0 };
  global.document = {
    body, documentElement: body, readyState: "complete", addEventListener() {}, getElementById: () => null, querySelector: () => null,
    querySelectorAll: (sel) => (/role='dialog'/.test(sel) ? page.dialogs.map(dialogEl)
      : /role='listitem'/.test(sel) ? page.items.map(itemEl)
      : /pageFooterNextButton|bottom-navigation-next-button/.test(sel) && page.submit ? [btn] : []),
  };
  global.location = { hostname: HOST, href: HOME };
  global.CSS = { escape: (s) => String(s) };
  global.HTMLInputElement = class {}; global.HTMLSelectElement = class {}; global.HTMLTextAreaElement = class {};
  require(path.join(ROOT, "extension", "autofill_core.js"));
  const F = window.TailorAutofill;
  const seen = (url) => F.detectSuccess(F.recipeFor(url), url);
  const wd = F.recipeFor(HOME);
  assert(wd && wd.id === "workday", "the Workday recipe");
  assert(!wd.success_markers.some((m) => m.text === "Congratulations"), "no bare 'Congratulations' text marker: a word, not a confirmation");

  // the incident: Candidate Home, an old application's "Thank You For Applying", no dialog
  page.text = HOME_TEXT_0;
  assert(seen(HOME) === false, "Candidate Home's list of past applications is not a confirmation");
  assert(seen(BASE + "/") === false, "nor by its words alone at another address (My Applications + My Tasks + Welcome)");
  page.items = ["Inventory Planner Declined. Thank You For Applying"];
  assert(seen(HOME) === false, "nor with the status inside a list entry");
  page.items = [];
  // the generic no-recipe wording, on a portal of the same shape
  assert(F.detectSuccess(null, "https://careers.example.org/portal/home") === false, "no recipe: an account page's status label is not a confirmation either");

  // the real success cases still count
  page.dialogs = ["Application Submitted Thank you for your interest in joining our team. You have no more tasks. Return to Home"];
  assert(seen(HOME) === true, "the Application Submitted dialog over Candidate Home (2026-11-19)");
  page.dialogs = ["Thank you for applying, Dana!"];
  assert(seen(HOME) === true, "the generic thank-you words inside an open dialog still count over an account page");
  page.dialogs = [];
  assert(seen(DONE) === true, "the completed-application URL, whatever the page lists");

  // a page-level confirmation (not an account page) still counts
  page.text = "Thank you for applying! We will review your application and be in touch.";
  assert(seen(BASE + "/job/Remote/Data-Analyst_R-2201/apply/thanks") === true, "the page's own thank-you, form gone");
  assert(F.detectSuccess(null, "https://careers.example.org/apply/42") === true, "no recipe: the generic words on a plain thank-you page");
  page.submit = true;
  assert(seen(APPLY) === false, "never while the Submit button is on the page");
  page.submit = false;

  // the words only as entries in a list of applications (no account words): not this page's answer
  page.text = "Your applications Inventory Planner Thank you for applying Field Technician In review";
  page.items = ["Inventory Planner Thank you for applying", "Field Technician In review"];
  assert(seen(BASE + "/applications") === false, "a status label in a list entry is not a confirmation");
  assert(F.detectSuccess(null, "https://careers.example.org/applications") === false, "no recipe: the same");
  page.text = "Thank you for applying! Your applications Inventory Planner Thank you for applying";
  assert(seen(BASE + "/applications") === true, "the same words also as the page's own message: counts");
  page.items = [];

  delete global.window; delete global.document; delete global.location;
}

// ---- 2. the Submit-press note in the probe (SENT_PROBE_JS) on fake pages ----------------------
// A fake page: its handlers, its buttons and fields, and a sessionStorage that survives a navigation.
function fakePage(store, o) {
  const handlers = [];
  const box = (w, h) => () => ({ width: w, height: h });
  const pw = { getBoundingClientRect: box(o.password ? 200 : 0, o.password ? 30 : 0) };
  const form = o.formPassword ? { querySelector: (s) => (/password/.test(s) ? pw : null) } : null;
  const buttons = (o.buttons || []).map((b) => ({
    innerText: b.words, value: "", getAttribute: (a) => (a === "aria-label" ? b.words : a === "data-automation-id" ? (b.aid || null) : null),
    getBoundingClientRect: box(80, 30),
    closest(sel) {
      if (/^button, \[role='button'\]/.test(sel)) return this;
      if (/^form, \[role='dialog'\]/.test(sel)) return form;
      const m = /data-automation-id='([^']+)'/.exec(sel);
      if (m) return b.aid === m[1] ? this : null;
      return null;
    },
  }));
  const win = {};
  const doc = {
    body: { innerText: o.text || "" },
    addEventListener: (ev, fn) => handlers.push([ev, fn]),
    querySelectorAll: (sel) => (/password/.test(sel) ? (o.password ? [pw] : [])
      : /role='dialog'/.test(sel) ? (o.dialogs || []).map((t) => ({ innerText: t, getAttribute: () => null }))
      : /^button/.test(sel) ? buttons : []),
  };
  const u = new URL(o.url);
  const loc = { href: o.url, hostname: u.hostname, pathname: u.pathname };
  const probe = () => new Function("window", "document", "location", "sessionStorage", "return " + SENT_PROBE_JS)(win, doc, loc, store);
  const press = (i) => { for (const [ev, fn] of handlers) if (ev === "click") fn({ target: { closest: (s) => buttons[i].closest(s) } }); };
  return { probe, press, win };
}
function storage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
}
{
  const WIZ = "bottom-navigation-next-button";
  // the incident: a Submit-worded press on the sign-in page, then Candidate Home with Active (0)
  {
    const store = storage();
    const since = Date.now() - 60_000;
    const login = fakePage(store, { url: LOGIN, password: true, buttons: [{ words: "Submit" }] });
    login.probe(); login.press(0);
    eq(login.probe().clickedAt, 0, "a Submit press on a sign-in page is not noted");
    const verify = fakePage(store, { url: BASE + "/verify?token=abc", buttons: [{ words: "Submit" }] });
    verify.probe(); verify.press(0);
    eq(verify.probe().clickedAt, 0, "nor on a verify-email page");
    const acct = fakePage(store, { url: BASE + "/job/Remote/Data-Analyst_R-2201/apply", formPassword: true, buttons: [{ words: "Submit", aid: WIZ }] });
    acct.probe(); acct.press(0);
    eq(acct.probe().clickedAt, 0, "nor in a sign-in window (a form with a password field) over the job page");
    const other = fakePage(store, { url: APPLY, buttons: [{ words: "Submit" }] });
    other.probe(); other.press(0);
    eq(other.probe().clickedAt, 0, "on Workday, a Submit-worded button that is not the wizard's own is not noted");
    const home = fakePage(store, { url: HOME, text: HOME_TEXT_0 }).probe();
    assert(home.home === true && home.active === 0 && home.submitShown === false && home.success === false, "Candidate Home read: " + JSON.stringify(home));
    assert(sentVerdict(home, { host: HOST, since, now: Date.now() }) === null, "Candidate Home after a sign-in struggle is NOT sent");
    // even if a press had been noted (an older engine, or the shell's own click), Active (0) says nothing is in progress
    store.setItem("__sjSubmitAt", String(Date.now() - 150_000));
    const home2 = fakePage(store, { url: HOME, text: HOME_TEXT_0 }).probe();
    assert(home2.clickedAt > 0 && sentVerdict(home2, { host: HOST, since: Date.now() - 300_000, now: Date.now() }) === null, "Active (0) is never a home verdict");
  }
  // the real case: the Review page's own Submit, then Candidate Home with an active application
  {
    const store = storage();
    const since = Date.now() - 60_000;
    const review = fakePage(store, { url: APPLY, buttons: [{ words: "Submit", aid: WIZ }] });
    review.probe(); review.press(0);
    assert(review.probe().clickedAt > 0, "the wizard's own Submit on the Review page is noted");
    const home = fakePage(store, { url: HOME, text: HOME_TEXT_1 }).probe();
    assert(home.active === 1 && home.clickedAt > 0, "Candidate Home with Active (1): " + JSON.stringify(home));
    eq(sentVerdict(home, { host: HOST, since, now: Date.now() }), { how: "home", phrase: "" }, "Active (1) after the Review page's Submit is sent");
    const done = fakePage(store, { url: DONE, text: HOME_TEXT_1, dialogs: ["Application Submitted You have no more tasks. Return to Home"] }).probe();
    eq(sentVerdict(done, { host: HOST, since, now: Date.now() }), { how: "url", phrase: "Application Submitted You have no more tasks. Return to Home" }, "the completed-application page with its dialog");
  }
  // another site: a plain Submit on an application page is still noted; on its login page it is not
  {
    const store = storage();
    const app = fakePage(store, { url: "https://careers.example.org/apply/42", buttons: [{ words: "Submit application" }] });
    app.probe(); app.press(0);
    assert(app.probe().clickedAt > 0, "a non-Workday application's Submit is noted");
    const s2 = storage();
    const lg = fakePage(s2, { url: "https://careers.example.org/sign-in", buttons: [{ words: "Submit" }] });
    lg.probe(); lg.press(0);
    eq(lg.probe().clickedAt, 0, "its sign-in page's Submit is not");
  }
}

// ---- 3. the verdict, pure ---------------------------------------------------------------------
{
  const now = 2_000_000_000, since = now - 60_000;
  const o = { host: HOST, since, now };
  const home = { url: HOME, home: true, submitShown: false, clickedAt: now - 3000 };
  assert(sentVerdict(Object.assign({}, home, { active: 0 }), o) === null, "Active (0): never home-sent");
  eq(sentVerdict(Object.assign({}, home, { active: 1 }), o), { how: "home", phrase: "" }, "Active (1) after a Submit press");
  eq(sentVerdict(Object.assign({}, home, { active: -1 }), o), { how: "home", phrase: "" }, "no count shown: the press decides, as before");
  eq(sentVerdict(home, o), { how: "home", phrase: "" }, "an older probe without the count");
  eq(sentVerdict(Object.assign({}, home, { url: DONE, active: 0 }), o), { how: "url", phrase: "" }, "the completed URL wins over the count");
}
console.log("ok");

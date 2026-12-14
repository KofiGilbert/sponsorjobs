// The Browser pane's preload (2026-12-02, saved sign-ins): notices the person signing in on a job
// site, so the app can save that sign-in once it worked, with no prompt (main.js onSigninAttempt,
// signinWorked; the owner: "just save it").
//
// It runs in the preload's own isolated world (contextIsolation): the site's scripts cannot reach
// it, and it exposes NOTHING to the page. It only listens: when a sign-in form is sent (a submit,
// a click on its Sign In button, Enter in its boxes), it reads the email or username and the
// password from the form and hands them to the main process over IPC, in memory only. The main
// process holds them until the sign-in worked (then saves them, encrypted) or did not (then drops
// them); they are never sent to the engine, the model, a log, or a file other than that one.
//
// Not taken: a form with two different passwords (a change-password form), a password with no
// email or username box before it, a box marked for robots, or a click on Forgot / Create /
// another company's sign-in. Main frame only (the preload does not run in frames).
//
// Only the person's own sign-in: every event it acts on is a real (trusted) one, and a form sent
// without a real key or press just before it (a page script's requestSubmit) is not taken. A
// page's script can neither make a trusted event nor reach this world.
//
// Self-contained (a sandboxed preload can only require "electron"); tests/js/test_remember_signins.js
// runs this same file in a headless page, where there is no require and it hands to a page variable.
"use strict";

(function () {
  let send = null, sendLink = null;
  try {
    // eslint-disable-next-line global-require
    const { ipcRenderer } = require("electron");
    send = (d) => ipcRenderer.send("signins:attempt", d);
    sendLink = (d) => ipcRenderer.send("pane:link", d);
  } catch (e) {
    send = (d) => { window.__sjSigninAttempts = (window.__sjSigninAttempts || []).concat([d]); };
    sendLink = (d) => { window.__sjPaneLinks = (window.__sjPaneLinks || []).concat([d]); };
  }

  const shown = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  };
  const aid = (el) => String((el && el.getAttribute && el.getAttribute("data-automation-id")) || "");
  const SKIP_TYPES = /^(hidden|password|checkbox|radio|submit|button|file|image|reset|search|range|color|date|number)$/i;
  const robot = (el) => /robot|honeypot|bee|website|url/i.test([el.name, el.id, aid(el), el.getAttribute("aria-label"),
    el.labels && el.labels[0] && el.labels[0].textContent].join(" "));
  const named = (el) => /user|email|e-mail|login|account|sign/i.test([el.type, el.name, el.id, el.autocomplete, aid(el)].join(" "));
  // never a sign-in: Forgot, Create, Sign up, another company's sign-in, Cancel, Show password
  const BAD = /forgot|reset|create|sign ?up|register|new account|google|apple|microsoft|linkedin|facebook|indeed|cancel|back|close|show|hide/i;

  function grab() {
    const pws = [...document.querySelectorAll('input[type="password"]')].filter((p) => shown(p) && String(p.value || ""));
    if (!pws.length || pws.length > 2) return null;
    if (pws.length === 2 && pws[0].value !== pws[1].value) return null;           // change password
    const pass = pws[0];
    const inScope = (el) => !pass.form || el.form === pass.form;
    const before = [...document.querySelectorAll("input")].filter((el) => !SKIP_TYPES.test(el.type || "text") && shown(el)
      && inScope(el) && !robot(el) && String(el.value || "").trim()
      && (pass.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING));
    const user = before.filter(named).pop() || before.pop();
    if (!user) return null;
    return { username: String(user.value).trim().slice(0, 320), password: String(pass.value).slice(0, 512), create: pws.length === 2 };
  }

  // the person's last real key or press: a submit counts only right after one
  const INPUT_MS = 3000;
  let lastInput = 0;
  const noteInput = (e) => { if (e && e.isTrusted) lastInput = Date.now(); };
  document.addEventListener("keydown", noteInput, true);
  document.addEventListener("pointerdown", noteInput, true);
  document.addEventListener("mousedown", noteInput, true);

  let lastKey = "", lastAt = 0;
  function fire(createOnly) {
    let d = null;
    try { d = grab(); } catch (e) { d = null; }
    if (!d || (createOnly && !d.create)) return;
    const key = d.username + "\u0000" + d.password.length;
    const t = Date.now();
    if (key === lastKey && t - lastAt < 1500) return;         // a click and its submit: once
    lastKey = key; lastAt = t;
    try { send(d); } catch (e) { /* the app is gone */ }
  }

  // (2026-12-14, The Home Depot) a link that opens a new tab, pressed by a real press (the person's,
  // or the agent's own real click): its address, and whether the page shows an application form
  // yet, go to the main process before the tab opens (pointerdown comes well before the click). On
  // the job page that tab is the application itself and loads in the pane (popup_policy.decide);
  // a window from a form the person is filling still gets its own small window.
  const FILL_SKIP = /^(hidden|search|submit|button|image|reset)$/i;
  function formShown() {
    const els = [...document.querySelectorAll("input, select, textarea")].filter((el) => shown(el) && !FILL_SKIP.test(el.type || "")
      && !(el.closest && el.closest('[role="search"]')));
    return els.length >= 2 || els.some((el) => /^(password|file)$/i.test(el.type || ""));
  }
  function noteLink(e) {
    if (!e || !e.isTrusted) return;
    const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a || !a.href) return;
    const t = String(a.getAttribute("target") || "").toLowerCase();
    if (!t || /^_(self|top|parent)$/.test(t)) return;
    let jobStage = false;
    try { jobStage = !formShown(); } catch (x) { jobStage = false; }
    try { sendLink({ href: String(a.href).slice(0, 2048), jobStage }); } catch (x) { /* the app is gone */ }
  }
  document.addEventListener("pointerdown", noteLink, true);
  document.addEventListener("click", noteLink, true);
  document.addEventListener("keydown", (e) => { if (e && e.key === "Enter") noteLink(e); }, true);

  const label = (el) => String((el.innerText || el.value || el.getAttribute("aria-label") || el.textContent || "")).replace(/\s+/g, " ").trim();
  document.addEventListener("submit", (e) => {
    if (!e || !e.isTrusted || Date.now() - lastInput > INPUT_MS) return;
    fire();
  }, true);
  document.addEventListener("click", (e) => {
    if (!e || !e.isTrusted) return;
    const t = e.target && e.target.closest ? e.target.closest('button, input[type="submit"], input[type="button"], [role="button"], a, [aria-label]') : null;
    if (!t) return;
    const w = label(t) + " " + aid(t);
    // the person creating their own account (its Create Account button): taken too, only when
    // both password boxes hold the same password (grab), and saved once it worked
    if (/^create account\b/i.test(w) || /createAccountSubmitButton/.test(w)) { fire(true); return; }
    if (BAD.test(w)) return;
    if (!/sign ?in|log ?in|login|log on|sign on|continue|next|submit|^go\b/i.test(w) && t.type !== "submit") return;
    fire();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (!e || !e.isTrusted || e.key !== "Enter") return;
    const t = e.target;
    if (!t || t.tagName !== "INPUT") return;
    fire();
  }, true);
})();

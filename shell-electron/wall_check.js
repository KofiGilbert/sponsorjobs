// A wall we are NOT allowed to walk through (CLAUDE.md 7): a captcha or a sign-in gate is the
// site saying it does not want an automated submission. Read after Autofill so the apply path can
// stop and hand back to the person, never so it can try to get around it. Nothing here touches,
// hides or answers a challenge: it only says whether the person can see one.
//
// (2026-12-25, PayPal on Eightfold) Only a challenge the person can SEE is a wall. An invisible
// reCAPTCHA (a 0 x 0 frame, its holder carrying [data-sitekey], size=invisible, the corner badge)
// asks nothing of anyone, and counting it said "This form has a captcha" on a plain form and
// skipped the finish. A visible "I'm not a robot" box, an hCaptcha or Turnstile widget, or an
// open image-challenge window still counts.
//
// Pure (no Electron): tests/js/test_autofill_round4.js runs WALL_JS in a browser page.
"use strict";

const WALL_JS = `(() => {
  const CHALLENGE = /recaptcha|hcaptcha|turnstile|challenges\\.cloudflare|arkoselabs|funcaptcha|\\bcaptcha\\b/i;
  const shown = (e) => {
    try {
      if (e.closest && e.closest(".grecaptcha-badge, .grecaptcha-logo")) return false;
      if (/[?&]size=invisible\\b/i.test(String(e.getAttribute("src") || ""))) return false;
      if (/invisible/i.test(String(e.getAttribute("data-size") || ""))) return false;
      const r = e.getBoundingClientRect();
      if (r.width < 100 || r.height < 50) return false;
      if (r.bottom < 0 || r.right < 0 || r.top > Math.max(document.documentElement.scrollHeight || 0, (window.innerHeight || 0) + 5000)
          || r.left > (window.innerWidth || 1200)) return false;
      for (let n = e, i = 0; n && n.nodeType === 1 && i < 12; n = n.parentElement, i++) {
        const cs = getComputedStyle(n);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.1) return false;
        if (n.getAttribute("aria-hidden") === "true") return false;
      }
      return true;
    } catch (x) { return false; }
  };
  let captcha = false;
  for (const f of document.querySelectorAll("iframe")) {
    if (CHALLENGE.test(String(f.getAttribute("src") || "")) && shown(f)) { captcha = true; break; }
  }
  if (!captcha) for (const e of document.querySelectorAll("[data-sitekey], .g-recaptcha, .h-captcha, .cf-turnstile, #challenge-stage")) {
    if (shown(e)) { captcha = true; break; }
  }
  const login = /sign in|log in|create an account/i.test(document.body.innerText || '')
    && !!document.querySelector('input[type=password]');
  return captcha ? 'captcha' : (login ? 'login' : '');
})()`;

module.exports = { WALL_JS };

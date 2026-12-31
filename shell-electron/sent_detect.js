// Did the person actually send this application? ONE detector for the whole shell (2026-11-26).
//
// The app never submits: the person presses the site's own Submit. Until now the only way to
// know it went through was the confirmation-page watch (applied_watch.js), and it missed a form
// inside a frame that reset itself to blank after Submit (Instacart's Greenhouse frame on
// instacart.careers, 2026-11-26: the employer emailed a confirmation, the app saw nothing).
// So the question is answered from several independent kinds of evidence, each with a
// confidence, combined per application, and application:submitted is announced ONCE per record:
//
//   page        the site's thank-you text, in the top page or in ANY frame: the recipe's marker
//               (0.95) or the model reading the changed page (0.9). Either is enough alone, but
//               only after the person's own Submit press in this watch (2026-12-24): with no
//               press, no thank-you text counts.
//   network     after the person's own (trusted) click on a submit-like control, a POST / PUT
//               from the application page that the server answered 2xx (or a 3xx redirect, a
//               classic form post): a known applicant tracking system's submit endpoint (0.8) or
//               any form post to the application's own site (0.65). Never enough alone: a site
//               that answers 200 with "please fix the errors" keeps the filled form on screen.
//   form-reset  the filled form went blank, or went away, after that click (0.6). Never enough
//               alone; network + form-reset is (Instacart's case).
//   popup       the site opened a new window right after the click (0.3), a hint only.
//   said-yes    the person said "yes, I sent it" (1.0).
//
// (The person's own confirmation EMAIL is the engine's evidence: ui/app.py, inbox/matching.py.)
//
// Combined as independent signals, 1 - prod(1 - c) over the kinds seen; it fires at FIRE_AT.
//
// (2026-12-31, JPMorgan Chase on Oracle: Submit pressed, the site answered 200, folded its form
// into cards reading "Fields to fix: 1" and showed "You have 2 issues that need to be fixed". The
// post and the vanished fields together marked it Applied, the celebration played and the person
// was taken to the Tracker, with nothing sent.) So:
//   * a post to the application's own site is any save, not a send: with the form gone it still
//     never fires. It needs the page's own words, or the person's yes; else they are asked;
//   * a known hiring system's submit with the form gone is HELD: it fires only once the page has
//     been looked at for HOLD_MS after it with no sign of trouble on it (look());
//   * trouble on the page after the press (a field marked invalid, an error shown, or the model
//     reading "the site did not take it") ends that press: nothing before it counts (refused()).
// Everything that depends on the click (network, form-reset, popup) belongs to the LAST click:
// a new click starts them over, so an earlier failed attempt never adds to a later one.
//
// Privacy: a request is reduced at once to method, host, a path shape (numbers and ids blanked)
// and status. Request bodies, query strings and form values are never read, kept or logged.
//
// Pure (no Electron): tests/js/test_sent_detect.js runs it under node. main.js owns the wiring;
// other shell code (the frame walk) only calls signal().
"use strict";

const WEIGHT = {
  "page-marker": 0.95,
  "page-model": 0.9,
  "network-ats": 0.8,
  "network": 0.65,
  "form-reset": 0.6,
  "popup": 0.3,
  "said-yes": 1,
};
const FIRE_AT = 0.85;
const HOLD_MS = 6 * 1000;                  // a send with no thank-you text waits this long, watched
const CLICK_WINDOW_MS = 2 * 60 * 1000;     // what follows a click this soon is about that click
const MIN_FILLED = 3;                      // a "reset" needs a form that really was filled
// (2026-12-03, Tyson Foods on Workday) a press the page noted well before this application's watch
// began (the job page's "Apply Manually", kept by the page across its steps) is not the person's
// Submit: it never makes a later step change look like leaving after a send
const PRE_ARM_MS = 15 * 1000;
// (2026-12-24) a thank-you page is about the person's Submit only this long after it
const PAGE_WINDOW_MS = 15 * 60 * 1000;

// --------------------------------------------------------------------------- sites and paths

// "jobs.example.co.uk" -> "example.co.uk"; "boards.greenhouse.io" -> "greenhouse.io".
function siteOf(url) {
  let host = "";
  try { host = (new URL(url).hostname || "").toLowerCase(); } catch (e) { return ""; }
  return siteOfHost(host);
}
function siteOfHost(host) {
  const parts = String(host || "").toLowerCase().replace(/^www\./, "").split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const second = parts[parts.length - 2];
  const short = parts[parts.length - 1].length === 2 && /^(co|com|ac|org|net|gov|edu)$/.test(second);
  return parts.slice(short ? -3 : -2).join(".");
}

// The path with its numbers and ids blanked, short: "/acme/jobs/:n". Never the query.
function pathShape(pathname) {
  return String(pathname || "/")
    .split("/")
    .map((seg) => (/^\d+$/.test(seg) ? ":n"
      : /^[0-9a-f-]{16,}$/i.test(seg) || /^[A-Za-z0-9_-]{24,}$/.test(seg) ? ":id" : seg))
    .join("/")
    .slice(0, 80);
}

// Known submit endpoints. Host first (the hiring system's own family), then the path; Ashby
// names the operation in its address (?op=...), the only query part ever looked at.
const ATS = [
  { ats: "Greenhouse", host: /(^|\.)greenhouse\.io$/, path: /\/jobs\/\d+\/?$|\/job_app\/?$|\/applications?\/?$|\/apply\/?$/i },
  { ats: "Lever", host: /(^|\.)lever\.co$/, path: /\/apply\/?$/i },
  { ats: "Ashby", host: /(^|\.)ashbyhq\.com$/, path: /\/application(s)?\/(submit|form)/i,
    op: /submit.*application|application.*submit/i },
  { ats: "Workday", host: /(^|\.)(myworkdayjobs|myworkday|myworkdaysite|workday)\.com$/, path: /(^|\/)submit(application)?(\/|$)/i },
  { ats: "iCIMS", host: /(^|\.)icims\.com$/, path: /(^|\/)(submit|submitapplication)(\/|$)/i },
  { ats: "SmartRecruiters", host: /(^|\.)smartrecruiters\.com$/, path: /\/applications?(\/|$)|(^|\/)submit(\/|$)/i },
  { ats: "SuccessFactors", host: /(^|\.)(successfactors\.(com|eu)|sapsf\.(com|eu))$/, path: /submit|applyjob|jobapply/i },
  { ats: "Taleo", host: /(^|\.)taleo\.net$/, path: /submit|apply\.jsf/i },
  { ats: "Workable", host: /(^|\.)workable\.com$/, path: /\/apply\/?$|\/candidates?\/?$/i },
  { ats: "Recruitee", host: /(^|\.)recruitee\.com$/, path: /\/candidates\/?$/i },
  { ats: "Jobvite", host: /(^|\.)jobvite\.com$/, path: /(^|\/)(apply|submit)(\/|$)/i },
  { ats: "BambooHR", host: /(^|\.)bamboohr\.com$/, path: /applicationsubmit|\/apply\/?$/i },
];

// Requests that are never an application: tracking, error reports, captchas, chat widgets.
const NOISE_HOST = /(^|\.)(google-analytics|googletagmanager|doubleclick|googlesyndication|google|gstatic|recaptcha|hcaptcha|cloudflare|cloudflareinsights|segment|segment\.io|sentry|sentry\.io|datadoghq|browser-intake-datadoghq|hotjar|fullstory|newrelic|nr-data|amplitude|mixpanel|intercom|intercomcdn|launchdarkly|optimizely|heapanalytics|clarity|bing|facebook|linkedin|licdn|twitter|tiktok|onetrust|cookielaw|trustarc|qualtrics|pendo|walkme|zendesk|bugsnag|logrocket|statsig|braze|appcues|px-cloud|perimeterx|arkoselabs|funcaptcha)\.[a-z.]+$/i;
const NOISE_PATH = /(^|\/)(log|logs|logging|track|tracking|analytics|events?|collect|beacon|metrics|telemetry|rum|pixel|ping|heartbeat|autosave|save_?draft|draft|validate|validation|upload|uploads|parse|resume_?parse|parse_?resume|presign|presigned|s3|attachments?|files?|session|csrf|token|refresh|login|signin|sign_in|auth|oauth|consent|cookies?|captcha|graphql\/log)(\/|$|\.)/i;

// {kind: "network-ats" | "network", ats, method, host, path, status} for a request that can be
// an application being sent, else null. ``sites``: the application's own sites (its pages and
// frames); a generic post counts only to one of them.
function classifyRequest(req, sites) {
  const status = Number(req && req.status) || 0;
  if (!(status >= 200 && status < 400)) return null;
  return classifyAny(req, sites);
}
// The same reading whatever the server answered: is this request the application being sent?
// (A 4xx or 5xx answer to it after the person's Submit means the site did not take it.)
function classifyAny(req, sites) {
  const method = String((req && req.method) || "").toUpperCase();
  if (!/^(POST|PUT|PATCH)$/.test(method)) return null;
  const status = Number(req.status) || 0;
  let u = null;
  try { u = new URL(req.url); } catch (e) { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  if (NOISE_HOST.test(host)) return null;
  const out = { method, host, path: pathShape(u.pathname), status };
  for (const a of ATS) {
    if (!a.host.test(host)) continue;
    let op = "";
    try { op = u.searchParams.get("op") || u.searchParams.get("operationName") || ""; } catch (e) { op = ""; }
    if (a.path.test(u.pathname) || (a.op && op && a.op.test(op))) return Object.assign(out, { kind: "network-ats", ats: a.ats });
  }
  if (NOISE_PATH.test(u.pathname)) return null;
  const type = String(req.type || "");
  if (type && !/^(Document|XHR|Fetch|Other)$/i.test(type)) return null;
  const site = siteOfHost(host);
  if (!sites || !site || !(sites.has ? sites.has(site) : sites.includes(site))) return null;
  return Object.assign(out, { kind: "network", ats: "" });
}

// The words the Tracker's timeline shows for each kind of evidence.
function labelOf(e) {
  if (!e) return "";
  if (e.kind === "page-marker" || e.kind === "page-model") return "thank-you page";
  if (e.kind === "network-ats") return "sent to " + (e.ats || "the hiring system");
  if (e.kind === "network") return "sent to the site";
  if (e.kind === "form-reset") return e.gone ? "form closed after Submit" : "form cleared after Submit";
  if (e.kind === "popup") return "the site opened a window";
  if (e.kind === "said-yes") return "you said yes";
  return "";
}
// The family each kind belongs to: one per family counts (the strongest).
const FAMILY = { "page-marker": "page", "page-model": "page", "network-ats": "network", "network": "network",
                 "form-reset": "form", "popup": "popup", "said-yes": "said" };
const CLICK_BOUND = new Set(["network", "form", "popup"]);

function combine(list) {
  let miss = 1;
  for (const e of list) miss *= 1 - Math.max(0, Math.min(1, e.confidence));
  return 1 - miss;
}

// ------------------------------------------------------------------------------- the probe

// Read in the page (the top page, or a frame's isolated world). Arms once per document a note of
// the person's OWN click (event.isTrusted) on a submit-like control, with how many fields were
// filled at that moment, kept in sessionStorage so a navigation or a frame reset still knows.
// Returns {url, clickAt, filledAtClick, filledNow, fieldsNow}. Counts only, never a value.
const CLICK_PROBE_JS = `(() => {
  const SUBMITISH = /^(submit|send|apply|finish|complete|confirm)\\b|\\b(submit|send) (my |your |the )?application\\b/i;
  const NOT = /^(next|continue|back|previous|save|upload|add|remove|delete|cancel|sign ?in|log ?in|search|attach|edit|close)\\b/i;
  const words = (el) => String((el && (el.innerText || el.value || el.getAttribute("aria-label") || el.title)) || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  const count = () => {
    let filled = 0, fields = 0;
    for (const el of document.querySelectorAll("input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='reset']):not([type='image']), textarea, select")) {
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) continue;
      fields++;
      const t = (el.type || "").toLowerCase();
      if (t === "checkbox" || t === "radio") { if (el.checked) filled++; }
      else if (el.tagName === "SELECT") { if (el.selectedIndex > 0) filled++; }
      else if (t === "file") { if (el.files && el.files.length) filled++; }
      else if (String(el.value || "").trim()) filled++;
    }
    return { filled, fields };
  };
  // What the page itself marks wrong: a visible field marked invalid, a visible error element with
  // words in it. A count only, never the words.
  const troubles = () => {
    let n = 0;
    const ERR = /(^|[-_ ])(errors?|invalid|has-error|is-invalid)([-_ ]|$)/i;
    for (const el of document.querySelectorAll("[aria-invalid='true'], [class*='error' i], [class*='invalid' i], [id*='error' i]")) {
      const r = el.getBoundingClientRect();
      if (!(r.width > 1 && r.height > 1)) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
      if (el.getAttribute("aria-invalid") === "true") { n++; continue; }
      const name = (String(el.getAttribute("class") || "") + " " + String(el.id || "")).replace(/([a-z])([A-Z])/g, "$1-$2");
      const t = String(el.innerText || "").trim();
      if (ERR.test(name) && t && t.length <= 300) n++;
    }
    return n;
  };
  if (!window.__sjSentProbe) {
    window.__sjSentProbe = true;
    const note = (e) => {
      try {
        if (!e.isTrusted) return;
        const b = e.target && e.target.closest && e.target.closest("button, [role='button'], input[type='submit'], input[type='button'], a");
        if (!b) return;
        const w = words(b);
        const typed = (b.type || "").toLowerCase() === "submit";
        if (NOT.test(w) || !(SUBMITISH.test(w) || (typed && !w))) return;
        const c = count();
        const rec = JSON.stringify({ at: Date.now(), filled: c.filled });
        window.__sjSentClick = rec;
        try { sessionStorage.setItem("__sjSentClick", rec); } catch (e2) { /* storage off */ }
      } catch (e3) { /* never in the page's way */ }
    };
    document.addEventListener("pointerdown", note, true);
    document.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") note(e); }, true);
  }
  let rec = null;
  try { rec = JSON.parse(window.__sjSentClick || sessionStorage.getItem("__sjSentClick") || "null"); } catch (e) { rec = null; }
  const c = count();
  return { url: location.href, clickAt: rec ? Number(rec.at) || 0 : 0, filledAtClick: rec ? Number(rec.filled) || 0 : 0,
           filledNow: c.filled, fieldsNow: c.fields, trouble: rec ? troubles() : 0 };
})()`;

// ------------------------------------------------------------------ the app's own presses
// (2026-12-25, Outreach on Lever and BioMarin on Jobvite marked Applied with nothing sent) The
// press notes count a trusted press on a Submit-like control, and the app's OWN presses are
// trusted too: the walk and the finish press "Apply for this job", "Continue to apply", "Confirm"
// through the DevTools protocol. Every Input command the app sends there is noted here as a time
// span (main.js markInputOf), and a press the page stamped inside one, give or take a moment, is
// the app's, never the person's Submit, in any watch. The person's own presses (with the mouse, or
// passed through Maud's window) never go through those commands, so they always count, even while
// the app is still at work on the page.
const APP_INPUT_MARGIN_MS = 250;
const APP_INPUT_OPEN_MS = 10000;       // a command that never answered: its span ends here
const _appInput = [];                  // [{from, to}] newest last; to = 0 while the command runs
// One Input command starts (returns its end(), called when it is answered).
function appInput(at) {
  const span = { from: Number(at) || Date.now(), to: 0 };
  _appInput.push(span);
  if (_appInput.length > 400) _appInput.splice(0, _appInput.length - 400);
  return (t) => { span.to = Number(t) || Date.now(); };
}
// Did the app itself press at this moment (ms)?
function drivenAt(ms) {
  const t = Number(ms) || 0;
  if (!t) return false;
  for (let i = _appInput.length - 1; i >= 0; i--) {
    const d = _appInput[i];
    const to = d.to || d.from + APP_INPUT_OPEN_MS;
    if (t >= d.from - APP_INPUT_MARGIN_MS && t <= to + APP_INPUT_MARGIN_MS) return true;
  }
  return false;
}
function resetDriving() { _appInput.length = 0; }

// ---------------------------------------------------------------------------- the detector

// o: {now() -> ms, onFire(result), onAsk(ask), onProblem(problem)}.
//   result:  {recordId, url, pageUrl, how, label, confidence, evidence: [{kind, label, confidence, ...}], res}
//   ask:     {recordId, url, reason, clicked}
//   problem: {recordId, url, kind: "rejected" | "server", status, ats}: the application's own send
//            after the person's Submit was answered 4xx (the site refused it: a field it wants, an
//            expired session) or 5xx (the site's own trouble). Said once per click; never a send.
//            (2026-11-26, audit case 12: the bar said nothing and kept its old line.)
function createDetector(o) {
  o = o || {};
  const now = o.now || (() => Date.now());
  // a press made while the app itself was at work on the page is never the person's (drivenAt)
  const appPress = typeof o.appPress === "function" ? o.appPress : drivenAt;
  const fired = new Set();          // record keys announced this session
  let cur = null;

  const keyOf = (st) => (st.recordId != null ? "r:" + st.recordId : "u:" + (st.startUrl || "").split(/[?#]/)[0]);

  function snapshot(st) {
    const evidence = [...st.evidence.values()].sort((a, b) => b.confidence - a.confidence);
    return { recordId: st.recordId, url: st.startUrl, pageUrl: st.pageUrl || st.fillUrl || st.startUrl,
             evidence, confidence: combine(evidence), label: evidence.length ? evidence[0].label : "",
             clicked: !!st.clickAt, clickAt: st.clickAt || 0, fired: !!st.fired };
  }
  function howOf(ev) {
    if (!ev.length) return "";
    if (ev.length === 1 || ev[0].confidence >= FIRE_AT) {
      const k = ev[0].kind;
      if (k === "page-marker") return "marker";
      if (k === "page-model") return "model";
      if (k === "said-yes") return "said-yes";
      if (ev.length === 1) return k.startsWith("network") ? "network" : k;
    }
    return "combined";
  }

  function add(st, e) {
    const fam = FAMILY[e.kind];
    if (!fam) return;
    e.confidence = WEIGHT[e.kind];
    e.label = labelOf(e);
    e.at = now();
    const had = st.evidence.get(fam);
    if (!had || had.confidence < e.confidence) st.evidence.set(fam, e);
    maybeFire(st, e);
  }

  function maybeFire(st, last) {
    if (st.fired) return;
    const snap = snapshot(st);
    if (snap.confidence < FIRE_AT) return;
    // the page's own words, or the person's yes, decide at once; anything else is held (look())
    if (!st.evidence.has("page") && !st.evidence.has("said")) {
      const net = st.evidence.get("network");
      if (!net || net.kind !== "network-ats") return;
      if (!st.heldAt) { st.heldAt = now(); return; }
      if (!st.lookedAt || st.lookedAt - st.heldAt < HOLD_MS) return;
    }
    fire(st, snap, last);
  }

  function fire(st, snap, last) {
    st.fired = true;
    fired.add(keyOf(st));
    snap.how = howOf(snap.evidence);
    snap.res = (last && last.res) || null;
    if (last && last.pageUrl) snap.pageUrl = last.pageUrl;
    if (o.onFire) { try { o.onFire(snap); } catch (e) { /* the shell's own error */ } }
  }

  function clickBoundReset(st) {
    for (const fam of CLICK_BOUND) st.evidence.delete(fam);
    st.heldAt = 0;
    st.lookedAt = 0;
  }
  // The page says the site did not take this press: nothing seen before counts, and nothing that
  // still comes from it (a late answer) does. Only the page's own thank-you text, or a new press.
  function refuse(st) {
    if (!st.clickAt || st.fired) return;
    st.refusedAt = st.clickAt;
    clickBoundReset(st);
  }
  const refusedNow = (st) => !!st.refusedAt && st.refusedAt === st.clickAt;

  // The page's click note is read every few seconds, but the site's post answers in under one: a
  // post or a window seen before the click is known is kept, and counted once the click turns out
  // to have come first (the replay suite caught the Instacart post being dropped this way).
  function onClick(st, at, filled, where) {
    if (!at || at <= st.clickAt) return;
    if (appPress(at)) return;
    if (st.armedAt && at < st.armedAt - PRE_ARM_MS) return;
    st.clickAt = at;
    st.clickFilled = Number(filled) || 0;
    st.clickWhere = where || "";
    st.problemSaid = false;
    clickBoundReset(st);
    const early = st.early.filter((x) => x.at >= at && x.at - at <= CLICK_WINDOW_MS);
    st.early = [];
    for (const x of early) clickBound(st, x.s, x.at);
    const pg = st.earlyPage;
    st.earlyPage = null;
    if (pg && pg.at >= at && pg.at - at <= CLICK_WINDOW_MS) add(st, pg.e);
  }
  const afterClick = (st) => st.clickAt && now() - st.clickAt <= CLICK_WINDOW_MS;
  function clickBound(st, s, at) {
    if (!st.clickAt || at < st.clickAt || at - st.clickAt > CLICK_WINDOW_MS) return;
    if (refusedNow(st) && !(s.kind === "network" && Number(s.status) >= 400)) return;
    if (s.kind === "network") {
      const r = classifyRequest(s, st.sites);
      if (r) add(st, Object.assign({}, r, { kind: r.kind }));
      else if (Number(s.status) >= 400 && !st.problemSaid && !st.fired) {
        const p = classifyAny(s, st.sites);
        if (p) {
          st.problemSaid = true;
          const problem = { recordId: st.recordId, url: st.startUrl, kind: Number(s.status) >= 500 ? "server" : "rejected",
                            status: Number(s.status), ats: p.ats || "" };
          if (o.onProblem) { try { o.onProblem(problem); } catch (e) { /* the shell's own error */ } }
        }
      }
    } else if (s.kind === "popup") {
      add(st, { kind: "popup", where: siteOf(s.url || "") });
    }
  }
  function maybeLater(st, s) {
    const at = now();
    if (afterClick(st)) clickBound(st, s, at);
    // kept too: it may belong to a second press whose note is not read yet (fixed, Submit again)
    st.early.push({ s: { kind: s.kind, method: s.method, url: s.url, status: s.status, type: s.type }, at });
    const cut = at - CLICK_WINDOW_MS;
    st.early = st.early.filter((x) => x.at >= cut).slice(-50);
  }

  function signal(s) {
    s = s || {};
    const st = cur;
    if (!st || st.fired) return null;
    if (s.recordId != null && st.recordId != null && String(s.recordId) !== String(st.recordId)) return null;
    const where = String(s.frameUrl || s.pageUrl || s.url || "");
    const site = siteOf(where);
    if (site && (s.frame || s.kind === "probe")) st.sites.add(site);
    switch (s.kind) {
      case "submit-click":
        onClick(st, Number(s.at) || now(), s.filled, where);
        break;
      case "probe": {
        // a page or frame's CLICK_PROBE_JS answer: a new click, and whether the form went blank
        if (s.clickAt) onClick(st, Number(s.clickAt), s.filledAtClick, where);
        if (!afterClick(st) || !s.clickAt || Number(s.clickAt) !== st.clickAt) break;
        if (Number(s.trouble) > 0) { refuse(st); break; }
        if (refusedNow(st)) break;
        const before = Number(s.filledAtClick) || 0;
        const gone = Number(s.fieldsNow) === 0;
        if (before >= MIN_FILLED && (gone || Number(s.filledNow) === 0)) add(st, { kind: "form-reset", gone, where: site });
        break;
      }
      case "form-reset": {
        if (!afterClick(st) || refusedNow(st)) break;
        const before = Number(s.filledBefore != null ? s.filledBefore : st.clickFilled) || 0;
        const after = Number(s.filledAfter) || 0;
        if (before >= MIN_FILLED && after === 0) add(st, { kind: "form-reset", gone: !!s.gone, where: site });
        break;
      }
      case "page": {
        // (2026-12-24, Outreach and BioMarin marked Applied with no Submit press: a "thank you"
        // in a form's intro, a success message the page carries hidden) a thank-you page counts
        // only after the person's own Submit in this watch. One seen a moment before the click
        // note is read is kept and counted once the click turns out to have come first.
        const e = { kind: s.how === "model" ? "page-model" : "page-marker", frame: !!s.frame,
                    pageUrl: s.pageUrl || "", res: s.res || null };
        if (st.clickAt && now() - st.clickAt <= PAGE_WINDOW_MS) add(st, e);
        else st.earlyPage = { e, at: now() };
        break;
      }
      case "network":
      case "popup":
        maybeLater(st, s);
        break;
      case "said-yes":
        add(st, { kind: "said-yes" });
        break;
      default:
        return null;
    }
    return snapshot(st);
  }

  return {
    // A fill ran: watch this application. The same record filled again (the next page of the
    // form) keeps what was seen; another record first gives the earlier one its ask.
    arm(a) {
      a = a || {};
      const recordId = a.recordId == null || a.recordId === "" ? null : a.recordId;
      if (cur && !cur.fired && recordId != null && String(cur.recordId) === String(recordId)) {
        cur.fillUrl = a.fillUrl || cur.fillUrl;
        for (const u of [a.startUrl, a.fillUrl]) { const s = siteOf(u); if (s) cur.sites.add(s); }
        return snapshot(cur);
      }
      if (cur && !cur.fired) this.leave("switched");
      const st = { recordId, startUrl: a.startUrl || "", fillUrl: a.fillUrl || "", pageUrl: "", armedAt: now(),
                   sites: new Set([siteOf(a.startUrl), siteOf(a.fillUrl)].filter(Boolean)),
                   clickAt: 0, clickFilled: 0, clickWhere: "", heldAt: 0, lookedAt: 0, refusedAt: 0, evidence: new Map(), early: [], fired: false, asked: false };
      if (a.again) fired.delete(keyOf(st));
      if (fired.has(keyOf(st))) st.fired = true;      // announced already this session: once per record
      cur = st;
      return snapshot(st);
    },
    signal,
    // The shell looked at the page, top page and frames (every few seconds while it watches).
    // trouble: the model read that the site did not take the application.
    look(l) {
      const st = cur;
      if (!st || st.fired) return;
      if (l && l.trouble) { refuse(st); return; }
      if (!st.heldAt) return;
      st.lookedAt = now();
      maybeFire(st, null);
    },
    // "Fill again" on an application already announced: its next send counts again.
    forget(recordId) {
      fired.delete("r:" + recordId);
      if (cur && cur.fired && String(cur.recordId) === String(recordId)) cur = null;
    },
    // The person moved on with no evidence: ask them ONCE, "Did you send it?". reason:
    // "left-site" | "closed" | "switched". Anything else (the watch timed out, the agent
    // recorded the send itself) only lets go: the Tracker's own ask covers it later.
    leave(reason) {
      const st = cur;
      if (!st) return null;
      let ask = null;
      // held, and the page was clean when last looked at: leaving it now changes nothing
      if (!st.fired && st.heldAt && st.lookedAt) {
        const snap = snapshot(st);
        if (snap.confidence >= FIRE_AT) fire(st, snap, null);
      }
      if (!st.fired && !st.asked && /^(left-site|closed|switched)$/.test(String(reason || ""))) {
        st.asked = true;
        ask = { recordId: st.recordId, url: st.startUrl, reason, clicked: !!st.clickAt };
        if (o.onAsk) { try { o.onAsk(ask); } catch (e) { /* the shell's own error */ } }
      }
      if (reason !== "switched") cur = null;
      return ask;
    },
    state: () => (cur ? snapshot(cur) : null),
    armed: () => !!cur && !cur.fired,
    wasFired: (recordId) => fired.has("r:" + recordId),
    sites: () => (cur ? [...cur.sites] : []),
  };
}

// The shell's one detector. main.js configures it; any other shell code only calls signal().
let _default = null;
let _hooks = {};
function shared() {
  if (!_default) _default = createDetector({ onFire: (r) => _hooks.onFire && _hooks.onFire(r),
                                             onAsk: (a) => _hooks.onAsk && _hooks.onAsk(a),
                                             onProblem: (p) => _hooks.onProblem && _hooks.onProblem(p) });
  return _default;
}
function configure(hooks) { _hooks = Object.assign({}, _hooks, hooks || {}); return shared(); }
// Listeners that only watch the signals (the frame walk's tests); the detector decides.
const _watchers = new Set();
function signal(s) {
  for (const w of _watchers) { try { w(Object.assign({}, s || {}, { at: (s && s.at) || Date.now() })); } catch (e) { /* theirs */ } }
  return shared().signal(s);
}
function onSignal(cb) { _watchers.add(cb); return () => _watchers.delete(cb); }

module.exports = {
  WEIGHT, FIRE_AT, HOLD_MS, CLICK_WINDOW_MS, MIN_FILLED, CLICK_PROBE_JS,
  siteOf, pathShape, classifyRequest, classifyAny, labelOf, combine, createDetector,
  configure, signal, onSignal, shared, appInput, drivenAt, resetDriving,
};

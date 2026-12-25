/* Maud shows where (2026-12-25, the owner). Asked WHERE something is or HOW to do something, Maud's
 * help answer names one control from a fixed list (orb/help.py POINTS, the same ids), the app opens
 * its page, and the first-run tour's blue pointer and its 2px ring go on that one control. A plain
 * "take me to the Tracker" opens the page with no pointer.
 *
 * Never a selector from the model: each id is looked up here, in the app's own markup. A control that
 * is not on screen when it is time to point (no resume yet, so no Download) gets no pointer; Maud's
 * answer says what to do first. One on the page but scrolled away is scrolled into view first.
 *
 * The pointer goes on whichever comes first: the person presses the control (the press goes through
 * as usual: nothing here ever stops an event), presses anywhere else, presses Esc, another page
 * shows, the control leaves the page, or 10 seconds pass. Only one at a time. The pointer is a
 * picture with pointer-events none (extension/pointer_overlay.js), so it never blocks a click.
 *
 *   TARGETS[id]             {page, label: [i18n key, English], find(doc) -> element or null}
 *                           (ownLabel: a button's own words when it says something else, "Open resume")
 *   labelFor(id, el, t)     the pointer's words for el: t(key, English) translates
 *   find(id, doc)           the shown element for id, or null (unknown id, not there, hidden)
 *   shown(el)               on the page and drawn (not hidden, not in a view that is not open)
 *   create(env)             the pointer's life: {show(id, el, label, opts), clear(reason), page(name), current()}
 *
 * For the app page (app.js, maudPointAt) and node tests (tests/js/test_maud_point.js). */
(function (root) {
  "use strict";
  const IDLE_MS = 10000;
  const CHECK_MS = 400;

  const q = (doc, sel) => (doc && doc.querySelector ? doc.querySelector(sel) : null);
  const qa = (doc, sel) => (doc && doc.querySelectorAll ? Array.from(doc.querySelectorAll(sel)) : []);

  function shown(el) {
    if (!el || !el.isConnected) return false;
    if (!el.getClientRects || el.getClientRects().length === 0) return false;
    if (el.closest && el.closest("[hidden], .view:not(.is-active)")) return false;
    try {
      const w = el.ownerDocument && el.ownerDocument.defaultView;
      const cs = w && w.getComputedStyle ? w.getComputedStyle(el) : null;
      if (cs && (cs.visibility === "hidden" || cs.display === "none")) return false;
    } catch (e) { /* drawn all the same */ }
    return true;
  }
  const first = (doc, sel) => qa(doc, sel).find(shown) || null;

  // page: the view it is on, as app.js navTo names it ("" the page open now, "menu" the account
  // menu, "settings" the Settings window); the same as orb/help.py POINTS
  const TARGETS = {
    home_paste: { page: "dashboard", label: ["orb.tour.ptr.paste", "Paste a job description or a link"],
                  find: (d) => { const b = q(d, "#homePrompt"); return b ? (b.closest(".home-promptbox") || b) : null; } },
    home_start: { page: "dashboard", label: ["home.start", "Start tailoring"], find: (d) => q(d, "#homeGo") },
    jobs_sponsorship: { page: "jobs", label: ["orb.ptr.sponsor", "Sponsorship filter"], find: (d) => q(d, "#jfVisaSummary") },
    jobs_search: { page: "jobs", label: ["orb.ptr.search", "Search job title or company"],
                   find: (d) => { const i = q(d, "#jfSearch"); return i ? (i.closest(".jf-search") || i) : null; } },
    // the open job's own button: "Tailor & apply", or "Open resume" once it has one
    jobs_tailor: { page: "jobs", label: ["orb.ptr.tailor", "Tailor & apply"], ownLabel: true,
                   find: (d) => first(d, "#feedDetail [data-fd-tailor], #feedDetail [data-fd-open], #feedDetail [data-fd-signup]") },
    resumes_new: { page: "cvs", label: ["orb.ptr.template", "Start from a template"],
                   find: (d) => { const c = first(d, "#cvsTplStrip > .cvs-tpl:not([hidden])"); return c ? (c.querySelector(".cvs-tpl-prev") || c) : null; } },
    // the first resume's Download (it shows on the row while the pointer is on it: .is-maud-pointed)
    resumes_download: { page: "cvs", label: ["cvs.download", "Download"], row: ".cv-row",
                        find: (d) => qa(d, "#cvManager .cv-row [data-act=download]").find((a) => shown(a.closest(".cv-row"))) || null },
    tracker_add: { page: "tracker", label: ["tracker.emptyAdd", "Add a job by hand"], find: (d) => q(d, "#trkEmptyAdd") },
    // the recorded or live choice while the choices show; on a setup page its Start interview
    interview_choice: { page: "prep", label: ["orb.ptr.prepChoice", "Recorded or live"], alt: "interview_start",
                        find: (d) => q(d, "#prepTiles") },
    interview_start: { page: "prep", label: ["prep.startInterview", "Start interview"], alt: "interview_choice",
                       find: (d) => q(d, "#prepStart") },
    projects_ideas: { page: "projects", label: ["projects.ideasPageTitle", "Project ideas"], ownLabel: true,
                      find: (d) => first(d, "#projSuggestBtn") || first(d, "#projIdeasGrid .proj-idea:not(.is-skel)") },
    projects_github: { page: "projects", label: ["projects.ghConnect", "Connect GitHub"], find: (d) => q(d, "#projIdeasConnect") },
    settings_plan: { page: "menu", label: ["acct.upgradePlan", "Upgrade plan"], ownLabel: true, find: (d) => q(d, "#menuUpgrade") },
    settings_autofill: { page: "settings", label: ["setup.title", "Apply setup"], find: (d) => q(d, "#setSetupOpen") },
    browser_autofill: { page: "", label: ["bb.fillHere", "Autofill this page"], find: (d) => q(d, "#bbFillHere") },
  };

  // the element to point at for id, or null; a target's alt stands in when it is not there
  function find(id, doc) {
    const t = Object.prototype.hasOwnProperty.call(TARGETS, id) ? TARGETS[id] : null;
    if (!t) return null;
    let el = null;
    try { el = t.find(doc); } catch (e) { el = null; }
    if (shown(el)) return el;
    if (t.alt && TARGETS[t.alt]) {
      try { el = TARGETS[t.alt].find(doc); } catch (e) { el = null; }
      if (shown(el)) return el;
    }
    return null;
  }
  // the id whose element find gave (the alt's own when it stood in), for its label
  function idOf(id, el, doc) {
    const t = TARGETS[id];
    if (!t || !t.alt) return id;
    try { return t.find(doc) === el ? id : t.alt; } catch (e) { return id; }
  }

  /* The pointer's life. env:
   *   doc, win          the page
   *   draw(el, label)   show the pointer and ring on el (app.js: TailorPointer.at + ringOn)
   *   erase(el)         take them away again, only if they are still this pointer's
   *   alive(el)         false once something else took the pointer (the tour, Autofill, a bubble)
   *   setTimeout, clearTimeout, setInterval, clearInterval: the clock (tests pass their own)
   *   onClear(reason)   told why it went: clicked, elsewhere, esc, page, idle, gone, replaced
   */
  function create(env) {
    // called bare, never as methods (a browser's own timers refuse another "this")
    const T = { set: env.setTimeout || ((f, ms) => setTimeout(f, ms)), clear: env.clearTimeout || ((id) => clearTimeout(id)),
                every: env.setInterval || ((f, ms) => setInterval(f, ms)), stop: env.clearInterval || ((id) => clearInterval(id)) };
    const idleMs = env.idleMs || IDLE_MS;
    let cur = null;
    function onDown(e) {
      if (!cur || (e && e.isTrusted === false)) return;          // the app's own clicks (navTo) never count
      const tgt = e && e.target;
      const hit = !!(tgt && cur.el && (tgt === cur.el || (cur.el.contains && cur.el.contains(tgt))));
      clear(hit ? "clicked" : "elsewhere");                      // the event is never stopped: the press goes on
    }
    function onKey(e) {
      if (cur && e && (e.key === "Escape" || e.key === "Esc")) clear("esc");
    }
    function clear(reason) {
      if (!cur) return null;
      const c = cur;
      cur = null;
      T.clear(c.idle); T.stop(c.check);
      if (env.doc) {
        env.doc.removeEventListener("pointerdown", onDown, true);
        env.doc.removeEventListener("keydown", onKey, true);
      }
      if (c.row && c.row.classList) c.row.classList.remove("is-maud-pointed");
      if (reason !== "taken") { try { env.erase && env.erase(c.el); } catch (e) { /* gone with the page */ } }
      try { env.onClear && env.onClear(reason, c.id); } catch (e) { /* a note only */ }
      return reason;
    }
    function show(id, el, label, opts) {
      clear("replaced");
      if (!el) return false;
      const t = TARGETS[id] || {};
      const row = t.row && el.closest ? el.closest(t.row) : null;
      if (row && row.classList) row.classList.add("is-maud-pointed");
      cur = { id, el, row, page: (opts && opts.page) || "" };
      try { env.draw(el, label, t); } catch (e) { clear("gone"); return false; }
      if (env.doc) {
        env.doc.addEventListener("pointerdown", onDown, true);
        env.doc.addEventListener("keydown", onKey, true);
      }
      cur.idle = T.set(() => clear("idle"), idleMs);
      cur.check = T.every(() => {
        if (!cur) return;
        if (!cur.el.isConnected) clear("gone");
        else if (env.alive && !env.alive(cur.el)) clear("taken");   // another pointer has it now
      }, CHECK_MS);
      return true;
    }
    // another page shows: the pointer goes (its own page, the one it was opened on, keeps it)
    function page(name) { if (cur && name !== cur.page) clear("page"); }
    const current = () => (cur ? { id: cur.id, el: cur.el } : null);
    return { show, clear, page, current, onDown, onKey };
  }

  // a button's own words name it best ("Open resume" where "Tailor & apply" was, "Manage plan" on a
  // plan); a card or a long text keeps the target's label
  function labelFor(id, el, t) {
    const tr = typeof t === "function" ? t : (k, e) => e;
    const tg = TARGETS[id];
    if (!tg) return "";
    const fixed = tr(tg.label[0], tg.label[1]);
    if (!tg.ownLabel || !el || !el.matches || !el.matches("button, summary, a")) return fixed;
    const own = String(el.textContent || "").replace(/[\u2192\u2197]/g, "").replace(/\s+/g, " ").trim();
    return own && own.length <= 40 ? own : fixed;
  }

  const api = { TARGETS, IDLE_MS, find, idOf, labelFor, shown, create };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.MaudPoint = api;
})(typeof window !== "undefined" ? window : null);

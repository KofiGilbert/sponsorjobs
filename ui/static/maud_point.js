/* Maud shows where (2026-12-25, the owner). Asked WHERE something is or HOW to do something, Maud's
 * help answer names one control from a fixed list (orb/help.py POINTS, the same ids), the app opens
 * its page, and the first-run tour's blue pointer and its 2px ring go on that one control. A plain
 * "take me to the Tracker" opens the page with no pointer.
 *
 * Never a selector from the model: each id is looked up here, in the app's own markup. A control that
 * is not on screen when it is time to point (no resume yet, so no Download) gets no pointer; Maud's
 * answer says what to do first. One on the page but scrolled away is scrolled into view first.
 * Maud's own chat never hides what she points at (2026-12-25, the owner: Download sat under the open
 * chat): a covered control is scrolled clear of it, or the next one of its kind is taken, or there is
 * no pointer. Maud and the chat never move for it.
 *
 * The pointer goes on whichever comes first: the person presses the control (the press goes through
 * as usual: nothing here ever stops an event), presses anywhere else, presses Esc, another page
 * shows, the control leaves the page, or 10 seconds pass. Only one at a time. The pointer is a
 * picture with pointer-events none (extension/pointer_overlay.js), so it never blocks a click.
 *
 *   TARGETS[id]             {page, label: [i18n key, English], find(doc) -> element or null}
 *                           (ownLabel: a button's own words when it says something else, "Open resume")
 *   labelFor(id, el, t)     the pointer's words for el: t(key, English) translates
 *   find(id, doc, ok)       the shown element for id, or null (unknown id, not there, hidden); with
 *                           ok(el), the first shown one ok accepts (the first resume clear of Maud's chat)
 *   under(el, box, on, part) true when Maud's view (box: {x, y, w, h}, page px) covers el or the arrow by it
 *                           (part, a long box: its left end, or half of it)
 *   settle(el)              waits until el stops moving (a window still opening)
 *   clearOf(el, box, on, part) scrolls el's page up or down so box no longer covers it; false when it cannot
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
    // part: a long box may run under Maud's chat at its far end (see under)
    home_paste: { page: "dashboard", label: ["orb.tour.ptr.paste", "Paste a job description or a link"], part: true,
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
                        all: (d) => qa(d, "#cvManager .cv-row [data-act=download]").filter((a) => shown(a.closest(".cv-row"))).slice(0, 5) },
    tracker_add: { page: "tracker", label: ["tracker.emptyAdd", "Add a job by hand"], find: (d) => q(d, "#trkEmptyAdd") },
    // the recorded or live choice while the choices show; on a setup page its Start interview
    // (both tiles; when Maud's chat covers the right one, the recorded one alone, by its own name)
    interview_choice: { page: "prep", label: ["orb.ptr.prepChoice", "Recorded or live"], alt: "interview_start",
                        all: (d) => [q(d, "#prepTiles"), q(d, "#tileRound1")], nameSel: ".prep-tile-name" },
    interview_start: { page: "prep", label: ["prep.startInterview", "Start interview"], alt: "interview_choice",
                       find: (d) => q(d, "#prepStart") },
    projects_ideas: { page: "projects", label: ["projects.ideasPageTitle", "Project ideas"], ownLabel: true,
                      find: (d) => first(d, "#projSuggestBtn") || first(d, "#projIdeasGrid .proj-idea:not(.is-skel)") },
    projects_github: { page: "projects", label: ["projects.ghConnect", "Connect GitHub"], find: (d) => q(d, "#projIdeasConnect") },
    settings_plan: { page: "menu", label: ["acct.upgradePlan", "Upgrade plan"], ownLabel: true, find: (d) => q(d, "#menuUpgrade") },
    settings_autofill: { page: "settings", label: ["setup.title", "Apply setup"], find: (d) => q(d, "#setSetupOpen") },
    browser_autofill: { page: "", label: ["bb.fillHere", "Autofill this page"], find: (d) => q(d, "#bbFillHere") },
  };

  // the target's elements, first choice first: its own (all: several of a kind), then its alt's
  function choices(t, doc) {
    try { return t.all ? t.all(doc) : [t.find(doc)]; } catch (e) { return []; }
  }
  // the element to point at for id, or null; a target's alt stands in when it is not there.
  // ok(el): only an element it accepts (it may scroll the page to make it so)
  function find(id, doc, ok) {
    const t = Object.prototype.hasOwnProperty.call(TARGETS, id) ? TARGETS[id] : null;
    if (!t) return null;
    const list = choices(t, doc);
    if (!list.some(shown) && t.alt && TARGETS[t.alt]) list.push(...choices(TARGETS[t.alt], doc));
    for (const el of list) {
      if (!shown(el)) continue;
      if (!ok) return el;
      let yes = false;
      try { yes = !!ok(el); } catch (e) { yes = false; }
      if (yes) return el;
    }
    return null;
  }

  // Maud's view (the ball, and her chat when open) as the shell reports it, page px. The pointer's
  // arrow sits just right of a narrow control (extension/pointer_overlay.js spot), so its room counts.
  const ARROW_ROOM = 50, PAD = 8;
  // A long box (part: Home's paste box, the tip on its left end) only counts as covered when the
  // chat reaches its left end, where the tip and words are, or hides half of it or more; anything
  // else is covered by any overlap.
  const TIP_ROOM = 120;
  function under(el, box, on, part) {
    if (!el || !el.getBoundingClientRect || !box || !(box.w > 0) || !(box.h > 0)) return false;
    const r = el.getBoundingClientRect(), L = box.x - PAD, R = box.x + box.w + PAD;
    if (!(r.top < box.y + box.h + PAD && box.y - PAD < r.bottom)) return false;
    if (!on) return r.left < R && L < r.right + ARROW_ROOM;
    if (!part) return r.left < R && L < r.right;
    if (r.left < R && L < Math.min(r.right, r.left + TIP_ROOM)) return true;
    const hidden = Math.max(0, Math.min(r.right, R) - Math.max(r.left, L));
    return r.width > 0 && hidden / r.width >= 0.5;
  }
  // its place once it stops moving (a window still opening, a page still sliding in): asked each
  // 50 ms until two looks agree, at most 800 ms
  async function settle(el, wait) {
    const w = wait || ((ms) => new Promise((res) => setTimeout(res, ms)));
    let last = "";
    for (let i = 0; i < 16; i++) {
      const r = el.getBoundingClientRect(), k = [r.left, r.top, r.width, r.height].map(Math.round).join(",");
      if (k === last) return true;
      last = k;
      await w(50);
    }
    return false;
  }
  function scroller(el) {
    const d = el.ownerDocument, w = d && d.defaultView;
    for (let n = el.parentElement; n && n !== d.body && n !== d.documentElement; n = n.parentElement) {
      const oy = w && w.getComputedStyle ? w.getComputedStyle(n).overflowY : "";
      if ((oy === "auto" || oy === "scroll") && n.scrollHeight > n.clientHeight + 1) return n;
    }
    return d && d.scrollingElement;
  }
  // the control itself is what the page shows at its middle (no sticky bar over it)
  function onTop(el) {
    const d = el.ownerDocument, w = d.defaultView, r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > w.innerWidth || y > w.innerHeight) return false;
    const h = d.elementFromPoint ? d.elementFromPoint(x, y) : el;
    return !!h && (h === el || el.contains(h));
  }
  function clearOf(el, box, on, part) {
    if (!under(el, box, on, part)) return true;
    const sc = scroller(el);
    if (!sc) return false;
    const d = el.ownerDocument, w = d.defaultView, r = el.getBoundingClientRect(), G = 12;
    let top = 0, bottom = w.innerHeight;
    if (sc !== d.scrollingElement) { const b = sc.getBoundingClientRect(); top = Math.max(0, b.top); bottom = Math.min(bottom, b.bottom); }
    const moves = [];
    const up = r.bottom - (box.y - G);                 // the page scrolls down: the control rises above the chat
    if (up > 0 && r.top - up >= top + G) moves.push(up);
    const down = box.y + box.h + G - r.top;            // the page scrolls up: it drops below the chat
    if (down > 0 && r.bottom + down <= bottom - G) moves.push(-down);
    const start = sc.scrollTop;
    const to = (y) => { try { sc.scrollTo({ top: y, behavior: "instant" }); } catch (e) { sc.scrollTop = y; } };
    for (const m of moves) {
      to(start + m);
      if (!under(el, box, on, part) && onTop(el)) return true;
    }
    to(start);
    return false;
  }

  // the id whose element find gave (the alt's own when it stood in), for its label
  function idOf(id, el, doc) {
    const t = TARGETS[id];
    if (!t || !t.alt) return id;
    return choices(t, doc).includes(el) ? id : t.alt;
  }

  /* The pointer's life. env:
   *   doc, win          the page
   *   draw(el, label)   show the pointer and ring on el (app.js: TailorPointer.at + ringOn)
   *   erase(el)         take them away again, only if they are still this pointer's
   *   alive(el)         false once something else took the pointer (the tour, Autofill, a bubble)
   *   setTimeout, clearTimeout, setInterval, clearInterval: the clock (tests pass their own)
   *   covered(el)       true when Maud's chat now covers el and no scroll clears it
   *   onClear(reason)   told why it went: clicked, elsewhere, esc, page, idle, gone, replaced, covered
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
        else if (env.covered && env.covered(cur.el, cur.id)) clear("covered"); // Maud's chat grew over it, and no scroll clears it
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
    // one tile of a pair: its own name ("Recorded interview")
    const nm = tg.nameSel && el && el.matches && el.matches("button") && el.querySelector ? el.querySelector(tg.nameSel) : null;
    if (nm && nm.textContent.trim()) return nm.textContent.trim();
    if (!tg.ownLabel || !el || !el.matches || !el.matches("button, summary, a")) return fixed;
    const own = String(el.textContent || "").replace(/[\u2192\u2197]/g, "").replace(/\s+/g, " ").trim();
    return own && own.length <= 40 ? own : fixed;
  }

  const api = { TARGETS, IDLE_MS, ARROW_ROOM, find, idOf, labelFor, shown, under, clearOf, settle, create };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.MaudPoint = api;
})(typeof window !== "undefined" ? window : null);

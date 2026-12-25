/* What Maud can see (2026-12-23, the owner: "Maud reads the current screen"). With each help
 * question the app sends a short description of the screen, so Maud names buttons the person can
 * actually see, with their exact labels, instead of guessing ("click the job card").
 *
 * Text only and small: the visible buttons, links, tabs and menu items (their labels, never their
 * targets), the open dialog's name and the page's main headings (a job's title, a page's name).
 * Never what a person wrote or a posting's text: the chat, a resume page, the job description,
 * contacts (e-mail and phone links), anything that looks like an address or a number, and the
 * left bar (the app map lists it) are left out, and so is a page fading out behind the one that
 * opened. A big button (a tile) reads by its title. Labels are cut at 60 characters and 8 words; at
 * most 40 of them, in reading order. An open modal dialog is the whole screen: only it is read.
 *
 *   describe(doc, win, opts) -> {dialog, headings: [..], controls: [..]}
 *   labelOf(el)              one control's label, "" when it has none worth sending
 *
 * For the app page (app.js, maudScreen) and node tests (tests/js/test_maud_screen.js). */
(function (root) {
  "use strict";
  const MAX_CONTROLS = 40;
  const MAX_HEADINGS = 3;
  const MAX_LABEL = 60;
  const MAX_WORDS = 8;
  const MAX_HEADING = 80;
  const PICK = "button, a[href], [role=button], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=link], [role=switch], summary";
  // never read: the chats (what people wrote), a resume's page, a posting's text, the left bar,
  // list rows that are a job or a card (their words are data), contact links
  const SKIP = [".msg", "#chatScroll", ".chat-scroll", ".composer", "#rwPage", ".rw-page", ".pz-jd", ".jd-text",
    ".sidebar", "[data-sid]", ".trk-card", ".trk-contact", "a[href^='mailto:']", "a[href^='tel:']",
    "[contenteditable='true']", "[data-maud-skip]", ".view:not(.is-active)"].join(", ");
  const DATA_LIKE = /@|https?:|www\.|\d{4,}|\d{3}[-. )]\d{3}/i;

  const squash = (s) => String(s || "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();

  function labelOf(el) {
    if (!el) return "";
    const own = squash(el.textContent);
    const aria = squash(el.getAttribute && el.getAttribute("aria-label"));
    const title = squash(el.getAttribute && el.getAttribute("title"));
    // an icon button reads by its name; a button with words reads by what it says
    let t = own || aria || title;
    if (own && aria && own.length <= 2) t = aria;               // "x", "+", "..." beside a real name
    if (fits(t)) return t;
    // a big button (a tile with a title, a line and a picture) reads by its own name, else its title
    if (aria && fits(aria)) return aria;
    // its title: the longest of its own short lines that is not a sentence ("Round 1 only" over "01",
    // "Recommended", "Start" and "Five timed questions on camera.")
    const kids = el.querySelectorAll ? el.querySelectorAll("*") : [];
    let best = "";
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if ((k.children && k.children.length) || (k.closest && k.closest("[hidden], [aria-hidden='true']"))) continue;
      const w = squash(k.textContent);
      if (fits(w) && !/[.!?:]$/.test(w) && w.split(" ").length > best.split(" ").filter(Boolean).length) best = w;
    }
    return best;
  }
  function fits(t) {
    return !!t && t.length <= MAX_LABEL && t.split(" ").length <= MAX_WORDS && !DATA_LIKE.test(t)
      && /[A-Za-zÀ-ɏ]/.test(t);                       // not a count or a symbol alone
  }

  function shown(el, win) {
    if (!el || el.hidden) return false;
    if (el.closest && el.closest("[hidden], [aria-hidden='true'], [inert]")) return false;
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (!r || r.width < 2 || r.height < 2) return false;
    const w = (win && win.innerWidth) || 0, h = (win && win.innerHeight) || 0;
    if (w && h && (r.bottom <= 0 || r.right <= 0 || r.top >= h || r.left >= w)) return false;
    if (win && win.getComputedStyle) {
      const cs = win.getComputedStyle(el);
      if (cs && (cs.visibility === "hidden" || cs.display === "none" || cs.opacity === "0")) return false;
    }
    return true;
  }

  function openModal(doc, win, visible) {
    const all = doc.querySelectorAll("[role=dialog][aria-modal=true], [role=alertdialog]");
    for (let i = all.length - 1; i >= 0; i--) if (visible(all[i], win)) return all[i];
    return null;
  }

  function dialogName(doc, d) {
    if (!d) return "";
    const by = d.getAttribute("aria-labelledby");
    const h = by ? doc.getElementById(by.split(" ")[0]) : null;
    const t = squash(h ? h.textContent : d.getAttribute("aria-label"));
    return t.length <= MAX_HEADING ? t : t.slice(0, MAX_HEADING);
  }

  function describe(doc, win, opts) {
    opts = opts || {};
    const visible = opts.visible || shown;
    const skip = opts.skip ? SKIP + ", " + opts.skip : SKIP;
    const modal = openModal(doc, win, visible);
    const scope = modal || doc.querySelector(opts.root || "body") || doc;
    const out = { dialog: dialogName(doc, modal), headings: [], controls: [] };
    // a menu or a panel open over the page (not modal) is named too
    if (!modal) {
      const open = doc.querySelectorAll("[role=dialog], [role=menu]");
      for (let i = 0; i < open.length && !out.dialog; i++) {
        if (visible(open[i], win) && !(open[i].closest && open[i].closest(skip))) out.dialog = dialogName(doc, open[i]);
      }
    }
    const seenH = new Set();
    const hs = scope.querySelectorAll("h1, h2, [role=heading][aria-level='1'], [role=heading][aria-level='2']");
    for (let i = 0; i < hs.length && out.headings.length < MAX_HEADINGS; i++) {
      const h = hs[i];
      if (!visible(h, win) || (h.closest && h.closest(skip))) continue;
      let t = squash(h.textContent);
      if (!t || DATA_LIKE.test(t) || seenH.has(t)) continue;
      if (t.length > MAX_HEADING) t = t.slice(0, MAX_HEADING);
      seenH.add(t); out.headings.push(t);
    }
    const seen = new Set();
    const els = scope.querySelectorAll(PICK);
    for (let i = 0; i < els.length && out.controls.length < MAX_CONTROLS; i++) {
      const el = els[i];
      if ((el.closest && el.closest(skip)) || !visible(el, win)) continue;
      let t = labelOf(el);
      // a button that cannot be pressed now ("Job closed") still tells Maud something
      if (t && (el.disabled || (el.getAttribute && el.getAttribute("aria-disabled") === "true"))) t += " (off)";
      if (!t || seen.has(t)) continue;
      seen.add(t); out.controls.push(t);
    }
    return out;
  }

  const api = { describe, labelOf, shown, PICK, SKIP, MAX_CONTROLS, MAX_LABEL, MAX_WORDS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.MaudScreen = api;
})(typeof window !== "undefined" ? window : this);

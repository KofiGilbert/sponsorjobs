/* The Orb's mini chat, its pure parts (2026-12-02, owner approved). For the app page (app.js, "the
 * Orb's mini chat") and node tests (tests/js/test_orb_chat.js).
 *
 * The mini chat is not a second conversation: it is a small window onto the SAME chat the person
 * is on (the resume chat or the assistant, #chatScroll). The app page reads that chat's last
 * messages with these helpers and sends them to the Orb's page as plain data; what is typed in the
 * mini chat goes through the main chat's own send, so it shows in both.
 *
 *   textOf(el)            the words of one chat message, line breaks kept, buttons left out
 *   buttonsOf(el)         the message's own buttons (shown under it in the mini chat), in order
 *   messages(list, keyOf) the last messages as {k, role, text, btns: [{i, label, primary, on}], src?, by?,
 *                         card?, rate?, fb?} (src: a help answer's "Help article: ..." line, drawn quietly
 *                         under it; by: who wrote it when not Maud, "SponsorJobs team"; card: the
 *                         "Send this to our team?" card; rate: the "How did we do?" stars; fb: "Was this
 *                         helpful?" under a help answer, {state: open|up|down, up, down, done})
 *   chips(ctx)            the quick replies for what is happening now, most useful first
 *   isToggleKey(e, mac)   Cmd+J (Mac) / Ctrl+J (elsewhere): open or close the mini chat
 *   similarQuery(title)   "Senior Data Analyst, Payments (Remote)" -> "Data Analyst"
 */
(function (root) {
  "use strict";
  // (2026-12-07, the owner) the small chat is the only chat: it carries the whole conversation of a
  // resume build (every button and chip of a message, a long question in full), not a glimpse of it.
  const MAX_MSGS = 14;
  const MAX_TEXT = 4000;
  const MAX_BTNS = 24;
  const SKIP = new Set(["BUTTON", "SCRIPT", "STYLE", "SVG", "svg", "TEMPLATE", "SELECT", "TEXTAREA", "INPUT", "IFRAME", "IMG", "VIDEO"]);
  const BLOCK = new Set(["DIV", "P", "LI", "UL", "OL", "H1", "H2", "H3", "H4", "H5", "H6", "TR", "PRE", "SECTION", "ARTICLE", "HEADER", "FOOTER", "BLOCKQUOTE", "TABLE"]);

  const tagOf = (n) => String((n && n.tagName) || "").toUpperCase();
  // a help answer's quiet "Help article: ..." line: drawn under the message, not in its words
  // (and, since 2026-12-17, the row it sits on with "Helpful" / "Not helpful")
  const isSrc = (n) => !!(n && n.classList && ["msg-src", "msg-by", "msg-foot", "msg-fb"].some((c) => n.classList.contains(c)));
  const isHidden = (n) => !!(n && (n.hidden || (n.getAttribute && n.getAttribute("aria-hidden") === "true")));

  function textOf(el) {
    const out = [];
    // (2026-12-17) a list keeps its markers as text: "1. " for each step of a numbered list, "\u2022 "
    // for a bullet, one item a line. The full chat draws steps as an <ol>, whose numbers are not text.
    function walk(n, list) {
      if (!n) return;
      if (n.nodeType === 3) { out.push(String(n.nodeValue || "")); return; }
      if (n.nodeType !== 1 || isHidden(n) || (n !== el && isSrc(n))) return;
      const tag = tagOf(n);
      if (SKIP.has(tag)) return;
      if (tag === "BR") { out.push("\n"); return; }
      const kids = n.childNodes || [];
      if (tag === "LI" && n !== el) {
        out.push("\n" + (list && list.ordered ? `${++list.n}. ` : "\u2022 "));
        for (let i = 0; i < kids.length; i++) walk(kids[i], null);
        return;
      }
      let inner = null;
      if (tag === "OL" || tag === "UL") {
        const start = parseInt((n.getAttribute && n.getAttribute("start")) || "1", 10);
        inner = { ordered: tag === "OL", n: (Number.isFinite(start) ? start : 1) - 1 };
      }
      const block = BLOCK.has(tag);
      if (block) out.push("\n");
      for (let i = 0; i < kids.length; i++) walk(kids[i], inner);
      if (block) out.push("\n");
    }
    walk(el, null);
    const lines = out.join("").split("\n").map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim());
    // one blank line at most between paragraphs, none at the ends
    const kept = [];
    for (const l of lines) { if (l || (kept.length && kept[kept.length - 1])) kept.push(l); }
    while (kept.length && !kept[kept.length - 1]) kept.pop();
    let s = kept.join("\n");
    if (s.length > MAX_TEXT) s = s.slice(0, MAX_TEXT - 1).replace(/\s+\S*$/, "") + "\u2026";
    return s;
  }

  // The message's buttons a person could press in the main chat (not hidden, not disabled).
  function buttonsOf(el) {
    const out = [];
    function walk(n) {
      if (!n || n.nodeType !== 1 || isHidden(n)) return;
      if (tagOf(n) === "BUTTON") { if (!n.disabled && String(n.textContent || "").trim()) out.push(n); return; }
      const kids = n.childNodes || [];
      for (let i = 0; i < kids.length; i++) walk(kids[i]);
    }
    walk(el);
    return out;
  }

  function roleOf(el) {
    const c = " " + String((el && el.className) || "") + " ";
    if (/ is-working /.test(c)) return "working";
    if (/ user /.test(c)) return "user";
    return "agent";
  }

  // list: the chat's .msg elements, oldest first. keyOf(el): a key that stays the same for the same
  // element (the app page keeps one per element), so a click on a copy finds its original.
  // (2026-12-03, Kofi: the mini chat showed "Filled the page / Clicking Apply Now to start / Attached
  // your resume" x17 / "Read the page / Page 1: 16 filled; yours: ..." / "Checked your answers") the
  // chat is the conversation between the person and the Orb only: a fill's or a run's progress
  // (the fill's checklist, a run's live steps) lives in the Orb's bubble, one line at a time, never
  // here. A run that ended keeps one short card: its heading and its last line.
  const cls = (el) => " " + String((el && el.className) || "") + " ";
  function progressOnly(el) {
    const c = cls(el);
    return / fill-msg /.test(c) || (/ apply-msg /.test(c) && / is-live /.test(c));
  }
  function runCard(el) {
    if (!/ apply-msg /.test(cls(el))) return null;
    const head = el.querySelector && el.querySelector(".ap-head-t, .bm-head");
    const now = el.querySelector && el.querySelector(".ap-now");
    const words = [head ? textOf(head) : "", now ? textOf(now) : ""].filter(Boolean);
    return words.length ? words.join("\n") : null;
  }
  // (2026-12-16, talk to a person) the confirm card: its title, what would be sent, the messages
  // behind "Show messages", and only its own action buttons (the toggle is the mini chat's own)
  function supportCard(el) {
    if (!/ support-card /.test(cls(el)) || !el.querySelector) return null;
    const q = (s) => el.querySelector(s);
    const all = (s) => Array.prototype.slice.call(el.querySelectorAll(s) || []);
    const title = q(".sc-title") ? textOf(q(".sc-title")) : "";
    const items = all(".sc-list > li").map((li) => textOf(li)).filter(Boolean);
    const lines = all(".sc-msgs > li").map((li) => textOf(li)).filter(Boolean);
    const more = q(".sc-more");
    const acts = q(".sc-acts");
    const done = q(".sc-done");
    return { title, items, lines, more: more ? String(more.dataset && more.dataset.show || "Show messages") : "",
             less: more ? String(more.dataset && more.dataset.hide || "Hide messages") : "",
             done: done && !isHidden(done) ? textOf(done) : "", acts };
  }
  // the "How did we do?" row: its title, the stars picked, the note's placeholder and its two buttons
  function rateCard(el) {
    if (!/ support-rate /.test(cls(el)) || !el.querySelector) return null;
    const q = (s) => el.querySelector(s);
    const stars = Array.prototype.slice.call(el.querySelectorAll(".sr-star") || []);
    const done = q(".sr-done");
    return {
      title: q(".sr-title") ? textOf(q(".sr-title")) : "",
      n: stars.length, picked: stars.filter((b) => b.getAttribute && b.getAttribute("aria-pressed") === "true").length,
      labels: stars.map((b) => String((b.getAttribute && b.getAttribute("aria-label")) || "")),
      note: q(".sr-note") ? String(q(".sr-note").getAttribute("placeholder") || "") : "",
      send: q(".sr-send") ? textOf(q(".sr-send")) || String(q(".sr-send").textContent || "").trim() : "",
      skip: q(".sr-skip") ? String(q(".sr-skip").textContent || "").trim() : "",
      done: done && !isHidden(done) ? textOf(done) : "",
    };
  }
  // "Was this helpful?" under a help answer: still open (the two thumbs and their labels), or picked
  // (its Thanks line). The thumbs have no words, so they are never in btns; "Ask a person" is.
  function feedback(el) {
    const row = el.querySelector && el.querySelector(".msg-fb");
    if (!row) return null;
    const state = String((row.dataset && row.dataset.state) || (row.getAttribute && row.getAttribute("data-state")) || "open");
    const btns = Array.prototype.slice.call(row.querySelectorAll(".fb-btn") || []);
    const label = (r) => {
      const b = btns.find((x) => String((x.dataset && x.dataset.r) || (x.getAttribute && x.getAttribute("data-r")) || "") === r);
      return b ? String((b.getAttribute && b.getAttribute("aria-label")) || "") : "";
    };
    const done = row.querySelector(".fb-done");
    return { state, up: label("up"), down: label("down"), done: done ? textOf(done) : "" };
  }
  function messages(list, keyOf) {
    const all = Array.prototype.slice.call(list || []).filter((el) => el && !isHidden(el) && !progressOnly(el));
    const out = [];
    for (const el of all) {
      const role = roleOf(el);
      const sc = role === "agent" ? supportCard(el) : null;
      const sr = role === "agent" && !sc ? rateCard(el) : null;
      if (sc || sr) {
        const k = String(keyOf ? keyOf(el) : out.length);
        if (sc) {
          const btns = sc.acts ? buttonsOf(sc.acts).slice(0, 4).map((b, i) => ({
            i, label: String(b.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
            primary: / btn-primary /.test(" " + String(b.className || "") + " "), on: false })) : [];
          out.push({ k, role, text: "", btns, card: { title: sc.title, items: sc.items, lines: sc.lines, more: sc.more, less: sc.less, done: sc.done } });
        } else out.push({ k, role, text: "", btns: [], rate: sr });
        continue;
      }
      const card = runCard(el);
      const text = card != null ? card : textOf(el);
      // the same words twice in a row are one message
      const prev = out[out.length - 1];
      if (prev && prev.role === role && prev.text === text && text) continue;
      const btns = role === "agent" ? buttonsOf(el).slice(0, MAX_BTNS).map((b, i) => ({
        i, label: String(b.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
        primary: / btn-primary /.test(" " + String(b.className || "") + " "),
        // a chip or a choice that is picked shows as picked
        on: (b.getAttribute && b.getAttribute("aria-pressed") === "true") || / (is-on|is-picked|is-sel|is-active) /.test(" " + String(b.className || "") + " ") })) : [];
      if (!text && !btns.length && role !== "working") continue;
      const srcEl = role === "agent" && el.querySelector ? el.querySelector(".msg-src") : null;
      const src = srcEl ? textOf(srcEl) : "";
      const byEl = role === "agent" && el.querySelector ? el.querySelector(".msg-by") : null;
      const m = { k: String(keyOf ? keyOf(el) : out.length), role, text, btns };
      if (src) m.src = src;
      if (byEl) m.by = textOf(byEl);
      const fb = role === "agent" ? feedback(el) : null;
      if (fb) m.fb = fb;
      out.push(m);
    }
    return out.slice(-MAX_MSGS);
  }

  // ctx: { filling, stop, needs, application, job, convo: "resume" | "assistant" | "none" }
  //   filling      Autofill or the agent is filling a form right now
  //   stop         the run shows a Stop the person could press (Pause presses it)
  //   needs        the fill left something for the person, or names what it skipped
  //   application  an application is open in the Browser (or was, in the resume chat they left)
  //   job          a job is open on the Jobs page
  // Each chip: {id, k: i18n key, f: English}. Three at most.
  const CHIP = {
    pause: ["orbChat.chip.pause", "Pause"],
    why: ["orbChat.chip.why", "Why did you skip that?"],
    cont: ["orbChat.chip.continue", "Continue my application"],
    tailor: ["orbChat.chip.tailor", "Tailor for this job"],
    similar: ["orbChat.chip.similar", "Similar jobs"],
    waiting: ["orb.q.waiting", "What's waiting on me?"],
  };
  function chips(ctx) {
    const c = ctx || {};
    const ids = [];
    if (c.filling) {
      if (c.stop) ids.push("pause");
      if (c.needs) ids.push("why");
    } else {
      if (c.application) ids.push("cont");
      if (c.application && c.needs) ids.push("why");
      if (c.job) ids.push("tailor", "similar");
    }
    if (!ids.length && !c.filling && c.convo !== "resume") ids.push("waiting");
    return ids.slice(0, 3).map((id) => ({ id, k: CHIP[id][0], f: CHIP[id][1] }));
  }

  function isToggleKey(e, mac) {
    if (!e || String(e.key || "").toLowerCase() !== "j" || e.shiftKey || e.altKey) return false;
    return mac ? !!e.metaKey && !e.ctrlKey : !!e.ctrlKey && !e.metaKey;
  }

  function similarQuery(title) {
    let s = String(title || "").replace(/\s+/g, " ").trim();
    s = s.split(/\s[-\u2013\u2014|]\s|\s*[(,/]/)[0].trim();
    s = s.replace(/^(senior|sr\.?|junior|jr\.?|lead|staff|principal|associate|entry[- ]level)\s+/i, "").trim();
    return s.slice(0, 80);
  }

  const api = { textOf, buttonsOf, messages, chips, isToggleKey, similarQuery, MAX_MSGS, CHIP };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OrbChatCore = api;
})(typeof window !== "undefined" ? window : globalThis);

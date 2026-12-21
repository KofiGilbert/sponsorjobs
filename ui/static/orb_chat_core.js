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
 *   messages(list, keyOf) the last messages as {k, role, text, btns: [{i, label, primary, on, link?}],
 *                         by?, rate?, fb?, sep?} (by: who wrote it when not Maud, "SponsorJobs team";
 *                         rate: the "How did we do?" stars; fb: "Was this helpful?" under a help answer,
 *                         {state: open|up|down, up, down, done}; link: a quiet text button, as the Cancel
 *                         under "Write your request below"; sep: the quiet "Talking with our team" line
 *                         over a support case's messages, role "sep")
 *   blocks(text)          a message's words as paragraphs, numbered steps and bulleted lines, for both
 *                         chats to draw (the one place the shape of an answer is read)
 *   casePlace(rows, at)   where a support case's message goes in the chat: in time order, never
 *                         between a question and its answer
 *   chips(ctx)            the quick replies for what is happening now, most useful first (ctx.help: the
 *                         four help questions Help in the account menu opens with)
 *   chipsShown(chips, box) the ones to draw now: none while the person types, no starter while they
 *                         are in the box or have just sent something
 *   greet(msgs, ctx)      the chat with Maud's opening line on top, while the person has said nothing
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
  // what is drawn beside a message, not in its words: the team's by-line, and the row under a help
  // answer with "Helpful" / "Not helpful" (2026-12-17)
  // (2026-12-17) a file review's field headings ("Experience") go with their buttons (btns[].g), not the words
  const isSrc = (n) => !!(n && n.classList && ["msg-by", "msg-foot", "msg-fb", "upl-group-h"].some((c) => n.classList.contains(c)));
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
    if (/ support-sep /.test(c)) return "sep";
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
  // (its Thanks line). The thumbs have no words, so they are never in btns; "Connect me to an agent" is.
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
      const sr = role === "agent" ? rateCard(el) : null;
      if (sr) {
        out.push({ k: String(keyOf ? keyOf(el) : out.length), role, text: "", btns: [], rate: sr });
        continue;
      }
      const card = runCard(el);
      const text = card != null ? card : textOf(el);
      // the same words twice in a row are one message
      const prev = out[out.length - 1];
      if (prev && prev.role === role && prev.text === text && text) continue;
      const btns = role === "agent" ? buttonsOf(el).slice(0, MAX_BTNS).map((b, i) => {
        const bc = " " + String(b.className || "") + " ";
        const x = { i, label: String(b.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
          primary: / btn-primary /.test(bc),
          // a chip or a choice that is picked shows as picked
          on: (b.getAttribute && b.getAttribute("aria-pressed") === "true") || / (is-on|is-picked|is-sel|is-active) /.test(bc) };
        if (/ btn-link /.test(bc)) x.link = true;       // a quiet text button (Cancel)
        // (2026-12-21) the job's skills as a tick list: a box, ticked or not
        if (/ kw-pick /.test(bc)) x.tick = true;
        // a file review's item: the field it belongs to, so the small chat shows it under its heading
        const grp = b.closest ? b.closest(".upl-group") : null;
        const gh = grp && grp.querySelector ? grp.querySelector(".upl-group-h") : null;
        if (gh) x.g = String(gh.textContent || "").trim();
        return x;
      }) : [];
      if (!text && !btns.length && role !== "working") continue;
      const byEl = role === "agent" && el.querySelector ? el.querySelector(".msg-by") : null;
      const m = { k: String(keyOf ? keyOf(el) : out.length), role, text, btns };
      if (/ msg-greet /.test(cls(el))) m.greet = true;   // Maud's opening line, kept in the chat
      if (byEl) m.by = textOf(byEl);
      const fb = role === "agent" ? feedback(el) : null;
      if (fb) m.fb = fb;
      out.push(m);
    }
    return out.slice(-MAX_MSGS);
  }

  // ctx: { filling, stop, needs, application, job, asked, convo: "resume" | "assistant" | "none" }
  //   filling      Autofill or the agent is filling a form right now
  //   stop         the run shows a Stop the person could press (Pause presses it)
  //   needs        the fill left something for the person, or names what it skipped
  //   application  an application is open in the Browser (or was, in the resume chat they left)
  //   job          a job is open on the Jobs page
  //   asked        the person has sent something in this conversation (a line or a chip)
  // Each chip: {id, k: i18n key, f: English, starter?}. Three at most (the four starters excepted).
  //
  // (2026-12-17, Kofi: "Is this how we designed Annalisa?") The starter chips are Annalisa's quick
  // replies (supercash-site ChatWidget.jsx): a few common questions under the opening line, only
  // while the person has said nothing yet, gone once they send anything (a chip too) and hidden
  // while they are in the box. The sponsorship, STEM OPT and practice questions have their own
  // answers (orb/rules.py); the tailoring one is asked like any typed question. The action chips (Pause, Why, Continue, Tailor,
  // Similar) follow what is happening, as before.
  const CHIP = {
    pause: ["orbChat.chip.pause", "Pause"],
    why: ["orbChat.chip.why", "Why did you skip that?"],
    cont: ["orbChat.chip.continue", "Continue my application"],
    tailor: ["orbChat.chip.tailor", "Tailor for this job"],
    similar: ["orbChat.chip.similar", "Similar jobs"],
    waiting: ["orb.q.waiting", "What's waiting on me?"],
    sponsors: ["orbChat.chip.sponsors", "How do I find jobs that sponsor visas?"],
    stemOpt: ["orbChat.chip.stemOpt", "How do I find STEM OPT jobs?"],
    tailorHow: ["orbChat.chip.tailorHow", "How do I tailor my resume?"],
    practice: ["orbChat.chip.practice", "How do I practice for an interview?"],
    autofillHow: ["help.q.autofill", "How does Autofill work?"],
    plans: ["help.q.plans", "How do plans and billing work?"],
  };
  // (2026-12-17, Kofi: "are you trying to help them cancel?") Starters lead to the app's value, never
  // to the way out. Cancelling stays findable by asking, the help articles cover it.
  // (2026-12-17, Kofi: "they know their fields and the jobs they want, they will probably ask, How do
  // I know which jobs offer sponsorship, or how do i know which jobs i can work on stem-opt") The
  // first two are the questions an international student comes with: how to find jobs that sponsor,
  // and STEM OPT jobs. Each is answered with the steps and a button that ticks that box under
  // Sponsorship on Jobs (orb/rules.py FIND_ANSWERS). Then tailoring (the core) and interview
  // practice (answered with a Practice button). "Which jobs should I apply to?" is no longer a
  // chip: the person knows the jobs they want; typed, it is still answered.
  const STARTER = ["sponsors", "stemOpt", "tailorHow", "practice"];
  // (2026-12-17) Help in the account menu opens this chat in help mode: four common questions about
  // the app, from the help articles (orb/kb autofill-how-it-works, search-and-filter-jobs,
  // how-tailoring-works, plans-and-prices), until the person asks something.
  const HELP_STARTER = ["autofillHow", "sponsors", "tailorHow", "plans"];
  function chips(ctx) {
    const c = ctx || {};
    const ids = [];
    if (c.help && !c.filling) {
      return c.asked ? [] : HELP_STARTER.map((id) => ({ id, k: CHIP[id][0], f: CHIP[id][1], starter: true }));
    }
    if (c.filling) {
      if (c.stop) ids.push("pause");
      if (c.needs) ids.push("why");
    } else {
      if (c.application) ids.push("cont");
      if (c.application && c.needs) ids.push("why");
      if (c.job) ids.push("tailor", "similar");
    }
    if (!ids.length && !c.filling && c.convo !== "resume" && !c.asked) ids.push(...STARTER);
    // three action chips at most; the starters are four, one a row in the 600 px panel
    return ids.slice(0, ids.some((id) => STARTER.includes(id)) ? STARTER.length : 3).map((id) => {
      const x = { id, k: CHIP[id][0], f: CHIP[id][1] };
      if (STARTER.includes(id)) x.starter = true;
      return x;
    });
  }
  // box: { text: what is in the "Ask anything" box, focused: the person put the caret there (a click
  // or a tap; the focus the panel takes when it opens does not count), sent: they just sent something }
  // While there are words in the box no chip shows (they would cover what is being written); the
  // starter chips also go while the person is in the box, as Annalisa's do, and once they sent.
  function chipsShown(list, box) {
    const b = box || {};
    if (String(b.text || "").length) return [];
    return (Array.isArray(list) ? list : []).filter((ch) => !(ch && ch.starter && (b.focused || b.sent)));
  }

  // Maud's opening line (2026-12-17, after Annalisa's "Hi! I'm Annalisa, your online support agent
  // here at SuperCash. How can I help you today?"): shown at the top of a help conversation while the
  // person has said nothing yet. It is never sent to the model and never counts as a help question.
  // Once the person sends their first line the app page keeps it in the chat (class msg-greet), so
  // it stays above their question and is never said twice. Never in a resume conversation, and
  // never while what is typed goes to the team (an open case shows the team's words instead).
  const GREET = ["orbChat.greet", "Hi! I'm Maud, your SponsorJobs assistant. How can I help you today?"];
  function greet(msgs, ctx) {
    const list = Array.isArray(msgs) ? msgs : [];
    const c = ctx || {};
    if (c.convo === "resume" || c.team) return list;
    if (list.some((m) => m && (m.greet || m.role === "user"))) return list;
    return [{ k: "greet", role: "agent", text: String(c.text || GREET[1]), btns: [], greet: true }].concat(list);
  }

  // (2026-12-17, Kofi: "i feel like we can organize the text well for easy reading") A message's words
  // as blocks, for the full chat (app.js chatText) and Maud's small chat (orb_chat.js) alike:
  //   {type: "p", lines}            a paragraph (a blank line ends it), its lines kept
  //   {type: "ol", start, items}    numbered steps ("1. " or "1) "), each item its lines
  //   {type: "ul", items}           bulleted lines ("- ", "* ", "\u2022 ")
  // A blank line between two steps of the same list keeps them one list; an indented line under a
  // step is more of that step. Only plain strings come out: the full chat escapes each line and the
  // small chat sets textContent, so nothing a model writes is ever read as HTML.
  const BULLET = /^\s*[-*\u2022]\s+/, NUM = /^\s*(\d{1,2})[.)]\s+/;
  function blocks(text) {
    const out = [];
    let para = null, list = null, gap = false;
    const flushPara = () => { if (para) out.push({ type: "p", lines: para }); para = null; };
    const flushList = () => { if (list) out.push(list); list = null; };
    for (const raw of String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n")) {
      const line = raw.replace(/\s+$/, "");
      if (!line.trim()) { flushPara(); gap = true; continue; }
      const num = NUM.exec(line);
      const kind = num ? "ol" : BULLET.test(line) ? "ul" : "";
      if (kind) {
        flushPara();
        if (!list || list.type !== kind) {
          flushList();
          list = kind === "ol" ? { type: "ol", start: Number(num[1]) || 1, items: [] } : { type: "ul", items: [] };
        }
        list.items.push([line.replace(kind === "ol" ? NUM : BULLET, "").trim()]);
      } else if (list && !gap && /^\s/.test(line)) {
        list.items[list.items.length - 1].push(line.trim());   // more of the step above
      } else {
        flushList();
        if (!para) para = [];
        para.push(line.trim());
      }
      gap = false;
    }
    flushPara(); flushList();
    return out;
  }

  // (2026-12-17, Kofi: "why do i see 2 questions ... before the response") Where a support case's
  // message said at ``at`` (ms) goes in the chat: rows are the chat's lines in order, each {at, kind}
  // (kind: "greet" Maud's opening line, "sep" the "Talking with our team" line, "case" a case's own
  // line, "user" the person's, "agent" Maud's). Before the first line said after it, so the case's
  // words sit in time order with the rest; Maud's opening line stays on top; a question and Maud's
  // answer to it are one turn, so nothing goes between them (it goes after the answer instead); and
  // a run's "Talking with our team" line stays over its run. The index to insert before
  // (rows.length: at the end).
  function casePlace(rows, at) {
    const list = Array.isArray(rows) ? rows : [];
    let turn = false;                             // inside a question's turn (its answer follows)
    for (let i = 0; i < list.length; i++) {
      const r = list[i] || {}, kind = r.kind;
      if (kind === "greet") continue;
      if (kind !== "sep" && Number(r.at) > at && (kind === "user" || kind === "case" || !turn)) {
        return i > 0 && list[i - 1] && list[i - 1].kind === "sep" ? i - 1 : i;
      }
      if (kind === "sep" || kind === "case") turn = false;
      else if (kind === "user") turn = true;
    }
    return list.length;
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

  const api = { textOf, buttonsOf, messages, blocks, casePlace, chips, chipsShown, greet, isToggleKey, similarQuery, MAX_MSGS, CHIP, STARTER, HELP_STARTER, GREET };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.OrbChatCore = api;
})(typeof window !== "undefined" ? window : globalThis);

// The Orb's mini chat (2026-12-02, owner approved). Run directly (node tests/js/test_orb_chat.js) or
// through tests/test_orb_mini_chat.py.
//
// Part 1, pure (node): which messages and quick replies the app page sends (ui/static/orb_chat_core.js),
// and the view's rules (shell-electron/orb_view.js): the panel shrinks to one line when the full panel
// would cover the field being filled, Cmd/Ctrl+J from the site, a click on the clear part lands under it.
// Part 2, the Orb's real page (ui/templates/orb.html with orb.js and orb_chat.js) in a headless
// Chromium with a stand-in for the shell: one click opens it at once (a double click is one open, never
// a reset), Escape and the x close it, Cmd/Ctrl+J toggles it, it shows the chat it is sent, the bubble
// is its last row, a click on the bubble opens it at that row, it never opens or takes the keys by
// itself, and a click beside it goes on to the page under it. Part 2 is skipped without playwright.
"use strict";
const fs = require("fs");
const http = require("http");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const C = require(path.join(ROOT, "ui", "static", "orb_chat_core.js"));
const V = require(path.join(ROOT, "shell-electron", "orb_view.js"));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("ok   " + name); }
  catch (e) { failed++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); }
}
const assert = (c, m) => { if (!c) throw new Error(m || "assertion failed"); };
const eq = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error((m || "not equal") + ": " + x + " !== " + y); };

// ---- a tiny stand-in for the chat's DOM: just what textOf / buttonsOf / messages read
const t = (v) => ({ nodeType: 3, nodeValue: v });
function e(tag, cls, kids, extra) {
  return Object.assign({ nodeType: 1, tagName: tag.toUpperCase(), className: cls || "", childNodes: kids || [], attrs: {},
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    get textContent() { return this.childNodes.map((n) => (n.nodeType === 3 ? n.nodeValue : n.textContent)).join(""); } }, extra || {});
}

(async () => {
  // ================================================================== part 1: pure
  await test("a message's words keep their line breaks and leave buttons and scripts out", () => {
    const m = e("div", "msg agent", [e("div", "msg-bubble msg-flow", [t("Your resume is ready."), e("br"), t("  Apply now?  "),
      e("p", "", [t("Second   paragraph")]), e("button", "btn", [t("Apply")]), e("script", "", [t("alert(1)")]),
      e("span", "", [t("hidden words")], { hidden: true })])]);
    eq(C.textOf(m), "Your resume is ready.\nApply now?\nSecond paragraph");
  });
  await test("a numbered list keeps its step numbers, a bullet list its bullets, one item a line", () => {
    const m = e("div", "msg agent", [e("div", "msg-bubble", [e("p", "", [t("To save a search:")]),
      e("ol", "", [e("li", "", [t("Click Jobs.")]), e("li", "", [t("Set the filters.")]), e("li", "", [t("Click "), e("b", "", [t("Save search")]), t(".")])]),
      e("ul", "", [e("li", "", [t("one")]), e("li", "", [t("two")])]), e("p", "", [t("Done.")])])]);
    eq(C.textOf(m), "To save a search:\n\n1. Click Jobs.\n2. Set the filters.\n3. Click Save search.\n\n\u2022 one\n\u2022 two\n\nDone.");
  });
  await test("long words are cut at a word with an ellipsis", () => {
    // (2026-12-07) the small chat is the only chat: a long question shows in full (it scrolls in
    // the panel); only a runaway text is cut
    const whole = C.textOf(e("div", "msg agent", [t("word ".repeat(300))]));
    eq(whole.length, 1499, "a long question is whole");
    const s = C.textOf(e("div", "msg agent", [t("word ".repeat(1200))]));
    assert(s.length <= 4000 && s.endsWith("\u2026") && !/\s\u2026$/.test(s), s.slice(-20));
  });
  await test("messages: roles, every button of a message (picked ones marked), the last fourteen, keyed", () => {
    const list = [];
    for (let i = 0; i < 20; i++) list.push(e("div", "msg user", [e("div", "msg-bubble", [t("line " + i)])]));
    list.push(e("div", "msg agent", [e("div", "msg-bubble", [t("Here you go")]),
      e("div", "agent-acts", [e("button", "btn btn-sm btn-primary", [t("Apply")]), e("button", "btn", [t("Not now")], { disabled: true }),
        e("button", "btn", [t("Edit")]), e("button", "btn", [t("Download")]), e("button", "btn kw-chip is-on", [t("+ SQL")])])]));
    list.push(e("div", "msg agent is-working", [e("div", "msg-bubble", [e("span", "spin"), t("Thinking...")])]));
    list.push(e("div", "msg agent", [t("gone")], { hidden: true }));
    const keys = new Map();
    const out = C.messages(list, (el) => { if (!keys.has(el)) keys.set(el, "k" + keys.size); return keys.get(el); });
    eq(out.length, 14, "fourteen at most");
    eq(out[out.length - 1].role, "working");
    const a = out[out.length - 2];
    eq(a.role, "agent"); eq(a.text, "Here you go");
    eq(a.btns, [{ i: 0, label: "Apply", primary: true, on: false }, { i: 1, label: "Edit", primary: false, on: false },
                { i: 2, label: "Download", primary: false, on: false }, { i: 3, label: "+ SQL", primary: false, on: true }]);
    eq(out[0].role, "user"); eq(out[0].text, "line 8");
  });
  await test("the chat is the conversation only: a fill's checklist and a run's live steps never show; a finished run is one short card; the same words twice are one (Kofi, 2026-12-03)", () => {
    const qs = (kids) => ({ querySelector(sel) { for (const k of kids) if (sel.split(",").some((x) => (" " + k.className + " ").includes(" " + x.trim().replace(/^\./, "") + " "))) return k; return null; } });
    const head = e("span", "ap-head-t", [t("Applying to Staff Business Data Analyst at Intuit")]);
    const steps = e("div", "bm-live", [e("p", "", [t("Attached your resume (the first-time way)")]), e("p", "", [t("Attached your resume (the first-time way)")])]);
    const end = e("div", "ap-now", [t("Check your answers, then press Submit")]);
    const card = e("div", "msg agent apply-msg", [e("div", "msg-bubble bm-bubble", [head, steps, end])], qs([head, end]));
    const list = [
      e("div", "msg user", [e("div", "msg-bubble", [t("Tailor me a resume for Intuit")])]),
      e("div", "msg agent build-msg fill-msg", [e("div", "msg-bubble", [t("Read the page"), e("br"), t("Page 1: 16 filled; yours: Home country")])]),
      e("div", "msg agent apply-msg is-live", [e("div", "msg-bubble", [t("Clicking Apply Now to start"), e("br"), t("Attached your resume")])]),
      card,
      e("div", "msg agent", [e("div", "msg-bubble", [t("Your resume is ready.")])]),
      e("div", "msg agent", [e("div", "msg-bubble", [t("Your resume is ready.")])]),
    ];
    const out = C.messages(list, (el) => String(list.indexOf(el)));
    eq(out.map((m) => [m.role, m.text]), [
      ["user", "Tailor me a resume for Intuit"],
      ["agent", "Applying to Staff Business Data Analyst at Intuit\nCheck your answers, then press Submit"],
      ["agent", "Your resume is ready."]], "no progress, one card, no repeat");
  });
  await test("a row of suggestions with no words still shows, as its buttons", () => {
    const out = C.messages([e("div", "agent-acts orb-suggest", [e("button", "btn", [t("What's waiting on me?")])])], () => "x");
    eq(out.length, 1); eq(out[0].text, ""); eq(out[0].btns[0].label, "What's waiting on me?");
  });
  await test("a help answer carries no \"Help article\" line (2026-12-17, removed)", () => {
    const bub = e("div", "msg-bubble msg-flow", [e("p", "", [t("Yes, 7 days.")])]);
    const out = C.messages([e("div", "msg agent", [bub])], () => "h");
    eq(out[0].text, "Yes, 7 days."); assert(!("src" in out[0]), "no src");
  });
  await test("blocks: paragraphs, numbered steps (one list across blank lines), bullets, continuation lines", () => {
    const text = "Projects shows ideas.\nPick one.\n\n1. Click Projects in the left bar.\n2. Check the Target.\n\n3. Browse the ideas.\n   Or type in Search ideas.\n\n- Save idea\n* Start this project\n\nAfter the build, Learn it walks you through the code.";
    eq(C.blocks(text), [
      { type: "p", lines: ["Projects shows ideas.", "Pick one."] },
      { type: "ol", start: 1, items: [["Click Projects in the left bar."], ["Check the Target."], ["Browse the ideas.", "Or type in Search ideas."]] },
      { type: "ul", items: [["Save idea"], ["Start this project"]] },
      { type: "p", lines: ["After the build, Learn it walks you through the code."] }]);
    eq(C.blocks("3) Third\n4) Fourth"), [{ type: "ol", start: 3, items: [["Third"], ["Fourth"]] }], "a list keeps its first number");
    eq(C.blocks("One line."), [{ type: "p", lines: ["One line."] }]);
    eq(C.blocks(""), []);
    eq(C.blocks("2024. was a year"), [{ type: "p", lines: ["2024. was a year"] }], "a year is not a step");
    eq(C.blocks("<b onclick=x>hi</b>"), [{ type: "p", lines: ["<b onclick=x>hi</b>"] }], "plain strings out, never markup");
  });
  await test("casePlace: an old case message goes above the question just sent, under Maud's opening line", () => {
    // Kofi's chat (2026-12-17): "How it works" on Maud's Projects line sent the question as the chat
    // opened; the case's message from yesterday landed between the question and its answer
    const rows = [{ at: 1000, kind: "greet" }, { at: 1001, kind: "user" }, { at: 1002, kind: "agent" }];
    eq(C.casePlace(rows, 500), 1, "before the question, after the greeting");
    eq(C.casePlace(rows.slice(0, 2), 500), 1, "the answer still on its way: still before the question");
    eq(C.casePlace([{ at: 1000, kind: "greet" }], 500), 1, "never above Maud's opening line");
  });
  await test("casePlace: never between a question and its answer; newer than both goes after the answer", () => {
    const rows = [{ at: 1000, kind: "user" }, { at: 1100, kind: "agent" }, { at: 1200, kind: "agent" }];
    eq(C.casePlace(rows, 1050), 3, "said while Maud answered: after her answer");
    eq(C.casePlace(rows.slice(0, 1).concat([{ at: 1100, kind: "agent" }, { at: 2000, kind: "user" }, { at: 2100, kind: "agent" }]), 1050), 2,
       "before the next question");
    eq(C.casePlace([{ at: 1000, kind: "agent" }, { at: 1100, kind: "agent" }], 1050), 1, "Maud's own lines (no question): plain time order");
  });
  await test("casePlace: in time order with the case's own lines; a run keeps its \"Talking with our team\" line over it", () => {
    const rows = [{ at: 900, kind: "greet" }, { at: 1000, kind: "sep" }, { at: 1000, kind: "case" }, { at: 3000, kind: "case" }, { at: 4000, kind: "user" }];
    eq(C.casePlace(rows, 2000), 3, "between two case lines");
    eq(C.casePlace(rows, 500), 1, "above the run's line, not between it and the run");
    eq(C.casePlace(rows, 5000), 5, "the newest: at the end");
    eq(C.casePlace([], 5), 0);
  });
  await test("a support case's \"Talking with our team\" line is its own quiet row (role sep)", () => {
    const sep = e("div", "msg support-sep", [t("Talking with our team \u00b7 SJ-4821")]);
    const out = C.messages([sep, e("div", "msg user", [e("div", "msg-bubble", [t("How do I turn on daily job alerts?")])])], (x) => (x === sep ? "s" : "u"));
    eq(out.map((m) => [m.k, m.role, m.text]), [["s", "sep", "Talking with our team \u00b7 SJ-4821"], ["u", "user", "How do I turn on daily job alerts?"]]);
  });

  // (2026-12-16, talk to a person) a stand-in for querySelector(All) on ".cls" and ".cls > li"
  const hasCls = (n, c) => n && n.nodeType === 1 && (" " + n.className + " ").includes(" " + c + " ");
  function qsa(root, sel) {
    const m = /^\.([\w-]+)(?: > (\w+))?$/.exec(sel), out = [];
    (function walk(n) {
      for (const k of n.childNodes || []) {
        if (k.nodeType !== 1) continue;
        if (hasCls(k, m[1])) {
          if (m[2]) out.push(...k.childNodes.filter((x) => x.nodeType === 1 && x.tagName === m[2].toUpperCase())); else out.push(k);
        }
        walk(k);
      }
    })(root);
    return out;
  }
  function dom(n) {
    if (!n || n.nodeType !== 1) return n;
    n.classList = { contains: (c) => hasCls(n, c) };
    n.querySelector = (s) => qsa(n, s)[0] || null;
    n.querySelectorAll = (s) => qsa(n, s);
    n.dataset = n.dataset || {};
    n.childNodes.forEach(dom);
    return n;
  }
  await test("a team reply carries who wrote it, out of its words", () => {
    const msg = dom(e("div", "msg agent support-team", [e("div", "msg-bubble msg-flow",
      [e("div", "msg-by", [t("SponsorJobs team")]), t("We fixed your trial.")])]));
    const out = C.messages([msg], () => "t");
    eq(out[0].text, "We fixed your trial."); eq(out[0].by, "SponsorJobs team");
  });
  await test("Connect me to an agent: one button inside Maud's reply; Cancel under the request line is a quiet link", () => {
    const reply = dom(e("div", "msg agent", [e("div", "msg-bubble msg-flow", [t("A person on our team can help with this."),
      e("div", "agent-acts sc-connect-row", [e("button", "btn btn-sm btn-primary sc-connect", [t("Connect me to an agent")])])])]));
    const [m] = C.messages([reply], () => "c");
    eq(m.text, "A person on our team can help with this.");
    eq(m.btns, [{ i: 0, label: "Connect me to an agent", primary: true, on: false }]);
    const asking = dom(e("div", "msg agent", [e("div", "msg-bubble msg-flow", [t("Write your request below and press Send."),
      e("div", "sc-cancel-row", [e("button", "btn-link sc-cancel", [t("Cancel")])])])]));
    const [n] = C.messages([asking], () => "a");
    eq(n.text, "Write your request below and press Send.");
    eq(n.btns, [{ i: 0, label: "Cancel", primary: false, on: false, link: true }]);
    assert(!("card" in n) && !("card" in m), "no send card any more");
  });
  await test("the stars: title, how many picked, the note's placeholder, Send and Skip", () => {
    const star = (on, n) => e("button", "sr-star", [t(n.split(" ")[0])], { attrs: { "aria-pressed": on ? "true" : "false", "aria-label": n } });
    const rate = dom(e("div", "msg agent support-rate", [e("div", "msg-bubble msg-flow", [
      e("div", "sr-title", [t("How did we do?")]),
      e("div", "sr-stars", [star(true, "1 out of 5"), star(true, "2 out of 5"), star(false, "3 out of 5"), star(false, "4 out of 5"), star(false, "5 out of 5")]),
      e("input", "sr-note", [], { attrs: { placeholder: "Anything to add? (optional)" } }),
      e("div", "sr-acts", [e("button", "btn sr-send", [t("Send")]), e("button", "btn sr-skip", [t("Skip")])]),
      e("div", "sr-done", [], { hidden: true })])]));
    const [m] = C.messages([rate], () => "r");
    eq([m.rate.title, m.rate.n, m.rate.picked, m.rate.note, m.rate.send, m.rate.skip],
       ["How did we do?", 5, 2, "Anything to add? (optional)", "Send", "Skip"]);
    eq(m.btns, [], "the stars are drawn by the small chat, not as buttons");
  });

  // (2026-12-17, Part 3) "Was this helpful?" under a help answer
  const fbBtn = (r, label) => e("button", "fb-btn", [e("svg", "", [])], { attrs: { "aria-label": label, "data-r": r }, dataset: { r } });
  await test("a help answer's thumbs: open, with their labels, never as words or as buttons", () => {
    const msg = dom(e("div", "msg agent", [e("div", "msg-bubble msg-flow", [t("Yes, 7 days."),
      e("div", "msg-foot", [
        e("span", "msg-fb", [fbBtn("up", "Helpful"), fbBtn("down", "Not helpful")], { dataset: { state: "open" } })])])]));
    const [m] = C.messages([msg], () => "h");
    eq(m.text, "Yes, 7 days."); assert(!("src" in m), "no Help article line");
    eq(m.fb, { state: "open", up: "Helpful", down: "Not helpful", done: "" });
    eq(m.btns, [], "the thumbs are drawn by the small chat");
  });
  await test("a help answer's thumbs once picked: the Thanks line, and Connect me to an agent as the message's button", () => {
    const down = dom(e("div", "msg agent", [e("div", "msg-bubble msg-flow", [t("Open the Tracker."),
      e("div", "msg-foot", [e("span", "msg-fb", [e("span", "fb-done", [t("Thanks. Want a person to look at it?")]),
        e("button", "btn btn-sm btn-primary fb-ask sc-connect", [t("Connect me to an agent")])], { dataset: { state: "down" } })])])]));
    const [m] = C.messages([down], () => "d");
    eq(m.text, "Open the Tracker.", "the Thanks line is not in the words");
    eq(m.fb, { state: "down", up: "", down: "", done: "Thanks. Want a person to look at it?" });
    eq(m.btns.map((b) => b.label), ["Connect me to an agent"]);
    const up = dom(e("div", "msg agent", [e("div", "msg-bubble msg-flow", [t("Yes."),
      e("div", "msg-foot", [e("span", "msg-fb", [e("span", "fb-done", [t("Thanks")])], { dataset: { state: "up" } })])])]));
    eq(C.messages([up], () => "u")[0].fb, { state: "up", up: "", down: "", done: "Thanks" });
    const plain = C.messages([dom(e("div", "msg agent", [e("div", "msg-bubble", [t("Hi.")])]))], () => "p");
    assert(!("fb" in plain[0]), "no thumbs, no fb");
  });

  const ids = (ctx) => C.chips(ctx).map((c) => c.id);
  await test("chips while a form is filled: Pause (only with a Stop to press), Why (only once something is left)", () => {
    eq(ids({ filling: true, stop: true, needs: true, convo: "resume" }), ["pause", "why"]);
    eq(ids({ filling: true, stop: false, needs: false, convo: "resume" }), []);
    eq(ids({ filling: true, stop: true, needs: false, convo: "none", job: true, application: true }), ["pause"]);
  });
  await test("chips when idle on an application: Continue my application (and Why after a fill left things)", () => {
    eq(ids({ application: true, convo: "resume" }), ["cont"]);
    eq(ids({ application: true, needs: true, convo: "resume" }), ["cont", "why"]);
  });
  await test("chips on a job page: Tailor for this job, Similar jobs; three at most", () => {
    eq(ids({ job: true, convo: "none" }), ["tailor", "similar"]);
    eq(ids({ job: true, application: true, needs: true, convo: "resume" }), ["cont", "why", "tailor"]);
  });
  await test("chips with nothing going on: the four starter questions, sponsorship first, never inside a resume chat", () => {
    eq(ids({ convo: "none" }), ["sponsors", "stemOpt", "tailorHow", "practice"]);
    eq(ids({ convo: "assistant" }), ["sponsors", "stemOpt", "tailorHow", "practice"]);
    eq(ids({ convo: "resume" }), []);
    eq(C.chips({ convo: "none" }).map((x) => [x.k, x.f, x.starter]), [
      ["orbChat.chip.sponsors", "How do I find jobs that sponsor visas?", true],
      ["orbChat.chip.stemOpt", "How do I find STEM OPT jobs?", true],
      ["orbChat.chip.tailorHow", "How do I tailor my resume?", true], ["orbChat.chip.practice", "How do I practice for an interview?", true]]);
    // (2026-12-17, Kofi) "Which jobs should I apply to?" is not a starter any more
    assert(!C.STARTER.includes("applyTo") && !("applyTo" in C.CHIP), "no apply-to chip");
    const c = C.chips({ job: true });
    eq(c.map((x) => [x.k, x.f]), [["orbChat.chip.tailor", "Tailor for this job"], ["orbChat.chip.similar", "Similar jobs"]]);
    assert(c.every((x) => !x.starter), "the action chips are not starters");
  });
  await test("(Annalisa) the starter chips go once the person has sent anything; the action chips keep their rules", () => {
    eq(ids({ convo: "assistant", asked: true }), []);
    eq(ids({ convo: "none", asked: true }), []);
    eq(ids({ job: true, convo: "assistant", asked: true }), ["tailor", "similar"]);
    eq(ids({ filling: true, stop: true, convo: "assistant", asked: false }), ["pause"]);
  });
  await test("(Annalisa) chips shown: none while there are words in the box; no starter while the person is in it or just sent", () => {
    const st = C.chips({ convo: "none" }), act = C.chips({ filling: true, stop: true, needs: true });
    const sh = (l, b) => C.chipsShown(l, b).map((x) => x.id);
    eq(sh(st, {}), ["sponsors", "stemOpt", "tailorHow", "practice"], "just opened (the panel's own focus does not count)");
    eq(sh(st, { text: "How" }), [], "typing");
    eq(sh(st, { text: " " }), [], "any text");
    eq(sh(st, { focused: true }), [], "the person clicked into the box");
    eq(sh(st, { sent: true }), [], "just sent");
    eq(sh(act, { focused: true }), ["pause", "why"], "action chips stay while the box only has the caret");
    eq(sh(act, { text: "wait" }), [], "and go while the person types");
    eq(sh(act, { sent: true }), ["pause", "why"]);
    eq(C.chipsShown(null, {}), []);
  });
  await test("(Annalisa) Maud's opening line tops a help conversation until the person says something, once", () => {
    const G = "Hi! I'm Maud, your SponsorJobs assistant. How can I help you today?";
    eq(C.GREET, ["orbChat.greet", G]);
    eq(C.greet([], { convo: "none" }), [{ k: "greet", role: "agent", text: G, btns: [], greet: true }]);
    eq(C.greet([], { convo: "assistant", text: "Hallo!" })[0].text, "Hallo!", "in the app's language");
    const waits = [{ k: "a", role: "agent", text: "One thing waits on you:", btns: [] }];
    eq(C.greet(waits, { convo: "assistant" }).map((m) => m.k), ["greet", "a"], "above what Maud said first");
    eq(C.greet([], { convo: "resume" }), [], "never in a resume conversation");
    eq(C.greet([], { convo: "assistant", team: true }), [], "never while a case is open");
    const asked = [{ k: "u", role: "user", text: "hello", btns: [] }, { k: "b", role: "agent", text: "Hi!", btns: [] }];
    eq(C.greet(asked, { convo: "assistant" }), asked, "a chat that already has the person's words: no greeting");
    // kept in the chat (class msg-greet) once the person sent their first line: read back as the greeting, not added again
    const kept = C.messages([e("div", "msg agent msg-greet", [e("div", "msg-bubble msg-flow", [t(G)])]),
                             e("div", "msg user", [e("div", "msg-bubble", [t("hello")])])], (x) => (x.className.includes("user") ? "u" : "g"));
    eq(kept.map((m) => [m.k, m.role, m.text, !!m.greet]), [["g", "agent", G, true], ["u", "user", "hello", false]]);
    eq(C.greet(kept, { convo: "assistant" }).length, 2, "said once");
    eq(C.greet(kept.slice(0, 1), { convo: "assistant" }).length, 1, "kept, the person's line not in yet: still once");
  });
  await test("Cmd+J on a Mac, Ctrl+J elsewhere; never with Shift or Alt", () => {
    assert(C.isToggleKey({ key: "j", metaKey: true }, true));
    assert(C.isToggleKey({ key: "J", ctrlKey: true }, false));
    assert(!C.isToggleKey({ key: "j", ctrlKey: true }, true));
    assert(!C.isToggleKey({ key: "j", metaKey: true }, false));
    assert(!C.isToggleKey({ key: "j", metaKey: true, shiftKey: true }, true));
    assert(!C.isToggleKey({ key: "k", metaKey: true }, true));
    assert(V.isChatKey({ type: "keyDown", key: "j", meta: true }, "darwin"));
    assert(V.isChatKey({ type: "keyDown", key: "j", control: true }, "win32"));
    assert(!V.isChatKey({ type: "keyUp", key: "j", meta: true }, "darwin"));
    assert(!V.isChatKey({ type: "keyDown", key: "j", control: true }, "darwin"));
    assert(!V.isChatKey({ type: "keyDown", key: "j", meta: true, alt: true }, "darwin"));
  });
  await test("Similar jobs searches the job's plain title", () => {
    eq(C.similarQuery("Senior Data Analyst, Payments (Remote)"), "Data Analyst");
    eq(C.similarQuery("Software Engineer - Platform"), "Software Engineer");
    eq(C.similarQuery("Staff Product Designer"), "Product Designer");
  });

  const WIN = { width: 1893, height: 1183 };
  const pane = { x: 104, y: 45, width: 1789, height: 1138 };          // Apply mode at 100%
  const FULL = { w: 368, h: 600 };                                    // the full panel above the ball
  for (const zoom of [1, 0.76]) {
    await test(`the Orb never moves for the panel; over a field it folds to one line (${zoom * 100}%)`, () => {
      // (2026-12-03, Kofi: "stop shifting the orb around ... the user can do that") a field near the
      // bottom right, where the Orb sits: the Orb stays; the full panel would cover it, so it folds
      const field = { x: 1500, y: 900, width: 300, height: 40 };
      const still = V.orbRect({ anchor: pane, offset: null, content: FULL, win: WIN, zoom });
      const r = V.orbRect({ anchor: pane, offset: null, content: FULL, win: WIN, zoom, avoid: [field] });
      eq(r.rect, still.rect, "never moved");
      assert(!r.moved, "never moved");
      assert(V.chatCompact({ anchor: pane, offset: null, win: WIN, zoom, avoid: [field] }, FULL), "the panel folds to one line over the field");
      // nothing it would cover: the full panel
      assert(!V.chatCompact({ anchor: pane, offset: null, win: WIN, zoom, avoid: [] }, FULL));
      const far = { x: 120, y: 60, width: 200, height: 30 };
      assert(!V.chatCompact({ anchor: pane, offset: null, win: WIN, zoom, avoid: [far] }, FULL), "a field elsewhere changes nothing");
    });
  }
  await test("the page hears the view's bounds and Maud's box in its own pixels; opening the chat never moves Maud", () => {
    for (const zoom of [1, 0.76]) for (const offset of [null, { r: 900, b: 420 }, { r: 1300, b: 700 }]) {
      const ball = V.orbRect({ anchor: null, offset, content: { w: 148, h: 140 }, win: { width: 1440, height: 806 }, zoom });
      const open = V.orbRect({ anchor: null, offset, content: { w: 388, h: 790 }, win: { width: 1440, height: 806 }, zoom });
      eq(open.ball, ball.ball, "Maud's box is the same with the chat open");
      eq([open.side, open.vert], [ball.side, ball.vert], "and the panel opens the same way");
      const v = V.viewInfo(open, zoom);
      assert(Math.abs(v.w * zoom - open.rect.width) < 0.02 && Math.abs(v.ball.x * zoom - open.ball.x) < 0.02, JSON.stringify(v));
      // the open panel stays inside the window
      assert(open.rect.x >= 0 && open.rect.y >= 0 && open.rect.x + open.rect.width <= 1440 && open.rect.y + open.rect.height <= 806, JSON.stringify(open.rect));
    }
  });
  await test("a click on the clear part lands in window points", () => {
    eq(V.windowPoint({ x: 1500, y: 560, width: 368, height: 600 }, { x: 20, y: 30 }, 1), { x: 1520, y: 590 });
    eq(V.windowPoint({ x: 1500, y: 560, width: 368, height: 600 }, { x: 20, y: 30 }, 0.76), { x: 1515, y: 583 });
  });

  // ================================================================== part 2: the real page
  let pw = null;
  for (const c of [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                   path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")]) {
    if (c && fs.existsSync(path.join(c, "package.json"))) { pw = require(c); break; }
  }
  if (!pw) { console.log("skip the page checks: no playwright"); console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); }

  const STATIC = path.join(ROOT, "ui", "static");
  const html = fs.readFileSync(path.join(ROOT, "ui", "templates", "orb.html"), "utf8")
    .replace(/\{\{\s*url_for\('static',\s*filename='([^']+)'\)\s*\}\}/g, "/static/$1");
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/orb") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); res.end(html); return; }
    const f = path.join(STATIC, path.normalize(decodeURIComponent(u.pathname.replace(/^\/static\//, ""))));
    if (!f.startsWith(STATIC) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    const type = f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : f.endsWith(".webp") ? "image/webp"
               : f.endsWith(".webm") ? "video/webm" : "application/octet-stream";
    res.writeHead(200, { "Content-Type": type }); fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await pw.chromium.launch();
  const page = await browser.newPage({ viewport: { width: 420, height: 760 } });
  await page.addInitScript(() => {
    const cbs = [];
    window.__events = []; window.__through = [];
    window.orbShell = {
      onUpdate: (cb) => cbs.push(cb), onIdle() {}, onCursor() {}, size() {}, drag() {}, dragEnd() {}, move() {},
      reset: () => window.__events.push({ kind: "__reset" }),
      event: (d) => window.__events.push(JSON.parse(JSON.stringify(d))),
      through: (d) => window.__through.push(d),
    };
    window.__push = (d) => cbs.forEach((cb) => cb(d));
  });
  await page.goto(base + "/orb");
  const mac = await page.evaluate(() => /Mac/i.test(navigator.platform || navigator.userAgent || ""));
  const MOD = mac ? "Meta" : "Control";
  const events = () => page.evaluate(() => window.__events.splice(0));
  const push = (d) => page.evaluate((x) => window.__push(x), d);
  const shown = (sel) => page.evaluate((s) => { const el = document.querySelector(s); return !!el && el.getClientRects().length > 0 && getComputedStyle(el).display !== "none"; }, sel);
  const BAR = { tag: "div", cls: "bb-fill", c: [{ tag: "span", cls: "bb-fill-text is-one", c: [{ t: "1 needs you: remote or office?" }] },
    { tag: "button", cls: "btn btn-sm btn-ghost", c: [{ t: "Previous" }] }, { tag: "button", cls: "btn btn-sm btn-primary", c: [{ t: "Next" }] }] };
  const CHAT = (over) => Object.assign({ open: true, at: 0, focus: 0, title: "Northwind Labs \u00b7 Data Analyst",
    msgs: [{ k: "m1", role: "user", text: "Make it shorter", btns: [] },
           { k: "m2", role: "agent", text: "Done. Your resume is one page.", btns: [{ i: 0, label: "Apply", primary: true }] }],
    chips: [{ id: "pause", label: "Pause" }, { id: "why", label: "Why did you skip that?" }], busy: false,
    labels: { name: "Maud", close: "Close", ask: "Ask anything", send: "Send" } }, over || {});
  const base0 = { state: "idle", labels: {}, place: { side: "right", vert: "up" } };
  await push(Object.assign({}, base0, { chat: { open: false } }));
  await events();

  await test("page: closed at first, and updates alone never open it or take the keys", async () => {
    for (let i = 0; i < 5; i++) await push(Object.assign({}, base0, { bubble: BAR, count: 2, chat: { open: false } }));
    assert(!(await shown("#orbChat")), "hidden");
    assert(await shown("#orbBubble"), "the bubble shows while it is closed");
    eq(await page.evaluate(() => document.activeElement === document.body || document.activeElement === null), true, "no focus taken");
    eq(await page.getAttribute("#orb", "aria-expanded"), "false");
  });
  await test("page: ONE click on the Orb opens at once; a double click is one open and never a reset", async () => {
    await page.click("#orb");
    eq(await events(), [{ kind: "open", how: "click" }], "at once, no wait");
    await page.dblclick("#orb");
    const ev = await events();
    eq(ev.filter((x) => x.kind === "open").length, 1, "the second click of a double click is ignored");
    assert(!ev.some((x) => x.kind === "reset" || x.kind === "__reset"), "no reset on a double click");
    await page.focus("#orb"); await page.keyboard.press("Enter");
    eq(await events(), [{ kind: "open", how: "key" }], "Enter on the focused Orb");
  });
  await test("page: open shows the chat it is sent; the bubble is its last row; the badge steps aside", async () => {
    await push(Object.assign({}, base0, { bubble: BAR, count: 2, chat: CHAT({ focus: 1 }) }));
    await page.waitForTimeout(50);
    assert(await shown("#orbChat"), "open");
    assert(!(await shown("#orbBubble")), "the floating bubble folds into the panel");
    assert(!(await shown("#orbBadge")), "no badge over the open panel");
    eq(await page.$$eval("#ocList .oc-msg", (ls) => ls.map((l) => [l.className, l.querySelector(".oc-text").textContent])),
       [["oc-msg is-user", "Make it shorter"], ["oc-msg is-agent", "Done. Your resume is one page."]]);
    eq(await page.$eval("#ocList li:last-child", (l) => l.classList.contains("oc-status") && l.textContent.includes("remote or office?")), true);
    eq(await page.$eval("#ocSub", (x) => x.textContent), "Northwind Labs \u00b7 Data Analyst");
    eq(await page.$$eval("#ocChips .oc-chip", (b) => b.map((x) => x.textContent)), ["Pause", "Why did you skip that?"]);
    eq(await page.evaluate(() => document.activeElement && document.activeElement.id), "ocIn", "opened by the person: the keys go to its box");
    eq(await page.getAttribute("#orb", "aria-expanded"), "true");
  });
  await test("page: new messages never move the keys", async () => {
    await page.evaluate(() => document.activeElement.blur());
    await push(Object.assign({}, base0, { bubble: BAR, chat: CHAT({ focus: 1, msgs: CHAT().msgs.concat([{ k: "m3", role: "agent", text: "Filled 8 of 9.", btns: [] }]) }) }));
    await page.waitForTimeout(50);
    assert(await page.evaluate(() => document.activeElement !== document.querySelector("#ocIn")), "focus stayed off the box");
    eq(await page.$$eval("#ocList .oc-msg", (ls) => ls.length), 3);
  });
  await test("page: chips, a message's button and the status row's buttons say what was pressed", async () => {
    await events();
    await page.click("#ocChips .oc-chip >> nth=0");
    await page.click("#ocList .oc-btn");
    await page.click("#ocList .oc-status button >> text=Next");
    eq(await events(), [{ kind: "chat", op: "chip", id: "pause", label: "Pause" }, { kind: "chat", op: "btn", k: "m2", i: 0, label: "Apply" },
                        { kind: "act", op: "click", p: [2], label: "Next" }]);
  });
  await test("page: Ask anything sends the line and clears the box; busy holds it", async () => {
    await page.fill("#ocIn", "Why this salary?");
    await page.press("#ocIn", "Enter");
    eq(await events(), [{ kind: "chat", op: "send", text: "Why this salary?" }]);
    eq(await page.inputValue("#ocIn"), "");
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, busy: true }) }));
    await page.fill("#ocIn", "second");
    await page.press("#ocIn", "Enter");
    eq(await events(), [], "not while the chat is busy");
    eq(await page.inputValue("#ocIn"), "second", "the words wait in the box");
  });
  await test("page: Escape and the x close it; nothing opens a full-page chat", async () => {
    await page.focus("#ocIn"); await page.keyboard.press("Escape");
    await page.click("#ocClose");
    eq(await events(), [{ kind: "chat", op: "close" }, { kind: "chat", op: "close" }]);
    eq(await page.$$eval("#ocFull, #ocLineFull, .oc-full", (x) => x.length), 0);
  });
  await test("page: Scout's panel: 360 wide, 600 tall at most, shorter in a short window, no size switch", async () => {
    await push(Object.assign({}, base0, { place: { side: "right", vert: "up", compact: false, room: { w: 1440, h: 806 } }, chat: CHAT({ focus: 1 }) }));
    await page.waitForTimeout(60);
    const r = await page.$eval("#orbChat", (x) => { const b = x.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; });
    eq(r.w, 360);
    // (2026-12-16) the panel takes Maud's spot while open: 19 px from the window's top down to Maud's corner
    eq(r.h, 600, "a set height, not the whole window");
    await push(Object.assign({}, base0, { place: { side: "right", vert: "up", compact: false, room: { w: 1440, h: 520 } }, chat: CHAT({ focus: 1 }) }));
    await page.waitForTimeout(60);
    eq(await page.$eval("#orbChat", (x) => Math.round(x.getBoundingClientRect().height)), 520 - 19 - 12 - 16, "fits a short window");
    eq(await page.$$eval("#ocBig, .oc-size", (x) => x.length), 0);
  });
  await test("page: an intake question with many chips: every one shows, wrapped, picked ones marked, each pressable", async () => {
    const btns = [];
    for (let i = 0; i < 12; i++) btns.push({ i, label: "+ Skill " + i, primary: false, on: i === 2 });
    btns.push({ i: 12, label: "Swap it in", primary: true, on: false });
    const long = "Which of these should I show for this role? ".repeat(30).trim();
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, msgs: [{ k: "q1", role: "agent", text: long, btns }] }) }));
    await page.waitForTimeout(40);
    const got = await page.$$eval("#ocList .oc-btn", (xs) => xs.map((x) => ({ t: x.textContent, on: x.classList.contains("is-on"), r: x.getBoundingClientRect() })));
    eq(got.length, 13);
    assert(got[2].on && !got[3].on, "the picked chip is marked");
    const panel = await page.$eval("#orbChat", (x) => x.getBoundingClientRect());
    assert(got.every((b) => b.r.left >= panel.left - 1 && b.r.right <= panel.right + 1), "every chip inside the panel");
    assert(new Set(got.map((b) => Math.round(b.r.top))).size > 1, "they wrap to more rows");
    eq(await page.$eval("#ocList .oc-text", (x) => x.textContent.length), long.length, "the question is whole");
    assert(await page.$eval("#ocList", (x) => x.scrollHeight > x.clientHeight), "it scrolls inside the panel");
    await events();
    await page.$eval("#ocList", (x) => { x.scrollTop = x.scrollHeight; });
    await page.click("#ocList .oc-btn >> text=Swap it in");
    eq(await events(), [{ kind: "chat", op: "btn", k: "q1", i: 12, label: "Swap it in" }]);
  });
  await test("page: a help answer in its shape: paragraphs 10px apart, numbered steps as a list, no article line", async () => {
    const text = "Projects shows ideas that prove the skills a job asks for.\n\n1. Click Projects in the left bar.\n2. Check the Target at the top. Click Change the role to pick another.\n3. Browse the ideas, or type in Search ideas.\n4. Click Save idea to keep one for later, or Start this project.\n5. If GitHub is not connected, choose Connect.\n\nAfter the build, Learn it walks you through the code.\n\n<img src=x onerror=alert(1)>";
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, msgs: [
      { k: "u1", role: "user", text: "How do Projects work?", btns: [] },
      { k: "h1", role: "agent", text, btns: [] }] }) }));
    await page.waitForTimeout(40);
    const got = await page.$eval("#ocList .oc-msg[data-k=h1] .oc-text", (t) => {
      const kids = [...t.children];
      const ol = t.querySelector("ol"), lis = [...t.querySelectorAll("ol > li")];
      const r = (x) => x.getBoundingClientRect();
      return { shape: kids.map((x) => x.tagName), steps: lis.map((x) => x.textContent), img: !!t.querySelector("img"),
               lastP: kids[kids.length - 1].textContent, gapP: Math.round(r(ol).top - r(kids[0]).bottom),
               gapLi: Math.round(r(lis[1]).top - r(lis[0]).bottom), marker: getComputedStyle(ol).listStyleType,
               hang: r(lis[0]).left > r(t).left + 12, src: !!t.parentNode.querySelector(".oc-src") };
    });
    eq(got.shape, ["P", "OL", "P", "P"]);
    eq(got.steps.length, 5); eq(got.steps[0], "Click Projects in the left bar.");
    assert(!got.img && got.lastP === "<img src=x onerror=alert(1)>", "a tag in the words stays words");
    eq(got.gapP, 10, "a paragraph gap"); eq(got.gapLi, 6, "a step gap"); eq(got.marker, "decimal");
    assert(got.hang && !got.src, JSON.stringify(got));
    const one = await page.$eval("#ocList .oc-msg[data-k=u1] .oc-text", (t) => ({ flow: t.classList.contains("is-flow"), kids: t.children.length }));
    eq(one, { flow: false, kids: 0 }, "the person's words stay plain");
    if (process.env.SJ_SHOT) await page.locator("#orbChat").screenshot({ path: process.env.SJ_SHOT });
  });
  await test("page: a support case's \"Talking with our team\" row is one quiet centred line", async () => {
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, msgs: [
      { k: "s1", role: "sep", text: "Talking with our team \u00b7 SJ-4821", btns: [] },
      { k: "u1", role: "user", text: "How do I turn on daily job alerts?", btns: [] }] }) }));
    await page.waitForTimeout(40);
    const got = await page.$eval("#ocList .oc-msg[data-k=s1]", (li) => ({ cls: li.className, t: li.textContent,
      small: parseFloat(getComputedStyle(li.querySelector(".oc-sep")).fontSize), bubble: !!li.querySelector(".oc-text") }));
    eq(got, { cls: "oc-msg is-sep", t: "Talking with our team \u00b7 SJ-4821", small: 12, bubble: false });
  });
  await test("page: a help answer's thumbs sit under it; a press says which; once picked, its Thanks", async () => {
    const help = (fb, btns) => ({ k: "h2", role: "agent", text: "Yes. It lasts 7 days.", btns: btns || [], fb });
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, msgs: [{ k: "u2", role: "user", text: "free trial?", btns: [] },
      help({ state: "open", up: "Helpful", down: "Not helpful", done: "" })] }) }));
    await page.waitForTimeout(40);
    const got = await page.$eval("#ocList .oc-msg[data-k=h2]", (li) => {
      const t = li.querySelector(".oc-text"), b = [...li.querySelectorAll(".oc-fb-btn")];
      const tr = t.getBoundingClientRect(), br = b[0].getBoundingClientRect();
      return { labels: b.map((x) => x.getAttribute("aria-label")), svgs: b.map((x) => !!x.querySelector("svg path")),
               words: b.map((x) => x.textContent), below: br.top >= tr.bottom, src: !!li.querySelector(".oc-src"),
               grey: getComputedStyle(b[0]).color !== getComputedStyle(t).color };
    });
    eq(got.labels, ["Helpful", "Not helpful"]); eq(got.svgs, [true, true]); eq(got.words, ["", ""], "icons, no words");
    assert(got.below && !got.src, "under the answer, no article line: " + JSON.stringify(got));
    assert(got.grey, "the panel's muted ink");
    await events();
    await page.click("#ocList .oc-msg[data-k=h2] .oc-fb-btn[data-r=down]");
    eq(await events(), [{ kind: "chat", op: "fb", k: "h2", rating: "down" }]);
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, msgs: [help({ state: "down", up: "", down: "", done: "Thanks. Want a person to look at it?" },
      [{ i: 0, label: "Connect me to an agent", primary: true }])] }) }));
    await page.waitForTimeout(40);
    const after = await page.$eval("#ocList .oc-msg[data-k=h2]", (li) => ({ thumbs: li.querySelectorAll(".oc-fb-btn").length,
      done: (li.querySelector(".oc-fb-done") || {}).textContent, btns: [...li.querySelectorAll(".oc-btn")].map((x) => x.textContent) }));
    eq(after, { thumbs: 0, done: "Thanks. Want a person to look at it?", btns: ["Connect me to an agent"] });
    if (process.env.SJ_SHOT_FB) await page.locator("#orbChat").screenshot({ path: process.env.SJ_SHOT_FB });
  });
  await test("page: the Cancel under \"Write your request below\" is a quiet link, and a press says which", async () => {
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, msgs: [{ k: "w1", role: "agent", text: "Write your request below and press Send.",
      btns: [{ i: 0, label: "Cancel", primary: false, on: false, link: true }] }] }) }));
    await page.waitForTimeout(40);
    const got = await page.$eval("#ocList .oc-msg[data-k=w1] .oc-btn", (b) => ({ cls: b.className, border: getComputedStyle(b).borderTopWidth,
      line: getComputedStyle(b).textDecorationLine }));
    assert(/\bis-link\b/.test(got.cls) && got.border === "0px" && got.line === "underline", JSON.stringify(got));
    await events();
    await page.click("#ocList .oc-msg[data-k=w1] .oc-btn");
    eq(await events(), [{ kind: "chat", op: "btn", k: "w1", i: 0, label: "Cancel" }]);
  });
  await test("page: words handed over land in the box once, never over typing", async () => {
    await page.fill("#ocIn", "");
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, draft: { text: "Add a line about ", at: 7 } }) }));
    await page.waitForTimeout(30);
    eq(await page.inputValue("#ocIn"), "Add a line about ");
    await page.fill("#ocIn", "mine");
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, draft: { text: "Add a line about ", at: 7 } }) }));
    await page.waitForTimeout(30);
    eq(await page.inputValue("#ocIn"), "mine");
    await page.fill("#ocIn", "");
  });
  await test("page: the upload button sits at the left of the box and sends the picked file as data", async () => {
    await push(Object.assign({}, base0, { place: { side: "right", vert: "up", compact: false, room: { w: 1440, h: 806 } }, chat: CHAT({ focus: 1 }) }));
    await page.waitForTimeout(30);
    const r = await page.evaluate(() => {
      const a = document.querySelector("#ocAttach").getBoundingClientRect(), i = document.querySelector("#ocIn").getBoundingClientRect();
      return { left: a.right <= i.left + 1, label: document.querySelector("#ocAttach").getAttribute("aria-label"),
               accept: document.querySelector("#ocFile").getAttribute("accept") };
    });
    assert(r.left, "left of the input");
    eq(r.label, "Attach a file");
    eq(r.accept, ".pdf,.docx,.txt,.md,.png,.jpg,.jpeg,.webp", "the files Maud reads (intake/doc_safety.py), as the chat's own button");
    await events();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.click("#ocAttach")]);
    await chooser.setFiles({ name: "transcript.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 hi") });
    await page.waitForTimeout(80);
    const ev = await events();
    eq(ev.length, 1);
    eq([ev[0].op, ev[0].name, ev[0].type, ev[0].note], ["upload", "transcript.pdf", "application/pdf", ""]);
    eq(Buffer.from(ev[0].data.split(",")[1], "base64").toString(), "%PDF-1.4 hi", "the bytes arrive whole");
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1, busy: true }) }));
    await page.waitForTimeout(20);
    eq(await page.$eval("#ocAttach", (x) => x.disabled), true, "not while the chat is busy");
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 1 }) }));
  });
  await test("page: Cmd/Ctrl+J toggles from the Orb's page", async () => {
    await page.focus("#ocIn"); await page.keyboard.press(MOD + "+j");
    await page.focus("#orb"); await page.keyboard.press(MOD + "+KeyJ");
    eq(await events(), [{ kind: "chat", op: "toggle", how: "key" }, { kind: "chat", op: "toggle", how: "key" }]);
  });
  await test("page: no room: one line with the latest words and the x", async () => {
    await push(Object.assign({}, base0, { bubble: BAR, place: { side: "right", vert: "up", compact: true }, chat: CHAT({ focus: 1 }) }));
    await page.waitForTimeout(30);
    assert(await shown("#ocLine") && !(await shown("#ocList")) && !(await shown("#ocAsk")) && !(await shown(".oc-head")), "one line only");
    eq(await page.$eval("#ocLineT", (x) => x.textContent), "1 needs you: remote or office?");
    const h = await page.$eval("#orbChat", (x) => x.getBoundingClientRect().height);
    assert(h < 50, "a single line, " + h);
  });
  await test("page: closed again, a click on the bubble's words opens it at that line; its buttons only act", async () => {
    await push(Object.assign({}, base0, { bubble: BAR, chat: { open: false } }));
    await events();
    await page.click("#orbBubble .bb-fill-text");
    await page.click("#orbBubble button >> text=Next");
    // (the bubble's hover pauses the fill's trail, #388: not a chat event)
    eq((await events()).filter((x) => x.kind !== "hover"), [{ kind: "chat", op: "open", at: "latest" }, { kind: "act", op: "click", p: [2], label: "Next" }]);
    await push(Object.assign({}, base0, { bubble: BAR, chat: CHAT({ focus: 2, at: 5 }) }));
    await page.waitForTimeout(60);
    const atEnd = await page.$eval("#ocList", (l) => l.scrollHeight - l.scrollTop - l.clientHeight < 2);
    assert(atEnd, "at the latest line");
    assert(await page.$eval("#ocList .oc-status", (x) => x.classList.contains("is-flash")), "that line is marked");
  });
  await test("page: a press beside the panel goes on to the page under it", async () => {
    await page.evaluate(() => { window.__through.length = 0; });
    const r = await page.$eval("#orbRoot", (x) => { const b = x.getBoundingClientRect(), o = document.querySelector("#orb").getBoundingClientRect();
      return { x: b.left + 6, y: o.top + o.height / 2 }; });           // left of the ball, under the panel: the clear part
    await page.mouse.click(r.x, r.y);
    const th = await page.evaluate(() => window.__through);
    eq(th.map((x) => x.type), ["down", "up"]);
    assert(Math.abs(th[0].x - r.x) < 1 && Math.abs(th[0].y - r.y) < 1, JSON.stringify(th[0]));
    eq((await events()).filter((x) => x.kind !== "hover"), [], "and nothing in the Orb reacts");
  });
  // ---- (2026-12-17, Kofi: "Is this how we designed Annalisa?") the opening line and the starter chips
  const GREET = "Hi! I'm Maud, your SponsorJobs assistant. How can I help you today?";
  const STARTERS = [{ id: "sponsors", label: "How do I find jobs that sponsor visas?", starter: true },
                    { id: "stemOpt", label: "How do I find STEM OPT jobs?", starter: true },
                    { id: "tailorHow", label: "How do I tailor my resume?", starter: true },
                    { id: "practice", label: "How do I practice for an interview?", starter: true }];
  const chipTexts = () => page.$$eval("#ocChips .oc-chip", (b) => b.filter((x) => x.getClientRects().length).map((x) => x.textContent));
  await test("page: opened on an empty help chat: Maud's line and the four starter chips, the box has the keys", async () => {
    await push(Object.assign({}, base0, { chat: { open: false } }));
    await page.waitForTimeout(30);
    await page.fill("#ocIn", "");
    await push(Object.assign({}, base0, { place: { side: "right", vert: "up", compact: false, room: { w: 1440, h: 806 } },
      chat: CHAT({ focus: 30, title: "", msgs: C.greet([], { convo: "none" }), chips: STARTERS }) }));
    await page.waitForTimeout(120);
    eq(await page.$$eval("#ocList .oc-msg", (ls) => ls.map((l) => [l.className, l.textContent])), [["oc-msg is-agent", GREET]]);
    eq(await page.evaluate(() => document.activeElement && document.activeElement.id), "ocIn", "the panel's own focus");
    eq(await chipTexts(), STARTERS.map((x) => x.label), "the panel's own focus does not hide them");
    if (process.env.SJ_SHOT_GREET) await page.locator("#orbChat").screenshot({ path: process.env.SJ_SHOT_GREET + "-a.png" });
  });
  await test("page: words in the box hide the chips; an empty box brings them back", async () => {
    await page.keyboard.type("How do I");
    eq(await chipTexts(), [], "typing");
    assert(await page.$eval("#ocChips", (x) => x.hidden), "the row is gone, not empty");
    if (process.env.SJ_SHOT_GREET) await page.locator("#orbChat").screenshot({ path: process.env.SJ_SHOT_GREET + "-b.png" });
    await page.fill("#ocIn", "");
    eq(await chipTexts(), STARTERS.map((x) => x.label));
  });
  await test("page: a click into the box hides the starter chips; leaving it brings them back", async () => {
    await page.click("#ocIn");
    eq(await chipTexts(), [], "in the box");
    await page.click(".oc-head");
    eq(await chipTexts(), STARTERS.map((x) => x.label), "out of the box");
  });
  await test("page: a starter chip asks its question and the starters go at once, and stay gone", async () => {
    await events();
    await page.click("#ocChips .oc-chip >> text=How do I tailor my resume?");
    eq(await events(), [{ kind: "chat", op: "chip", id: "tailorHow", label: "How do I tailor my resume?" }]);
    eq(await chipTexts(), [], "gone on the press, before the app page answers");
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 30, title: "", msgs: C.greet([], { convo: "none" }), chips: STARTERS }) }));
    await page.waitForTimeout(30);
    eq(await chipTexts(), [], "an update from before the press changes nothing");
    const after = C.greet([{ k: "u1", role: "user", text: "How do I tailor my resume?", btns: [] },
      { k: "h1", role: "agent", text: "Paste a job on Home and press Tailor.", btns: [] }], { convo: "assistant" });
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 30, title: "", msgs: after, chips: [] }) }));
    await page.waitForTimeout(30);
    eq(await chipTexts(), []);
  });
  await test("page: a send by the box hides the starters too; action chips only go while the person types", async () => {
    await push(Object.assign({}, base0, { chat: { open: false } }));
    await page.waitForTimeout(30);
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 31, title: "", msgs: C.greet([], { convo: "none" }), chips: STARTERS }) }));
    await page.waitForTimeout(60);
    eq(await chipTexts(), STARTERS.map((x) => x.label), "a new opening: back");
    await page.keyboard.type("hello"); await page.keyboard.press("Enter");
    eq(await chipTexts(), [], "sent: gone");
    const acts = [{ id: "pause", label: "Pause" }, { id: "why", label: "Why did you skip that?" }];
    await push(Object.assign({}, base0, { chat: CHAT({ focus: 31, chips: acts }) }));
    await page.waitForTimeout(30);
    await page.click("#ocIn");
    eq(await chipTexts(), ["Pause", "Why did you skip that?"], "the caret alone keeps the action chips");
    await page.keyboard.type("wait");
    eq(await chipTexts(), [], "typing hides them");
    await page.fill("#ocIn", "");
    eq(await chipTexts(), ["Pause", "Why did you skip that?"]);
  });

  // ---- (2026-12-16, Kofi, after OJO's Glim) zoom in, zoom out. A stand-in shell sizes the "view" (the
  // page's viewport) the way orb_view.js does, a beat after the page asks, and tells the page its
  // bounds. Every animation frame is logged: Maud and the panel may show only once the view has the
  // size the page asked for (no flash, no jump), and Maud comes back where it was.
  const WINZ = { width: 1440, height: 806 };
  for (const spot of [null, { r: 900, b: 420 }]) for (const reduce of [false, true]) {
    await test(`page: the chat zooms out of Maud and back into Maud; Maud never moves (${spot ? "dragged up and left" : "bottom right"}${reduce ? ", reduced motion" : ""})`, async () => {
      const zp = await browser.newPage({ viewport: { width: 148, height: 140 } });
      if (reduce) await zp.emulateMedia({ reducedMotion: "reduce" });
      let lastOut = null;
      await zp.exposeFunction("__orbSize", async (w, h) => {
        const content = { w: Math.max(72, Math.min(w, 520)), h: Math.max(72, Math.min(h, 1600)) };
        lastOut = V.orbRect({ anchor: null, offset: spot, content, win: WINZ, zoom: 1 });
        await new Promise((r) => setTimeout(r, 30));                     // a native resize lands late
        await zp.setViewportSize({ width: lastOut.rect.width, height: lastOut.rect.height });
        await zp.evaluate((v) => window.__view(v), V.viewInfo(lastOut, 1));
      });
      await zp.addInitScript(() => {
        const cbs = [], vcbs = [];
        window.__events = []; window.__log = [];
        window.orbShell = {
          onUpdate: (cb) => cbs.push(cb), onView: (cb) => vcbs.push(cb), onIdle() {}, onCursor() {},
          size: (w, h) => window.__orbSize(w, h), drag() {}, dragEnd() {}, move() {}, reset() {}, through() {},
          event: (d) => window.__events.push(JSON.parse(JSON.stringify(d))),
        };
        window.__push = (d) => cbs.forEach((cb) => cb(d));
        window.__view = (v) => { window.__lastView = v; vcbs.forEach((cb) => cb(v)); };
        const frame = () => {
          const root = document.querySelector("#orbRoot"), ball = document.querySelector("#orb"), p = document.querySelector("#orbChat");
          if (root && ball && p && window.__lastView) {
            const r = root.getBoundingClientRect(), b = ball.getBoundingClientRect(), cs = getComputedStyle(p), v = window.__lastView;
            window.__log.push({ phase: root.dataset.chat, fits: Math.abs(innerWidth - Math.ceil(r.width)) <= 2 && Math.abs(innerHeight - Math.ceil(r.height)) <= 2,
              ball: getComputedStyle(ball).visibility === "visible" && b.width > 0, bx: v.x + b.left + b.width / 2, by: v.y + b.top + b.height / 2,
              panel: !p.hidden && cs.display !== "none" && cs.visibility === "visible", t: cs.transform, o: Number(cs.opacity) });
          }
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      await zp.goto(base + "/orb");
      const first = V.orbRect({ anchor: null, offset: spot, content: { w: 148, h: 140 }, win: WINZ, zoom: 1 });
      const place = { side: first.side, vert: first.vert, compact: false, room: { w: WINZ.width, h: WINZ.height } };
      const zpush = (d) => zp.evaluate((x) => window.__push(x), Object.assign({ state: "idle", labels: {}, place }, d));
      const phase = () => zp.evaluate(() => document.querySelector("#orbRoot").dataset.chat);
      const settle = async (want) => { for (let i = 0; i < 100 && (await phase()) !== want; i++) await zp.waitForTimeout(20); eq(await phase(), want, "phase"); };
      await zpush({ chat: { open: false } });
      await zp.waitForTimeout(400);
      const home = await zp.evaluate(() => { const b = document.querySelector("#orb").getBoundingClientRect(), v = window.__lastView;
        return { x: Math.round(v.x + b.left + b.width / 2), y: Math.round(v.y + b.top + b.height / 2) }; });
      await zp.evaluate(() => { window.__log.length = 0; });

      // open: Maud hides at once, in place; the panel shows only once the view has grown
      const openMsg = Object.assign({ state: "idle", labels: {}, place }, { chat: CHAT({ focus: 1, msgs: CHAT().msgs.concat(Array.from({ length: 14 }, (_, i) => ({ k: "x" + i, role: "agent", text: "Line " + i + " of a long answer", btns: [] }))) }) });
      // in the same task as the open: Maud is hidden at once, nothing else has changed yet
      eq(await zp.evaluate((x) => { window.__push(x); return [document.querySelector("#orbRoot").dataset.chat, getComputedStyle(document.querySelector("#orb")).visibility, document.querySelector("#orbChat").hidden]; }, openMsg),
         ["hiding", "hidden", true], "Maud hides at once");
      await settle(reduce ? "open" : "opening");
      const o = await zp.evaluate(() => {
        // the panel's own box (getBoundingClientRect would include the zoom's scale)
        const p = document.querySelector("#orbChat"), rr = document.querySelector("#orbRoot").getBoundingClientRect();
        const pr = { left: rr.left + p.offsetLeft, top: rr.top + p.offsetTop, right: rr.left + p.offsetLeft + p.offsetWidth, bottom: rr.top + p.offsetTop + p.offsetHeight };
        const v = window.__lastView, b = document.querySelector("#orb");
        const side = document.querySelector("#orbRoot").dataset.side, vert = document.querySelector("#orbRoot").dataset.vert;
        const cx = (side === "left" ? v.ball.x + b.offsetWidth / 2 : v.ball.x + v.ball.w - b.offsetWidth / 2) - v.x;
        const cy = (vert === "down" ? v.ball.y + b.offsetHeight / 2 : v.ball.y + v.ball.h - b.offsetHeight / 2) - v.y;
        const a = p.getAnimations().filter((x) => x.animationName).map((x) => ({ n: x.animationName, d: x.effect.getTiming().duration, e: getComputedStyle(p).animationTimingFunction }));
        return { ox: parseFloat(p.style.getPropertyValue("--oc-ox")), oy: parseFloat(p.style.getPropertyValue("--oc-oy")),
                 want: { x: Math.round(cx - pr.left), y: Math.round(cy - pr.top) }, a,
                 inWin: { l: v.x + pr.left, t: v.y + pr.top, r: v.x + pr.right, b: v.y + pr.bottom } };
      });
      eq([o.ox, o.oy], [o.want.x, o.want.y], "the zoom starts at Maud's centre");
      if (reduce) eq(o.a, [], "no animation under reduced motion");
      else eq(o.a.filter((x) => x.n === "oc-expand"), [{ n: "oc-expand", d: 390, e: "cubic-bezier(0.2, 0.8, 0.2, 1)" }], "OJO's expand");
      assert(o.inWin.l >= 0 && o.inWin.t >= 0 && o.inWin.r <= WINZ.width && o.inWin.b <= WINZ.height, "on screen: " + JSON.stringify(o.inWin));
      assert(o.inWin.l <= home.x && home.x <= o.inWin.r && o.inWin.t <= home.y && home.y <= o.inWin.b, "the panel covers Maud's spot");
      await settle("open");
      eq(await zp.evaluate(() => document.activeElement && document.activeElement.id), "ocIn", "the box has the keys");
      await zp.evaluate(() => window.__events.splice(0));
      await zp.keyboard.type("Hello Maud"); await zp.keyboard.press("Enter");
      eq(await zp.evaluate(() => window.__events.splice(0)), [{ kind: "chat", op: "send", text: "Hello Maud" }], "typing and sending work");
      const scrolled = await zp.evaluate(() => { const l = document.querySelector("#ocList"); l.scrollTop = 0; const a = l.scrollTop; l.scrollTop = 120; return [a, l.scrollTop]; });
      assert(scrolled[0] === 0 && scrolled[1] > 0, "the list scrolls: " + scrolled);

      // close: zoom back into Maud with no clicks, then Maud shows again in the same place
      await zpush({ chat: { open: false } });
      if (!reduce) {
        eq(await phase(), "closing");
        const c = await zp.evaluate(() => { const p = document.querySelector("#orbChat");
          return { a: p.getAnimations().filter((x) => x.animationName === "oc-contract").map((x) => [x.effect.getTiming().duration, getComputedStyle(p).animationTimingFunction]),
                   pe: getComputedStyle(p).pointerEvents }; });
        eq(c.a, [[310, "cubic-bezier(0.4, 0, 0.8, 0.2)"]], "OJO's contract");
        eq(c.pe, "none", "no clicks while it closes");
      }
      await settle("closed");
      await zp.waitForTimeout(80);
      const back = await zp.evaluate(() => { const b = document.querySelector("#orb").getBoundingClientRect(), v = window.__lastView;
        return { x: Math.round(v.x + b.left + b.width / 2), y: Math.round(v.y + b.top + b.height / 2), vis: getComputedStyle(document.querySelector("#orb")).visibility }; });
      eq(back, Object.assign({}, home, { vis: "visible" }), "Maud is back where it was");
      const log = await zp.evaluate(() => window.__log);
      assert(log.length > 10, "frames logged: " + log.length);
      const bad = log.filter((f) => (f.ball || f.panel) && !f.fits);
      eq(bad.length, 0, "nothing shows while the view changes size: " + JSON.stringify(bad.slice(0, 3)));
      const moved = log.filter((f) => f.ball && (Math.abs(f.bx - home.x) > 1 || Math.abs(f.by - home.y) > 1));
      eq(moved.length, 0, "Maud only ever shows at its spot: " + JSON.stringify(moved.slice(0, 3)));
      assert(!log.some((f) => f.ball && f.panel), "Maud and the panel never show together");
      if (!reduce) {
        const opening = log.filter((f) => f.phase === "opening" && f.panel);
        assert(opening.length >= 3, "the zoom ran over several frames: " + opening.length);
        const sc = (t) => (t === "none" ? 1 : Number((t.match(/matrix\(([^,]+)/) || [])[1]));
        assert(sc(opening[0].t) < 0.5, "it starts small: " + opening[0].t);
      } else {
        assert(!log.some((f) => f.panel && f.t !== "none"), "no zoom under reduced motion");
      }
      await zp.close();
    });
  }
  await browser.close(); srv.close();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });

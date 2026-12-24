// The resume build's live line in the chat (ui/static/app.js buildFeed), under node with a tiny
// fake DOM: while a build runs the chat shows ONE line, a spinner and the step it is on now in
// short present tense ending in "…"; the next step REPLACES that line (a fresh node, so its fade
// plays), it never appends a second one and never leaves a ✓ list; when the request ends the
// line goes. Also the past-tense step list (the fill's and the apply run's) reads as sentences
// (feedPast + the engine's summaries). tests/test_build_line.py runs it.
"use strict";
const path = require("path");
const fs = require("fs");
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

const js = fs.readFileSync(path.join(__dirname, "..", "..", "ui", "static", "app.js"), "utf8");
const slice = (from, to) => {
  const a = js.indexOf(from), b = js.indexOf(to, a);
  assert(a > 0 && b > a, `${from.trim()} moved in app.js`);
  return js.slice(a, b);
};

// ---- a fake DOM: just what the feed touches
class Node {
  constructor(tag, cls) { this.tag = tag; this.className = cls || ""; this.children = []; this.parent = null;
    this.dataset = {}; this.style = {}; this.attrs = {}; this._text = ""; this.scrollTop = 0; this.scrollHeight = 0; }
  get classes() { return this.className.split(/\s+/).filter(Boolean); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(n) { n.parent = this; this.children.push(n); return n; }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter((c) => c !== this); this.parent = null; } }
  replaceWith(n) { const p = this.parent; const i = p.children.indexOf(this); p.children[i] = n; n.parent = p; this.parent = null; }
  set textContent(t) { this.children = []; this._text = String(t); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set innerHTML(_h) { throw new Error("the live line is built node by node, never from an HTML list"); }
  matches(sel) { const want = sel.split(".").filter(Boolean); return want.every((c) => this.classes.includes(c)); }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) { return this.all().filter((n) => n.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
const chat = new Node("div", "chat");
const working = chat.appendChild(new Node("div", "msg agent is-working"));   // the plain "Working…" bubble
const el = (t, c) => new Node(t, c);
const T = (k, en) => en;
const unDash = (s) => String(s == null ? "" : s);
const feedLast = (events) => (events && events.length ? events[events.length - 1] : null);
const window = {};
const later = [];
const env = { setInterval: () => 1, clearInterval: () => {}, setTimeout: (f) => later.push(f),
  fetch: () => Promise.reject(new Error("no network in the test")) };

// eslint-disable-next-line no-new-func
const W = new Function("chat", "el", "T", "unDash", "feedLast", "window", "setInterval", "clearInterval", "setTimeout", "fetch",
  slice("  const FEED_PAST = {", "  const FEED_MARK")
  + slice("  const BM_NOW = {", "  // ---- Review answers at Ready to send")
  + "\nreturn { bmNowLine, BM_NOW, feedPast };")(chat, el, T, unDash, feedLast, window,
  env.setInterval, env.clearInterval, env.setTimeout, env.fetch);
const feed = window.__buildFeed;
assert(feed && feed._render, "window.__buildFeed is set");

const now = Date.now() / 1000;
const ev = (phase, verb, summary, state) => ({ phase, verb, summary: summary || "", state: state || "running" });
const live = () => chat.querySelectorAll(".build-msg.is-live");
const lineText = () => live()[0].querySelector(".bm-now").textContent;

feed.start();
// ---- only the job read: a question-only turn, nothing shows
feed._render({ id: "r1", started: now, events: [ev("read", "Reading the job")] });
eq(live().length, 0, "nothing shows while it only reads the job");

// ---- the first build step: ONE line, spinner + present tense, the Working bubble hidden
feed._render({ id: "r1", started: now, events: [ev("read", "Reading the job", "", "done"),
  ev("match", "Matching your experience", "to the roles this job cares about")] });
eq(live().length, 1, "one live message");
let m = live()[0];
eq(m.querySelectorAll(".bm-now").length, 1, "one line");
eq(lineText(), "Matching your experience to the job…", "the current step, short, ending in …");
assert(m.querySelector(".act-spin"), "a spinner beside it");
eq(m.querySelector(".bm-line").attrs["aria-live"], "polite", "announced politely");
eq(working.style.display, "none", "the plain Working bubble gives way to the line");
const first = m.querySelector(".bm-now");

// ---- the next steps REPLACE it in place: still one message, one line, a fresh node (the fade)
const seen = [lineText()];
const steps = [ev("bullets", "Crafting bullets", "in the job's own words"),
  ev("fit", "Fitting the page", "so every line stays inside the margins"),
  ev("compile", "Compiling", "the PDF"),
  ev("linefit", "Fitting the page", "and kept the new version, more lines reach the right edge"),
  ev("fill", "Planning the page", "with each role's bullets sized to its lines")];
const evs = [ev("read", "Reading the job", "", "done"), ev("match", "Matching your experience", "", "done")];
for (const s of steps) {
  evs.forEach((e) => { e.state = "done"; });
  evs.push(s);
  feed._render({ id: "r1", started: now, events: evs.slice() });
  eq(live().length, 1, "still one live message after " + s.verb);
  assert(live()[0] === m, "the same message, not a new one");
  eq(m.querySelectorAll(".bm-now").length, 1, "still one line after " + s.verb);
  seen.push(lineText());
}
assert(m.querySelector(".bm-now") !== first, "the line was replaced by a fresh node");
eq(seen, ["Matching your experience to the job…", "Crafting bullets in the job's own words…", "Fitting the page…",
  "Making your PDF…", "Fitting the page…", "Planning the page…"], "the line follows the build");
assert(!/✓|kept:/.test(m.textContent), "no ✓ list and no broken summary in the live line: " + m.textContent);
eq(m.querySelectorAll(".bm-step").length + m.querySelectorAll(".bm-steps").length, 0, "no step list while it builds");

// ---- the same step again does not repaint (no repeated announcement)
const before = m.querySelector(".bm-now");
feed._render({ id: "r1", started: now, events: evs.slice() });
assert(m.querySelector(".bm-now") === before, "unchanged: no repaint");

// ---- the request ends (an error, or a reply with no build): the line goes, Working comes back
feed.stop();
later.splice(0).forEach((f) => f());
eq(live().length, 0, "the line goes when the request ends");
eq(working.style.display, "", "the Working bubble is back");

// ---- an unknown verb still reads as a line ending in …, a missing one as the general line
eq(W.bmNowLine({ verb: "Tidying the dates" }), "Tidying the dates…", "unknown verb");
eq(W.bmNowLine(null), "Working on your resume…", "no event");
for (const [verb, [, words]] of Object.entries(W.BM_NOW)) {
  assert(words.endsWith("…") && !words.includes(":") && words.length <= 48, `short plain line for ${verb}: ${words}`);
  // (2026-12-24) "Compiling" is the engine's word; the person reads "Making your PDF…"
  const lead = verb === "Compiling" ? "Making" : verb.split(" ")[0];
  assert(words.startsWith(lead), `the line for ${verb} starts with its verb: ${words}`);
}

// ---- the past-tense step list (bmStepsHTML, the fill's and the apply run's) reads as sentences
const past = (verb, summary) => W.feedPast(verb) + (summary ? " " + summary : "");
eq(past("Fitting the page", "and kept the new version, more lines reach the right edge"),
  "Fitted the page and kept the new version, more lines reach the right edge", "linefit kept");
eq(past("Planning the page", "with each role's bullets sized to its lines"),
  "Planned the page with each role's bullets sized to its lines", "plan");
eq(past("Writing the job's terms into your bullets", ""), "Wrote the job's terms into your bullets", "terms");

console.log("ok");

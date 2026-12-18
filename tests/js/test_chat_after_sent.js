// (2026-12-17, Kofi: "why will i need that when it is already sent") Once a resume chat's
// application is sent, the chat drops every offer it made for that job (Swap it in, the "+ skill"
// chips, the repo and ideas cards, Maud's asks, "Ready to send" lines) and ends on ONE line,
// "Sent to Appian, Dec 17." Autofill on the site's confirmation page fills nothing and says
// "This one is already sent." ui/static/app.js slices run in Node on a tiny stand-in DOM.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = fs.readFileSync(path.resolve(__dirname, "..", "..", "ui", "static", "app.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(a === b, `${m}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);

function cut(from, to) {
  const a = SRC.indexOf(from);
  assert(a >= 0, `marker not found: ${from}`);
  const b = SRC.indexOf(to, a + from.length);
  assert(b > a, `end marker not found: ${to}`);
  return SRC.slice(a, b);
}
function fn(name) {               // one whole function, by brace matching
  const a = SRC.indexOf(`function ${name}(`);
  assert(a >= 0, `function not found: ${name}`);
  let i = SRC.indexOf("{", a), depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === "{") depth++;
    else if (SRC[i] === "}" && --depth === 0) return SRC.slice(a, i + 1);
  }
  throw new Error(`unbalanced: ${name}`);
}

// ---- a tiny DOM: class and [attr] selectors, comma lists, descendants only
class Node {
  constructor(cls, attrs) {
    this.cls = new Set(String(cls || "").split(/\s+/).filter(Boolean));
    this.attrs = Object.assign({}, attrs || {});
    this.children = []; this.parent = null; this._text = ""; this.dataset = {}; this.disabled = false;
    const self = this;
    this.classList = { add: (c) => self.cls.add(c), contains: (c) => self.cls.has(c), remove: (c) => self.cls.delete(c) };
  }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter((x) => x !== this); this.parent = null; } }
  get lastElementChild() { return this.children[this.children.length - 1] || null; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this.children = []; this._text = String(v); }
  set innerHTML(h) {             // only what bubble() writes: <div class="...">text</div>
    this.children = []; this._text = "";
    const m = /^<div class="([^"]*)">([\s\S]*)<\/div>$/.exec(String(h));
    if (m) { const d = new Node(m[1]); d._text = m[2]; this.appendChild(d); } else this._text = String(h);
  }
  get innerHTML() { return this.children.length ? this.children[0]._text : this._text; }
  matches(sel) {
    return sel.split(",").map((s) => s.trim()).some((s) => {
      if (s.startsWith(".")) return this.cls.has(s.slice(1));
      const a = /^\[([\w-]+)\]$/.exec(s);
      return !!(a && a[1] in this.attrs);
    });
  }
  all() { const out = []; const walk = (n) => n.children.forEach((c) => { out.push(c); walk(c); }); walk(this); return out; }
  querySelectorAll(sel) { return this.all().filter((n) => n.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  contains(n) { for (let x = n; x; x = x.parent) if (x === this) return true; return false; }
  focus() {}
}
const kid = (parent, cls, attrs) => parent.appendChild(new Node(cls, attrs));

const LOCALE = JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "..", "ui", "static", "locales", "en.json"), "utf8"));

function makeChat() {
  const doc = new Node("document");
  const chat = kid(doc, "chat");
  const said = [], asks = [], calls = [];
  const ctx = {
    console, Promise, Map, Set, String, Number, Date, JSON, Object, Array, isNaN, encodeURIComponent,
    I18N: { getLang: () => "en-US" },
    T: (k, d) => LOCALE[k] || d,
    esc: (s) => String(s),
    chat, document: doc,
    el: (tag, cls) => new Node(cls),
    ASKS: { items: [1] },
    asksSet: (a) => { asks.push(a); ctx.ASKS = a; },
    AGENT: { on: false },
    APPLY: { chat: null },
    LAST_WORK: { id: "s1", company: "Appian Corporation" },
    FILL_CTX: { id: null, company: "" },
    orbPush: () => {},
    API: {},
    orbApi: (u) => { calls.push(u); const r = ctx.API[u.split("?")[0]]; return r instanceof Error ? Promise.reject(r) : Promise.resolve(r); },
    said, asks, calls,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext([fn("sentDay"), fn("orbShortCompany"), fn("bubble"),
                   cut("  var CHAT_SENT = null;", "  // Resumes, with the one just saved highlighted"),
                   "this.__get = () => ({ CHAT_SENT, SENT_RECS });"].join("\n"), ctx);
  return ctx;
}

// a chat with the offers a built resume leaves behind
function fillChat(c) {
  const chat = c.chat;
  const m1 = kid(chat, "msg agent"); kid(kid(m1, "msg-bubble"), "kw-chips");
  kid(chat, "repo-fit"); kid(chat, "chat-ideas");
  const swap = kid(chat, "chat-card"); kid(swap, "btn", { "data-token": "t1" });
  const plain = kid(chat, "chat-card");                       // a card with no single-use button stays
  kid(chat, "msg agent apply-msg"); kid(chat, "msg agent fill-msg");
  const keep = kid(chat, "msg agent"); kid(keep, "msg-bubble")._text = "Here is your resume.";
  return { plain, keep };
}

const tick = () => new Promise((r) => setImmediate(r));
const sentLines = (c) => c.chat.querySelectorAll(".msg-sent").map((m) => m.querySelector(".msg-bubble").textContent);

const tests = {
  "a sent application drops every offer and ends on one line"() {
    const c = makeChat();
    const { plain, keep } = fillChat(c);
    vm.runInContext(`chatSentSet({record_id: 7, company: "Appian Corporation", applied_at: "2026-12-17T15:00:00Z"}, "s1"); chatSentRetire();`, c);
    for (const sel of [".kw-chips", ".repo-fit", ".chat-ideas", ".apply-msg", ".fill-msg", "[data-token]"]) eq(c.chat.querySelectorAll(sel).length, 0, `${sel} gone`);
    assert(c.chat.contains(plain), "a card with no offer stays");
    assert(c.chat.contains(keep), "the chat's own words stay");
    eq(JSON.stringify(sentLines(c)), JSON.stringify(["Sent to Appian, Dec 17."]), "one sent line");
    eq(c.asks.length, 1, "asks cleared once"); eq(c.asks[0], null, "asks cleared to nothing");
    eq(c.chat.lastElementChild.classList.contains("msg-sent"), true, "the chat ends on it");
  },
  "the line is never added twice"() {
    const c = makeChat();
    fillChat(c);
    vm.runInContext(`chatSentSet({record_id: 7, company: "Appian", applied_at: "2026-12-17T15:00:00Z"}, "s1"); chatSentRetire(); chatSentRetire(); chatSentOwn(7); chatSentRetire();`, c);
    eq(sentLines(c).length, 1, "exactly one sent line");
    // two left over from an older render: one stays
    kid(kid(c.chat, "msg agent msg-sent"), "msg-bubble")._text = "Sent to Appian.";
    vm.runInContext("chatSentRetire();", c);
    eq(sentLines(c).length, 1, "duplicates removed");
  },
  "the line's fallbacks"() {
    const c = makeChat();
    eq(vm.runInContext(`sentLine("Appian Corporation", "2026-12-17T15:00:00Z")`, c), "Sent to Appian, Dec 17.", "company and day");
    eq(vm.runInContext(`sentLine("Appian", "")`, c), "Sent to Appian.", "no day");
    eq(vm.runInContext(`sentLine("Appian", "not a date")`, c), "Sent to Appian.", "a bad day");
    eq(vm.runInContext(`sentLine("", "2026-12-17T15:00:00Z")`, c), "Sent, and the site confirmed it.", "no company");
  },
  "nothing sent: nothing retired"() {
    const c = makeChat();
    fillChat(c);
    vm.runInContext("chatSentRetire();", c);
    eq(c.chat.querySelectorAll(".kw-chips").length, 1, "chips stay");
    eq(c.asks.length, 0, "asks stay");
  },
  async "the server's answer for another open session leaves this chat alone"() {
    const c = makeChat();
    fillChat(c);
    c.API["/api/session/sent"] = { session_id: "other", sent: { record_id: 9, company: "Chewy", applied_at: "" } };
    await vm.runInContext("chatSentCheck()", c); await tick();
    eq(c.chat.querySelectorAll(".kw-chips").length, 1, "chips stay");
    eq(sentLines(c).length, 0, "no sent line");
    c.API["/api/session/sent"] = { session_id: "s1", sent: { record_id: 7, company: "Appian", applied_at: "2026-12-17T15:00:00Z" } };
    await vm.runInContext("chatSentCheck()", c); await tick();
    eq(c.chat.querySelectorAll(".kw-chips").length, 0, "chips gone");
    eq(JSON.stringify(sentLines(c)), JSON.stringify(["Sent to Appian, Dec 17."]), "the line");
  },
  async "a failed or empty answer changes nothing"() {
    const c = makeChat();
    fillChat(c);
    c.API["/api/session/sent"] = new Error("offline");
    await vm.runInContext("chatSentCheck()", c);
    c.API["/api/session/sent"] = { session_id: "s1", sent: null };
    await vm.runInContext("chatSentCheck()", c);
    eq(c.chat.querySelectorAll(".kw-chips").length, 1, "chips stay");
  },
  "the assistant's chat is not touched, but the asks still clear"() {
    const c = makeChat();
    fillChat(c);
    c.AGENT.on = true;
    vm.runInContext(`chatSentSet({record_id: 7, company: "Appian", applied_at: ""}, "s1"); chatSentRetire();`, c);
    eq(c.chat.querySelectorAll(".kw-chips").length, 1, "chips stay in the assistant's chat");
    eq(c.asks[0], null, "asks cleared");
  },
  async "Continue my application: unknown, not sent, sent, repost, the chat's own"() {
    const c = makeChat();
    c.FILL_CTX.id = 5;
    c.API["/api/autofill/sent-state"] = { applied: false };
    eq(vm.runInContext("appSentNow()", c), true, "unknown: no chip meanwhile");
    await tick(); await tick();
    eq(vm.runInContext("appSentNow()", c), false, "not sent: the chip");
    c.FILL_CTX.id = 6;
    c.API["/api/autofill/sent-state"] = { applied: true, applied_at: "2026-12-17" };
    vm.runInContext("appSentNow()", c); await tick(); await tick();
    eq(vm.runInContext("appSentNow()", c), true, "sent: no chip");
    c.FILL_CTX.id = 8;
    c.API["/api/autofill/sent-state"] = { applied: true, repost: true };
    vm.runInContext("appSentNow()", c); await tick(); await tick();
    eq(vm.runInContext("appSentNow()", c), false, "a reposted job's earlier send does not count");
    c.FILL_CTX.id = 5;
    vm.runInContext("sentMark(5)", c);
    eq(vm.runInContext("appSentNow()", c), true, "confirmed just now");
    // no Autofill record: the chat's own application
    const d = makeChat();
    eq(vm.runInContext("appSentNow()", d), false, "nothing known");
    vm.runInContext(`chatSentSet({record_id: null, company: "Appian", applied_at: ""}, "s1")`, d);
    eq(vm.runInContext("appSentNow()", d), true, "the chat's own application, sent");
    d.LAST_WORK.id = "s2";
    eq(vm.runInContext("appSentNow()", d), false, "another chat's application is not this one");
  },
};

// ---- Autofill on the site's confirmation page
function makeFill(sent) {
  const btn = new Node("btn"); btn.textContent = "Autofill";
  const said = [], fills = [];
  const ctx = {
    console, Promise, String, Number,
    T: (k, d) => LOCALE[k] || d,
    $: (s) => (s === "#bbFillHere" ? btn : null),
    planGate: () => true,
    fillFullWidth: () => {},
    FILL_CTX: { id: 3, cv: "/r.pdf", company: "Appian" },
    PKG_ID: null,
    say: (m) => said.push(m),
    guideSay: () => {}, guideLine: () => "", applyMessage: () => "",
    applyInPane: (a) => { fills.push(a); return Promise.resolve({ ok: true }); },
    bbFillUnknown: () => Promise.resolve(),
    btn, said, fills,
  };
  ctx.window = ctx;
  ctx.tailorShell = { pageSent: () => (sent instanceof Error ? Promise.reject(sent) : Promise.resolve(sent)) };
  vm.createContext(ctx);
  vm.runInContext(cut("  let FILL_BTN_RUN = 0;", "  async function bbFillHere(o) {") + "async " + fn("bbFillHere") + "\n" +
                  cut("  async function paneIsSentPage() {", "  /* ---- Autofill any job opened in the Browser"), ctx);
  return ctx;
}
Object.assign(tests, {
  async "a confirmation page: one line, nothing filled, the button at rest"() {
    const c = makeFill({ sent: true, how: "marker" });
    await vm.runInContext("bbFillHere()", c);
    eq(c.fills.length, 0, "nothing filled");
    eq(c.said.length, 1, "one line");
    eq(c.said[0].line, "This one is already sent.", "the line");
    eq(c.btn.disabled, false, "button free"); eq(c.btn.textContent, "Autofill", "button idle");
  },
  async "an application form: the fill runs"() {
    const c = makeFill({ sent: false });
    await vm.runInContext("bbFillHere()", c);
    eq(c.fills.length, 1, "filled"); eq(c.said.length, 0, "no line");
    eq(c.btn.disabled, false, "button free after"); eq(c.btn.textContent, "Autofill", "button idle after");
  },
  async "the shell cannot tell: the fill runs"() {
    const c = makeFill(new Error("gone"));
    await vm.runInContext("bbFillHere()", c);
    eq(c.fills.length, 1, "filled");
    const d = makeFill(null); d.tailorShell = {};
    await vm.runInContext("bbFillHere()", d);
    eq(d.fills.length, 1, "an older shell: filled");
  },
});

(async () => {
  let failed = 0;
  for (const [name, t] of Object.entries(tests)) {
    try { await t(); console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`FAIL - ${name}: ${e.message}`); }
  }
  if (failed) { console.log(`${failed} failed`); process.exit(1); }
  console.log("all passed");
})();

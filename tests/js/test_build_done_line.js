// A finished build in the chat (ui/static/app.js buildMsgEl / finishBuild / buildOpenPaint), under
// node with a tiny fake DOM, read the way Maud's chat reads it (ui/static/orb_chat_core.js messages).
// (2026-12-23, Kofi: "remove them and send people to the resume page") A build that ends is ONE plain
// line, "Your resume is ready." or "Your resume is updated.", with Open resume; no summary row, no
// glyph, no steps, no Put back. Open resume is on the newest build only, never while the resume page
// is the page open, never for a resume that still has a question. tests/test_maud_chat_clean.py runs it.
"use strict";
const path = require("path");
const fs = require("fs");
const assert = (c, m) => { if (!c) throw new Error(m); };
const eq = (a, b, m) => assert(JSON.stringify(a) === JSON.stringify(b), `${m}: got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

const ROOT = path.join(__dirname, "..", "..");
const js = fs.readFileSync(path.join(ROOT, "ui", "static", "app.js"), "utf8");
const C = require(path.join(ROOT, "ui", "static", "orb_chat_core.js"));
const slice = (from, to) => {
  const a = js.indexOf(from), b = js.indexOf(to, a);
  assert(a > 0 && b > a, `${from.trim()} moved in app.js`);
  return js.slice(a, b);
};

// ---- a fake DOM: what the build line and Maud's chat reader touch
class Text { constructor(v) { this.nodeType = 3; this.nodeValue = String(v); } get textContent() { return this.nodeValue; } }
class Node {
  constructor(tag, cls) { this.nodeType = 1; this.tagName = String(tag).toUpperCase(); this.className = cls || "";
    this.childNodes = []; this.parent = null; this.dataset = {}; this.style = {}; this.attrs = {}; this.hidden = false; this.type = ""; this.listeners = {}; }
  get classes() { return this.className.split(/\s+/).filter(Boolean); }
  get classList() { const n = this; return { contains: (c) => n.classes.includes(c) }; }
  get children() { return this.childNodes.filter((c) => c.nodeType === 1); }
  get previousElementSibling() { if (!this.parent) return null; const k = this.parent.children; const i = k.indexOf(this); return i > 0 ? k[i - 1] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  appendChild(n) { n.parent = this; this.childNodes.push(n); return n; }
  remove() { if (this.parent) { this.parent.childNodes = this.parent.childNodes.filter((c) => c !== this); this.parent = null; } }
  replaceWith(n) { const p = this.parent; p.childNodes[p.childNodes.indexOf(this)] = n; n.parent = p; this.parent = null; }
  set textContent(t) { this.childNodes = [new Text(t)]; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(""); }
  set innerHTML(_h) { throw new Error("the build line is built node by node, never from markup"); }
  matches(sel) { return sel.split(".").filter(Boolean).every((c) => this.classes.includes(c.replace(/:.*$/, ""))); }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) { return this.all().filter((n) => n.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) { let n = this; while (n) { if (n.matches && n.matches(sel)) return n; n = n.parent; } return null; }
  addEventListener(k, f) { (this.listeners[k] = this.listeners[k] || []).push(f); }
}
const chat = new Node("div", "chat-scroll");
const el = (t, c) => new Node(t, c);
const document = { createTextNode: (v) => new Text(v) };
const window = {};
let view = "dashboard";
const opened = [];

// eslint-disable-next-line no-new-func
const W = new Function("chat", "el", "document", "window", "esc", "unDash", "feedPast", "curViewName",
  "openSessionWorkspace", "resumeBuilder", "WS_LAST", "CHAT_SID",
  slice("  /* A build told in the chat (ui/session.py _builds). While it runs", '  $("#kwCard")?.addEventListener')
  + "\nreturn { buildMsgEl, finishBuild, renderBuildMsg, buildOpenPaint, setWs: (v) => { WS_LAST = v; }, setSid: (v) => { CHAT_SID = v; } };")(
  chat, el, document, window, (s) => String(s), (s) => String(s), (v) => v, () => view,
  (id) => { opened.push(id); return Promise.resolve(true); }, () => { opened.push("builder"); }, null, "");

const maud = () => C.messages(chat.childNodes, (n) => n.dataset.build || "x");
const click = (n) => chat.listeners.click.forEach((f) => f({ target: n, preventDefault() {} }));

// ---- a first build that is ready, read on Home: one line and Open resume, nothing else
W.setWs({ pdf: "/x.pdf", phase: "review" });
W.setSid("s42");
W.finishBuild({ id: "b1", first: true, summary: "Built your resume · 8 skills added · one page",
  steps: [{ verb: "Compiling", state: "done" }], secs: 10, items: ["Reworded a bullet"], cuts: [{ id: "t1", text: "x" }] });
let got = maud();
eq(got.map((m) => m.text), ["Your resume is ready."], "the one line");
eq(got[0].btns.map((b) => b.label), ["Open resume"], "with Open resume, and no other button");
assert(!/[✓!·]|steps|took|Put back|one page/.test(JSON.stringify(got)), "no summary, glyph, steps or Put back: " + JSON.stringify(got));

// ---- Open resume goes to this resume's page
click(chat.querySelector(".bm-open"));
eq(opened, ["s42"], "Open resume opens the resume's own page");

// ---- a rebuild with nothing said since: the newer line stands alone, with Open resume
W.finishBuild({ id: "b2", first: false, summary: "Updated your resume · 1 item put back · one page" });
got = maud();
eq(got.map((m) => m.text), ["Your resume is updated."], "two builds in a row are one line");
eq(got[0].btns.map((b) => b.label), ["Open resume"], "and it keeps Open resume");

// ---- a rebuild after the conversation moved on: a line per build, Open resume on the newest only
const said = chat.appendChild(el("div", "msg agent"));
said.appendChild(el("div", "msg-bubble")).textContent = "I added Excel to your skills.";
W.finishBuild({ id: "b3", first: false, summary: "Updated your resume · Excel added · one page" });
got = maud();
eq(got.map((m) => m.text), ["Your resume is updated.", "I added Excel to your skills.", "Your resume is updated."], "a line per build");
eq(got.map((m) => m.btns.map((b) => b.label)), [[], [], ["Open resume"]], "Open resume on the newest only");

// ---- the same build again (a run of keyword clicks) replaces its line in place
W.finishBuild({ id: "b3", first: false, summary: "Updated your resume · 2 skills added · one page" });
eq(maud().length, 3, "a merged keyword build keeps one line");

// ---- on the resume page itself: no button to the page the person is on
view = "resume";
W.buildOpenPaint();
eq(maud().map((m) => m.btns.length), [0, 0, 0], "no Open resume on the resume page");
view = "dashboard";
W.buildOpenPaint();
eq(maud()[2].btns.map((b) => b.label), ["Open resume"], "back on Home it shows again");

// ---- a resume that still has a question: no Open resume (2026-12-21, it opened an empty page)
W.setWs({ pdf: "/x.pdf", phase: "intake" });
W.buildOpenPaint();
eq(maud()[2].btns.length, 0, "not ready: no Open resume");

console.log("ok");

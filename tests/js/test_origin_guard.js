// The desktop shell's origin checks (shell-electron/origin_guard.js), under node
// (tests/test_shell_origin_guard.py runs it).
"use strict";
const path = require("path");
const G = require(path.join(__dirname, "..", "..", "shell-electron", "origin_guard.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };
const SERVER = "http://127.0.0.1:57000";

// ---- sameOrigin: the parsed origin, never a string prefix -------------------------------------
assert(G.sameOrigin(SERVER + "/", SERVER), "the app page");
assert(G.sameOrigin(SERVER + "/api/open?u=x#y", SERVER), "a path, query and fragment on the app");
for (const bad of [
  "http://127.0.0.1:57000@example.com/",          // user info: the real host is example.com
  "http://127.0.0.1:57000.example.com/",
  "http://127.0.0.1:570001/",
  "http://127.0.0.1:57010/",                      // another port
  "https://127.0.0.1:57000/",                     // another scheme
  "http://localhost:57000/",                      // another host name
  "http://127.0.0.1/",
  "javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "", null, undefined, 42,
]) assert(!G.sameOrigin(bad, SERVER), "not the app: " + String(bad));
assert(G.originOf("https://example.com/a") === "https://example.com", "an https origin");
assert(G.originOf("mailto:a@b.c") === null && G.originOf("chrome://settings") === null, "only http(s) has an origin here");

// ---- pageMayOpen: what a page in the pane may go to ---------------------------------------------
{
  const site = "https://jobs.example.com/apply", doc = SERVER + "/api/cv.pdf";
  for (const u of [SERVER + "/", SERVER + "/api/state", doc, "http://localhost:57000/", "http://[::1]:57000/x", "http://127.0.0.2:57000/", "http://127.1:57000/", "http://x.localhost:57000/"]) {
    assert(!G.pageMayOpen(u, SERVER, site), "a site never opens the app's address: " + u);
    assert(!G.pageMayOpen(u, SERVER, ""), "nor a page not known: " + u);
  }
  assert(G.pageMayOpen("https://example.com/", SERVER, site) && G.pageMayOpen("http://127.0.0.1:8080/", SERVER, site), "any other address");
  assert(G.pageMayOpen(doc, SERVER, SERVER + "/static/tour/apply-form.html"), "one of the app's documents to another");
  assert(!G.pageMayOpen(SERVER + "/", SERVER, doc), "never the app page itself");
  assert(!G.pageMayOpen("javascript:1", SERVER, site), "only the web");
}

// ---- isFromApp: the sender's frame shows the app ------------------------------------------------
const ev = (url) => ({ senderFrame: { url } });
assert(G.isFromApp(ev(SERVER + "/"), SERVER), "the app window");
assert(!G.isFromApp(ev("https://example.com/"), SERVER), "another site");
assert(!G.isFromApp(ev("http://127.0.0.1:57000@example.com/"), SERVER), "the user-info trick");
assert(!G.isFromApp({ senderFrame: null }, SERVER), "a frame that is gone");
assert(!G.isFromApp({}, SERVER) && !G.isFromApp(null, SERVER), "no frame at all");
const gone = { senderFrame: { get url() { throw new Error("destroyed"); } } };
assert(!G.isFromApp(gone, SERVER), "a frame that throws");

// ---- guardIpc: every handler checks the sender ------------------------------------------------
(async () => {
  const handlers = {}, listeners = {};
  const fakeIpc = {
    handle(ch, fn) { handlers[ch] = fn; },
    on(ch, fn) { listeners[ch] = fn; },
  };
  const refused = [];
  G.guardIpc(fakeIpc, SERVER, (ch) => refused.push(ch));
  let ran = 0;
  fakeIpc.handle("x:get", async (_e, a) => { ran++; return a * 2; });
  fakeIpc.on("x:do", (_e, a) => { ran += a; });
  assert((await handlers["x:get"](ev(SERVER + "/"), 21)) === 42, "the app is answered");
  let threw = false;
  try { await handlers["x:get"](ev("https://example.com/"), 1); } catch (e) { threw = true; }
  assert(threw, "another page's invoke is refused");
  listeners["x:do"](ev(SERVER + "/"), 10);
  listeners["x:do"](ev("http://127.0.0.1:57000@example.com/"), 100);
  assert(ran === 11, "only the app's calls ran: " + ran);
  assert(refused.join(",") === "x:get,x:do", "refusals are reported: " + refused.join(","));

  // ---- debugPort: none in a release build unless asked for -------------------------------------
  assert(G.debugPort({ isPackaged: true, env: {} }) === null, "packaged: no debugging port");
  assert(G.debugPort({ isPackaged: true, env: { TAILOR_CDP_PORT: "" } }) === null, "packaged, empty variable: none");
  assert(G.debugPort({ isPackaged: true, env: { TAILOR_CDP_PORT: "abc" } }) === null, "packaged, junk: none");
  assert(G.debugPort({ isPackaged: true, env: { TAILOR_CDP_PORT: "0" } }) === null, "packaged, zero: none");
  assert(G.debugPort({ isPackaged: true, env: { TAILOR_CDP_PORT: "9240" } }) === "9240", "packaged, asked for: that port");
  assert(G.debugPort({ isPackaged: false, env: {} }) === "9223", "dev: the default port");
  assert(G.debugPort({ isPackaged: false, env: { TAILOR_CDP_PORT: "9233" } }) === "9233", "dev: its own port");

  // ---- the session cookie ---------------------------------------------------------------------
  const c = G.sessionCookie(SERVER, 57000, "abc");
  assert(c.url === SERVER && c.name === "sj_session_57000" && c.value === "abc", "cookie target " + JSON.stringify(c));
  assert(c.httpOnly === true && c.sameSite === "strict" && !("expirationDate" in c), "HttpOnly, Strict, ends with the session");
  // ---- camera and microphone: the app window only, its own origin or the Tavus frame ----------
  const M = (permission, fromAppWindow, url) => G.mediaAllowed({ permission, fromAppWindow, url, server: SERVER });
  assert(M("media", true, SERVER + "/") === true, "the app window on its own origin");
  assert(M("media", true, "https://tavus.daily.co/c123") === true, "the app window's Tavus frame");
  assert(M("camera", true, "https://evil.daily.co/room") === false, "another Daily room");
  assert(M("media", true, "https://tavus.daily.co.evil.example/") === false, "a look-alike host");
  assert(M("media", true, "http://tavus.daily.co/") === false, "Tavus over plain http");
  assert(M("media", false, SERVER + "/") === false, "the pane, even on the app's address");
  assert(M("media", false, "https://tavus.daily.co/c123") === false, "the pane on Tavus");
  assert(M("media", true, "http://127.0.0.1:57010/") === false, "another engine port");
  assert(M("geolocation", true, SERVER + "/") === false, "only media permissions");
  assert(M("media", undefined, SERVER + "/") === false, "no window: refused");

  // The pane: only the call room the app window opened there, while the pane stays on it.
  const room = "https://tavus.daily.co/c123";
  assert(G.callRoomOrigin(room) === "https://tavus.daily.co", "a Daily room is a call room");
  assert(G.callRoomOrigin("https://x.tavus.io/r") === "https://x.tavus.io", "a Tavus host is a call room");
  assert(G.callRoomOrigin("https://daily.co.evil.example/r") === "", "a look-alike host is not");
  assert(G.callRoomOrigin("http://tavus.daily.co/r") === "", "plain http is not");
  assert(G.callRoomOrigin("https://jobs.example.com/apply") === "", "a job site is not");
  const P = (permission, url, top, paneOrigin) =>
    G.mediaAllowed({ permission, fromAppWindow: false, url, server: SERVER, fromPane: true, paneTop: top, paneOrigin });
  const grant = G.paneMediaGrant();
  assert(P("media", room, room, grant.origin()) === false, "nothing opened yet: refused");
  grant.openedByApp(room);
  assert(grant.origin() === "https://tavus.daily.co", "the app opened the room");
  assert(P("media", room, room, grant.origin()) === true, "the room the app opened: allowed");
  assert(P("media", room + "?t=1", room, grant.origin()) === true, "same exact origin, another path");
  assert(P("geolocation", room, room, grant.origin()) === false, "only media permissions");
  const other = "https://someone.daily.co/room9";
  assert(P("media", other, other, grant.origin()) === false, "another Daily room: refused");
  assert(P("media", other, room, grant.origin()) === false, "another Daily frame inside the room: refused");
  assert(P("media", room, other, grant.origin()) === false, "the pane's top page elsewhere: refused");
  assert(G.mediaAllowed({ permission: "media", fromAppWindow: false, url: room, server: SERVER,
                          fromPane: false, paneTop: room, paneOrigin: grant.origin() }) === false,
         "not the pane and not the app window: refused");
  grant.navigated(room + "#x");
  assert(grant.origin() === "https://tavus.daily.co", "moving within the room keeps it");
  grant.navigated(other);
  assert(grant.origin() === "", "navigating away clears it");
  grant.navigated(room);
  assert(P("media", room, room, grant.origin()) === false, "coming back without the app: still refused");
  grant.openedByApp(room);
  grant.openedByApp("https://jobs.example.com/apply");
  assert(grant.origin() === "", "the app opening anything else clears it");
  grant.openedByApp(room);
  grant.clear();
  assert(grant.origin() === "", "a torn-down pane clears it");
  // The pane opens job sites and the app's own documents, never the engine's API or app page.
  const SRV = "http://127.0.0.1:57000";
  for (const ok of ["https://jobs.example.com/apply", SRV + "/api/cv.pdf?job=cv-3", SRV + "/api/record/12/cover_letter.pdf",
                    SRV + "/api/templates/classic/preview.pdf", SRV + "/api/cv.docx?rid=4",
                    SRV + "/static/tour/apply-form.html"])
    assert(G.paneMayOpen(ok, SRV) === true, "pane may open " + ok);
  for (const no of [SRV + "/", SRV + "/api/profile", SRV + "/api/open?u=x", SRV + "/api/memory/export.zip",
                    SRV + "/api/cv.pdf/../profile", "http://localhost:57000/api/profile", "file:///etc/passwd", "javascript:alert(1)",
                    SRV + "/static/app.js", SRV + "/static/tour/other.html", SRV + "/static/tour/apply-form.html/../../app.js"])
    assert(G.paneMayOpen(no, SRV) === false, "pane refuses " + no);
  console.log("origin_guard ok");
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

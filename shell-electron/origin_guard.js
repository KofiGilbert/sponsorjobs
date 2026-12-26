// Small checks the desktop shell uses to tell its own app page apart from everything else.
//
// - sameOrigin: compares the parsed origin (scheme, host, port), never a string prefix, so an
//   address such as http://127.0.0.1:57000@example.com/ (whose real host is example.com) is
//   not mistaken for the engine.
// - isFromApp / guardIpc: every IPC message the shell answers must come from a frame showing
//   the app's own origin.
// - debugPort: the remote-debugging port is for development and the apply agent's dev tooling;
//   a packaged build turns it on only when TAILOR_CDP_PORT is set explicitly.
// - sessionCookie: the per-launch session cookie the engine expects (ui/app.py _session_gate).
"use strict";

function originOf(url) {
  if (typeof url !== "string" || !url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.origin;
  } catch (e) { return null; }
}

function sameOrigin(url, server) {
  const a = originOf(url), b = originOf(server);
  return !!a && !!b && a === b;
}

function isFromApp(event, server) {
  const frame = event && event.senderFrame;
  let url = "";
  try { url = frame ? frame.url : ""; } catch (e) { return false; }   // frame already gone
  return sameOrigin(url, server);
}

// Wrap ipcMain.handle / ipcMain.on so every handler registered after this call first checks
// the sender. A refused invoke rejects; a refused message is dropped.
function guardIpc(ipcMain, server, onRefused) {
  const handle = ipcMain.handle.bind(ipcMain);
  const on = ipcMain.on.bind(ipcMain);
  const refuse = (channel, event) => {
    if (onRefused) { try { onRefused(channel, event); } catch (e) { /* logging only */ } }
  };
  ipcMain.handle = (channel, fn) => handle(channel, (event, ...args) => {
    if (!isFromApp(event, server)) { refuse(channel, event); throw new Error("Refused: not the app window."); }
    return fn(event, ...args);
  });
  ipcMain.on = (channel, fn) => on(channel, (event, ...args) => {
    if (!isFromApp(event, server)) { refuse(channel, event); return undefined; }
    return fn(event, ...args);
  });
  // (2026-12-02) The one message that comes from the Browser pane rather than the app's page: its
  // preload (pane_preload.js) telling of a sign-in. ``accept(event)`` decides the sender (main.js:
  // the pane's own webContents, its top frame); anything else is refused like any other.
  ipcMain.onFrom = (channel, accept, fn) => on(channel, (event, ...args) => {
    let ok = false;
    try { ok = !!accept(event); } catch (e) { ok = false; }
    if (!ok) { refuse(channel, event); return undefined; }
    return fn(event, ...args);
  });
  return ipcMain;
}

// The remote-debugging port, or null for none.
function debugPort({ isPackaged, env }) {
  const raw = env && env.TAILOR_CDP_PORT;
  const asked = Number(raw);
  const explicit = raw !== undefined && raw !== "" && Number.isInteger(asked) && asked > 0 && asked < 65536;
  if (explicit) return String(asked);
  if (isPackaged) return null;
  return "9223";
}

function sessionCookieName(port) {
  return "sj_session_" + String(port);
}

// The cookie details for session.cookies.set: HttpOnly (page scripts cannot read it),
// SameSite=Strict (never sent on a request another site starts), no expiry (gone on quit).
function sessionCookie(server, port, token) {
  return { url: server, name: sessionCookieName(port), value: token, httpOnly: true, sameSite: "strict", secure: false };
}

// Camera and microphone: only for the app window itself, on the app's own origin (the recorded
// round and the live call engine run there) or in its Tavus frame on that exact host. Never for
// the Browser pane, its child windows, or any other Daily room.
const MEDIA_PERMISSIONS = ["media", "mediaKeySystem", "camera", "microphone", "audioCapture", "videoCapture"];
const TAVUS_ORIGIN = "https://tavus.daily.co";

// A call room the app window itself opens in the pane (the live interview's fallback when the
// in-app call object is missing). Only these hosts count, over https.
const CALL_ROOM_DOMAINS = ["daily.co", "tavus.io", "tavusapi.com"];

function callRoomOrigin(url) {
  const o = originOf(url);
  if (!o || !o.startsWith("https://")) return "";
  const host = new URL(url).hostname.toLowerCase();
  return CALL_ROOM_DOMAINS.some((d) => host === d || host.endsWith("." + d)) ? o : "";
}

// The pane's one media origin: set only when the app window opens a call room there, cleared
// as soon as the pane's top page is on any other origin.
function paneMediaGrant() {
  let granted = "";
  return {
    openedByApp(url) { granted = callRoomOrigin(url); },
    navigated(url) { if (granted && originOf(url) !== granted) granted = ""; },
    clear() { granted = ""; },
    origin() { return granted; },
  };
}

// fromAppWindow: the app's own origin or the Tavus frame. fromPane: only the exact origin the
// app opened as a call room, and only while the pane's top page is still on it.
function mediaAllowed({ permission, fromAppWindow, url, server, fromPane, paneTop, paneOrigin }) {
  if (!MEDIA_PERMISSIONS.includes(permission)) return false;
  const o = originOf(url);
  if (!o) return false;
  if (fromAppWindow === true) return o === originOf(server) || o === TAVUS_ORIGIN;
  if (fromPane === true) return !!paneOrigin && o === paneOrigin && originOf(paneTop) === paneOrigin;
  return false;
}

// The engine's own pages the Browser pane may show: a resume, a cover letter or another file the
// app made, read-only. Any other address on the engine's origin (its API, its app page) never
// loads in the pane, where it would carry the session cookie.
const APP_DOCUMENT = /^\/api\/(?:cv\.(?:pdf|docx|png)|record\/\d+\/(?:cover_letter\.(?:pdf|docx)|thumb\.png)|templates\/[\w.-]+\/(?:preview\.pdf|thumb\.png)|preps\/[\w-]+\/cheatsheet\.docx|screens\/[\w-]+\/report\.docx)$/;

// (2026-12-19) The first-run tour's practice application form, a static page the app ships: the
// tour opens it in the pane and runs the real Autofill on it. Exactly this one page.
const TOUR_FORM = /^\/static\/tour\/apply-form\.html$/;

// The engine answers on every loopback name for its port.
function isEngine(url, server) {
  if (!originOf(url)) return false;
  if (sameOrigin(url, server)) return true;
  try {
    const u = new URL(url), s = new URL(server);
    return (/^127\.\d+\.\d+\.\d+$/.test(u.hostname) || /(^|\.)localhost\.?$/.test(u.hostname) || ["[::1]", "0.0.0.0"].includes(u.hostname)) && (u.port || "80") === (s.port || "80");
  } catch (e) { return false; }
}

// May openInPane load this address? Any http(s) page off the engine's origin; on it, only a
// document the app made (or the tour's practice form).
function paneMayOpen(url, server) {
  if (!originOf(url)) return false;
  if (!isEngine(url, server)) return true;
  const path = new URL(url).pathname;
  return APP_DOCUMENT.test(path) || TOUR_FORM.test(path);
}

// May a page in the pane (``from``) go to this address, by a link, a new window, a redirect or a
// frame? A site never reaches the engine; the app's own document there may show another one.
function pageMayOpen(url, server, from) {
  if (!originOf(url)) return false;
  return !isEngine(url, server) || (isEngine(from, server) && paneMayOpen(url, server));
}

module.exports = { originOf, sameOrigin, isFromApp, guardIpc, debugPort, sessionCookieName, sessionCookie,
                   mediaAllowed, MEDIA_PERMISSIONS, TAVUS_ORIGIN, callRoomOrigin, paneMediaGrant, paneMayOpen, pageMayOpen, isEngine };

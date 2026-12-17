// Learn from your answers (2026-12-02, the owner: "the orb will keep learning my responses so that
// asking me repetitive questions keeps getting less and less as the user keeps using the app").
//
// The page engine (extension/autofill_core.js armLearn) notes what the PERSON answers or changes on
// an application page and says it on a console line only the shell reads. The engine runs in the
// app's own world in the pane (page_world.js), and each line carries the key only that world holds
// (deps.said checks it and returns the line's JSON); a line without it is the site's, and ignored:
//   __sj_learn__<key>{"commit": false, ...}  what they answered so far (kept here, not saved yet)
//   __sj_learn__<key>{"commit": true, ...}   they pressed the site's Next / Save and Continue / Submit
// When they move on (a commit line, or the pane's page changes with answers still held) the
// answers go to the engine (/api/answers/learn), which saves them in the answer library as their
// own, learned on that site. The answers show on the memory page with where they came from.
// (2026-12-17, the owner: Autofill should feel like Maud's own skill that gets quicker) the first
// time an answer is really saved (learned > 0), deps.onLearned hears the counts and Maud says once
// that she will fill it from now on; nothing else is announced. Kept apart from main.js so it is
// tested without Electron and merges cleanly with the needs and hand-over code.
"use strict";

const PREFIX = "__sj_learn__";
const MAX_AGE_MS = 30 * 60 * 1000;          // answers held longer than this are let go

// deps: { post(path, body) -> Promise, recordId() -> id|null,
//         said(msg) -> the line's JSON text when it is the engine's own line, else null,
//         onLearned?(response) -> the engine saved at least one answer (counts only) }
function paneUrl(wc) {
  try {
    if (!wc || typeof wc.getURL !== "function") return "";
    if (typeof wc.isDestroyed === "function" && wc.isDestroyed()) return "";
    return String(wc.getURL() || "");
  } catch (e) { return ""; }
}

function create(deps) {
  const held = new Map();                    // webContents id -> { at, url, step, items }
  const watched = new WeakSet();

  async function send(id, d) {
    held.delete(id);
    const items = ((d && d.items) || []).map((x) => { const y = Object.assign({}, x); delete y.__said; return y; });
    if (!items.length) return null;
    const rid = deps.recordId ? deps.recordId() : null;
    const r = await Promise.resolve(deps.post("/api/answers/learn", { url: d.url || "", step: d.step || "",
                                                                       record_id: rid == null ? null : rid, items }))
      .catch(() => null);
    if (r && Number(r.learned) > 0 && typeof deps.onLearned === "function") {
      try { deps.onLearned(r); } catch (e) { /* the saving stands */ }
    }
    return r;
  }

  /** A console line from the pane: true when it was ours. */
  function onConsole(wc, msg) {
    const body = typeof deps.said === "function" ? deps.said(msg) : null;
    if (typeof body !== "string") return false;
    let d = null;
    try { d = JSON.parse(body); } catch (e) { return true; }
    if (!d || !Array.isArray(d.items)) return true;
    // the site the answers were given on is the pane's own address, never one the line names
    const at = paneUrl(wc);
    if (at) d.url = at;
    const id = wc && wc.id;
    if (d.commit) {
      // what was said before (pending, or before the app's own fill held the page) goes with it
      const before = held.get(id);
      const have = new Set(d.items.map((x) => x && x.question));
      const items = (before && Date.now() - before.at <= MAX_AGE_MS ? before.items.filter((x) => x && !have.has(x.question)) : []).concat(d.items);
      send(id, Object.assign({}, d, { items }));
      return true;
    }
    // a pending line holds everything the page has not said yet; one from an earlier page (or
    // before the app's fill) is kept beside it until the person moves on
    const before = held.get(id);
    const have = new Set(d.items.map((x) => x && x.question));
    const keep = before && Date.now() - before.at <= MAX_AGE_MS ? before.items.filter((x) => x && !have.has(x.question) && x.__said) : [];
    const items = keep.concat(d.items.map((x) => Object.assign({}, x)));
    if (d.held) for (const x of items) x.__said = true;
    if (items.length) held.set(id, { at: Date.now(), url: d.url || (before && before.url) || "", step: d.step || (before && before.step) || "", items });
    else held.delete(id);
    return true;
  }

  /** The pane's page changed: answers still held were given on the page the person left. */
  function flush(wc) {
    const id = wc && wc.id;
    const d = held.get(id);
    if (!d) return null;
    if (Date.now() - d.at > MAX_AGE_MS) { held.delete(id); return null; }
    return send(id, d);
  }

  /** Watch a pane's navigations once (a new page, or a step of a one-page app). */
  function watch(wc) {
    if (!wc || watched.has(wc)) return;
    watched.add(wc);
    const go = () => { flush(wc); };
    try {
      wc.on("did-navigate", go);
      wc.on("did-navigate-in-page", (_e, _url, isMainFrame) => { if (isMainFrame !== false) go(); });
    } catch (e) { /* not a webContents */ }
  }

  return { onConsole, flush, watch, held, PREFIX };
}

// The page engine starts noting the person's answers (after a fill, when the page is theirs).
const ARM_JS = "window.TailorAutofill && window.TailorAutofill.armLearn && window.TailorAutofill.armLearn()";

module.exports = { create, ARM_JS, PREFIX };

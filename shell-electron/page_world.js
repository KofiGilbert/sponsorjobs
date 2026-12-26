// The app's own JavaScript world in the Browser pane.
//
// The pane shows job sites the app does not control. Everything the app runs there (the fill
// engine extension/autofill_core.js, the agent's page view extension/agent_view.js, the pointer
// extension/pointer_overlay.js and every small probe) runs in ONE isolated world of its own,
// WORLD_ID: the same DOM as the page, but its own JavaScript globals. The page's scripts cannot
// see, replace or call window.TailorAutofill, window.TailorAgent or window.TailorPointer there,
// and what the app hands the engine (the autofill payload) never reaches the page's globals.
// This is the mechanism a browser extension's content scripts use; frames.js does the same for
// cross-origin frames through DevTools.
//
//   bind(wc)                  every wc.executeJavaScript(code, gesture) runs in WORLD_ID
//   run(wc, code, gesture)    one script in WORLD_ID (bind uses it)
//   worldContext(cdp, wc)     the DevTools execution context of WORLD_ID in the top frame, for
//                             the few calls that need an object handle (file inputs, ax_view)
//   CHANNEL / said(kind, msg) the per-run key on the engine's console lines, and their check:
//                             a line counts only with the key, which only WORLD_ID holds
"use strict";

const crypto = require("crypto");

const WORLD_ID = 1001;

// A page element whose id or name is one of these would show through as window.<name> in every
// world (named access on window). The app's own names are own properties of its world's window
// before anything else runs there, so a page cannot stand in for them.
const OWN_NAMES = ["TailorAutofill", "TailorAgent", "TailorPointer", "__tailorAgentRefs", "__tailorQuiet", "__sjWorld"];
const PRELUDE = "(() => { for (const n of " + JSON.stringify(OWN_NAMES) + ") { "
  + "if (!Object.getOwnPropertyDescriptor(window, n)) Object.defineProperty(window, n, "
  + "{ value: undefined, writable: true, configurable: true, enumerable: false }); } })(); void 0;\n";

// The key on the engine's console lines (learn, snapshot, needs). Random per run of the app; it
// is handed to the engine inside WORLD_ID (engineSource) and never written to the page.
const CHANNEL = crypto.randomBytes(16).toString("hex");

function run(wc, code, gesture) {
  return wc.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code: PRELUDE + String(code) }], gesture !== false);
}

function bind(wc) {
  if (!wc || wc.__sjWorldBound) return wc;
  Object.defineProperty(wc, "__sjWorldBound", { value: true });
  wc.executeJavaScript = (code, gesture) => run(wc, code, gesture);
  return wc;
}

// The engine the shell loaded, marked: a fixed property of the world's window, under a name made
// from this run's key, holds the engine itself. OURS_JS answers true only for that engine; an
// object of that name put there by anything else is not it.
const MARK = "__sj_" + crypto.createHash("sha256").update(CHANNEL).digest("hex").slice(0, 32);
const OURS_JS = "(() => { const o = Object.getOwnPropertyDescriptor(window, 'TailorAutofill'), m = Object.getOwnPropertyDescriptor(window, " + JSON.stringify(MARK) + "); "
  + "return !!(o && o.value && m && !m.configurable && !m.writable && m.value === o.value); })()";

// The engine's source as the shell loads it (the top page and its frames): something else of the
// engine's name stops it, the engine already there stays, and a new one is marked and gets the key.
function engineSource(core) {
  return "if (!" + OURS_JS + ") {\n(() => { const o = Object.getOwnPropertyDescriptor(window, 'TailorAutofill'); if (o && (o.value || o.get || o.set)) throw new Error('another TailorAutofill is here'); })();\n"
    + core + "\n;(() => { const o = Object.getOwnPropertyDescriptor(window, 'TailorAutofill'), T = o && o.value; if (!T) return; "
    + "Object.defineProperty(window, " + JSON.stringify(MARK) + ", { value: T }); if (T.setChannel) T.setChannel(" + JSON.stringify(CHANNEL) + "); })();\n}\n";
}
// An expression that hands the engine the person's saved details: null, and nothing handed over,
// when the engine there is not the shell's own.
function handOver(expr) { return OURS_JS + " ? (" + expr + ") : null"; }

// A console line of the engine, by kind ("learn", "snapshot", "needs"): its payload text when it
// carries the key, else null. A page can write any console line; it cannot write this key.
function said(kind, msg) {
  const head = "__sj_" + kind + "__" + CHANNEL;
  return typeof msg === "string" && msg.startsWith(head) ? msg.slice(head.length) : null;
}

// The execution context of WORLD_ID in the top frame, through DevTools (cdp: frames.js adapter).
// The world is marked first with a random tag only it holds, then each isolated context of the
// top frame is asked for the tag. -> contextId, or null.
async function worldContext(cdp, wc) {
  const tag = crypto.randomBytes(12).toString("hex");
  try { await run(wc, "window.__sjWorld = " + JSON.stringify(tag) + "; 0"); } catch (e) { return null; }
  let top = null;
  try { const t = await cdp.send("Page.getFrameTree", {}); top = t && t.frameTree && t.frameTree.frame && t.frameTree.frame.id; } catch (e) { top = null; }
  const seen = [];
  const listen = (method, params, sessionId) => {
    if (!sessionId && method === "Runtime.executionContextCreated" && params && params.context) seen.push(params.context);
  };
  cdp.on(listen);
  try {
    await cdp.send("Runtime.enable", {});
    await new Promise((r) => setTimeout(r, 30));
  } catch (e) { /* no runtime domain */ }
  finally {
    cdp.off(listen);
    try { await cdp.send("Runtime.disable", {}); } catch (e) { /* fine */ }
  }
  for (const c of seen) {
    const aux = c.auxData || {};
    if (aux.isDefault || (top && aux.frameId !== top)) continue;
    try {
      const r = await cdp.send("Runtime.evaluate", { expression: "window.__sjWorld", contextId: c.id, returnByValue: true });
      if (r && r.result && r.result.value === tag) return c.id;
    } catch (e) { /* a context that went away */ }
  }
  return null;
}

// Runtime.evaluate in WORLD_ID on the top frame, through the pane's own debugger (attached by the
// caller). Without the world's context nothing is evaluated: null, as for a page that went away.
async function evaluate(wc, params) {
  const cdp = require("./frames").electronCdp(wc.debugger);
  try {
    const contextId = await worldContext(cdp, wc);
    if (!contextId) return null;
    return await cdp.send("Runtime.evaluate", Object.assign({}, params, { contextId }));
  } finally { cdp.dispose(); }
}

module.exports = { WORLD_ID, CHANNEL, bind, run, said, engineSource, handOver, worldContext, evaluate, OWN_NAMES };

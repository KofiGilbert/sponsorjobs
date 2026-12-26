// Run the fill engine (extension/autofill_core.js) inside CROSS-ORIGIN frames of the in-app pane.
//
// Why: some application systems (iCIMS above all) draw the whole form inside an iframe served
// from another origin. The engine running in the top page can reach same-origin frames and open
// shadow roots by itself, but the browser forbids it from touching a cross-origin frame. The
// shell, which owns the pane, can: through the Chrome DevTools Protocol it creates an ISOLATED
// WORLD in that frame (the same mechanism a browser extension's content script uses: our own
// JavaScript globals, the page's DOM) and runs the very same engine there. A frame that lives in
// its own process (site isolation) is reached through its own CDP target session.
//
// This only FILLS, exactly as in the top page: it never clicks Next or Submit, never touches a
// captcha frame, and the caller only enters frames whose host the engine's policy allows filling
// (submit.policy.fill_permitted), so a LinkedIn or other prohibited frame is never filled.
//
// `cdp` is a small adapter so the same code runs on Electron's webContents.debugger and, in the
// tests, on a raw DevTools websocket:
//   { send(method, params, sessionId) -> Promise<result>, on(fn(method, params, sessionId)), off(fn) }
"use strict";

const WORLD = "sponsorjobs-fill";
const CAPTCHA_RE = /recaptcha|hcaptcha|captcha|turnstile|arkoselabs|funcaptcha|challenges\.cloudflare/i;

function originOf(url) {
  try { return new URL(url).origin; } catch (e) { return ""; }
}

// A stable per-frame prefix for field refs, so a plan's ops route back to the right frame.
function prefixFor(frameId) {
  return "f" + String(frameId || "").replace(/[^A-Za-z0-9]/g, "").slice(-8) + "-";
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// Every frame whose origin differs from its parent's (the frames the parent's engine cannot
// enter), each with an isolated-world execution context to evaluate in.
async function crossOriginFrames(cdp) {
  const out = [];
  const seen = new Set();
  const iframeSessions = [];
  const listener = (method, params) => {
    if (method === "Target.attachedToTarget" && params && params.targetInfo
        && params.targetInfo.type === "iframe") iframeSessions.push(params.sessionId);
  };
  cdp.on(listener);
  try {
    try {
      await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      await delay(150);                       // attachedToTarget events for existing OOPIFs
    } catch (e) { /* no target domain: in-process frames only */ }

    const walk = async (sessionId, node, parentOrigin) => {
      const f = node && node.frame;
      if (!f) return;
      const origin = f.securityOrigin && f.securityOrigin !== "://" ? f.securityOrigin : originOf(f.url);
      const cross = parentOrigin !== null && origin !== parentOrigin;
      if (cross && /^https?:/i.test(f.url || "") && !CAPTCHA_RE.test(f.url) && !seen.has(f.id)) {
        try {
          const r = await cdp.send("Page.createIsolatedWorld", { frameId: f.id, worldName: WORLD }, sessionId);
          if (r && r.executionContextId) {
            seen.add(f.id);
            out.push({ frameId: f.id, url: f.url, sessionId, contextId: r.executionContextId,
                       prefix: prefixFor(f.id) });
          }
        } catch (e) { /* out of process: reached through its own session below */ }
      }
      for (const c of node.childFrames || []) await walk(sessionId, c, origin);
    };

    const top = await cdp.send("Page.getFrameTree", {});
    await walk(undefined, top && top.frameTree, null);
    // the frames attached before this look too (frameSessions): they are announced only once
    for (const sid of new Set([...(cdp.frameSessions ? cdp.frameSessions() : []), ...iframeSessions])) {
      try {
        const t = await cdp.send("Page.getFrameTree", {}, sid);
        // An out-of-process frame is cross-site to its parent by construction.
        await walk(sid, t && t.frameTree, "\u0000parent");
      } catch (e) { /* the frame went away */ }
    }
  } finally {
    cdp.off(listener);
  }
  return out;
}

async function evalIn(cdp, ctx, expression) {
  const r = await cdp.send("Runtime.evaluate", {
    expression, contextId: ctx.contextId, awaitPromise: true, returnByValue: true,
  }, ctx.sessionId);
  if (r && r.exceptionDetails) {
    throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description)
                    || r.exceptionDetails.text || "evaluate failed");
  }
  return r && r.result ? r.result.value : undefined;
}

// Load the engine into the frame's isolated world (once) and give its refs the frame's prefix.
async function injectEngine(cdp, ctx, coreSource) {
  // its own engine only: an element of the frame named TailorAutofill is no engine
  const has = await evalIn(cdp, ctx, "(() => { const d = Object.getOwnPropertyDescriptor(window, 'TailorAutofill'); return !!(d && d.value && typeof d.value.extractForm === 'function'); })()");
  if (!has) await evalIn(cdp, ctx, coreSource + "\n;0");
  await evalIn(cdp, ctx, "window.TailorAutofill.setRefPrefix(" + JSON.stringify(ctx.prefix) + ")");
}

// Load the agent's page view (extension/agent_view.js) into the frame's isolated world. Not
// through injectEngine: that one skips its source whenever the fill engine is already there, so
// the view never loaded and a cross-origin frame added nothing to the brain's view. agent_view.js
// guards itself against a second load.
async function injectAgentView(cdp, ctx, viewSource) {
  await evalIn(cdp, ctx, viewSource + "\n;0");
  return !!(await evalIn(cdp, ctx, "(() => { const d = Object.getOwnPropertyDescriptor(window, 'TailorAgent'); return !!(d && d.value); })()"));
}

// Attach a file to file inputs (by ref) inside a frame. Script cannot set a file input; CDP can.
async function uploadInFrame(cdp, ctx, refs, filePath) {
  let done = 0;
  for (const ref of refs || []) {
    try {
      const sel = JSON.stringify('[data-tailor-ref="' + ref + '"]');
      const r = await cdp.send("Runtime.evaluate", {
        expression: "window.TailorAutofill && window.TailorAutofill.applyOps ? "
                  + "(document.querySelector(" + sel + ") || null) : null",
        contextId: ctx.contextId,
      }, ctx.sessionId);
      const objectId = r && r.result && r.result.objectId;
      if (!objectId) continue;
      // (2026-12-24) never a photo's, a chat's or a match check's box; and only a box read back
      // holding the file counts (the same rules as the top page, main.js cdpUploadFiles)
      const no = await cdp.send("Runtime.callFunctionOn", { objectId, returnByValue: true,
        functionDeclaration: "function () { const E = window.TailorAutofill; try { return E && E.resumeBoxNo ? String(E.resumeBoxNo(this) || '') : ''; } catch (e) { return ''; } }" },
        ctx.sessionId).catch(() => null);
      if (no && no.result && no.result.value) continue;
      await cdp.send("DOM.setFileInputFiles", { files: [filePath], objectId }, ctx.sessionId);
      const held = await cdp.send("Runtime.callFunctionOn", { objectId, returnByValue: true, arguments: [{ value: require("path").basename(filePath) }],
        functionDeclaration: "function (n) { try { return !!(this.files && Array.from(this.files).some((f) => f.name === n)); } catch (e) { return false; } }" },
        ctx.sessionId).catch(() => null);
      if (!(held && held.result && held.result.value)) continue;
      done++;
    } catch (e) { /* leave this one for the person */ }
  }
  return done;
}

// Which frame a plan op belongs to: frame refs carry the frame's prefix, top-page refs do not.
function routeOps(ops, ctxs) {
  const main = [];
  const byFrame = new Map();
  for (const op of ops || []) {
    const ctx = (ctxs || []).find((c) => String(op.ref || "").startsWith(c.prefix));
    if (!ctx) { main.push(op); continue; }
    if (!byFrame.has(ctx)) byFrame.set(ctx, []);
    byFrame.get(ctx).push(op);
  }
  return { main, byFrame };
}

// ---- (2026-11-26) The guided walk inside frames ----------------------------------------------
// The walk (guided.js) fills a frame's fields in sight like the top page's, with ONE pointer drawn
// on the top page. For that the top page must know where each frame sits: the frame's <iframe>
// element is tagged data-sj-frame="<prefix>" (DOM.getFrameOwner, asked of the top page's target,
// which holds the element even when the frame runs in its own process), and the frame's own
// pointer moves are kept for the shell (TailorAutofill.relayPointer), never drawn in the frame.
async function tagOwner(cdp, ctx) {
  const tryTag = async (sessionId) => {
    const o = await cdp.send("DOM.getFrameOwner", { frameId: ctx.frameId }, sessionId);
    if (!o || !o.backendNodeId) return false;
    const n = await cdp.send("DOM.resolveNode", { backendNodeId: o.backendNodeId }, sessionId);
    const objectId = n && n.object && n.object.objectId;
    if (!objectId) return false;
    await cdp.send("Runtime.callFunctionOn", {
      objectId, functionDeclaration: "function (p) { this.setAttribute('data-sj-frame', p); return true; }",
      arguments: [{ value: ctx.prefix }], returnByValue: true,
    }, sessionId);
    return true;
  };
  // the owner lives in the parent: the top page for a frame in the top page's process or its own
  try { if (await tryTag(undefined)) return true; } catch (e) { /* not the top page's child */ }
  if (ctx.sessionId) {
    try { if (await tryTag(ctx.sessionId)) return true; } catch (e) { /* a nested frame: no place on the top page */ }
  }
  return false;
}

// (2026-12-25) The frames the person can see, of those opened (the engine in each): one drawn out of
// sight on the page around it (autofill_core.js outOfSight), or inside one that is, is not theirs to
// have filled. ``topJs(expr)`` runs in the top page, where the engine is too.
async function seenFrames(cdp, ctxs, topJs) {
  const around = new Map(), hidden = new Set();
  for (const ctx of ctxs) {
    const ask = "window.TailorAutofill && window.TailorAutofill.frameUnseen ? window.TailorAutofill.frameUnseen(" + JSON.stringify(ctx.prefix) + ") : null";
    await tagOwner(cdp, ctx);
    let un = await Promise.resolve(topJs(ask)).catch(() => null);
    for (const o of ctxs) {                          // a frame inside another one's page
      if (un === true || un === false) break;
      if (o === ctx) continue;
      if (o.sessionId && o.sessionId !== ctx.sessionId) await tagOwner(cdp, Object.assign({}, ctx, { sessionId: o.sessionId })).catch(() => false);
      un = await evalIn(cdp, o, ask).catch(() => null);
      if (un === true || un === false) around.set(ctx, o);
    }
    if (un === true) hidden.add(ctx);
  }
  const out = (c, n) => hidden.has(c) || (n < 20 && around.has(c) && out(around.get(c), n + 1));
  return ctxs.filter((c) => !out(c, 0));
}

// The pointer's overlay in the frame (for its site-window checks), its moves relayed to the shell.
async function injectPointerRelay(cdp, ctx, pointerSource) {
  const has = await evalIn(cdp, ctx, "(() => { const d = Object.getOwnPropertyDescriptor(window, 'TailorPointer'); return !!(d && d.value); })()");
  if (!has) await evalIn(cdp, ctx, String(pointerSource || "") + "\n;0");
  return !!(await evalIn(cdp, ctx, "window.TailorAutofill.relayPointer()"));
}

// One walk context per frame, as guided.walk takes them: { prefix, frameId, url, js(expr, ms) }.
// ``cap(promise, ms)`` bounds each call (fill_keys.capped); a failed call answers null.
function walkContexts(cdp, ctxs, cap) {
  const bound = cap || ((p) => p);
  return (ctxs || []).map((ctx) => ({
    prefix: ctx.prefix, frameId: ctx.frameId, url: ctx.url, raw: ctx,
    js: (expr, ms) => bound(evalIn(cdp, ctx, expr).catch(() => null), ms || 15000),
  }));
}

// The same frame after its page changed (a reload after the person's Submit, the next page): a new
// isolated world in it, through the session that reaches it (an out-of-process frame keeps its
// own target across a reload of the same site). null when the frame is gone.
async function reopenFrame(cdp, ctx) {
  try {
    const r = await cdp.send("Page.createIsolatedWorld", { frameId: ctx.frameId, worldName: WORLD }, ctx.sessionId);
    if (r && r.executionContextId) return Object.assign({}, ctx, { contextId: r.executionContextId });
  } catch (e) { /* gone, or moved to another process */ }
  try {
    const again = await crossOriginFrames(cdp);
    return again.find((c) => c.frameId === ctx.frameId) || null;
  } catch (e) { return null; }
}

// (2026-11-26, the owner) Chrome's own reading of the page (its accessibility tree) says which
// fields are required even where the markup does not say it on the field (a custom list whose
// wrapper carries aria-required): each is tagged data-sj-ax-required for the final check
// (TailorAutofill.verifyForm). Read only, best effort; returns how many were tagged.
async function axTagRequired(cdp, sessionId) {
  let n = 0;
  try {
    const t = await cdp.send("Accessibility.getFullAXTree", {}, sessionId);
    for (const node of (t && t.nodes) || []) {
      const req = (node.properties || []).some((p) => p && p.name === "required" && p.value && p.value.value === true);
      if (!req || !node.backendDOMNodeId) continue;
      try {
        const r = await cdp.send("DOM.resolveNode", { backendNodeId: node.backendDOMNodeId }, sessionId);
        const objectId = r && r.object && r.object.objectId;
        if (!objectId) continue;
        await cdp.send("Runtime.callFunctionOn", { objectId, functionDeclaration: "function () { if (this.setAttribute) this.setAttribute('data-sj-ax-required', '1'); }" }, sessionId);
        n++;
      } catch (e) { /* the node went away */ }
    }
  } catch (e) { /* no accessibility domain here */ }
  return n;
}

// (2026-12-07, Google Careers: "Checking your answers" for more than 8 hours) a frame that never
// answers never holds a fill: every command has a time limit. An evaluate that awaits the page's
// own work (a fill, a form read) gets a long one; its caller budgets it tighter (fillBudget).
const CDP_MS = 15000;
const CDP_AWAIT_MS = 120000;
function cdpLimit(method, params) {
  return /^Runtime\.(evaluate|callFunctionOn)$/.test(method) && params && params.awaitPromise ? CDP_AWAIT_MS : CDP_MS;
}
function withLimit(p, ms, method) {
  let t = null;
  const late = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error("cdp " + method + ": no answer in " + ms + "ms")), ms);
  });
  return Promise.race([Promise.resolve(p), late]).finally(() => clearTimeout(t));
}

// (2026-12-25) The sessions of the frames in their own process, kept for as long as the debugger is
// attached. The browser announces such a frame once, when it appears: while the frames of one
// application stayed held for the person (main.js holdGuideFrames), the next application's frame
// appeared with nobody listening, was never found, and its form stayed empty.
const _frameSessions = new WeakMap();
function frameSessionsOf(dbg) {
  let live = _frameSessions.get(dbg);
  if (live) return live;
  _frameSessions.set(dbg, live = new Set());
  dbg.on("message", (_e, method, params) => {
    if (method === "Target.attachedToTarget" && params && params.targetInfo && params.targetInfo.type === "iframe") live.add(params.sessionId);
    else if (method === "Target.detachedFromTarget" && params) live.delete(params.sessionId);
  });
  dbg.on("detach", () => live.clear());
  return live;
}

// Electron's webContents.debugger as the adapter above.
function electronCdp(dbg, limits) {
  const sessions = frameSessionsOf(dbg);
  const fns = new Set();
  const relay = (_e, method, params, sessionId) => { for (const fn of fns) fn(method, params, sessionId); };
  dbg.on("message", relay);
  const lim = limits || {};
  return {
    send: (method, params, sessionId) => {
      const p = sessionId ? dbg.sendCommand(method, params || {}, sessionId) : dbg.sendCommand(method, params || {});
      const ms = cdpLimit(method, params);
      return withLimit(p, ms === CDP_MS ? (lim.ms || CDP_MS) : (lim.awaitMs || CDP_AWAIT_MS), method);
    },
    on: (fn) => fns.add(fn),
    off: (fn) => fns.delete(fn),
    frameSessions: () => [...sessions],
    dispose: () => { try { dbg.removeListener("message", relay); } catch (e) { /* gone */ } },
  };
}

module.exports = { WORLD, crossOriginFrames, evalIn, injectEngine, injectAgentView, uploadInFrame, routeOps,
                   prefixFor, electronCdp, cdpLimit, withLimit, CDP_MS, CDP_AWAIT_MS, originOf, tagOwner, seenFrames, injectPointerRelay, walkContexts, reopenFrame, axTagRequired };

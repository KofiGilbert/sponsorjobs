// Is what a real press or key is about to reach the page's own? (2026-12-25)
//
// The shell's real input goes to whatever the browser finds at a point, or to whatever has the
// focus. Before each one the target is looked up: a control of the page the app reads (its top
// page or a frame it can read, open or closed shadow root) takes it; another site's frame, however
// it is drawn, does not. When the look says nothing certain, nothing is pressed or typed.
//
//   ownPoint(io, x, y)   io: { js(expr), send(method, params) }; x, y in the viewport's CSS pixels
//   ownFocus(js)         what has the focus now
"use strict";

// The app's own look (its isolated world), down through open shadow roots and frames it can read:
// where the page is scrolled to and how many frames deep the point is; false when it is outside
// the page, or on a frame that cannot be read.
const HIT_JS = (x, y) => `(() => { let x = ${Number(x)}, y = ${Number(y)}, root = document, deep = 0;
  if (!(x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight)) return false;
  for (let i = 0; i < 40; i++) {
    const e = root.elementFromPoint(x, y); if (!e) return false;
    if (/^(IFRAME|FRAME|OBJECT|EMBED)$/.test(e.tagName)) {
      let d = null; try { d = e.contentDocument; } catch (err) { d = null; }
      if (!d) return false;
      const r = e.getBoundingClientRect(); x -= r.left + e.clientLeft; y -= r.top + e.clientTop; root = d; deep++; continue;
    }
    if (e.shadowRoot && e.shadowRoot !== root) { const s = e.shadowRoot.elementFromPoint(x, y); if (s && s !== e) { root = e.shadowRoot; continue; } }
    return { sx: window.scrollX, sy: window.scrollY, deep };
  }
  return false; })()`;

function depthOf(tree, frameId, deep) {
  if (!tree || !tree.frame) return -1;
  if (tree.frame.id === frameId) return deep || 0;
  for (const c of tree.childFrames || []) { const d = depthOf(c, frameId, (deep || 0) + 1); if (d >= 0) return d; }
  return -1;
}

// The browser's own hit test (it sees closed shadow roots) must end in the same place as the
// app's look: as many frames deep, and not on a frame's own box.
async function ownPoint(io, x, y) {
  try {
    const p = await io.js(HIT_JS(x, y));
    if (!p || typeof p !== "object") return false;
    const n = await io.send("DOM.getNodeForLocation", { x: Math.round(x + p.sx), y: Math.round(y + p.sy), includeUserAgentShadowDOM: false });
    if (!n || !n.backendNodeId || !n.frameId) return false;
    const d = await io.send("DOM.describeNode", { backendNodeId: n.backendNodeId });
    if (!d || !d.node || /^(IFRAME|FRAME|OBJECT|EMBED|FENCEDFRAME)$/i.test(d.node.nodeName)) return false;
    const t = await io.send("Page.getFrameTree", {});
    return depthOf(t && t.frameTree, n.frameId) === p.deep;
  } catch (e) { return false; }
}

// Keys: the focus, down through open shadow roots and frames the app can read, ends on something
// of the page's own. An element that shows as focused while neither it nor anything in it that can
// be read has the focus holds it out of sight, and is refused. (A box, a list or a button cannot hold
// one, and does not match :focus while the window itself is behind another.)
const FOCUS_JS = `(() => { let e = document.activeElement;
  for (let i = 0; e && i < 40; i++) {
    if (/^(IFRAME|FRAME|OBJECT|EMBED)$/.test(e.tagName)) {
      let d = null; try { d = e.contentDocument; } catch (err) { d = null; }
      if (!d) return false;
      e = d.activeElement; continue;
    }
    if (e.shadowRoot && e.shadowRoot.activeElement) { e = e.shadowRoot.activeElement; continue; }
    break;
  }
  return !e || e === e.ownerDocument.body || e === e.ownerDocument.documentElement
    || /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(e.tagName) || e.matches(":focus"); })()`;
async function ownFocus(js) {
  try { return (await js(FOCUS_JS)) === true; } catch (e) { return false; }
}

module.exports = { ownPoint, ownFocus, HIT_JS, FOCUS_JS };

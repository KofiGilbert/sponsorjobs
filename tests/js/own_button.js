// For the fake panes: the browser's own look at a point (shell-electron/own_target.js) finds the
// page's own button. The debugger is there only for the send itself, as these fakes have no other
// real input: `atSend` is set when the shell asks where the Submit button is.
"use strict";
const SAYS = { "DOM.getNodeForLocation": { backendNodeId: 1, frameId: "top" }, "DOM.describeNode": { node: { nodeName: "BUTTON" } },
               "Page.getFrameTree": { frameTree: { frame: { id: "top" } } } };
module.exports = {
  debugger: { sendCommand: async (m) => SAYS[m] || {} },
  hit: (expr) => (expr.includes("elementFromPoint(x, y)") ? { sx: 0, sy: 0, deep: 0 } : null),
  acquire: (P) => () => (P.atSend ? () => { P.atSend = false; } : null),
};

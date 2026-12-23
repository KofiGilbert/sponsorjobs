/* The Orb page's bridge (shell-electron/orb_view.js). It can only say what the Orb did: its
 * size, a drag, a click or an answer the person gave in its bubble. The app page decides what
 * each one means; nothing here reaches the pane, the engine or the file system. */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("orbShell", {
  onUpdate: (cb) => ipcRenderer.on("orb:update", (_e, data) => cb(data)),
  // { idle: seconds since the last keyboard or mouse input on the computer, locked } (main.js, each second)
  onIdle: (cb) => ipcRenderer.on("orb:idle", (_e, data) => cb(data)),
  // { x, y }: the mouse pointer in the Orb page's CSS pixels (from the view's top left; anywhere on the
  // screen, so it can be far outside the page). main.js, about 12 times a second while it moves.
  onCursor: (cb) => ipcRenderer.on("orb:cursor", (_e, data) => cb(data)),
  // (2026-12-16) { x, y, w, h, ball: { x, y, w, h }, side, vert }: the view's bounds and the ball's box in
  // this page's CSS pixels, after each resize (orb_view.js viewInfo). The mini chat's zoom waits on it.
  onView: (cb) => ipcRenderer.on("orb:view", (_e, data) => cb(data)),
  // (2026-12-23) the tour holds the app: the app page's Tab hands the keyboard to the bubble
  onFocusBubble: (cb) => ipcRenderer.on("orb:focus-bubble", () => cb()),
  size: (w, h) => ipcRenderer.send("orb:size", { w, h }),
  drag: (dx, dy) => ipcRenderer.send("orb:drag", { dx, dy }),
  dragEnd: () => ipcRenderer.send("orb:drag-end"),
  move: (dx, dy) => ipcRenderer.send("orb:move", { dx, dy }),
  reset: () => ipcRenderer.send("orb:reset"),
  // (2026-12-02) a press or wheel turn on the view's clear part, in this page's pixels: main.js hands
  // it to the site or the app under it ({type: "down" | "up" | "wheel", x, y, dx, dy})
  through: (d) => ipcRenderer.send("orb:through", d),
  // { kind: "open" | "act" | "menu" | "ready" | "chat", ... } for the app page
  event: (data) => ipcRenderer.send("orb:event", data),
});

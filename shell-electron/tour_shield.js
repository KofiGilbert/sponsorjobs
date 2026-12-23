/* (2026-12-23, the owner) The tour holds the app, in the shell (ui/static/tour_lock.js is the page's
 * part). The app page covers itself with a clear layer from Maud's hello to Done; the Browser pane
 * (the tour's practice form, Jobs step) is a view of its own above the page, so here it gets a
 * clear layer too: a transparent view over the pane's bounds, under Maud's view. The person's
 * clicks and wheel turns land on it and go nowhere; the tour's own fill drives the pane over the
 * DevTools protocol, which goes to the pane itself and passes. Maud's clear part does not hand a
 * press through to the pane either (main.js orb:through).
 *
 * The lock is held only while the page renews it (tour:lock every 2 s): a page that reloads or
 * stops saying so lets go by itself after TTL_MS, so nobody is ever left locked out.
 *
 *  shieldRect(s)  where the layer goes: {locked, pane: {open, visible, bounds}} -> rect or null.
 *  createTourShield(deps)  {win, WebContentsView, pane(), raiseOrb()} -> {lock(on), locked(),
 *                 layout(), raise(), destroy()}. Pure apart from deps (tests/js/test_tour_lock.js).
 */
"use strict";

const TTL_MS = 5000;

function shieldRect(s) {
  s = s || {};
  const p = s.pane || {};
  const b = p.bounds || {};
  if (!s.locked || !p.open || !p.visible) return null;
  if (!(Number(b.width) > 0 && Number(b.height) > 0)) return null;
  return { x: Math.round(b.x || 0), y: Math.round(b.y || 0), width: Math.round(b.width), height: Math.round(b.height) };
}

function createTourShield(deps) {
  const { win, WebContentsView } = deps;
  const now = deps.now || (() => Date.now());
  const paneInfo = deps.pane || (() => null);
  const raiseOrb = deps.raiseOrb || (() => {});
  let until = 0, view = null, timer = null, shownKey = "";

  const locked = () => now() < until;

  function ensure() {
    if (view) return view;
    view = new WebContentsView({ webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, transparent: true } });
    try { view.setBackgroundColor("#00000000"); } catch (e) { /* older Electron: clear by default */ }
    const wc = view.webContents;
    try { wc.setWindowOpenHandler(() => ({ action: "deny" })); } catch (e) { /* stand-in */ }
    try { wc.on("will-navigate", (e) => e.preventDefault()); } catch (e) { /* stand-in */ }
    try { wc.loadURL("data:text/html,<html><body style='margin:0;background:transparent'></body></html>"); } catch (e) { /* stays clear */ }
    return view;
  }

  function layout() {
    if (!win || win.isDestroyed()) return;
    const rect = shieldRect({ locked: locked(), pane: paneInfo() });
    const key = rect ? JSON.stringify(rect) : "";
    if (!rect) {
      if (view && shownKey) { try { view.setVisible(false); } catch (e) { /* gone */ } }
      shownKey = "";
      return;
    }
    const v = ensure();
    // on top of the pane (adding it again puts it on top), Maud's view above it
    if (!shownKey) { try { win.contentView.addChildView(v); } catch (e) { /* window gone */ } raiseOrb(); }
    if (key !== shownKey) { try { v.setBounds(rect); v.setVisible(true); } catch (e) { /* gone */ } }
    shownKey = key;
  }

  return {
    lock(on) {
      until = on ? now() + TTL_MS : 0;
      clearTimeout(timer);
      if (on) timer = setTimeout(() => layout(), TTL_MS + 50);   // not renewed: it lets go by itself
      layout();
    },
    locked,
    layout,
    // a pane made after the layer went up sits above it: the layer (and Maud) on top again
    raise() {
      if (!view || !shownKey) return;
      try { win.contentView.addChildView(view); } catch (e) { /* window gone */ }
      raiseOrb();
    },
    destroy() {
      clearTimeout(timer);
      until = 0;
      if (!view) return;
      try { win.contentView.removeChildView(view); } catch (e) { /* gone */ }
      try { view.webContents.close(); } catch (e) { /* gone */ }
      view = null; shownKey = "";
    },
  };
}

module.exports = { shieldRect, createTourShield, TTL_MS };

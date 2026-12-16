// The app's window opens inside the screen's usable area (window_fit.js, 2026-12-16).
"use strict";
const assert = require("assert");
const { fit } = require("../../shell-electron/window_fit");
// A 1440 x 900 MacBook: menu bar 25 high, Dock 70 high at the bottom.
const MAC = { x: 0, y: 25, width: 1440, height: 805 };
const inside = (b, a) => b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height;
// first run: the default size is too big, so it fills the usable area and stays off the Dock
const first = fit(null, [MAC]);
assert.ok(inside(first, MAC), JSON.stringify(first));
assert.deepStrictEqual(first, { x: 0, y: 25, width: 1440, height: 805 });
// a big screen: the default size, centred
const BIG = { x: 0, y: 25, width: 2560, height: 1375 };
assert.deepStrictEqual(fit(undefined, [BIG]), { x: 500, y: 223, width: 1560, height: 980 });
// the remembered place comes back as it was
assert.deepStrictEqual(fit({ x: 40, y: 60, width: 1200, height: 700 }, [MAC]), { x: 40, y: 60, width: 1200, height: 700 });
// a remembered window that hangs under the Dock is pulled up and shrunk to fit
const low = fit({ x: 147, y: 25, width: 1353, height: 860 }, [MAC]);
assert.ok(inside(low, MAC), JSON.stringify(low));
// a window remembered on a display that is gone opens on the main one
assert.ok(inside(fit({ x: 3000, y: 100, width: 1200, height: 800 }, [MAC]), MAC));
// on the second display it was left on, it stays there
const SIDE = { x: 1440, y: 0, width: 1920, height: 1080 };
const side = fit({ x: 1600, y: 100, width: 1200, height: 800 }, [MAC, SIDE]);
assert.deepStrictEqual(side, { x: 1600, y: 100, width: 1200, height: 800 });
// nonsense saved values fall back to the default
assert.ok(inside(fit({ x: "a", y: null, width: 5, height: 5 }, [MAC]), MAC));
console.log("ok");

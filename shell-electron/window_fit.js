// Where the app's window opens (2026-12-16). It used to open at a fixed 1560 x 980 wherever macOS
// put it: on a 1440 x 900 screen its bottom sat under the Dock, out of reach, and a restart lost the
// size the person had chosen. Now the last size and place are remembered, and always fitted inside
// the screen's usable area (the part the menu bar and the Dock leave free).
"use strict";

const DEFAULT = { width: 1560, height: 980 };
const MIN = { width: 900, height: 600 };

// The usable area {x, y, width, height} that holds most of `b`, else the first one.
function areaFor(b, areas) {
  let best = areas[0], most = -1;
  for (const a of areas) {
    const w = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x);
    const h = Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y);
    const shared = w > 0 && h > 0 ? w * h : 0;
    if (shared > most) { most = shared; best = a; }
  }
  return best;
}

// `saved`: the remembered {x, y, width, height} or nothing. `areas`: each display's usable area,
// the main display first. Returns bounds that lie wholly inside one usable area.
function fit(saved, areas) {
  const list = (areas || []).filter((a) => a && a.width > 0 && a.height > 0);
  if (!list.length) return { ...DEFAULT };
  const ok = saved && [saved.x, saved.y, saved.width, saved.height].every(Number.isFinite);
  const a = ok ? areaFor(saved, list) : list[0];
  const width = Math.round(Math.min(Math.max(ok ? saved.width : DEFAULT.width, MIN.width), a.width));
  const height = Math.round(Math.min(Math.max(ok ? saved.height : DEFAULT.height, MIN.height), a.height));
  const x0 = ok ? saved.x : a.x + (a.width - width) / 2;
  const y0 = ok ? saved.y : a.y + (a.height - height) / 2;
  const x = Math.round(Math.min(Math.max(x0, a.x), a.x + a.width - width));
  const y = Math.round(Math.min(Math.max(y0, a.y), a.y + a.height - height));
  return { x, y, width, height };
}

module.exports = { fit, areaFor, DEFAULT, MIN };

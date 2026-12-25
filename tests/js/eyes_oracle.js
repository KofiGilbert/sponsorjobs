// A stand-in for the model behind Maud's eyes, for offline tests only (tests/js/test_eyes.js and the
// apply bench). A real model reads the picture; this one reads the page's DOM inside the picture's
// box and answers what a model that sees perfectly would: the ONE next step, as a point in the
// picture. It tests everything around the model (the picture's place, the point mapped back, real
// clicks, scrolls and keys, the safety checks, the read back), never the model's eyesight.
//
// oracle(evalMain)(body) -> the /api/autoapply/look reply. evalMain(expr) evaluates in the page.
"use strict";

const ORACLE_JS = (body) => `(() => {
  const B = ${JSON.stringify(body.box || { x: 0, y: 0, w: 1, h: 1 })};
  const W = ${Number(body.w) || 1}, H = ${Number(body.h) || 1};
  const answer = ${JSON.stringify(String(body.answer || ""))};
  const fallback = ${JSON.stringify(body.fallback || [])};
  const parts = answer.split(/\\s+>\\s+/).map((x) => x.trim()).filter(Boolean);
  const leaf = parts[parts.length - 1] || answer;
  const canon = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const shown = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none"; };
  const ctr = (e) => { const r = e.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, r }; };
  const inBox = (c) => c.cx >= B.x && c.cx <= B.x + B.w && c.cy >= B.y && c.cy <= B.y + B.h;
  const pt = (c) => ({ x: Math.round((c.cx - B.x) * W / B.w), y: Math.round((c.cy - B.y) * H / B.h) });
  const rows = [...document.querySelectorAll("[role=option]")].filter(shown).map((e) => Object.assign(ctr(e), { e, w: (e.textContent || "").trim() })).filter(inBox);
  const has = (t) => rows.find((r) => canon(r.w) === canon(t)) || rows.find((r) => canon(r.w).startsWith(canon(t)) && canon(t).length >= 3);
  const say = (o) => Object.assign({ ok: true, x: 0, y: 0, row: "", text: "", dy: 0, note: "oracle" }, o);
  // a box in the picture holds the answer already
  for (const i of document.querySelectorAll("input")) {
    const c = ctr(i); if (!shown(i) || !inBox(c)) continue;
    const v = canon(i.value);
    if (v && (v.endsWith(canon(leaf)) || fallback.some((f) => v === canon(f))) && i.getAttribute("aria-expanded") !== "true") return say({ do: "done" });
  }
  // the target row (or the first part of a path, or a fallback row) in view: click it
  for (const t of [leaf].concat(parts.slice(0, -1)).concat(fallback)) { const r = has(t); if (r) return say(Object.assign({ do: "click", row: r.w }, pt(r))); }
  // an open list without it: scroll it, then at its end give up
  const lists = [...document.querySelectorAll("[role=listbox]")].filter(shown).map((e) => Object.assign(ctr(e), { e })).filter(inBox);
  if (lists.length && rows.length) {
    const l = lists[0].e;
    if (l.scrollHeight > l.clientHeight + 2 && l.scrollTop + l.clientHeight < l.scrollHeight - 2) return say(Object.assign({ do: "scroll", dy: 240 }, pt(lists[0])));
    return say({ do: "stop", note: "no such row" });
  }
  // a box that takes typing (suggestions): type the answer
  for (const i of document.querySelectorAll("input")) {
    const c = ctr(i); if (!shown(i) || !inBox(c)) continue;
    if (!i.readOnly && i.getAttribute("role") === "combobox") return say(Object.assign({ do: "type", text: leaf }, pt(c)));
    if (i.getAttribute("role") === "combobox") return say(Object.assign({ do: "click", row: "" }, pt(c)));
  }
  return say({ do: "stop", note: "nothing to do" });
})()`;

function oracle(evalMain, o) {
  o = o || {};
  const calls = [];
  const fn = async (body) => {
    calls.push({ step: body.step, question: body.question, answer: body.answer, w: body.w, h: body.h, png: String(body.image || "").slice(0, 12) });
    if (o.reply) return o.reply(body, calls.length);
    if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs));
    const r = await evalMain(ORACLE_JS(body));
    return Object.assign({ cost: 0.001 }, r || { ok: false, why: "no reply" });
  };
  fn.calls = calls;
  return fn;
}

module.exports = { oracle, ORACLE_JS };

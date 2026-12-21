// The resume workspace's guard rules (ui/static/resume_workspace.js), with no DOM, so
// tests/js/test_resume_guard.js drives them under node.
//
// The rule (docs/design/workspace, "Resume editor guardrails and free mode"): the page never
// breaks while the person edits it. Two kinds of stop, not one:
//  - TYPING past the end of a line's space is a slip: the key is undone (the text goes back to
//    the last text that fit, caret and all) and a quiet note says why. A hard stop.
//  - A PASTE (or a drop) that is too long is kept whole: browsers that cut pasted text silently
//    are the documented failure. The words past the fit are marked, two buttons fix it, and Apply
//    waits until the line fits. A soft stop.
//  - Deleting is always allowed (it can only make room).
// The engine answers "does this fit" (POST /api/session/fit); these helpers decide what the
// answer means, so the same rules hold wherever the workspace runs.
(function (root) {
  "use strict";

  // The words go through the app's translator when the page sets one (setTranslator); under node
  // they are the English fallbacks.
  let T = (_k, f) => f;
  function setTranslator(fn) { if (typeof fn === "function") T = fn; }
  const fmt = (s, vars) => String(s).replace(/\{(\w+)\}/g, (_m, k) => (vars && k in vars ? vars[k] : ""));

  /** What an `input` event's inputType is, for the guard: "type", "paste", "delete" or "other". */
  function inputKind(inputType) {
    const t = String(inputType || "");
    if (t === "insertFromPaste" || t === "insertFromDrop" || t === "insertFromPasteAsQuotation"
        || t === "insertReplacementText" || t === "insertFromYank") return "paste";
    if (t.startsWith("delete") || t === "historyUndo") return "delete";
    if (t.startsWith("insert") || t === "historyRedo") return "type";
    return "other";
  }

  /** What to do with a fit answer for text that came from an input of `kind`:
   *  "accept" (it fits: the new last good text), "revert" (typing past the end: undo the key),
   *  "mark" (a paste or delete that does not fit: keep it, mark the extra words). */
  function decide(kind, fits) {
    if (fits) return "accept";
    if (kind === "type" || kind === "other") return "revert";
    return "mark";
  }

  /** The words of `text` past `fitChars` (the longest word-boundary prefix that fits). */
  function overflow(text, fitChars) {
    const s = String(text || "");
    let n = Math.max(0, Math.min(s.length, Number(fitChars) || 0));
    // never split a word: back up to the start of the word fitChars lands in
    while (n > 0 && n < s.length && /\S/.test(s[n]) && /\S/.test(s[n - 1])) n--;
    const fit = s.slice(0, n), over = s.slice(n);
    const words = over.trim() ? over.trim().split(/\s+/).length : 0;
    return { fit, over, words, at: n };
  }

  /** "Over by 1 word" / "Over by 9 words". */
  function overLabel(words) {
    const n = Number(words) || 0;
    return n === 1 ? T("ws.over1", "Over by 1 word") : fmt(T("ws.overN", "Over by {n} words"), { n });
  }

  /** Cut the marked words: the text up to the fit, without trailing space or a dangling comma. */
  function cutToFit(text, fitChars) {
    return overflow(text, fitChars).fit.replace(/[\s,;:]+$/, "");
  }

  /** A line's name the person can find on the page: the engine's own label when it gives one
   *  ("Northwind Retail, bullet 2"), else "Stanbic Bank, line 3". */
  function lineName(bullet) {
    const b = bullet || {};
    if (String(b.label || "").trim()) return String(b.label).trim();
    const org = String(b.org || "").trim() || T("ws.thisSection", "This section");
    return fmt(T("ws.lineName", "{org}, line {n}"), { org, n: (Number(b.index) || 0) + 1 });
  }

  /** Apply's state. `over`: the bullets still over their lines (each {ref, org, index, words}).
   *  `problems`: what /api/session/apply_check named. Returns {blocked, note, reasons}. */
  function applyGate(over, problems) {
    const reasons = [];
    (over || []).forEach(b => {
      const n = Number(b.words) || 0;
      reasons.push(fmt(n === 1 ? T("ws.lineOver1", "{line} is over by 1 word.") : T("ws.lineOver", "{line} is over by {n} words."),
                       { line: lineName(b), n }));
    });
    (problems || []).forEach(p => reasons.push(problemText(p)));
    const n = (over || []).length + (problems || []).length;
    return {
      blocked: n > 0,
      note: n === 0 ? "" : (n === 1 ? T("ws.fix1", "Fix 1 line to apply") : fmt(T("ws.fixN", "Fix {n} lines to apply"), { n })),
      reasons,
    };
  }

  /** One problem from /apply_check as a sentence that names the line:
   *  {label: "Acme Corp, bullet 2", issue: "is over by 2 words"} -> "Acme Corp, bullet 2 is over by 2 words." */
  function problemText(p) {
    const label = String((p && p.label) || "").trim();
    let issue = String((p && p.issue) || "").trim();
    if (!label) return issue ? issue[0].toUpperCase() + issue.slice(1) + (/[.!?]$/.test(issue) ? "" : ".") : "";
    if (!issue) return label + ".";
    const joined = /^[a-z]/.test(issue) ? `${label} ${issue}` : `${label}: ${issue}`;
    return /[.!?]$/.test(joined) ? joined : joined + ".";
  }

  /** "Add a line": available only when the page has a free line to give. */
  function addLine(freeLines) {
    const free = Number(freeLines) || 0;
    return free >= 1 ? { disabled: false, reason: "" }
      : { disabled: true, reason: T("ws.pageFullLine", "Page is full. Hide or shorten a line to add one.") };
  }

  /** The "Add a section" menu: every section the layout lists that is not on the page yet, each
   *  greyed with its reason (the engine's own, or worked out from the facts). */
  function sectionMenu(sections, freeLines) {
    const free = Number(freeLines) || 0;
    return (sections || []).filter(s => s && !s.present).map(s => {
      const label = String(s.label || s.key || "");
      let reason = String(s.reason || "").trim();
      const templates = Array.isArray(s.templates) ? s.templates.filter(Boolean) : [];
      if (!reason && !s.allowed) reason = T("ws.noSection", "This template does not have it.");
      const need = Number(s.est_lines) || 0;
      if (!reason && s.allowed && need > free) {
        reason = fmt(T("ws.needsLines", "Needs about {n} lines. The page is full, so hide or shorten lines first."), { n: need });
      }
      return { key: s.key, label, disabled: !!reason || !s.allowed, reason,
               templates: !s.allowed ? templates : [] };
    });
  }

  /** The meter under the page. */
  function meter(fill, overCount) {
    if (overCount > 0) return { tone: "warn", text: T("ws.showingLast", "Showing your last one-page version while you fix this line.") };
    const free = Number(fill && fill.free_lines) || 0;
    if (free <= 0) return { tone: "ok", text: T("ws.pageFull", "One page, full") };
    // (2026-12-20, Kofi: "we will never create an incomplete page and call it a complete resume")
    // a page under the engine's fill goal (95 percent) is not finished: no tick, the plain fact
    const used = Number(fill && fill.used_pt) || 0, total = Number(fill && fill.total_pt) || 0;
    if (total > 0 && used / total < 0.95) {
      return { tone: "warn", text: fmt(T("ws.notFull", "Page not full yet: {n} lines free"), { n: free }) };
    }
    return { tone: "ok", text: free === 1 ? T("ws.free1", "One page, 1 line free") : fmt(T("ws.freeN", "One page, {n} lines free"), { n: free }) };
  }

  /** Point boxes [x, y, w, h] in PDF points to pixel rects on an image drawn `imgW` wide. */
  function boxesPx(lines, pageW, imgW) {
    const k = (Number(imgW) || 0) / (Number(pageW) || 1);
    return (lines || []).map(([x, y, w, h]) => ({ left: x * k, top: y * k, width: w * k, height: h * k }));
  }

  /** Sequence numbers for fit checks: only the newest request's answer counts. */
  function sequencer() {
    let n = 0;
    return { next: () => ++n, isLatest: (k) => k === n, get current() { return n; } };
  }

  /** The bullets that carry `term`, for "click a term, it lights up on the page". */
  function linesWithTerm(bullets, term) {
    const t = String(term || "").trim().toLowerCase();
    if (!t) return [];
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|[^a-z0-9])${esc}($|[^a-z0-9])`, "i");
    return (bullets || []).filter(b => re.test(String(b.text || ""))).map(b => b.ref);
  }

  /** What changed, per line on the page: the reworded and written bullets from the session's
   *  change list matched to the layout's bullets by their text. Each {ref, org, index, kind,
   *  before, after, why}. ``present`` names the job's terms on the page, to say why. */
  function changedLines(bullets, changes, present) {
    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const byText = new Map((bullets || []).map(b => [norm(b.text), b]));
    const out = [];
    const terms = (present || []).map(String);
    const has = (s, t) => linesWithTerm([{ ref: 1, text: s }], t).length > 0;
    const seen = new Set();
    const add = (b, kind, before, after) => {
      if (!b || seen.has(b.ref)) return;
      if (kind === "reworded" && before && norm(before) === norm(after)) return;   // put back as it was
      seen.add(b.ref);
      let why = kind === "written" ? T("ws.whyWritten", "Written from your material") : T("ws.whyReworded", "Reworded toward the job");
      if (kind === "reworded") {
        const gained = terms.filter(t => has(after, t) && !has(before, t));
        if (gained.length) why = fmt(T("ws.whyTerm", "Uses the job's \"{t}\""), { t: gained[0] });
      }
      out.push({ ref: b.ref, org: b.org, index: b.index, label: b.label || "", kind, before: before || "", after: after || "", why });
    };
    ((changes && changes.reworded) || []).forEach(r => add(byText.get(norm(r.after)), "reworded", r.before, r.after));
    ((changes && changes.written) || []).forEach(w => add(byText.get(norm(w.text)), "written", "", w.text));
    ((changes && changes.added_bullets) || []).forEach(r => add(byText.get(norm(r.after)), "written", "", r.after));
    const order = new Map((bullets || []).map((b, i) => [b.ref, i]));
    return out.sort((a, b) => order.get(a.ref) - order.get(b.ref));
  }

  const api = { setTranslator, fmt, inputKind, decide, overflow, overLabel, cutToFit, lineName, applyGate, problemText,
                addLine, sectionMenu, meter, boxesPx, sequencer, linesWithTerm, changedLines };
  root.SJGuard = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);

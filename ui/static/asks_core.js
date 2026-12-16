/* "Add to your resume" (2026-12-16, Kofi approved), its pure rules. For the app page (app.js and
 * resume_workspace.js) and node tests (tests/js/test_asks.js).
 *
 * After a build Maud asks two things only the person can answer: the job's skills they may have
 * used ("+ VS Code": a tap puts it on Skills) and the projects offer ("Build 2 projects"). The
 * engine keeps ONE state for them per resume (WebIntake.asks_dict, st.asks); the resume page's
 * panel, Maud's bubble, the Apply check and the chat all read it, so an answer given in one place
 * answers it everywhere. Nothing here opens the chat: only the person's "All questions" does.
 *
 *   openSkills(a)        the skills still asked, in order
 *   anyOpen(a)           a question is still open
 *   panel(a)             what the resume page's panel shows, or null (nothing open, or closed)
 *   bubble(a, ctx)       what Maud's bubble asks, or null; ctx: {here, chat, busy}
 *   pick(terms)          the two (or three short) skills the bubble names
 *   checkDue(a)          Apply shows the quick checks first (once per resume)
 *   orList(terms, or)    "VS Code or Bitbucket", "A, B or C"
 *   roomBeside(w)        the panel fits beside the page at this width of the page area
 */
(function (root) {
  "use strict";
  const skillsOf = (a) => (a && Array.isArray(a.skills) ? a.skills : []).filter((s) => s && String(s.term || "").trim());
  const openSkills = (a) => skillsOf(a).filter((s) => s.state === "open").map((s) => String(s.term));
  const addedSkills = (a) => skillsOf(a).filter((s) => s.state === "added").map((s) => String(s.term));
  const projectOpen = (a) => !!(a && a.project && a.project.state === "open" && a.project.token);
  const anyOpen = (a) => openSkills(a).length > 0 || projectOpen(a);

  // The panel: the skills block while a skill is still asked (the ones added stay in it, marked,
  // until the block is answered), the projects block while the offer is open.
  function panel(a) {
    if (!a || a.panel_closed || !anyOpen(a)) return null;
    const open = openSkills(a);
    return {
      skills: open.length ? skillsOf(a).filter((s) => s.state !== "declined").map((s) => ({ term: String(s.term), added: s.state === "added" })) : [],
      // "None of these" until one is added; then the same button says "Done"
      done: addedSkills(a).length > 0,
      project: projectOpen(a) ? a.project : null,
    };
  }

  // Two skills; a third when all three are short enough to sit on one row in the bubble.
  function pick(terms) {
    const t = (terms || []).map(String);
    const three = t.slice(0, 3);
    if (three.length === 3 && three.every((x) => x.length <= 12) && three.join("").length <= 26) return three;
    return t.slice(0, 2);
  }

  // Maud's bubble names ONE question, with its answers in it. Never on the resume page (the panel
  // is there), never over the open chat (it holds the same question), never over another line
  // Maud is saying (Autofill's, a build's, a nudge), and never after Not now.
  function bubble(a, ctx) {
    const c = ctx || {};
    if (!a || a.bubble_off || !anyOpen(a) || c.here || c.chat || c.busy) return null;
    const open = openSkills(a);
    if (open.length) return { kind: "skills", terms: pick(open) };
    return { kind: "project", label: String(a.project.label || ""), choice: String(a.project.choice || ""),
             ask: String(a.project.ask || "") };
  }

  const checkDue = (a) => !!a && !a.check_shown && anyOpen(a);

  function orList(terms, or) {
    const t = (terms || []).map(String).filter(Boolean);
    if (t.length < 2) return t[0] || "";
    return t.slice(0, -1).join(", ") + " " + (or || "or") + " " + t[t.length - 1];
  }

  // The page area's width: the panel (340 px, 300 px below 1240) beside a full page (816 px and the
  // stage's padding) or, without the room, the card above the page.
  const PAGE_W = 816;
  function roomBeside(w) {
    const n = Number(w) || 0;
    return n > 1240 ? n - 340 >= PAGE_W + 56 : n - 300 >= PAGE_W + 32;
  }

  const api = { openSkills, addedSkills, projectOpen, anyOpen, panel, pick, bubble, checkDue, orList, roomBeside };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AsksCore = api;
})(typeof window !== "undefined" ? window : globalThis);

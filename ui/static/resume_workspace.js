// The resume workspace: one editing screen (direction A, "Toolbar on top", approved 2026-12-07).
// A top bar, a row of labelled editing tools that is always in view (grey until a line is
// clicked), the REAL compiled page in the middle, and one panel on the right that opens on
// demand: Job words, Jobs and projects, or Versions. The page you edit is the PDF itself, drawn
// as a picture (GET /api/cv.png), with each bullet's lines laid over it as clickable boxes from
// the engine's layout (GET /api/session/layout, in PDF points). Clicking a line puts the cursor
// in it.
//
// Guardrails stop rule-breaking edits AS THEY HAPPEN (resume_guard.js has the rules):
//  - typing past the end of a line's space is undone at once, with "Line full. Shorten something
//    to add more." (aria-live polite); the page never breaks;
//  - a paste that is too long is kept whole, the words past the fit are marked, the fix bar offers
//    "Cut the marked words", and Apply waits ("Fix 1 line to apply") while the page shows the last
//    one-page version;
//  - Apply asks the engine first (GET /api/session/apply_check) and names any line that stops it;
//  - "Add a line" and "Add a section" stay visible, greyed, with the reason, never hidden.
// Everything acts through endpoints that exist: /api/session/fit (fast, saves nothing),
// /api/session/bullet (the final gate: it still refuses with edit_ok false), /api/session/shown,
// the line toolbar's /api/session/shorten and /rewrite (proposals, nothing saved: Keep goes
// through /bullet) and /line_hide and /line_move (change the page, keep one page),
// the keyword preview/apply/add routes, /api/sessions. When the engine has no layout route (an
// older engine: 404), nothing here runs and the builder works exactly as before.
//
// app.js hands this module what it needs through window.SJWsBridge (its api(), toast, views, the
// Apply run) and calls SJWorkspace.takesOver(st) / SJWorkspace.onState(st) from applyState.
(function () {
  "use strict";
  const G = window.SJGuard;
  const $ = (s, r) => (r || document).querySelector(s);
  const B = () => window.SJWsBridge || {};
  const T = (k, f) => (window.I18N ? I18N.t(k, f) : f);
  const fmt = (s, v) => (G ? G.fmt(s, v) : s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  if (G && G.setTranslator) G.setTranslator(T);

  const W = {
    available: null,      // null: not asked yet; false: the engine has no layout route
    mode: "edit",         // one screen: always editing
    st: null,             // the session state (applyState's)
    layout: null,         // GET /api/session/layout
    sel: null,            // the selected bullet's ref
    term: null,           // the key term lit up on the page
    panel: null,          // the right panel: null | "match" | "sections" | "versions"
    undo: [], redo: [],   // this visit's steps: {undo(), redo()} (text, hide, move, a job or project switch)
    replaying: false,     // an Undo / Redo is running: its own saves are not new steps
    drafts: {},           // ref -> {text, fit, words}: a line still over its space (kept, not saved)
    problems: [],         // what /apply_check named on the last Apply
    ed: null,             // the open edit box: {ref, anchor:{text, caret}, saved}
    saving: false,
    pngGen: 0,
    landed: "",           // the pdf the Ready view last landed on
    sid: "",              // the session the workspace last showed
    sessions: null,
    kw: null,             // the missing term's card: {term, p, busy, error}
    prop: null,           // a Rewrite / Shorten draft in the edit box: {ref, kind, before, draft, inBox}
    busy: null,           // a line action on its way: {ref, act}
    versions: null,       // GET /api/session/versions (this job's versions), null: ask again
    vBusy: false,
    cmp: null,            // a version laid over the page: {id, name, lines}
    zoom: null,           // the page's size in percent of a real sheet (816px); null: not sized yet
    tour: false,          // the first-run tour shows this page (tourShow): nothing on it is saved or sent
  };
  const seq = G ? G.sequencer() : { next: () => 0, isLatest: () => true };

  /* ------------------------------------------------------------------ engine calls */
  // Raw fetches, never app.js's api(): a POST there starts the chat's build feed, and a fit check
  // runs on every key.
  // Only words written for the person: never a status code or raw error text (app.js userErrorText).
  const plainError = (m) => (window.SJUserError ? window.SJUserError(m) : (m || "Something went wrong. Try again."));
  async function getJSON(url) {
    const r = await fetch(url, { headers: { Accept: "application/json" } });
    const json = /json/i.test(r.headers.get("content-type") || "");
    if (r.status === 404 && !json) { const e = new Error("no route"); e.noRoute = true; throw e; }
    const d = json ? await r.json() : {};
    if (!r.ok) { const e = new Error(plainError(d.error)); e.data = d; throw e; }
    return d;
  }
  async function postJSON(url, body) {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = /json/i.test(r.headers.get("content-type") || "");
    if (r.status === 404 && !json) { const e = new Error("no route"); e.noRoute = true; throw e; }
    const d = json ? await r.json() : {};
    if (!r.ok) { const e = new Error(plainError(d.error)); e.data = d; throw e; }
    return d;
  }

  // Asked once at start: does this engine draw the page for the workspace?
  async function detect() {
    if (W.available !== null) return W.available;
    try { await getJSON("/api/session/layout"); W.available = true; }
    catch (e) { W.available = !e.noRoute; }
    return W.available;
  }

  async function loadLayout() {
    let lay;
    try { lay = await getJSON("/api/session/layout"); }
    catch (e) { if (e.noRoute) W.available = false; return null; }
    if (!lay || lay.ok === false || !lay.page) return null;
    W.layout = lay;
    // A line saved elsewhere since (the old editor, the chat) is no longer a draft.
    Object.keys(W.drafts).forEach(ref => { if (!lay.bullets.some(b => b.ref === ref)) delete W.drafts[ref]; });
    return lay;
  }

  /* ------------------------------------------------------------------ the view */
  const view = () => $("#view-resume");
  const isOn = () => !!view() && view().classList.contains("is-active");
  const bullets = () => (W.layout && W.layout.bullets) || [];
  const bulletOf = (ref) => bullets().find(b => b.ref === ref) || null;
  const isEditable = (b) => !!b && b.editable !== false;
  // Everything on the page that is not a bullet (the layout's "fields"): names, employers,
  // titles, places, dates, the section headings, the contact links (typed as the full address over
  // the word the page prints), the summary, each skills line and the Interests line. Clicked and
  // typed over in place like a line, saved through /api/session/field, /date or /heading.
  const fields = () => (W.layout && W.layout.fields) || [];
  const fieldOf = (ref) => fields().find(f => f.ref === ref) || null;
  const isField = (ref) => /^[fdh]:/.test(String(ref || ""));
  const isBlock = (f) => !!(f && f.block);
  const itemOf = (ref) => bulletOf(ref) || fieldOf(ref);
  const nameOf = (b) => (b && isField(b.ref) ? b.label : G.lineName(b));
  const overList = () => Object.keys(W.drafts).map(ref => {
    const b = bulletOf(ref);
    return b ? { ref, org: b.org, index: b.index, label: b.label, words: W.drafts[ref].words } : null;
  }).filter(Boolean);

  async function open(mode) {
    if (!(await detect())) return false;
    const st = (B().state && B().state()) || W.st;
    if (st) W.st = st;
    if (!(await loadLayout())) return false;
    W.mode = "edit";
    if (window.Panel && Panel.isOpen && Panel.isOpen("cv")) Panel.close();
    B().showView && B().showView("resume");
    paint();
    return true;
  }

  function setMode() { W.mode = "edit"; }

  /* ------------------------------------------------------------------ the building state */
  // (2026-12-07, the owner) there is no full-page chat. While a resume has no page yet (the job is
  // being read, questions are being asked, the page is being written) this view shows a blank
  // sheet with ONE live line of what the Orb is doing; the conversation is the Orb's small chat.
  // Without the Orb (switched off, or the app in a browser) the same chat sits in the right panel.
  function build() {
    closeEditor(false);
    W.mode = "build"; W.panel = null; W.cmp = null; W.sel = null;
    B().showView && B().showView("resume");
    paint();
    return true;
  }
  const buildInfo = () => (B().buildInfo && B().buildInfo()) || {};
  function paintBuild() {
    const info = buildInfo();
    $("#rwRole").textContent = info.role || (info.agent ? T("agent.kicker", "Maud") : T("ws.newResume", "New resume"));
    $("#rwCo").textContent = info.company || ""; $("#rwCo").hidden = !info.company;
    paintRibbon();
    paintPanel();
    paintBuildLine();
  }
  function paintBuildLine() {
    const host = $("#rwBuild");
    if (!host) return;
    const info = buildInfo();
    // the Orb switched on or off under it: the chat moves between his small chat and the panel
    if ((view().dataset.panel || "") !== (info.mini ? "" : "chat")) paintPanel();
    host.hidden = false;
    // one short line: the build's own step, or that a question waits (its words are in the chat)
    const text = info.agent ? T("ws.buildAgent", "Paste a job in the chat and I will write your resume here.")
      : info.line || (info.ask ? T("ws.buildAsk", "One question before I write it. Answer in the chat.") : T("ws.buildWait", "Your resume will appear here."));
    const line = $("#rwBuildLine");
    const spin = info.busy && !info.agent;
    const html = (spin ? ICON.spin : "") + `<span>${esc(text)}</span>`;
    if (line.dataset.k !== html) { line.dataset.k = html; line.innerHTML = html; }
    line.classList.toggle("is-busy", !!spin);
    view().dataset.agent = info.agent ? "1" : "";
    // a question waits and the small chat is shut: one button opens it (docked, it is already there)
    $("#rwBuildAnswer").hidden = !(info.ask && !info.busy && info.mini && !info.miniOpen);
    // docked, the chat has its own upload button
    $("#rwBuildUpload").hidden = !!info.agent || !info.mini;
  }
  /** The chat changed (a new line, a step of the build): the building page's line follows it. */
  function buildTick() { if (W.mode === "build" && isOn()) paintBuildLine(); }
  /** Without the Orb: the chat in the right panel, with words to start from. */
  function chatPanel(draft) {
    if (W.mode !== "build" && W.panel !== "chat") { if (W.cmp) W.cmp = null; W.panel = "chat"; paintBar(); paintRibbon(); paintPanel(); }
    B().chatFocus && B().chatFocus(draft || "");
  }

  function paint() {
    const v = view();
    if (!v) return;
    v.dataset.mode = W.mode === "build" ? "build" : "edit";
    if (W.mode === "build") { paintBuild(); return; }
    const bh = $("#rwBuild"); if (bh) bh.hidden = true;
    v.dataset.agent = "";
    paintBar();
    paintRibbon();
    paintPanel();
    applyZoom();
    paintPage();
    paintMeter();
    // the selected line's note follows the page (its "Before:" can change under it)
    if (W.sel) showTools();
  }

  /* ------------------------------------------------------------------ top bar */
  function paintBar() {
    const st = W.st || {};
    const role = String(st.role || "").trim(), co = String(st.company || "").trim();
    $("#rwRole").textContent = role || T("ws.yourResume", "Your resume");
    const sub = role ? co : (co || String(st.template_label || ""));
    $("#rwCo").textContent = sub;
    $("#rwCo").hidden = !sub;
    const dl = $("#rwDownload");
    if (st.pdf) { dl.href = st.pdf; dl.hidden = !!st.blocked_finalize; } else dl.hidden = true;
    const vb = $("#rwVersions");
    if (vb) vb.setAttribute("aria-pressed", W.panel === "versions" && !W.cmp ? "true" : "false");
    paintApply();
  }

  function paintApply() {
    const btn = $("#rwApply"), note = $("#rwApplyNote");
    const can = !!(B().applyAvailable && B().applyAvailable(W.st || {}));
    btn.hidden = !can;
    const gate = G.applyGate(overList(), W.problems);
    note.hidden = !can || !gate.blocked;
    note.textContent = gate.note;
    btn.setAttribute("aria-disabled", gate.blocked || (B().applyBusy && B().applyBusy()) ? "true" : "false");
    btn.dataset.why = gate.blocked ? gate.reasons.join(" ") : "";
    $("#rwApplyWhyText").textContent = btn.dataset.why;
    if (!gate.blocked) $("#rwApplyWhy").hidden = true;   // fixed: the note that named it goes too
  }

  /* ------------------------------------------------------------------ the page */
  function pngUrl() {
    const lay = W.layout;
    if (!lay || !lay.png) return "";
    if (W.tour) return lay.png;              // the tour's picture, loaded ahead at the size it asked for
    // sharp at the size it is drawn: ask for more dots on a large or dense screen
    const img = $("#rwImg");
    const cssW = (img && img.parentElement && img.parentElement.clientWidth) || 900;
    const want = cssW * (window.devicePixelRatio || 1) / ((lay.page.w_pt || 612) / 72);
    const dpi = want > 220 ? 288 : want > 150 ? 216 : 144;
    let u = lay.png.replace(/([?&])dpi=\d+/, `$1dpi=${dpi}`);
    if (!/[?&]dpi=/.test(u)) u += (u.includes("?") ? "&" : "?") + "dpi=" + dpi;
    return u;
  }

  function paintPage() {
    const img = $("#rwImg");
    const url = pngUrl();
    if (url && img.dataset.src !== url) {
      // the new picture replaces the old one only once it has loaded: the page never flashes empty
      const gen = ++W.pngGen;
      const pre = new Image();
      pre.onload = () => { if (gen !== W.pngGen) return; img.src = url; img.dataset.src = url; img.hidden = false; placeBoxes(); };
      pre.onerror = () => { if (gen === W.pngGen) toast(T("ws.pageFail", "Your resume preview didn't load. Try again.")); };
      pre.src = url;
    }
    img.alt = T("ws.pageAlt", "Your resume, page 1, exactly as it will be sent");
    paintBoxes();
  }

  function changed() {
    const st = W.st || {};
    return G.changedLines(bullets(), st.changes || {}, (st.coverage && st.coverage.present) || []);
  }

  function paintBoxes() {
    const host = $("#rwBoxes");
    if (!host) return;
    host.hidden = false;
    // comparing with a version: the lines that differ are marked, not this build's changes
    const ch = new Map(W.cmp ? [] : changed().map(c => [c.ref, c]));
    const cmp = new Set(W.cmp ? W.cmp.lines.map(l => l.ref).filter(Boolean) : []);
    const lit = new Set(W.term ? G.linesWithTerm(bullets(), W.term) : []);
    // only the lines the engine can edit get a box (editable:false lines stay plain page)
    host.innerHTML = bullets().filter(isEditable).map(b => {
      const c = ch.get(b.ref);
      const cls = ["rw-line", c ? "is-" + c.kind : "", cmp.has(b.ref) ? "is-cmp" : "", W.sel === b.ref ? "is-sel" : "",
                   W.drafts[b.ref] ? "is-over" : "", lit.has(b.ref) ? "is-term" : ""].filter(Boolean).join(" ");
      const name = G.lineName(b);
      return `<div class="${cls}" data-ref="${esc(b.ref)}" role="button" tabindex="0" aria-pressed="${W.sel === b.ref}"`
        + ` aria-label="${esc(name + ". " + b.text)}">`
        + `<span class="rw-mark" aria-hidden="true"></span>`
        + b.lines.map(() => `<span class="rw-lbox" aria-hidden="true"></span>`).join("") + `</div>`;
    }).join("") + (W.cmp ? "" : fields().map(f => `<div class="rw-line is-field${W.sel === f.ref ? " is-sel" : ""}" data-ref="${esc(f.ref)}"`
        + ` role="button" tabindex="0" aria-pressed="${W.sel === f.ref}" aria-label="${esc(f.label + ". " + f.text)}">`
        + f.lines.map(() => `<span class="rw-lbox" aria-hidden="true"></span>`).join("") + `</div>`).join(""));
    placeBoxes();
  }

  // The page's size is a percent of a real sheet (816px wide). It starts as large as shows the
  // whole page (never under 100%, never wider than its column); the - and + step through ZOOMS and
  // the percent itself fits the whole page. Everything over the page is placed from the
  // picture's own width (scale(), G.boxesPx), so the line boxes stay on the words at any size.
  const PAGE_W = 816, ZOOMS = [50, 67, 80, 90, 100, 110, 125, 150, 175, 200];
  function fitPct(kind) {
    const stage = $("#rwStage");
    if (!stage || !stage.clientWidth) return 100;
    const cs = getComputedStyle(stage);
    const h = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 2;
    const w = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 2;
    const pg = (W.layout && W.layout.page) || {};
    const ratio = (pg.w_pt || 612) / (pg.h_pt || 792);
    const px = kind === "page" ? Math.min(w, h * ratio) : w;
    return Math.max(30, Math.floor(px / PAGE_W * 100));
  }
  function applyZoom() {
    const page = $("#rwPage"), stage = $("#rwStage");
    if (!page || !stage) return;
    if (W.zoom == null) {
      if (!stage.clientWidth) return;
      W.zoom = Math.min(fitPct("width"), Math.max(100, Math.min(150, fitPct("page"))));
    }
    page.style.width = Math.round(PAGE_W * W.zoom / 100) + "px";
    const lbl = $("#rwZoomPct");
    if (lbl) lbl.textContent = W.zoom + "%";
    view().dataset.zoom = String(W.zoom);
  }
  function setZoom(z) {
    W.zoom = Math.max(30, Math.min(300, Math.round(z)));
    applyZoom();
    paintPage();
    placeBoxes();
  }
  function stepZoom(dir) {
    const z = W.zoom || 100;
    const next = dir > 0 ? ZOOMS.find(x => x > z) : [...ZOOMS].reverse().find(x => x < z);
    if (next) setZoom(next);
  }

  function scale() {
    const img = $("#rwImg");
    if (!img || !W.layout || !img.clientWidth) return 0;
    return img.clientWidth / (W.layout.page.w_pt || 612);
  }

  // Each bullet is one clickable box over its lines (their union); the line boxes inside it are
  // drawn relative to it, so focus, hover and the change bar sit exactly on the words.
  function placeBoxes() {
    const k = scale();
    if (!k) return;
    const lay = W.layout, imgW = $("#rwImg").clientWidth;
    document.querySelectorAll("#rwBoxes .rw-line").forEach(el => {
      const b = itemOf(el.dataset.ref);
      if (!b) return;
      const px = G.boxesPx(b.lines, lay.page.w_pt, imgW);
      if (!px.length) return;
      const pad = 3;
      const L = Math.min(...px.map(r => r.left)) - pad, Tp = Math.min(...px.map(r => r.top)) - 1;
      const R = Math.max(...px.map(r => r.left + r.width)) + pad, Bt = Math.max(...px.map(r => r.top + r.height)) + 1;
      Object.assign(el.style, { left: L + "px", top: Tp + "px", width: (R - L) + "px", height: (Bt - Tp) + "px" });
      const spans = el.querySelectorAll(".rw-lbox");
      px.forEach((r, i) => {
        const sp = spans[i];
        if (!sp) return;
        Object.assign(sp.style, { left: (r.left - pad - L) + "px", top: (r.top - 1 - Tp) + "px",
                                  width: (r.width + 2 * pad) + "px", height: (r.height + 2) + "px" });
      });
      const mark = el.querySelector(".rw-mark");
      if (mark) Object.assign(mark.style, { left: (-11 * k) + "px", top: "1px", height: (Bt - Tp - 2) + "px" });
    });
    if (W.ed) placeEditor();
    if (W.sel && !$("#rwTools").hidden) placeTools();
  }

  function paintMeter() {
    const m = $("#rwMeter");
    m.hidden = false;
    paintLegend();
    const r = G.meter((W.layout && W.layout.fill) || {}, overList().length);
    m.dataset.tone = r.tone;
    m.innerHTML = (r.tone === "warn" ? ICON.warn : ICON.check) + `<span>${esc(W.saving ? T("ws.updating", "Updating the page") : r.text)}</span>`
      + (overList().length && !W.saving ? `<button type="button" class="rw-tool is-main rw-meter-fix" data-fix="meter"`
        + (W.busy && W.busy.act === "fit" ? ' aria-busy="true"' : "") + `>${esc(T("ws.shortenFit", "Shorten to fit"))}</button>` : "");
  }

  /* ------------------------------------------------------------------ Ready view */
  function keyTerms(st) {
    const cov = (st && st.coverage) || {};
    const present = cov.present || [], missing = [...(cov.missing_supported || []), ...(cov.missing || [])];
    return { present, missing, total: Number(cov.terms) || present.length + missing.length };
  }

  // The marks in the page's margin, named once under the page. A click steps through them.
  function paintLegend() {
    const el = $("#rwLegend");
    if (!el) return;
    const n = W.cmp ? 0 : changed().length;
    el.hidden = !n;
    if (!n) return;
    el.innerHTML = `<span class="rw-legend-m" aria-hidden="true"></span><span>${esc(T("ws.legend", "Reworded for this job"))}</span>`
      + `<span class="rw-legend-n">${n}</span>`;
  }
  function nextChanged() {
    const ch = changed();
    if (!ch.length) return;
    const at = ch.findIndex(c => c.ref === W.sel);
    select(ch[(at + 1) % ch.length].ref);
  }

  /* ------------------------------------------------------------------ the tools row */
  const SECTION_LABEL = { experience: "Experience", projects: "Projects", skills: "Skills", education: "Education",
                          extracurricular: "Activities", interests: "Interests", summary: "Summary" };
  function sectionLabel(key) {
    const s = ((W.layout && W.layout.sections) || []).find(x => x.key === key);
    return (s && s.label) || T("ws.sec." + key, SECTION_LABEL[key] || key);
  }
  function choiceFor(org) {
    const items = ((W.st && W.st.choices) || {}).items || [];
    return items.find(i => String(i.label || "").trim().toLowerCase() === String(org || "").trim().toLowerCase()) || null;
  }

  // The row of tools above the page. Every tool is a word with its icon; the line tools are grey
  // until a line is clicked, and say so on hover and on focus.
  function paintRibbon() {
    const host = $("#rwRibbon");
    if (!host) return;
    const b = W.cmp ? null : bulletOf(W.sel);
    const fld = W.cmp ? null : fieldOf(W.sel);
    const building = W.mode === "build" ? T("ws.buildFirst", "Your resume is being written.") : "";
    const none = W.cmp ? T("ws.cmpFirst", "Go back from the comparison first.")
      : fld ? T("ws.bulletsOnly", "This tool works on bullet lines.") : T("ws.clickLine", "Click a line first.");
    const group = b ? entryLines(b) : [], at = b ? group.findIndex(x => x.ref === b.ref) : -1;
    const tool = (act, icon, label, o = {}) => {
      const busy = W.busy && W.busy.act === act;
      const why = building || o.why || "";
      return `<button type="button" class="rw-rt${o.ai ? " is-ai" : ""}${o.live ? " is-live" : ""}" data-act="${act}"`
        + (why ? ` aria-disabled="true" data-why="${esc(why)}"` : "")
        + (o.pressed != null ? ` aria-pressed="${o.pressed}"` : "")
        + (o.menu ? ` aria-haspopup="true" data-menu-btn` : "")
        + (busy ? ` aria-busy="true"` : "") + `>${busy ? ICON.spin : icon}<span>${esc(label)}</span></button>`;
    };
    const sep = `<span class="rw-rsep" aria-hidden="true"></span>`;
    const line = (w) => (b ? (w || "") : none);
    const P = W.prop;
    const kt = keyTerms(W.st || {});
    let html = tool("undo", ICON.undo, T("ws.undo", "Undo"), { why: W.undo.length ? "" : T("ws.noUndo", "Nothing to undo yet.") })
      + tool("redo", ICON.redo, T("ws.redo", "Redo"), { why: W.redo.length ? "" : T("ws.noRedo", "Nothing to redo.") })
      + sep
      + tool("edit", ICON.pen, T("ws.editText", "Edit text"), { why: fld ? "" : line() })
      + tool("rewrite", ICON.spark, T("ws.rewrite", "Rewrite"), { why: line(), ai: true, live: !!(P && P.kind === "rewrite") })
      + tool("shorten", ICON.short, T("ws.shorten", "Shorten"), { why: line(), ai: true, live: !!(P && P.kind === "shorten") })
      + sep
      + tool("up", ICON.up, T("ws.moveUp", "Move up"), { why: line(at <= 0 ? T("ws.firstLine", "Already the first line here.") : "") })
      + tool("down", ICON.down, T("ws.moveDown", "Move down"), { why: line(at >= group.length - 1 ? T("ws.lastLine", "Already the last line here.") : "") })
      + tool("hide", ICON.eye, T("ws.hide", "Hide"),
             { why: line(group.length <= 1 ? T("ws.onlyLine", "This is the only line here. Switch the whole entry off in Jobs and projects.") : "") })
      + sep
      + tool("addline", ICON.plus, T("ws.addLineT", "Add line"), { menu: true, why: W.cmp ? none : "" })
      + tool("sections", ICON.list, T("ws.jobsProjects", "Jobs and projects"), { pressed: W.panel === "sections" && !W.cmp });
    if (kt.total) {
      const seg = kt.total <= 14
        ? Array.from({ length: kt.total }, (_, i) => `<i${i < kt.present.length ? ' class="is-on"' : ""}></i>`).join("")
        : `<i class="is-bar"><b style="width:${Math.round(kt.present.length / kt.total * 100)}%"></b></i>`;
      html += `<span class="rw-rgap"></span><button type="button" class="rw-rmatch" data-act="match" aria-pressed="${W.panel === "match" && !W.cmp}">`
        + `<span class="rw-segs" aria-hidden="true">${seg}</span><span>${esc(T("ws.jobWords", "Job words"))}</span>`
        + `<b>${esc(fmt(T("ws.nOfM", "{n} of {m}"), { n: kt.present.length, m: kt.total }))}</b></button>`;
    }
    host.innerHTML = html;
  }
  // callers from before the tools row: the row and the panel follow the selection
  function paintLeft() { paintRibbon(); paintPanel(); }
  function paintRight() { paintPanel(); }

  /* ------------------------------------------------------------------ the right panel */
  function setPanel(name) {
    if (W.cmp) { W.cmp = null; paintBoxes(); }
    W.panel = W.panel === name ? null : name;
    if (W.panel !== "match") { W.kw = null; if (W.term) { W.term = null; paintBoxes(); } }
    paintBar(); paintRibbon(); paintPanel();
    $("#rwRight .rw-ph-x")?.focus({ preventScroll: true });
  }
  function paintPanel() {
    const host = $("#rwRight");
    if (!host) return;
    // building without the Orb's small chat: the chat itself is the panel
    const name = W.mode === "build" ? (buildInfo().mini ? null : "chat") : W.cmp ? "cmp"
      : W.panel || (askData() && askRoom() ? "asks" : null);
    paintAskBand(name);
    host.hidden = !name;
    view().dataset.panel = name || "";
    // the chat is one DOM node that app.js owns: it goes home before this panel is repainted
    if (name !== "chat" && B().chatDock) B().chatDock(null);
    if (!name) { host.innerHTML = ""; return; }
    if (name === "chat") {
      const want = W.mode === "build" ? "build" : "edit";
      if (host.dataset.chat !== want || !host.querySelector("[data-chat-host]")) {
        host.dataset.chat = want;
        host.setAttribute("aria-label", T("ws.chat", "Chat"));
        host.innerHTML = `<div class="rw-ph"><h2 class="rw-ph-t">${esc(T("ws.chat", "Chat"))}</h2>`
          + (want === "edit" ? `<button type="button" class="rw-ph-x" data-panel-close aria-label="${esc(T("ws.close", "Close"))}">${ICON.x}</button>` : "")
          + `</div><div class="rw-chat-host" data-chat-host></div>`;
      }
      if (B().chatDock) B().chatDock(host.querySelector("[data-chat-host]"));
      return;
    }
    delete host.dataset.chat;
    if (name === "asks") {
      host.setAttribute("aria-label", T("asks.title", "Add to your resume"));
      host.innerHTML = askHead("rwAskH") + `<div class="rw-pb rw-asks">${askHTML(askData())}</div>`;
      return;
    }
    const title = { match: T("ws.jobWords", "Job words"), sections: T("ws.jobsProjects", "Jobs and projects"),
                    versions: T("ws.versions", "Versions"), cmp: T("ws.versions", "Versions") }[name];
    host.setAttribute("aria-label", title);
    const body = name === "cmp" ? compareHTML() : name === "match" ? matchHTML()
      : name === "sections" ? sectionsHTML() + savedPane() + footHTML() : versionsHTML();
    const keep = host.querySelector(".rw-pb");
    const top = keep ? keep.scrollTop : 0;
    host.innerHTML = `<div class="rw-ph"><h2 class="rw-ph-t">${esc(title)}</h2>`
      + `<button type="button" class="rw-ph-x" data-panel-close aria-label="${esc(T("ws.close", "Close"))}">${ICON.x}</button></div>`
      + `<div class="rw-pb">${body}</div>`;
    host.querySelector(".rw-pb").scrollTop = top;
    if (name === "versions" && W.versions === null) loadVersions();
  }

  /* ------------------------------------------------------------------ "Add to your resume" (2026-12-16)
     Maud's questions after a build (ui/static/asks_core.js; one state in the engine, st.asks): the
     job's skills the person may have used, each a "+ X" chip that puts it on Skills, and the
     projects offer. Beside the page when there is room (the right panel's own place, while no other
     panel is open), else a card above the page. Answered items leave; the panel closes when nothing
     is left, and its x closes it for this resume. The same questions stay in the chat. */
  const AC = () => window.AsksCore || null;
  const ASK_PICKS = new Set();          // the panel's ticks (lower case), until Add
  function askData() {
    const C = AC();
    return C && W.mode !== "build" && !W.tour ? C.panel(B().asks ? B().asks() : null) : null;
  }
  // the panel fits beside a full page; without the room the card goes above the page
  function askRoom() {
    const body = $("#view-resume .rw-body"), C = AC();
    return !body || !C || !body.clientWidth || C.roomBeside(body.clientWidth);
  }
  function askHead(id) {
    return `<div class="rw-ph"><h2 class="rw-ph-t" id="${id}">${esc(T("asks.title", "Add to your resume"))}</h2>`
      + `<button type="button" class="rw-ph-x" data-ask-op="panel_close" aria-label="${esc(T("ws.close", "Close"))}">${ICON.x}</button></div>`;
  }
  function askHTML(d) {
    if (!d) return "";
    const busy = (t) => !!(B().asksBusy && B().asksBusy(t));
    let html = "";
    if (d.skills.length) {
      // (2026-12-21, Kofi) a tick list, as in the chat: tick the ones you have used, one Add
      const open = d.skills.filter((s) => !s.added).map((s) => s.term);
      const picked = open.filter((t) => ASK_PICKS.has(String(t).toLowerCase()));
      const adding = open.some((t) => busy(t));
      const chips = d.skills.map((s) => s.added
        ? `<span class="rw-chip is-have">${ICON.check}${esc(s.term)}</span>`
        : `<button type="button" class="rw-chip rw-tick${ASK_PICKS.has(String(s.term).toLowerCase()) ? " is-on" : ""}" data-ask-tick="${esc(s.term)}"`
          + ` aria-pressed="${ASK_PICKS.has(String(s.term).toLowerCase()) ? "true" : "false"}"${adding ? " disabled" : ""}>${esc(s.term)}</button>`).join("");
      const act = adding
        ? `<button type="button" class="btn btn-primary btn-sm" disabled aria-busy="true">${ICON.spin}${esc(T("kw.adding", "Adding"))}</button>`
        : picked.length
          ? `<button type="button" class="btn btn-primary btn-sm" data-ask-addmany>${esc(picked.length === 1 ? T("kw.addOne", "Add 1 skill") : T("kw.addMany", "Add {n} skills").replace("{n}", picked.length))}</button>`
          : `<button type="button" class="btn btn-ghost btn-sm" data-ask-op="skills_done">${esc(d.done ? T("asks.done", "Done") : T("asks.none", "None of these"))}</button>`;
      html += `<div class="rw-kw rw-ask" data-ask="skills"><p class="rw-kw-d">${esc(T("asks.skillsLine", "Have you used any of these? Tick the ones you have, then press Add."))}</p>`
        + `<div class="rw-chips">${chips}</div>`
        + `<div class="rw-kw-a">${act}</div></div>`;
    }
    if (d.project) {
      // a skill's name never breaks across lines ("VS / Code")
      let said = String(d.project.text || "");
      const all = ((B().asks && B().asks()) || {}).skills || d.skills;
      all.forEach((s) => { if (/\s/.test(String(s.term || ""))) said = said.split(s.term).join(s.term.replace(/\s+/g, "\u00a0")); });
      html += `<div class="rw-kw rw-ask" data-ask="project"><p class="rw-kw-d">${esc(said)}</p>`
        + `<div class="rw-kw-a"><button type="button" class="btn btn-primary btn-sm" data-ask-proj="${esc(d.project.choice)}">${esc(d.project.label)}</button>`
        + `<button type="button" class="btn btn-ghost btn-sm" data-ask-proj="decline">${esc(T("asks.noThanks", "No thanks"))}</button></div></div>`;
    }
    return html;
  }
  // the card above the page (no room beside it), or nothing
  function paintAskBand(panelName) {
    const band = $("#rwAskBand");
    if (!band) return;
    const d = panelName === "asks" ? null : askData();
    const show = !!d && !askRoom();
    band.hidden = !show;
    if (!show) { if (band.innerHTML) band.innerHTML = ""; delete band.dataset.k; return; }
    const two = d.skills.length && d.project;
    const html = askHead("rwAskBandH") + `<div class="rw-askband-b${two ? " is-two" : ""}">${askHTML(d)}</div>`;
    if (band.dataset.k !== html) { band.dataset.k = html; band.innerHTML = html; }
  }
  // the questions changed (an answer anywhere, a new resume): the panel or the card follows
  function asksPaint() {
    if (!isOn() || W.mode === "build") return;
    const page = $("#rwPage"), stage = $("#rwStage");
    paintPanel();
    // the panel took room from the page: a page now wider than the stage fits its width again
    if (page && stage && stage.clientWidth) {
      const cs = getComputedStyle(stage);
      const inner = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (page.offsetWidth > inner + 1) setZoom(fitPct("width"));
    }
  }
  async function askClick(t) {
    const tick = t.closest("[data-ask-tick]");
    if (tick) {
      if (tick.disabled) return true;
      const k = String(tick.dataset.askTick).toLowerCase();
      if (ASK_PICKS.has(k)) ASK_PICKS.delete(k); else ASK_PICKS.add(k);
      asksPaint();
      return true;
    }
    if (t.closest("[data-ask-addmany]")) {
      const open = (((B().asks && B().asks()) || {}).skills || []).filter((s) => s.state === "open").map((s) => String(s.term));
      const terms = open.filter((x) => ASK_PICKS.has(x.toLowerCase()));
      const declined = open.filter((x) => !ASK_PICKS.has(x.toLowerCase()));
      ASK_PICKS.clear();
      if (terms.length && B().asksAddMany) { const done = B().asksAddMany(terms, declined); asksPaint(); await done; asksPaint(); }
      return true;
    }
    const add = t.closest("[data-ask-add]");
    if (add) { if (!add.disabled && B().asksAdd) B().asksAdd(add.dataset.askAdd); return true; }
    const op = t.closest("[data-ask-op]");
    if (op) { if (B().asksOp) B().asksOp(op.dataset.askOp); return true; }
    const pj = t.closest("[data-ask-proj]");
    if (pj) {
      if (pj.getAttribute("aria-disabled") === "true" || !B().asksProject) return true;
      pj.closest(".rw-kw-a")?.querySelectorAll("button").forEach((b) => b.setAttribute("aria-disabled", "true"));
      pj.setAttribute("aria-busy", "true");
      await B().asksProject(pj.dataset.askProj);
      asksPaint();
      return true;
    }
    return false;
  }

  // Jobs and projects: one row per job or project with its switch (off ones stay listed, so the
  // same switch brings them back), then what is not on this resume, then the template.
  function sectionsHTML() {
    const st = W.st || {};
    const order = (st.template_sections && st.template_sections.length ? st.template_sections : ["experience", "projects", "skills", "education"]);
    const offKind = { projects: "project", experience: "role" };
    const offOf = (key) => (((st.choices || {}).items) || []).filter(i => i.kind === offKind[key] && !i.shown);
    const sw = (c, name, on) => `<button type="button" class="rw-sw" role="switch" aria-checked="${on ? "true" : "false"}" data-show="${esc(c.id)}"`
      + ` aria-label="${esc(fmt(T("ws.showOrg", "Show {org} on this resume"), { org: name }))}"><span class="rw-sw-k"></span></button>`;
    let html = "";
    order.forEach(key => {
      const inSec = bullets().filter(b => b.section === key);
      const orgs = [];
      inSec.forEach(b => { if (!orgs.includes(b.org)) orgs.push(b.org); });
      const on = orgs.map(org => ({ org, c: choiceFor(org), rows: inSec.filter(b => b.org === org) })).filter(o => o.c);
      const off = offOf(key);
      if (!on.length && !off.length) return;
      html += `<div class="rw-sec">${esc(sectionLabel(key))}</div>`
        + on.map(o => `<div class="rw-org-row"><button type="button" class="rw-org-b" data-ref="${esc((o.rows.find(isEditable) || o.rows[0]).ref)}">`
            + `<span class="rw-org">${esc(o.org || sectionLabel(key))}</span>`
            + `<span class="rw-count">${esc(o.rows.length === 1 ? T("ws.lines1", "1 line") : fmt(T("ws.linesN", "{n} lines"), { n: o.rows.length }))}</span></button>`
            + sw(o.c, o.org, o.c.shown) + `</div>`).join("")
        + off.map(c => `<div class="rw-org-row is-off"><span class="rw-org-b"><span class="rw-org">${esc(String(c.label || ""))}</span>`
            + `<span class="rw-count">${esc(T("ws.off", "Off"))}</span></span>${sw(c, String(c.label || ""), false)}</div>`).join("");
    });
    html += `<button type="button" class="rw-add rw-add-sec" id="rwAddSec" aria-haspopup="true" aria-expanded="false" data-menu-btn>${ICON.plus}<span>${esc(T("ws.addSection", "Add a section"))}</span></button>`;
    return html;
  }

  function footHTML() {
    const st = W.st || {};
    return `<div class="rw-foot">`
      + (st.template_label ? `<div class="rw-foot-row"><span class="rw-foot-l">${esc(T("ws.template", "Template"))}</span>`
        + `<span class="rw-foot-v">${esc(st.template_label)}</span><button type="button" class="rw-link" id="rwTplChange">${esc(T("ws.change", "Change"))}</button></div>` : "")
      + `</div>`;
  }

  function savedHTML() {
    const st = W.st || {};
    const bp = st.better_project;
    let html = "";
    if (bp) {
      const why = [bp.terms && bp.terms.length ? fmt(T("ws.betterCovers", "Covers {terms}."), { terms: bp.terms.join(", ") }) : "",
                   bp.replaces ? fmt(T("ws.betterReplaces", "Would replace {name}."), { name: bp.replaces }) : ""].filter(Boolean).join(" ");
      html += `<div class="rw-sec rw-sec-top">${esc(T("ws.betterH", "Better project for this job"))}</div>`
        + `<div class="rw-best"><div class="rw-best-h">${esc(bp.name)}</div>`
        + (why ? `<div class="rw-best-s">${esc(why)}</div>` : "")
        + `<div class="rw-best-a"><button type="button" class="btn btn-ghost btn-sm" data-better="swap">`
        + `${esc(bp.action === "swap" ? T("ws.swapIn", "Swap it in") : T("ws.kwAdd", "Add it"))}</button>`
        + `<button type="button" class="rw-link" data-better="keep">${esc(bp.action === "swap" ? T("ws.keepMine", "Keep mine") : T("ws.notNow", "Not now"))}</button></div></div>`;
    }
    // Not on this resume: the roles and projects left off, and what the one-page fit cut
    const items = ((st.choices || {}).items || []).filter(i => !i.shown);
    const cuts = (st.trims || []).filter(t => ["bullet", "sentence", "project", "role"].includes(t.kind) && t.text);
    const rows = items.map(i => `<li class="rw-item"><div class="rw-item-t"><div class="rw-item-h is-wrap">${esc(i.label)}</div>`
        + `<div class="rw-item-s">${esc(i.why || (i.kind === "project" ? T("ws.kindProject", "Project") : T("ws.kindRole", "Role")))}</div></div>`
        + `<button type="button" class="rw-link" data-show-on="${esc(i.id)}">${esc(T("ws.add", "Add"))}</button></li>`)
      .concat(((W.layout && W.layout.hidden) || []).map(h => `<li class="rw-item"><div class="rw-item-t">`
        + `<div class="rw-item-h is-wrap">${esc(h.text)}</div>`
        + `<div class="rw-item-s">${esc(fmt(T("ws.hiddenFrom", "A line from {org}"), { org: h.label || h.org || "" }))}</div></div>`
        + `<button type="button" class="rw-link" data-unhide="${esc(h.ref)}">${esc(T("ws.add", "Add"))}</button></li>`))
      .concat(cuts.map(t => `<li class="rw-item"><div class="rw-item-t"><div class="rw-item-h is-wrap">${esc(t.text)}</div>`
        + (t.label ? `<div class="rw-item-s">${esc(t.label)}</div>` : "") + `</div>`
        + `<button type="button" class="rw-link" data-putback="${esc(t.id)}">${esc(T("ws.add", "Add"))}</button></li>`));
    html += `<div class="rw-sec${bp ? "" : " rw-sec-top"}">${esc(T("ws.notOn", "Not on this resume"))}</div>`
      + (rows.length ? "" : `<p class="rw-empty">${esc(T("ws.savedEmpty", "Everything you saved for this kind of role is on this resume."))}</p>`)
      + `<ul class="rw-list rw-list-saved">${rows.join("")}`
      + `<li class="rw-item"><div class="rw-item-t"><div class="rw-item-h is-wrap">${esc(T("ws.uploadDoc", "Upload a certificate or transcript"))}</div></div>`
      + `<button type="button" class="rw-link" data-upload="1">${esc(T("ws.upload", "Upload"))}</button></li></ul>`;
    return html;
  }

  /* ------------------------------------------------------------------ versions */
  function vName(v) {
    if (!v) return "";
    if (v.kind === "orb") return T("ws.vOrb", "Tailored by Maud");
    if (v.kind === "base") return T("ws.vBase", "Your original resume");
    if (v.kind === "template") return v.label ? fmt(T("ws.vTemplate", "Template: {name}"), { name: v.label }) : T("ws.vTemplateNew", "New template");
    return T("ws.vEdits", "Your edits");
  }
  function vWhen(at) {
    const d = new Date(Number(at || 0) * 1000);
    if (!at || isNaN(d)) return "";
    const lang = document.documentElement.lang || undefined;
    const time = d.toLocaleTimeString(lang, { hour: "numeric", minute: "2-digit" });
    if (d.toDateString() === new Date().toDateString()) return fmt(T("ws.today", "Today {time}"), { time });
    return d.toLocaleDateString(lang, { month: "short", day: "numeric" }) + " " + time;
  }
  function vMeta(v) {
    if (v.kind === "base") return T("ws.vBefore", "Before tailoring");
    const n = v.kind === "edit" ? Number(v.lines_changed) || 0 : 0;
    const lines = n ? (n === 1 ? T("ws.vChanged1", "1 line changed") : fmt(T("ws.vChangedN", "{n} lines changed"), { n })) : "";
    return [v.current ? T("ws.now", "Now") : vWhen(v.at), lines].filter(Boolean).join(" · ");
  }

  // The lines taken off this page (Hide) sit under "Not on this resume" too, each with Add
  // (savedHTML lists them with the roles, projects and cuts, above Upload).
  function savedPane() { return savedHTML(); }

  function versionsHTML() {
    let html = "";
    if (!Array.isArray(W.versions)) html += `<p class="rw-empty">${esc(T("ws.loading", "Loading"))}</p>`;
    else if (!W.versions.length) html += `<p class="rw-empty">${esc(T("ws.noVersions", "Versions of this resume show here."))}</p>`;
    else {
      html += `<ul class="rw-list rw-vlist">` + W.versions.map(v => {
        const on = W.cmp && W.cmp.id === v.id;
        return `<li class="rw-item rw-vr${v.current ? " is-cur" : ""}${on ? " is-cmp" : ""}"><span class="rw-vd" aria-hidden="true"></span>`
          + `<div class="rw-item-t"><div class="rw-item-h">${esc(vName(v))}</div><div class="rw-item-s">${esc(vMeta(v))}</div></div>`
          + (v.current ? `<span class="rw-sr">${esc(T("ws.onPage", "On the page now"))}</span>`
            : `<div class="rw-vr-a"><button type="button" class="rw-link" data-vcompare="${esc(v.id)}" aria-pressed="${on ? "true" : "false"}">${esc(T("ws.compare", "Compare"))}</button>`
              + `<button type="button" class="rw-link" data-vrestore="${esc(v.id)}">${esc(T("ws.restore", "Restore"))}</button></div>`)
          + `</li>`;
      }).join("") + `</ul>`;
    }
    // only this resume: other jobs' resumes live on the Resumes page, not in its editor
    return html;
  }

  async function loadVersions() {
    if (W.vBusy) return;
    W.vBusy = true;
    try { const r = await getJSON("/api/session/versions"); W.versions = (r && r.versions) || []; }
    catch { W.versions = []; }
    W.vBusy = false;
    if (W.panel === "versions" && !W.cmp) paintPanel();
  }

  // Compare: the lines that differ from that version are marked on the page and listed on the
  // right; Back (or Escape) leaves it.
  async function compare(id) {
    if (W.cmp && W.cmp.id === id) { endCompare(); return; }
    let r = null;
    try { r = await getJSON("/api/session/version_compare?id=" + encodeURIComponent(id)); }
    catch (e) { toast(e.message || T("ws.cmpFail", "Couldn't compare the versions. Try again.")); return; }
    if (!r || r.ok === false) { toast((r && r.error) || T("ws.cmpFail", "Couldn't compare the versions. Try again.")); return; }
    closeEditor(true); hideTools();
    W.sel = null; W.term = null; W.kw = null;
    W.cmp = { id, name: vName((W.versions || []).find(v => v.id === id) || r), lines: r.lines || [] };
    paint();
    const first = $("#rwBoxes .rw-line.is-cmp .rw-lbox");
    first && first.scrollIntoView({ block: "center", behavior: "smooth" });
    $("#rwCmpBack")?.focus({ preventScroll: true });
  }
  function endCompare() {
    const id = W.cmp && W.cmp.id;
    W.cmp = null;
    paint();
    if (id) $(`#rwRight [data-vcompare="${cssEsc(id)}"]`)?.focus({ preventScroll: true });
  }

  function compareHTML() {
    const c = W.cmp, n = c.lines.length;
    return `<section class="rw-card rw-cmp" aria-labelledby="rwCmpH"><div class="rw-card-top">`
      + `<span class="rw-lbl rw-cmp-k">${esc(T("ws.cmpWith", "Compared with"))}</span>`
      + `<button type="button" class="rw-link" id="rwCmpBack">${esc(T("ws.back", "Back"))}</button></div>`
      + `<h2 class="rw-card-h" id="rwCmpH">${esc(c.name)}</h2>`
      + `<div class="rw-card-n rw-cmp-n">${esc(n === 1 ? T("ws.cmpDiff1", "1 line differs") : fmt(T("ws.cmpDiffN", "{n} lines differ"), { n }))}</div>`
      + (n ? `<ul class="rw-changes">` + c.lines.map(l => `<li class="rw-change"><span class="rw-dot is-cmp" aria-hidden="true"></span>`
          + `<${l.ref ? `button type="button" class="rw-change-t" data-ref="${esc(l.ref)}"` : `div class="rw-change-t"`}>`
          + `<span class="rw-change-h">${esc(G.lineName({ org: l.org, index: l.index }))}</span>`
          + `<span class="rw-change-s"><span class="rw-cmp-l">${esc(T("ws.cmpThen", "Then"))}</span> ${l.before ? `<s>${esc(l.before)}</s>` : esc(T("ws.cmpNew", "Not on that version"))}</span>`
          + `<span class="rw-change-s rw-cmp-now"><span class="rw-cmp-l">${esc(T("ws.now", "Now"))}</span> ${esc(l.after || T("ws.cmpGone", "Not on the page now"))}</span>`
          + `</${l.ref ? "button" : "div"}></li>`).join("") + `</ul>`
        : `<p class="rw-empty">${esc(T("ws.cmpSame", "The same as the page now."))}</p>`)
      + `<div class="rw-cmp-a"><button type="button" class="btn btn-ghost btn-sm" data-vrestore="${esc(c.id)}">${esc(T("ws.restoreThis", "Restore this version"))}</button></div>`
      + `</section>`;
  }

  // Restore: the engine rebuilds the page the normal way and keeps it one page; the version on
  // the page now stays in the list, so this can be undone the same way.
  async function restore(id, btn) {
    if (W.restoring) return;
    W.restoring = true;
    if (btn) btn.setAttribute("aria-busy", "true");
    closeEditor(true); hideTools();
    W.saving = true; paintMeter();
    let st = null;
    try { st = await B().api("/api/session/version_restore", { id }); }
    catch (e) { toast(e.message || T("ws.restoreFail", "That version was not restored. Try again.")); }
    W.saving = false; W.restoring = false;
    if (btn) btn.removeAttribute("aria-busy");
    if (!st) { paintMeter(); return; }
    W.versions = null;
    if (st.restore_ok === false) {
      if (st.layout && st.layout.page) W.layout = st.layout;
      paint();
      toast(st.edit_error || T("ws.restoreFail", "That version was not restored. Try again."));
      return;
    }
    W.cmp = null; W.drafts = {}; W.problems = []; W.sel = null;
    clearUndo();
    W.st = st;
    if (B().syncState) B().syncState(st);
    if (st.layout && st.layout.page) W.layout = st.layout; else await loadLayout();
    paint();
    toast(T("ws.restored", "Restored. The version you left is in Versions."));
  }

  /* ------------------------------------------------------------------ the ... menu */
  function moreItems() {
    const out = [];
    if (B().changeTemplate) out.push(["template", T("ws.changeTemplate", "Change template")]);
    if (B().upload) out.push(["upload", T("ws.uploadFile", "Upload a file")]);
    return out;
  }
  function toggleMore(force) {
    const menu = $("#rwMoreMenu"), btn = $("#rwMore");
    if (!menu || !btn) return;
    const open = force != null ? force : menu.hidden;
    if (!open) { menu.hidden = true; btn.setAttribute("aria-expanded", "false"); return; }
    menu.innerHTML = moreItems().map(([k, l]) => `<button type="button" role="menuitem" class="rw-mi" data-more="${k}" tabindex="-1">${esc(l)}</button>`).join("");
    menu.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    menu.querySelector(".rw-mi")?.focus();
  }
  function moreAct(k) {
    toggleMore(false);
    if (k === "template") { closeEditor(true); clearUndo(); B().changeTemplate && B().changeTemplate(); }
    // a transcript, a certificate, an older resume: read in the chat, which says what it found
    if (k === "upload") { closeEditor(true); B().upload(); }
  }
  function moreKey(e) {
    const items = [...document.querySelectorAll("#rwMoreMenu .rw-mi")];
    const i = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = items.length;
      items[(i + (e.key === "ArrowDown" ? 1 : n - 1) + n) % n]?.focus();
    } else if (e.key === "Home" || e.key === "End") { e.preventDefault(); items[e.key === "Home" ? 0 : items.length - 1]?.focus(); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); toggleMore(false); $("#rwMore").focus(); }
    else if (e.key === "Tab") toggleMore(false);
  }

  /* ------------------------------------------------------------------ Saved tab actions */
  async function better(how, btn) {
    const bp = (W.st || {}).better_project;
    if (!bp) return;
    if (how === "keep") {
      let r = null;
      try { r = await postJSON("/api/session/better_keep", { token: bp.token }); } catch (e) { toast(e.message); return; }
      W.st = Object.assign({}, W.st, { better_project: (r && r.better_project) || null });
      paintPanel();
      $("#rwRight .rw-ph-x")?.focus({ preventScroll: true });
      return;
    }
    if (btn) btn.setAttribute("aria-busy", "true");
    let st = null;
    try { st = await B().api("/api/session/action", { token: bp.token, choice: "swap" }); }
    catch (e) { toast(e.message || T("ws.swapFail", "That project was not added. Try again.")); }
    if (btn) btn.removeAttribute("aria-busy");
    if (!st) return;
    if (st.action_ok === false) { toast(st.action_error || T("ws.swapFail", "That project was not added. Try again.")); return; }
    W.versions = null; clearUndo();
    if (B().applyState) B().applyState(st);   // the chat says what it did; onState repaints here
  }

  async function putBack(id, btn) {
    if (btn) btn.setAttribute("aria-busy", "true");
    let st = null;
    try { st = await B().api("/api/cv/live/trim/restore", { id }); }
    catch (e) { toast(e.message || T("ws.putBackFail", "Couldn't put that line back. Try again.")); }
    if (btn) btn.removeAttribute("aria-busy");
    if (!st) return;
    if (st.put_back_ok === false && st.put_back_error) toast(st.put_back_error);
    W.versions = null; clearUndo();
    if (B().applyState) B().applyState(st);
  }

  function upload() {
    if (B().upload) B().upload();
    else $("#uploadFile")?.click();
  }

  /* ------------------------------------------------------------------ Job words */
  // The words the job asks for: how many are on the page (drawn, not a sentence), the missing
  // ones first (a click drafts a line from the profile), then the ones already there.
  function matchHTML() {
    const st = W.st || {};
    const kt = keyTerms(st);
    let html = "";
    if (kt.total) {
      const seg = kt.total <= 14
        ? Array.from({ length: kt.total }, (_, i) => `<i${i < kt.present.length ? ' class="is-on"' : ""}></i>`).join("")
        : `<i class="is-bar"><b style="width:${Math.round(kt.present.length / kt.total * 100)}%"></b></i>`;
      html += `<div class="rw-score" role="img" aria-label="${esc(fmt(T("ws.terms", "{n} of {m} key terms"), { n: kt.present.length, m: kt.total }))}">`
        + `<div class="rw-score-n">${esc(fmt(T("ws.nOfM", "{n} of {m}"), { n: kt.present.length, m: kt.total }))}</div>`
        + `<div class="rw-score-l">${esc(T("ws.jobWordsOn", "of the job's words are on your resume"))}</div>`
        + `<div class="rw-segs is-big" aria-hidden="true">${seg}</div></div>`;
      if (kt.missing.length) {
        html += `<div class="rw-lbl">${esc(T("ws.missingL", "Missing"))}</div><div class="rw-chips">`
          + kt.missing.map(t => `<button type="button" class="rw-chip is-miss${W.kw && W.kw.term === t ? " is-on" : ""}" data-miss="${esc(t)}">${ICON.plus}${esc(t)}</button>`).join("")
          + `</div>` + kwCardHTML();
      }
      if (kt.present.length) {
        html += `<div class="rw-lbl">${esc(T("ws.onResume", "On your resume"))}</div><div class="rw-chips">`
          + kt.present.map(t => `<button type="button" class="rw-chip is-have${W.term === t ? " is-on" : ""}" data-term="${esc(t)}" aria-pressed="${W.term === t}">${ICON.tick}${esc(t)}</button>`).join("")
          + `</div>`;
      }
    }
    const gaps = ((((st.review || {}).checks) || []).find(c => c.id === "gaps") || {}).items || [];
    const asks = ((st.coverage || {}).requirements) || [];
    const all = [...gaps, ...asks.filter(a => !gaps.includes(a))];
    if (all.length) {
      const open = !!W.gapsOpen;
      html += `<section class="rw-gaps"><button type="button" class="rw-gaps-h" id="rwGapsBtn" aria-expanded="${open}" aria-controls="rwGapsBody">`
        + `${ICON.chev}<span class="rw-card-h">${esc(T("ws.gaps", "Gaps to consider"))}</span><span class="rw-card-n">${all.length}</span></button>`
        + `<div id="rwGapsBody"${open ? "" : " hidden"}>`
        + (gaps.length ? `<p class="rw-gaps-p">${esc(T("ws.gapsWhy", "The job asks for these and your profile does not show them. Add them only if they are true."))}</p>`
          + `<ul class="rw-gaps-l">${gaps.map(g => `<li>${esc(g)}</li>`).join("")}</ul>` : "")
        + (asks.length ? `<div class="rw-lbl">${esc(T("ws.jobAsks", "The job asks for"))}</div><ul class="rw-gaps-l">${asks.map(g => `<li>${esc(g)}</li>`).join("")}</ul>` : "")
        + `</div></section>`;
    }
    return html;
  }

  function kwCardHTML() {
    const k = W.kw;
    if (!k) return "";
    if (k.busy) return `<div class="rw-kw" role="status">${esc(T("ws.kwWorking", "Looking through your profile"))}</div>`;
    if (k.plan && B().planWords) {
      const w = B().planWords("keywords", k.plan);
      return `<div class="rw-kw" role="status"><p class="rw-kw-h">${esc(w.h)}</p><p class="rw-kw-n">${esc(w.p)}</p>`
        + `<div class="rw-kw-a"><button type="button" class="btn btn-primary btn-sm" data-kw="plans">${esc(w.btn)}</button>`
        + `<button type="button" class="rw-link" data-kw="close">${esc(T("ws.notNow", "Not now"))}</button></div></div>`;
    }
    if (k.error) return `<div class="rw-kw" role="status"><p class="rw-kw-n">${esc(k.error)}</p><div class="rw-kw-a"><button type="button" class="rw-link" data-kw="close">${esc(T("ws.notNow", "Not now"))}</button></div></div>`;
    const p = k.p || {};
    if (p.ok && p.supported) {
      const ev = p.evidence || {};
      return `<div class="rw-kw"><p class="rw-kw-d">${esc(p.draft || "")}</p>`
        + `<p class="rw-kw-n">${esc(fmt(T("ws.kwFrom", "From your profile: {label}."), { label: ev.label || p.label || "" }))}</p>`
        + `<div class="rw-kw-a"><button type="button" class="btn btn-ghost btn-sm" data-kw="apply">${esc(T("ws.kwAdd", "Add it"))}</button>`
        + `<button type="button" class="rw-link" data-kw="close">${esc(T("ws.notNow", "Not now"))}</button></div></div>`;
    }
    return `<div class="rw-kw"><p class="rw-kw-n">${esc(fmt(T("ws.kwSkill", "{term} is not in your profile yet. Add it to your Skills line?"), { term: k.term }))}</p>`
      + `<div class="rw-kw-a"><button type="button" class="btn btn-ghost btn-sm" data-kw="add">${esc(T("ws.kwAdd", "Add it"))}</button>`
      + `<button type="button" class="rw-link" data-kw="close">${esc(T("ws.notNow", "Not now"))}</button></div></div>`;
  }

  /* ------------------------------------------------------------------ selecting a line */
  function select(ref, { scroll = true, from = "" } = {}) {
    if (W.ed && W.ed.ref !== ref) closeEditor(true);
    if (ref && !isEditable(itemOf(ref))) return;
    W.sel = ref;
    const b = itemOf(ref);
    paintBoxes();
    paintRibbon();
    if (!b) { hideTools(); return; }
    showTools();
    if (scroll && from !== "page") {
      const el = $(`#rwBoxes .rw-line[data-ref="${cssEsc(ref)}"] .rw-lbox`);
      el && el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }
  const cssEsc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/"/g, '\\"'));

  // The lines of the same role or project, in page order (Move stays inside them).
  function entryLines(b) {
    return bullets().filter(x => x.section === b.section && x.org === b.org && (x.title || "") === (b.title || ""));
  }

  // The small note on the selected line. A Rewrite / Shorten draft: Use this, Try again, Keep
  // mine, with the old words under them. A line the tailoring reworded: its words before, and
  // one button to take them back. Any other line: nothing (its tools are in the row on top).
  function showTools() {
    paintRibbon();
    const b = bulletOf(W.sel);
    const t = $("#rwTools");
    if (!b || W.cmp) { hideTools(); return; }
    const P = W.prop;
    if (P && W.ed && P.ref === b.ref) {
      t.className = "rw-tools is-ai";
      t.innerHTML = `<div class="rw-tools-row" role="toolbar" aria-label="${esc(G.lineName(b))}">`
        + `<button type="button" class="rw-tool is-main" data-act="keep">${ICON.tick}<span>${esc(T("ws.useThis", "Use this"))}</span></button>`
        + (P.inBox ? "" : `<button type="button" class="rw-tool" data-act="try">${ICON.spark}<span>${esc(T("ws.tryAgainB", "Try again"))}</span></button>`)
        + `<button type="button" class="rw-tool" data-act="drop">${ICON.undo}<span>${esc(T("ws.keepMine", "Keep mine"))}</span></button></div>`
        + `<div class="rw-tools-before"><span>${esc(T("ws.before", "Before:"))}</span> <s>${esc(P.before)}</s></div>`;
      t.hidden = false;
      placeTools();
      return;
    }
    const c = changed().find(x => x.ref === b.ref);
    if (!c || !c.before || W.busy) { hideTools(); return; }
    t.className = "rw-tools is-note";
    t.innerHTML = `<div class="rw-tools-before"><span>${esc(T("ws.before", "Before:"))}</span> <s>${esc(c.before)}</s>`
      + `<button type="button" class="rw-link" data-act="original">${esc(T("ws.useOriginal", "Use my original"))}</button></div>`;
    t.hidden = false;
    placeTools();
  }
  function hideTools() { const t = $("#rwTools"); if (t) { t.hidden = true; t.innerHTML = ""; } }
  function placeTools() {
    const b = bulletOf(W.sel), t = $("#rwTools");
    const k = scale();
    if (!b || !k || t.hidden) return;
    const px = G.boxesPx(b.lines, W.layout.page.w_pt, $("#rwImg").clientWidth);
    const pageW = $("#rwImg").clientWidth;
    const top = px[0].top, bot = px[px.length - 1].top + px[px.length - 1].height;
    t.style.left = Math.max(8, Math.min(px[0].left - 6, pageW - t.offsetWidth - 8)) + "px";
    // above the line when there is room on the page, else under it
    const above = top - t.offsetHeight - 8;
    t.style.top = (above > 8 ? above : bot + 8) + "px";
  }

  /* ------------------------------------------------------------------ the edit box */
  function caretOf(el) {
    const s = window.getSelection();
    if (!s || !s.rangeCount || !el.contains(s.anchorNode)) return (el.textContent || "").length;
    const r = s.getRangeAt(0).cloneRange();
    r.selectNodeContents(el);
    r.setEnd(s.anchorNode, s.anchorOffset);
    return r.toString().length;
  }
  function setCaret(el, n) {
    const s = window.getSelection();
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let left = Math.max(0, n), node = walk.nextNode(), last = null;
    while (node) {
      if (left <= node.length) { const r = document.createRange(); r.setStart(node, left); r.collapse(true); s.removeAllRanges(); s.addRange(r); return; }
      left -= node.length; last = node; node = walk.nextNode();
    }
    const r = document.createRange();
    if (last) r.setStart(last, last.length); else r.setStart(el, 0);
    r.collapse(true); s.removeAllRanges(); s.addRange(r);
  }
  const plain = (el) => (el.textContent || "").replace(/[\r\n]+/g, " ");

  // The box's text, with the words past the fit marked when the line is over.
  function setEditorText(text, fitAt, caret) {
    const box = $("#rwEditor");
    if (fitAt == null || fitAt >= text.length) box.textContent = text;
    else {
      const o = G.overflow(text, fitAt);
      box.innerHTML = esc(o.fit) + `<mark class="rw-overmark">${esc(o.over)}</mark>`;
    }
    if (caret != null) setCaret(box, caret);
  }

  function openEditor(ref, given) {
    const b = itemOf(ref);
    if (!b) return;
    hideTools();
    W.sel = ref;
    const d = given != null ? null : W.drafts[ref];
    const text = given != null ? given : (d ? d.text : b.text);
    W.ed = { ref, saved: b.text, anchor: { text, caret: text.length }, kind: "" };
    const box = $("#rwEditor");
    box.hidden = false;
    box.setAttribute("aria-label", fmt(T("ws.editing", "Editing {line}"), { line: nameOf(b) }));
    box.classList.toggle("is-field", isField(ref));
    box.classList.toggle("is-block", isField(ref) && isBlock(b));
    box.classList.toggle("is-heading", b.kind === "heading");
    setEditorText(text, d ? d.fit : null, null);
    placeEditor();
    box.focus();
    setCaret(box, text.length);
    box.classList.toggle("is-ai", !!(W.prop && W.prop.ref === ref));
    paintBoxes();
    paintFix();
    showTools();
  }

  function placeEditor() {
    const b = W.ed && itemOf(W.ed.ref);
    const k = scale();
    if (!b || !k) return;
    const box = $("#rwEditor");
    const lay = W.layout;
    const px = G.boxesPx(b.lines, lay.page.w_pt, $("#rwImg").clientWidth);
    if (isField(b.ref) && isBlock(b)) {
      // the summary, a skills line or the Interests line: the box is the text column, from the
      // field's left edge to the right margin, wrapping at the page's own line pitch and size
      const geo = lay.geometry || {};
      const L = Math.min(...px.map(r => r.left));
      // the right margin: the page's left margin (the leftmost field) plus the text width
      const margin = Math.min(...fields().flatMap(f => f.lines.map(l => l[0])));
      const textR = geo.text_width_pt ? (margin + geo.text_width_pt) * k
        : Math.max(...px.map(r => r.left + r.width), ...bullets().map(x => Math.max(...x.lines.map(l => (l[0] + l[2]) * k))));
      const pitch = geo.baselineskip_pt || (b.lines.length > 1 ? (b.lines[1][1] - b.lines[0][1]) : b.lines[0][3] * 1.25);
      box.style.textAlign = "left";
      box.style.left = (L - 6) + "px";
      box.style.top = (px[0].top - 4) + "px";
      box.style.width = (textR - L + 12) + "px";
      box.style.fontSize = (pitch * 0.8 * k) + "px";
      box.style.lineHeight = (pitch * k) + "px";
      box.style.minHeight = (px[px.length - 1].top + px[px.length - 1].height - px[0].top + 8) + "px";
      placeFix();
      return;
    }
    if (isField(b.ref)) {
      // a short field: the box sits on its words, with room to type, growing away from the
      // page edge it is set against (a place or a date at the right grows to the left)
      const pageW = $("#rwImg").clientWidth;
      const L = Math.min(...px.map(r => r.left)), R = Math.max(...px.map(r => r.left + r.width));
      const top = px[0].top, bot = px[px.length - 1].top + px[px.length - 1].height;
      const h = px[0].height;
      const right = L > pageW * 0.5 && R > pageW * 0.8;
      const mid = !right && L > pageW * 0.25 && R < pageW * 0.75 && px.length === 1;
      // a link's box shows its full address over the short word the page prints ("In")
      const want = b.link ? String(b.text || "").length * Math.max(h / 1.22, 9) * 0.56 + 28 : 0;
      const w = Math.min(pageW - 16, Math.max(R - L + 12 + (px.length > 1 ? 0 : Math.max(120, h * 8)), 180, want));
      const left = right ? R + 6 - w : mid ? (L + R) / 2 - w / 2 : L - 6;
      box.style.left = Math.max(8, Math.min(left, pageW - w - 8)) + "px";
      box.style.top = (top - 4) + "px";
      box.style.width = w + "px";
      box.style.textAlign = right ? "right" : mid ? "center" : "left";
      // never smaller than the page's body text (a small-caps or all-digit box measures short)
      const body = ((lay.geometry || {}).baselineskip_pt || 12) * 0.8 * k;
      // a heading types at its own size, in its own bold small capitals (.is-heading)
      const fz = b.size_pt ? b.size_pt * k : Math.max(body, h / 1.22);
      box.style.fontSize = fz + "px";
      box.style.lineHeight = (px.length > 1 ? (px[1].top - px[0].top) : Math.max(h, body * 1.25, fz * 1.15)) + "px";
      box.style.minHeight = (bot - top + 8) + "px";
      placeFix();
      return;
    }
    box.style.textAlign = "";
    // the bullet column: from this bullet's left edge to the right edge the page's lines reach
    // (the engine's geometry when it gives it: the bullet's text width and the line pitch; else
    // measured from the boxes)
    const geo = lay.geometry || {};
    const right = geo.item_width_pt ? px[0].left + geo.item_width_pt * k
      : Math.max(...bullets().map(x => Math.max(...x.lines.map(l => l[0] + l[2])))) * k;
    const pitch = geo.baselineskip_pt || (b.lines.length > 1 ? (b.lines[1][1] - b.lines[0][1]) : b.lines[0][3] * 1.25);
    const lh = pitch * k;
    box.style.left = (px[0].left - 6) + "px";
    box.style.top = (px[0].top - 4) + "px";
    box.style.width = (right - px[0].left + 12) + "px";
    box.style.fontSize = (pitch * 0.8 * k) + "px";
    box.style.lineHeight = lh + "px";
    box.style.minHeight = (px[px.length - 1].top + px[px.length - 1].height - px[0].top + 8) + "px";
    placeFix();
  }

  function closeEditor(commitIt) {
    if (!W.ed) return;
    const ed = W.ed;
    const box = $("#rwEditor");
    if (commitIt) commit(ed.ref, plain(box));
    W.ed = null;
    if (W.prop && W.prop.ref === ed.ref) { W.prop = null; hideTools(); }
    box.hidden = true; box.textContent = "";
    hidePop();
    paintFix();
    paintBoxes();
    showTools();
  }

  async function fitCheck(ref, text) {
    try { return await postJSON("/api/session/fit", { ref, text }); }
    catch (e) { return { ok: false, error: e.message }; }
  }

  // Every change in the box: typing is checked and undone past the end of the line's space; a
  // paste or a delete is kept, and marked when it does not fit.
  async function onEditorInput(kind) {
    if (!W.ed || isField(W.ed.ref)) return;       // a field has no line budget: its save is the gate
    const box = $("#rwEditor");
    const ref = W.ed.ref;
    const text = plain(box), caret = caretOf(box);
    if (kind === "paste" || kind === "delete") W.ed.anchor = { text, caret };
    const k = seq.next();
    let r = await fitCheck(ref, text);
    // a busy or warming engine: ask again, briefly, so a slip is never let through by a hiccup
    for (let i = 0; i < 3 && (!r || r.ok === false) && seq.isLatest(k); i++) {
      await new Promise(res => setTimeout(res, 120 * (i + 1)));
      if (seq.isLatest(k)) r = await fitCheck(ref, text);
    }
    if (!seq.isLatest(k) || !W.ed || W.ed.ref !== ref) return;
    if (!r || r.ok === false) return;           // the engine could not say: the save is the gate
    const act = G.decide(kind, !!r.fits);
    if (act === "accept") {
      W.ed.anchor = { text, caret };
      if (W.drafts[ref]) { delete W.drafts[ref]; setEditorText(text, null, caretOf(box)); }
      hidePop();
    } else if (act === "revert") {
      let a = W.ed.anchor;
      // typed fast at the end of the line, past answers that came back too late: keep what fit
      // (the engine's longest fitting prefix), not just the last text it saw
      const n = Number(r.fit_chars) || 0;
      if (caret >= text.length && text.startsWith(a.text) && n > a.text.length) {
        const keep = text.slice(0, n).replace(/\s+$/, "");
        a = { text: keep, caret: keep.length };
        W.ed.anchor = a;
      }
      const d = W.drafts[ref];
      setEditorText(a.text, d ? d.fit : null, a.caret);
      pop(T("ws.lineFull", "Line full. Shorten something to add more."));
    } else {
      const o = G.overflow(text, r.fit_chars);
      W.drafts[ref] = { text, fit: o.at, words: Math.max(1, o.words) };
      setEditorText(text, o.at, caret);
      hidePop();
    }
    paintFix(); paintApply(); paintMeter(); markOutline();
  }

  function markOutline() {
    document.querySelectorAll("#rwBoxes .rw-line").forEach(el => el.classList.toggle("is-over", !!W.drafts[el.dataset.ref]));
  }

  // The fix bar under a line that is over: "Over by N words", "Shorten to fit" (the engine
  // rewords it into the line's space, every number and name kept) and "Cut the marked words".
  function paintFix() {
    const bar = $("#rwFix");
    const d = W.ed && W.drafts[W.ed.ref];
    if (!d) { bar.hidden = true; bar.innerHTML = ""; return; }
    const busy = W.busy && W.busy.ref === W.ed.ref && W.busy.act === "fit";
    bar.innerHTML = `<span class="rw-fix-n" role="status">${ICON.warn}${esc(G.overLabel(d.words))}</span>`
      + `<button type="button" class="rw-tool is-main" data-fix="shorten"${busy ? ' aria-busy="true"' : ""}>${busy ? ICON.spin : ICON.short}<span>${esc(T("ws.shortenFit", "Shorten to fit"))}</span></button>`
      + `<button type="button" class="rw-tool" data-fix="cut">${esc(T("ws.cut", "Cut the marked words"))}</button>`;
    bar.hidden = false;
    placeFix();
  }
  function placeFix() {
    const bar = $("#rwFix"), box = $("#rwEditor");
    if (bar.hidden || box.hidden) return;
    bar.style.left = box.style.left;
    bar.style.top = (box.offsetTop + box.offsetHeight + 6) + "px";
  }

  async function cutMarked() {
    if (!W.ed) return;
    const ref = W.ed.ref, d = W.drafts[ref];
    if (!d) return;
    const text = G.cutToFit(d.text, d.fit);
    const r = await fitCheck(ref, text);
    if (r && r.ok !== false && !r.fits) {        // the cut still does not fit: mark again
      const o = G.overflow(text, r.fit_chars);
      W.drafts[ref] = { text, fit: o.at, words: Math.max(1, o.words) };
      setEditorText(text, o.at, text.length);
    } else {
      delete W.drafts[ref];
      W.ed.anchor = { text, caret: text.length };
      setEditorText(text, null, text.length);
    }
    $("#rwEditor").focus();
    setCaret($("#rwEditor"), text.length);
    paintFix(); paintApply(); paintMeter(); markOutline();
  }

  // Saved only when it fits: POST /api/session/bullet (still the final gate), then the new picture.
  async function commit(ref, text) {
    if (isField(ref)) {
      const f = fieldOf(ref);
      text = String(text || "").replace(/\s+/g, " ").trim();
      if (f && text !== f.text) await saveField(ref, text);
      return;
    }
    const b = bulletOf(ref);
    if (!b) return;
    text = String(text || "").replace(/\s+/g, " ").trim();
    if (W.drafts[ref]) { W.drafts[ref].text = text; paint(); return; }   // over: kept, not saved
    if (!text || text === b.text) return;
    await save(ref, text);
  }

  async function save(ref, text) {
    const was = (bulletOf(ref) || {}).text;
    W.saving = true; paintMeter();
    let st = null;
    try { st = await B().api("/api/session/bullet", { ref, text }); }
    catch (e) { toast(e.message || T("ws.saveFail", "That change was not saved. Try again.")); }
    W.saving = false;
    if (!st) { paintMeter(); return false; }
    if (st.edit_ok === false) {
      // the final gate refused (in the engine's "pdf" checker mode /fit cannot say, so this is
      // where a too-long line stops): the page keeps the last good text, and the engine's
      // message names the line and its limit
      delete W.drafts[ref];
      if (st.layout && st.layout.page) W.layout = st.layout;
      paint();
      if (W.sel) showTools();
      pop(st.edit_error || T("ws.notKept", "That change was not kept."), true);
      return false;
    }
    W.problems = [];
    W.versions = null;
    W.st = st;
    if (B().syncState) B().syncState(st);
    if (st.layout && st.layout.page) W.layout = st.layout; else await loadLayout();
    if (was != null && was !== text) pushUndo({
      undo: () => { const r = refFor(ref, text); if (r) W.sel = r; return r ? save(r, was) : false; },
      redo: () => { const r = refFor(ref, was); if (r) W.sel = r; return r ? save(r, text) : false; },
    });
    paint();
    return true;
  }

  // A field: the engine rebuilds the page and keeps the change only if it is still one page (a
  // date only if it reads as a real date). ``prev`` is its text when the page no longer shows it
  // (an emptied link, an Undo of that), so the step still has both ends.
  async function saveField(ref, text, prev) {
    const f = fieldOf(ref);
    if (!f && prev == null) return false;
    const was = f ? f.text : prev, date = ref.startsWith("d:"), head = ref.startsWith("h:");
    W.saving = true; paintMeter();
    let st = null;
    try {
      st = await B().api(date ? "/api/session/date" : head ? "/api/session/heading" : "/api/session/field",
        head ? { key: ref.slice(2), text } : { ref: ref.slice(2), text });
    }
    catch (e) { toast(e.message || T("ws.saveFail", "That change was not saved. Try again.")); }
    W.saving = false;
    if (!st) { paintMeter(); return false; }
    if (st.edit_ok !== false) {
      W.problems = []; W.versions = null;
      W.st = Object.assign({}, W.st || {}, st);
      if (B().syncState) B().syncState(st);
    }
    await loadLayout();
    const now = fieldOf(ref);
    const kept = st.edit_ok !== false && (!now || now.text !== was);
    // a skills line's Undo puts the whole block back: "one term, one line" may have taken a term
    // off another line when this one gained it
    const block = /^f:skill-/.test(ref) && Array.isArray(st.skills_before) && st.skills_before.length ? st.skills_before : null;
    if (kept) pushUndo({ undo: () => { W.sel = ref; return block ? saveSkills(block) : saveField(ref, was, now ? now.text : text); },
                         redo: () => { W.sel = ref; return saveField(ref, text, was); } });
    if (!now && W.sel === ref) W.sel = null;
    paint();
    if (!kept) pop(st.edit_error || (date ? T("ws.dateNo", "That date was not understood. Write it like Sep 2024 - Dec 2025.") : T("ws.notKept", "That change was not kept.")), true);
    return kept;
  }

  // The whole Skills block at once, [[category, items], ...] in page order: one rebuild.
  async function saveSkills(block) {
    W.saving = true; paintMeter();
    let st = null;
    try { st = await B().api("/api/session/field", { ref: "skills", text: JSON.stringify(block) }); }
    catch (e) { toast(e.message || T("ws.saveFail", "That change was not saved. Try again.")); }
    W.saving = false;
    if (!st) { paintMeter(); return false; }
    if (st.edit_ok !== false) {
      W.problems = []; W.versions = null;
      W.st = Object.assign({}, W.st || {}, st);
      if (B().syncState) B().syncState(st);
    }
    await loadLayout();
    paint();
    if (st.edit_ok === false) pop(st.edit_error || T("ws.notKept", "That change was not kept."), true);
    return st.edit_ok !== false;
  }

  /* ------------------------------------------------------------------ Undo and Redo */
  // This visit's steps. A step's line is found again by its words when the page has moved under
  // it (a hide or a move changes where lines sit); a step that no longer applies is dropped.
  function pushUndo(step) {
    if (W.replaying) return;
    W.undo.push(step);
    if (W.undo.length > 60) W.undo.shift();
    W.redo = [];
    paintRibbon();
  }
  function clearUndo() { W.undo = []; W.redo = []; paintRibbon(); }
  function refFor(ref, text) {
    const b = bulletOf(ref);
    if (b && (text == null || b.text === text)) return ref;
    const m = text != null ? bullets().find(x => x.text === text) : null;
    return m ? m.ref : null;
  }
  async function history(dir) {
    const from = dir === "undo" ? W.undo : W.redo, to = dir === "undo" ? W.redo : W.undo;
    const step = from.pop();
    if (!step) { paintRibbon(); return; }
    hidePop();
    W.replaying = true;
    let ok = false;
    try { ok = await step[dir](); } catch { ok = false; }
    W.replaying = false;
    if (ok) to.push(step); else toast(T("ws.undoFail", "That step could not be undone."));
    paintRibbon();
  }

  /* ------------------------------------------------------------------ notes */
  let popTimer = 0;
  function pop(text, long) {
    const p = $("#rwPop");
    p.innerHTML = ICON.warn + `<span>${esc(text)}</span>`;
    p.hidden = false;
    const box = $("#rwEditor");
    if (!box.hidden) {
      p.style.top = (box.offsetTop + box.offsetHeight + 6 + ($("#rwFix").hidden ? 0 : $("#rwFix").offsetHeight + 6)) + "px";
      p.style.left = "";
      p.style.right = Math.max(8, box.parentElement.clientWidth - (box.offsetLeft + box.offsetWidth)) + "px";
    } else if (W.sel) {
      const b = itemOf(W.sel), k = scale();
      if (b && k) { const r = G.boxesPx(b.lines, W.layout.page.w_pt, $("#rwImg").clientWidth); p.style.top = (r[r.length - 1].top + r[r.length - 1].height + 8) + "px"; p.style.left = r[0].left + "px"; p.style.right = ""; }
    }
    clearTimeout(popTimer);
    popTimer = setTimeout(hidePop, long ? 6000 : 3200);
  }
  function hidePop() { clearTimeout(popTimer); const p = $("#rwPop"); if (p) p.hidden = true; }
  const toast = (m) => (B().toast ? B().toast(m) : null);

  // A disabled control says why on hover AND on focus.
  function tipShow(el) {
    const why = el && el.getAttribute("aria-disabled") === "true" ? el.dataset.why : "";
    const tip = $("#rwTip");
    if (!why) { tip.hidden = true; return; }
    tip.textContent = why;
    tip.hidden = false;
    const r = el.getBoundingClientRect(), host = view().getBoundingClientRect();
    const left = Math.min(r.left - host.left, host.width - tip.offsetWidth - 12);
    tip.style.left = Math.max(8, left) + "px";
    tip.style.top = (r.bottom - host.top + 8) + "px";
  }
  function tipHide() { const t = $("#rwTip"); if (t) t.hidden = true; }

  /* ------------------------------------------------------------------ Apply */
  async function onApply() {
    const btn = $("#rwApply");
    // the tour's page: its Apply opens the tour's practice form (app.js), never an application
    if (W.tour) { if (B().tourApply) B().tourApply(); return; }
    if (B().applyBusy && B().applyBusy()) return;
    if (W.ed) closeEditor(true);
    let gate = G.applyGate(overList(), W.problems);
    if (gate.blocked && overList().length) {
      applyWhy(gate.reasons);
      const first = overList()[0];
      if (W.mode !== "edit") setMode("edit");
      select(first.ref);
      openEditor(first.ref);                    // straight to the line, its fix bar under it
      return;
    }
    let chk = null;
    try { chk = await getJSON("/api/session/apply_check"); }
    catch (e) { chk = e.noRoute ? { ok: true, problems: [] } : null; }
    if (!chk) { applyWhy([T("ws.checkFail", "Could not check the page. Try Apply again.")]); return; }
    W.problems = (chk.problems || []).filter(p => p && (p.label || p.issue));
    paintApply();
    gate = G.applyGate(overList(), W.problems);
    if (gate.blocked) { applyWhy(gate.reasons); return; }
    btn.blur();
    // Maud's open questions for this resume, once, before the first Apply (never blocks it)
    if (B().askCheck && (await B().askCheck()) === "cancel") return;
    await B().apply();
    // Apply asked for the application's link: that question is in the chat
    if (B().applyAsked && B().applyAsked()) B().openChat && B().openChat("");
  }
  function applyWhy(reasons) {
    const box = $("#rwApplyWhy");
    box.innerHTML = `<ul>${reasons.map(r => `<li>${esc(r)}</li>`).join("")}</ul>`;
    box.hidden = false;
    clearTimeout(applyWhy.t);
    applyWhy.t = setTimeout(() => { box.hidden = true; }, 7000);
  }

  /* ------------------------------------------------------------------ menus */
  // One small menu at a time, under the button that opened it.
  function openMenu(btn, html) {
    const menu = $("#rwSecMenu");
    document.querySelectorAll("#view-resume [data-menu-btn][aria-expanded=true]").forEach(x => x.setAttribute("aria-expanded", "false"));
    menu.innerHTML = html;
    menu.hidden = false;
    menu._btn = btn;
    btn.setAttribute("aria-expanded", "true");
    const r = btn.getBoundingClientRect(), host = view().getBoundingClientRect();
    menu.style.left = Math.max(12, Math.min(r.left - host.left, host.width - menu.offsetWidth - 12)) + "px";
    menu.style.top = Math.max(12, Math.min(r.bottom - host.top + 6, host.height - menu.offsetHeight - 12)) + "px";
    const first = menu.querySelector("button");
    first && first.focus();
  }
  function closeMenu(refocus) {
    const menu = $("#rwSecMenu");
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    const btn = menu._btn;
    menu._btn = null;
    if (btn && btn.isConnected) { btn.setAttribute("aria-expanded", "false"); if (refocus) btn.focus(); }
  }
  function toggleSectionMenu(force) {
    const menu = $("#rwSecMenu"), btn = $("#rwAddSec");
    const open = force != null ? force : (menu.hidden || menu._btn !== btn);
    if (!open || !btn) { closeMenu(); return; }
    const fill = (W.layout && W.layout.fill) || {};
    const items = G.sectionMenu(W.layout.sections || [], fill.free_lines);
    openMenu(btn, `<div class="rw-lbl">${esc(T("ws.addSection", "Add a section"))}</div>`
      + (items.length ? items.map(it => `<button type="button" class="rw-secitem" data-sec="${esc(it.key)}" aria-disabled="${it.disabled}"`
          + (it.disabled ? ` aria-describedby="rwSecWhy-${esc(it.key)}"` : "") + `>${ICON.plus}<span class="rw-secitem-t">`
          + `<span class="rw-secitem-h">${esc(it.label)}</span>`
          + (it.reason ? `<span class="rw-secitem-s" id="rwSecWhy-${esc(it.key)}">${esc(it.reason)}`
            + (it.templates.length ? ` ${esc(fmt(T("ws.templatesThatDo", "Templates that do: {list}."), { list: it.templates.join(", ") }))}` : "") + `</span>`
            : `<span class="rw-secitem-s">${esc(T("ws.tellOrb", "Tell Maud what to put in it."))}</span>`)
          + `</span></button>`).join("")
        : `<p class="rw-empty">${esc(T("ws.allSections", "Every section this template has is on your resume."))}</p>`));
  }

  // Add line: the engine writes lines from the profile, so the two ways in are a word the job
  // asks for (drafted from the profile, shown before it is added) and telling the Orb.
  function toggleAddMenu(btn) {
    const menu = $("#rwSecMenu");
    if (!menu.hidden && menu._btn === btn) { closeMenu(); return; }
    const kt = keyTerms(W.st || {});
    const add = G.addLine(((W.layout && W.layout.fill) || {}).free_lines);
    const show = kt.missing.slice(0, 6), more = kt.missing.length - show.length;
    openMenu(btn, (show.length ? `<div class="rw-lbl">${esc(T("ws.addWord", "Add a job word"))}</div><div class="rw-chips rw-menu-chips">`
        + show.map(t => `<button type="button" class="rw-chip is-miss" data-miss="${esc(t)}">${ICON.plus}${esc(t)}</button>`).join("")
        + (more > 0 ? `<button type="button" class="rw-chip" data-act="match-open">${esc(fmt(T("ws.moreWords", "{n} more"), { n: more }))}</button>` : "")
        + `</div>` : "")
      + `<button type="button" class="rw-secitem" data-addline="orb">${ICON.spark}<span class="rw-secitem-t">`
      + `<span class="rw-secitem-h">${esc(T("ws.writeLine", "Write a new line"))}</span>`
      + `<span class="rw-secitem-s">${esc(T("ws.tellOrbLine", "Tell Maud what it should say."))}</span></span></button>`
      + (add.disabled ? `<p class="rw-menu-note">${ICON.warn}<span>${esc(add.reason)}</span></p>` : ""));
  }

  /* ------------------------------------------------------------------ keyword card */
  async function kwOpen(term) {
    if (W.kw && W.kw.term === term && !W.kw.busy) { W.kw = null; paintRight(); return; }
    W.kw = { term, busy: true };
    paintRight();
    let p = null;
    try { p = await B().api("/api/cv/live/keyword/preview", { term }); }
    catch (e) { W.kw = kwFailed(term, e); paintRight(); return; }
    if (!W.kw || W.kw.term !== term) return;
    if (p && p.supported && p.ok === false) { W.kw = { term, error: p.reason || T("ws.kwFail", "Could not add this keyword.") }; paintRight(); return; }
    W.kw = { term, p };
    paintRight();
  }
  // (2026-12-24) a refusal the trial's plan answers (trial_chat_used, trial_ended) is the plan
  // card's words, never the engine's line; anything else is the error as before
  function kwFailed(term, e) {
    const plan = B().planReason ? B().planReason(e) : "";
    return plan ? { term, plan } : { term, error: e.message || T("ws.kwFail", "Could not add this keyword.") };
  }
  async function kwDo(how) {
    const k = W.kw;
    if (!k) return;
    if (how === "close") { W.kw = null; paintRight(); return; }
    if (how === "plans") { if (k.plan && B().planWords) B().planWords("keywords", k.plan).run(); return; }
    W.kw = { term: k.term, busy: true };
    paintRight();
    let st = null;
    try {
      st = how === "apply" ? await B().api("/api/cv/live/keyword/apply", { term: k.term, draft: k.p.draft })
        : await B().api("/api/cv/live/keyword/add", { term: k.term });
    } catch (e) { W.kw = kwFailed(k.term, e); paintRight(); return; }
    if (st && st.ok === false) { W.kw = { term: k.term, error: st.reason || T("ws.kwFail", "Could not add this keyword.") }; paintRight(); return; }
    W.kw = null; clearUndo();
    if (B().applyState) B().applyState(st);      // the chat says what the build did; onState repaints here
  }

  /* ------------------------------------------------------------------ app.js's hooks */
  // applyState asks first: does this state land on the Ready view (so the side panel stays shut)?
  function takesOver(st, agentOn) {
    // a closed job's record still shows its page when it was opened from the building state
    if (W.available !== true || !st || !st.pdf || agentOn || (st.expired && !(W.mode === "build" && isOn()))) return false;
    if (!(st.phase === "review" || st.phase === "done")) return false;
    if (window.Panel && Panel.applyOn && Panel.applyOn()) return false;
    if (isOn()) return true;                    // already here: refreshed in place
    // A finished resume opened again (from Home, Resumes, or on app start) lands on its page,
    // not on the old chat screen.
    if (st.session_id && st.session_id !== W.sid) return true;
    // The finished tailoring (and a template switch) lands on the clean page; the chat's later
    // rebuilds keep the chat where it is.
    return !!(st.build && (st.build.kind === "draft" || st.build.kind === "template") && st.pdf !== W.landed);
  }

  // Another page opened (Home, Jobs, Resumes): the next time this resume is opened it lands on
  // its page again.
  function viewShown(name) {
    if (name !== "builder" && name !== "resume") W.sid = "";
  }

  async function onState(st, took) {
    if (!st) return;
    if (st.pdf || st.preview) W.st = Object.assign({}, W.st || {}, st);
    if (!took) { if (W.mode === "build" && isOn()) paintBuild(); return; }
    if (st.session_id && st.session_id !== W.sid) { clearUndo(); W.panel = null; W.zoom = null; }
    if (st.session_id) W.sid = st.session_id;
    W.versions = null;
    if (isOn() && W.mode !== "build") {
      W.cmp = null;                             // the page changed under the comparison
      if (await loadLayout()) paint();
      return;
    }
    W.landed = st.pdf;
    W.drafts = {}; W.problems = []; W.sel = null; W.term = null; W.kw = null; W.sessions = null; W.cmp = null;
    await open("ready");
  }

  /* ------------------------------------------------------------------ events */
  function wire() {
    const v = view();
    if (!v || v.dataset.wired) return;
    v.dataset.wired = "1";
    $("#rwBack").addEventListener("click", () => { closeEditor(true); if (B().back) B().back(); });
    $("#rwBuildUpload")?.addEventListener("click", () => B().upload && B().upload());
    $("#rwBuildAnswer")?.addEventListener("click", () => B().openChat && B().openChat(""));
    $("#rwVersions")?.addEventListener("click", () => setPanel("versions"));
    $("#rwApply").addEventListener("click", onApply);
    $("#rwMore")?.addEventListener("click", (e) => { e.stopPropagation(); toggleMore(); });
    $("#rwMore")?.addEventListener("keydown", (e) => { if (e.key === "ArrowDown") { e.preventDefault(); toggleMore(true); } });
    $("#rwMoreMenu")?.addEventListener("keydown", moreKey);
    $("#rwZoomOut")?.addEventListener("click", () => stepZoom(-1));
    $("#rwZoomIn")?.addEventListener("click", () => stepZoom(1));
    $("#rwZoomPct")?.addEventListener("click", () => setZoom(fitPct("page")));
    $("#rwLegend")?.addEventListener("click", nextChanged);
    // the tools row, the zoom and the menus never take the cursor out of the line being edited
    ["#rwRibbon", "#rwZoom", "#rwSecMenu"].forEach(sel => $(sel)?.addEventListener("mousedown", (e) => { if (W.ed) e.preventDefault(); }));
    // the ... menu closes on a click anywhere outside it, in the workspace or not
    document.addEventListener("mousedown", (e) => {
      const m = $("#rwMoreMenu");
      if (m && !m.hidden && !e.target.closest("#rwMoreMenu, #rwMore")) toggleMore(false);
    });
    v.addEventListener("click", (e) => {
      const t = e.target;
      const mi = t.closest("#rwMoreMenu [data-more]");
      if (mi) { moreAct(mi.dataset.more); return; }
      // a disabled control explains itself, never acts
      const dis = t.closest('[aria-disabled="true"]');
      if (dis && v.contains(dis)) { e.preventDefault(); tipShow(dis); if (dis.id === "rwApply") onApply(); return; }
      if (t.closest("#rwZoom, #rwLegend, #rwVersions")) return;          // their own listeners
      if (t.closest("[data-panel-close]")) { if (W.cmp) endCompare(); else setPanel(W.panel); return; }
      if (t.closest("[data-ask-add], [data-ask-op], [data-ask-proj], [data-ask-tick], [data-ask-addmany]")) { askClick(t); return; }
      const rt = t.closest("#rwRibbon [data-act], #rwSecMenu [data-act]");
      if (rt) { toolAct(rt.dataset.act, rt); return; }
      if (t.closest("[data-addline]")) { closeMenu(); closeEditor(true); B().openChat && B().openChat(T("ws.addLineDraft", "Add a line to my resume about: ")); return; }
      const sw = t.closest(".rw-sw");
      if (sw) { showRole(sw.dataset.show, sw.getAttribute("aria-checked") !== "true", sw); return; }
      const on = t.closest("[data-show-on]");
      if (on) { showRole(on.dataset.showOn, true, on); return; }
      const vc = t.closest("[data-vcompare]");
      if (vc) { compare(vc.dataset.vcompare); return; }
      const vr = t.closest("[data-vrestore]");
      if (vr) { restore(vr.dataset.vrestore, vr); return; }
      if (t.closest("#rwCmpBack")) { endCompare(); return; }
      const bt = t.closest("[data-better]");
      if (bt) { better(bt.dataset.better, bt); return; }
      const pb = t.closest("[data-putback]");
      if (pb) { putBack(pb.dataset.putback, pb); return; }
      if (t.closest("[data-upload]")) { upload(); return; }
      const sess = t.closest("[data-open-session]");
      if (sess) { B().openSession && B().openSession(sess.dataset.openSession); return; }
      const row = t.closest(".rw-org-b, .rw-change-t");
      if (row && row.dataset.ref) { select(row.dataset.ref); return; }
      // a click on a line puts the cursor in it
      const line = t.closest("#rwBoxes .rw-line");
      if (line) { select(line.dataset.ref, { from: "page" }); if (!W.cmp) openEditor(line.dataset.ref); return; }
      const tool = t.closest("#rwTools [data-act]");
      if (tool) { toolAct(tool.dataset.act); return; }
      const fix = t.closest("[data-fix]");
      if (fix) { e.preventDefault(); if (fix.dataset.fix === "cut") cutMarked(); else shortenToFit(); return; }
      const unhide = t.closest("[data-unhide]");
      if (unhide) { unhideLine(unhide.dataset.unhide, unhide); return; }
      const popUndo = t.closest("[data-pop-undo]");
      if (popUndo) { hidePop(); toolAct("undo"); return; }
      const undo = t.closest("[data-undo]");
      if (undo) { original(undo.dataset.undo); return; }
      const chip = t.closest("[data-term]");
      if (chip) { W.term = W.term === chip.dataset.term ? null : chip.dataset.term; paintRight(); paintBoxes(); litScroll(); return; }
      const miss = t.closest("[data-miss]");
      if (miss) { closeMenu(); closeEditor(true); if (W.cmp) W.cmp = null; W.panel = "match"; paintBar(); paintRibbon(); kwOpen(miss.dataset.miss); return; }
      const kw = t.closest("[data-kw]");
      if (kw) { kwDo(kw.dataset.kw); return; }
      if (t.closest("#rwGapsBtn")) { W.gapsOpen = !W.gapsOpen; paintRight(); $("#rwGapsBtn")?.focus(); return; }
      if (t.closest("#rwAddSec")) { toggleSectionMenu(); return; }
      const sec = t.closest(".rw-secitem");
      if (sec) { closeMenu(); const s = (W.layout.sections || []).find(x => x.key === sec.dataset.sec); B().openChat && B().openChat(fmt(T("ws.addSecDraft", "Add a {label} section to my resume: "), { label: s ? s.label : sec.dataset.sec })); return; }
      if (t.closest("#rwTplChange")) { B().changeTemplate && B().changeTemplate(); return; }
      // a click on the page outside a line, or anywhere else, puts the line down
      if (!t.closest("#rwTools, #rwEditor, #rwFix, #rwSecMenu, #rwPop")) {
        if (W.ed) closeEditor(true);
        if (t.closest("#rwStage") && W.sel) { W.sel = null; hideTools(); paintBoxes(); paintRibbon(); }
      }
      if (!t.closest("#rwSecMenu, [data-menu-btn]")) closeMenu();
    });
    v.addEventListener("keydown", (e) => {
      if (e.target.closest && e.target.closest("#rwEditor")) return;
      const line = e.target.closest && e.target.closest("#rwBoxes .rw-line");
      if (line && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); select(line.dataset.ref, { from: "page" }); if (!W.cmp) openEditor(line.dataset.ref); return; }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "z") { e.preventDefault(); toolAct(e.shiftKey ? "redo" : "undo"); return; }
      if (e.key === "Escape") {
        if (!$("#rwSecMenu").hidden) { closeMenu(true); return; }
        if (W.cmp) { endCompare(); return; }
        if (W.panel) { const was = W.panel; setPanel(was); (was === "versions" ? $("#rwVersions") : $(`#rwRibbon [data-act="${was}"]`))?.focus(); return; }
        if (W.sel) { const r = W.sel; W.sel = null; hideTools(); paintBoxes(); paintRibbon(); $(`#rwBoxes .rw-line[data-ref="${cssEsc(r)}"]`)?.focus(); }
      }
    });
    // disabled controls explain on hover and on focus
    v.addEventListener("mouseover", (e) => { const d = e.target.closest && e.target.closest('[aria-disabled="true"][data-why]'); if (d) tipShow(d); });
    v.addEventListener("mouseout", (e) => { const d = e.target.closest && e.target.closest('[aria-disabled="true"][data-why]'); if (d && !d.contains(e.relatedTarget)) tipHide(); });
    v.addEventListener("focusin", (e) => { const d = e.target.closest && e.target.closest('[aria-disabled="true"][data-why]'); if (d) tipShow(d); else tipHide(); });

    const box = $("#rwEditor");
    box.addEventListener("input", (e) => {
      if (e.isComposing) return;                  // IME: checked on compositionend
      onEditorInput(G.inputKind(e.inputType));
    });
    box.addEventListener("compositionend", () => onEditorInput("type"));
    // Leaving the box (Tab, a click elsewhere) puts the line down; the window losing focus does not.
    box.addEventListener("focusout", () => setTimeout(() => {
      if (!W.ed || !document.hasFocus()) return;
      const a = document.activeElement;
      if (a === box || (a && a.closest && a.closest("#rwFix"))) return;
      closeEditor(true);
    }, 0));
    // the fix bar's buttons keep the caret in the box
    $("#rwFix").addEventListener("mousedown", (e) => e.preventDefault());
    $("#rwMeter").addEventListener("mousedown", (e) => { if (e.target.closest("[data-fix]")) e.preventDefault(); });
    $("#rwTools").addEventListener("mousedown", (e) => { if (W.ed) e.preventDefault(); });
    box.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter") { e.preventDefault(); const ref = W.ed && W.ed.ref; closeEditor(true); if (ref) $(`#rwBoxes .rw-line[data-ref="${cssEsc(ref)}"]`)?.focus(); }
      else if (e.key === "Escape") {
        e.preventDefault();
        const ref = W.ed && W.ed.ref;
        if (ref) delete W.drafts[ref];             // Escape puts the line back as it was
        closeEditor(false);
        paintApply(); paintMeter();
        if (ref) $(`#rwBoxes .rw-line[data-ref="${cssEsc(ref)}"]`)?.focus();
      }
    });
    new ResizeObserver(() => { applyZoom(); placeBoxes(); if (W.layout && $("#rwImg").dataset.src !== pngUrl()) paintPage(); }).observe($("#rwStage"));
  }

  function litScroll() {
    if (!W.term) return;
    const first = $("#rwBoxes .rw-line.is-term .rw-lbox");
    first && first.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  // Every tool: the row on top, the note on the line, the menus.
  async function toolAct(act, btn) {
    if (act === "sections" || act === "match") { closeEditor(true); setPanel(act); return; }
    if (act === "match-open") { closeMenu(); closeEditor(true); if (W.panel !== "match" || W.cmp) setPanel("match"); return; }
    if (act === "addline") { toggleAddMenu(btn || $('#rwRibbon [data-act="addline"]')); return; }
    if (W.busy) return;                            // one line action at a time
    if (act === "keep") { keepProp(); return; }
    if (act === "drop") { dropProp(); return; }
    if (act === "try") { const P = W.prop; if (!P || P.inBox) return; W.prop = null; closeEditor(false); propose(P.kind, P.ref); return; }
    if (act === "edit") { if (W.ed) $("#rwEditor").focus(); else openEditor(W.sel); return; }
    // the words being typed are kept first, then the tool acts on the line as it now reads
    if (W.ed) {
      const ed = W.ed, text = plain($("#rwEditor")), draft = !!W.prop;
      W.prop = null;
      closeEditor(false);
      if (!draft) await commit(ed.ref, text);
    }
    if (act === "undo" || act === "redo") { await history(act); return; }
    if (!bulletOf(W.sel)) return;
    if (act === "original") original(W.sel);
    else if (act === "rewrite" || act === "shorten") propose(act, W.sel);
    else if (act === "hide") hideLine(W.sel);
    else if (act === "up" || act === "down") moveLine(W.sel, act);
  }

  /* ------------------------------------------------------------------ line actions */
  // Rewrite and Shorten ask the engine for a draft (nothing is saved): it opens in the edit box
  // with the old words in "Before:"; Keep (or Enter) saves it through /api/session/bullet, Undo
  // (or Escape) puts back what was there.
  async function propose(kind, ref) {
    const b = bulletOf(ref);
    if (!b || W.busy) return;
    W.busy = { ref, act: kind };
    showTools();
    let r = null;
    try { r = await postJSON(kind === "rewrite" ? "/api/session/rewrite" : "/api/session/shorten", { ref }); }
    catch (e) { r = { ok: false, error: e.noRoute ? T("ws.notHere", "This needs a newer engine.") : e.message }; }
    W.busy = null;
    if (W.sel !== ref) return;
    if (!r || !r.ok) { showTools(); pop(r && r.error ? r.error : T("ws.tryAgain", "That didn't work. Try again."), true); return; }
    W.prop = { ref, kind, before: b.text, draft: null, inBox: false };
    openEditor(ref, r.text);
  }

  // "Shorten to fit" on a line that is over (the fix bar, or the meter): the draft in the box,
  // shortened by the engine into the line's space.
  async function shortenToFit() {
    if (W.busy) return;
    let ref = W.ed && W.drafts[W.ed.ref] ? W.ed.ref : null;
    if (!ref) {
      const first = overList()[0];
      if (!first) return;
      ref = first.ref;
      if (W.mode !== "edit") setMode("edit");
      select(ref);
      openEditor(ref);
    }
    const d = W.drafts[ref];
    if (!d) return;
    W.busy = { ref, act: "fit" };
    paintFix(); paintMeter();
    let r = null;
    try { r = await postJSON("/api/session/shorten", { ref, text: d.text }); }
    catch (e) { r = { ok: false, error: e.message }; }
    W.busy = null;
    paintFix(); paintMeter();
    if (!W.ed || W.ed.ref !== ref) return;
    if (!r || !r.ok) { pop(r && r.error ? r.error : T("ws.tryAgain", "That didn't work. Try again."), true); return; }
    W.prop = { ref, kind: "shorten", before: d.text, draft: Object.assign({}, d), inBox: true };
    delete W.drafts[ref];
    W.ed.anchor = { text: r.text, caret: r.text.length };
    setEditorText(r.text, null, r.text.length);
    $("#rwEditor").focus();
    setCaret($("#rwEditor"), r.text.length);
    paintFix(); paintApply(); paintMeter(); markOutline();
    showTools();
  }

  function keepProp() {
    const ref = W.ed && W.ed.ref;
    closeEditor(true);
    if (ref) $(`#rwBoxes .rw-line[data-ref="${cssEsc(ref)}"]`)?.focus();
  }

  function dropProp() {
    const P = W.prop;
    if (!P || !W.ed) return;
    const ref = P.ref;
    if (P.inBox) {
      // back to the over draft that was in the box, its extra words marked again
      W.prop = null;
      if (P.draft) W.drafts[ref] = P.draft;
      W.ed.anchor = { text: P.before, caret: P.before.length };
      setEditorText(P.before, P.draft ? P.draft.fit : null, P.before.length);
      hideTools();
      $("#rwEditor").focus();
      paintFix(); paintApply(); paintMeter(); markOutline();
      return;
    }
    delete W.drafts[ref];
    closeEditor(false);
    paintApply(); paintMeter();
    showTools();
    $(`#rwBoxes .rw-line[data-ref="${cssEsc(ref)}"]`)?.focus();
  }

  // Hide and move change the page; the engine answers with the new page map.
  async function lineChange(url, body) {
    W.saving = true; paintMeter();
    let st = null;
    try { st = await B().api(url, body); }
    catch (e) { toast(e.message || T("ws.saveFail", "That change was not saved. Try again.")); }
    W.saving = false;
    W.busy = null;
    if (!st) { paintMeter(); if (W.sel) showTools(); return null; }
    if (st.edit_ok === false) {
      if (st.layout && st.layout.page) W.layout = st.layout;
      paint();
      if (W.sel) showTools();
      pop(st.edit_error || T("ws.notKept", "That change was not kept."), true);
      return null;
    }
    W.problems = [];
    W.versions = null;                        // the page changed: Versions asks again
    W.st = st;
    if (B().syncState) B().syncState(st);
    if (st.layout && st.layout.page) W.layout = st.layout; else await loadLayout();
    return st;
  }

  async function hideLine(ref) {
    const b = bulletOf(ref);
    if (!b) return false;
    const text = b.text;
    const k = scale(), box = k ? G.boxesPx(b.lines, W.layout.page.w_pt, $("#rwImg").clientWidth)[0] : null;
    W.busy = { ref, act: "hide" };
    showTools();
    const st = await lineChange("/api/session/line_hide", { ref, hidden: true });
    if (!st) return false;
    delete W.drafts[ref];
    W.sel = null;
    hideTools();
    pushUndo({ undo: () => unhideLine(ref), redo: () => { const r = refFor(ref, text); return r ? hideLine(r) : false; } });
    paint();
    popUndo(T("ws.hidden", "Line hidden. Find it under Jobs and projects to show it again."), null, box);
    return true;
  }

  async function unhideLine(ref, btn) {
    if (W.busy) return false;
    W.busy = { ref, act: "unhide" };
    if (btn) btn.setAttribute("aria-busy", "true");
    const st = await lineChange("/api/session/line_hide", { ref, hidden: false });
    if (btn) btn.removeAttribute("aria-busy");
    if (!st) { paint(); return false; }
    paint();
    if (bulletOf(ref)) select(ref);
    return true;
  }

  async function moveLine(ref, dir) {
    const b = bulletOf(ref);
    if (!b) return false;
    const text = b.text;
    W.busy = { ref, act: dir };
    showTools();
    const st = await lineChange("/api/session/line_move", { ref, dir });
    if (!st) return false;
    const to = st.moved_to || ref;
    delete W.drafts[ref];
    W.sel = to;
    const back = dir === "up" ? "down" : "up";
    pushUndo({ undo: () => { const r = refFor(to, text); return r ? moveLine(r, back) : false; },
               redo: () => { const r = refFor(ref, text); return r ? moveLine(r, dir) : false; } });
    paint();
    select(to, { from: "page" });
    $(`#rwRibbon [data-act="${dir}"]`)?.focus({ preventScroll: true });
    return true;
  }

  // A short note with Undo (after Hide), near where the line was.
  function popUndo(text, undo, at) {
    const p = $("#rwPop");
    p.innerHTML = `<span>${esc(text)}</span><button type="button" class="rw-pop-undo" data-pop-undo>${esc(T("ws.undo", "Undo"))}</button>`;
    p.hidden = false;
    if (at) { p.style.top = at.top + "px"; p.style.left = at.left + "px"; p.style.right = ""; }
    clearTimeout(popTimer);
    popTimer = setTimeout(hidePop, 8000);
  }

  // Original: the line as it was before tailoring, through the same gate as any edit.
  async function original(ref) {
    const c = changed().find(x => x.ref === ref);
    if (!c || !c.before) return;
    const r = await fitCheck(ref, c.before);
    if (r && r.ok !== false && !r.fits) {
      W.sel = ref; paintBoxes();
      pop(T("ws.origNoFit", "Your original words no longer fit. Shorten something first."), true);
      return;
    }
    delete W.drafts[ref];
    await save(ref, c.before);
  }

  async function showRole(id, show, btn) {
    if (!id) return false;
    if (btn) btn.setAttribute("aria-busy", "true");
    let st = null;
    try { st = await B().api("/api/session/shown", { id, show }); }
    catch (e) { toast(e.message); }
    if (btn && btn.isConnected) btn.removeAttribute("aria-busy");
    if (!st) return false;
    W.st = Object.assign({}, W.st || {}, st);
    W.versions = null;
    if (B().syncState) B().syncState(st);
    if (st.choice_error) toast(st.choice_error);
    else pushUndo({ undo: () => showRole(id, !show), redo: () => showRole(id, show) });
    if (await loadLayout()) paint();
    return !st.choice_error;
  }

  const ICON = {
    check: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    tick: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8.5l2.5 2.5L12 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    warn: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5l6 11H2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6.5v3.2M8 11.6v.1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
    plus: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
    chev: `<svg class="rw-ic rw-chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    pen: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5l3 3L6 13H3v-3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`,
    undo: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 6.5H10a3 3 0 0 1 0 6H7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M7.5 4l-2.5 2.5L7.5 9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    spark: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2l1.3 4 4 1.3-4 1.3L8 12.6l-1.3-4-4-1.3 4-1.3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`,
    short: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 5h11M2.5 8h7M2.5 11h4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
    eye: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 2.5l11 11M6.9 4.1A6.5 6.5 0 0 1 14.5 8a9 9 0 0 1-2 2.4M4.2 4.2A9 9 0 0 0 1.5 8s2.6 4.5 6.5 4.5a6 6 0 0 0 2.8-.7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    up: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M4 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    down: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M4 9l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    redo: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 6.5H6a3 3 0 0 0 0 6h3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M8.5 4L11 6.5 8.5 9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    list: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4.5h7.5M6 8h7.5M6 11.5h7.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="3" cy="4.5" r="1" fill="currentColor"/><circle cx="3" cy="8" r="1" fill="currentColor"/><circle cx="3" cy="11.5" r="1" fill="currentColor"/></svg>`,
    x: `<svg class="rw-ic" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
    spin: `<svg class="rw-ic rw-spin" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5a5.5 5.5 0 1 1-5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  };

  /* (2026-12-19, the owner: "go straight to the resume created page ... then click apply") The
     first-run tour's cut to this page after Tailor & apply: the real resume page with its Apply,
     showing a picture of the Classic template's full sample page (app.js tourResumeSrc). Nothing is built,
     saved or sent; tourEnd puts back what the page held before. */
  let TOUR_SAVED = null;
  function tourShow(o) {
    const img = $("#rwImg");
    if (!view() || !img || !o || !o.src || W.ed) return false;
    if (!TOUR_SAVED) {
      TOUR_SAVED = {
        W: { st: W.st, layout: W.layout, zoom: W.zoom, panel: W.panel, sel: W.sel, mode: W.mode, cmp: W.cmp,
             problems: W.problems, drafts: W.drafts, kw: W.kw, term: W.term },
        img: { src: img.getAttribute("src"), dsrc: img.dataset.src, hidden: img.hidden },
      };
    }
    W.tour = true;
    W.st = { role: String(o.role || ""), company: String(o.company || ""), apply: true, phase: "review" };
    W.layout = { page: { w_pt: 612, h_pt: 792 }, png: o.src, bullets: [], fields: [], sections: [], fill: {} };
    W.zoom = null; W.panel = null; W.sel = null; W.mode = "edit"; W.cmp = null;
    W.problems = []; W.drafts = {}; W.kw = null; W.term = null;
    W.pngGen++;
    img.src = o.src; img.dataset.src = o.src; img.hidden = false;
    B().showView && B().showView("resume");
    paint();
    return true;
  }
  function tourEnd() {
    if (!TOUR_SAVED) return;
    const s = TOUR_SAVED;
    TOUR_SAVED = null;
    W.tour = false;
    Object.assign(W, s.W);
    W.pngGen++;
    const img = $("#rwImg");
    if (img) {
      if (s.img.src) img.setAttribute("src", s.img.src); else img.removeAttribute("src");
      if (s.img.dsrc) img.dataset.src = s.img.dsrc; else delete img.dataset.src;
      img.hidden = s.img.hidden;
    }
    try { paint(); } catch { /* the next open paints it */ }
  }

  window.SJWorkspace = {
    detect, takesOver, onState, open, viewShown, build, buildTick, chatPanel, asksPaint, tourShow, tourEnd,
    tourOn: () => !!W.tour,
    get available() { return W.available === true; },
    // for tests and the e2e: what the workspace holds now
    /** Re-read the page map and repaint (after a change made outside the workspace). */
    refresh: async () => { if (await loadLayout()) paint(); },
    _state: () => ({ mode: W.mode, panel: W.panel, zoom: W.zoom, undo: W.undo.length, redo: W.redo.length, sel: W.sel, drafts: JSON.parse(JSON.stringify(W.drafts)), problems: W.problems.slice(), editing: W.ed ? W.ed.ref : null }),
  };
  // the page's area grew or shrank past the point where the questions fit beside the page (the
  // window resized, or the job's site pane opened or closed): they move
  let askRoomWas = null;
  const askRoomCheck = () => {
    if (!isOn() || !askData()) return;
    const r = askRoom();
    if (r !== askRoomWas) { askRoomWas = r; asksPaint(); }
  };
  window.addEventListener("resize", askRoomCheck);
  if (window.ResizeObserver && document.getElementById("view-resume")) {
    new ResizeObserver(() => askRoomCheck()).observe(document.getElementById("view-resume"));
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { wire(); detect(); });
  else { wire(); detect(); }
})();

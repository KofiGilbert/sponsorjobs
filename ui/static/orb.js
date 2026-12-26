/* The Orb's page (shell-electron/orb_view.js). It draws the ball and its bubble, and reports what
   the person did. It holds no data and decides nothing: the app page sends what to show
   (window.orbShell.onUpdate) and is told about every click (window.orbShell.event).

   The bubble is a copy of an element in the app page (the Browser bar's status line during
   Autofill, or a nudge line), sent as a small tree of plain nodes (tag, class, text, a few safe
   attributes). It is rebuilt here with createElement and textContent only, never as markup, so a
   job site's words can never become code. A click, a typed answer or Enter on the copy is sent
   back with the node's path, and the app page plays it on the original. */
(() => {
  "use strict";
  const S = window.orbShell;
  const $ = (s) => document.querySelector(s);
  const root = $("#orbRoot"), ball = $("#orb"), bubble = $("#orbBubble"), menu = $("#orbMenu"), badge = $("#orbBadge");
  if (!S || !root) return;

  const TAGS = new Set(["span", "div", "button", "ol", "ul", "li", "input", "strong", "em", "b", "i", "p", "small"]);
  const ATTRS = ["title", "aria-label", "aria-pressed", "aria-expanded", "placeholder", "data-pick", "min", "max", "step"];
  let data = { labels: {} };
  let treeKey = "";
  let chimeSeen = 0;
  let talkTimer = null;

  // ---------------------------------------------------------------- the bubble
  function build(node, path) {
    if (!node) return null;
    if (typeof node.t === "string") return document.createTextNode(node.t);
    if (!TAGS.has(node.tag)) return null;
    const el = document.createElement(node.tag);
    if (node.cls) el.className = String(node.cls);
    el.dataset.p = path.join(".");
    for (const a of ATTRS) if (node.a && typeof node.a[a] === "string") el.setAttribute(a, node.a[a]);
    if (node.hidden) el.hidden = true;
    if (node.disabled) el.disabled = true;
    if (node.tag === "button") el.type = "button";
    if (node.tag === "input") { el.type = node.type === "range" ? "range" : "text"; el.value = node.value || ""; rangeFill(el); }
    (node.c || []).forEach((ch, i) => { const k = build(ch, path.concat(i)); if (k) el.appendChild(k); });
    return el;
  }

  // a slider's filled part (orb.css .bb-range reads --v)
  function rangeFill(el) {
    if (el.type !== "range") return;
    const lo = Number(el.min) || 0, hi = Number(el.max) || 100;
    el.style.setProperty("--v", ((Number(el.value) - lo) / Math.max(1, hi - lo)) * 100 + "%");
  }
  // (2026-12-26) Maud's volume slider under the person's finger: a redraw would drop their drag, so
  // the same bubble is brought up to date in place (the speaker's picture and words), and anything
  // else waits for them to let go
  let held = null, waiting = null;
  function patch(el, node, path) {
    if (!el || !node || typeof node.t === "string") return;
    if (node.cls != null && el.className !== node.cls) el.className = String(node.cls);
    for (const a of ATTRS) if (node.a && typeof node.a[a] === "string") el.setAttribute(a, node.a[a]);
    (node.c || []).forEach((ch, i) => patch(bubble.querySelector(`[data-p="${CSS.escape(path.concat(i).join("."))}"]`), ch, path.concat(i)));
  }
  const shape = (n) => (!n ? "" : typeof n.t === "string" ? n.t : n.tag + "(" + (n.c || []).map(shape).join(",") + ")");
  function letGo() {
    if (!held) return;
    held = null;
    if (waiting) { const w = waiting.tree; waiting = null; renderBubble(w); }
  }
  bubble.addEventListener("pointerdown", (e) => { if (e.target && e.target.type === "range") held = e.target; });
  for (const ev of ["pointerup", "pointercancel", "blur"]) window.addEventListener(ev, letGo);

  let treeNow = null;
  function renderBubble(tree) {
    const key = tree ? JSON.stringify(tree) : "";
    if (key === treeKey) return;
    if (held && bubble.contains(held)) {
      waiting = { tree };
      if (tree && shape(tree) === shape(treeNow)) patch(bubble.firstElementChild, tree, []);
      return;
    }
    treeNow = tree;
    // keep the person's place: a box they are typing in keeps its words, caret and focus
    const act = document.activeElement;
    // (2026-12-18, the owner saw Back ringed after Next) only a box being typed in keeps the focus;
    // a pressed button never hands it to whatever button takes its place
    const typing = act && /^(INPUT|TEXTAREA)$/.test(act.tagName);
    const keep = typing && bubble.contains(act) && act.dataset ? { p: act.dataset.p, v: act.value, s: act.selectionStart, e: act.selectionEnd } : null;
    const before = bubble.textContent;
    treeKey = key;
    bubble.textContent = "";
    if (!tree) { bubble.hidden = true; return; }
    const el = build(tree, []);
    if (el) bubble.appendChild(el);
    bubble.hidden = false;
    if (keep && keep.p) {
      const again = bubble.querySelector(`[data-p="${CSS.escape(keep.p)}"]`);
      if (again) {
        if (again.tagName === "INPUT" && keep.v != null) { again.value = keep.v; rangeFill(again); }
        again.focus();
        try { if (again.setSelectionRange && keep.s != null) again.setSelectionRange(keep.s, keep.e); } catch { /* fine */ }
      }
    }
    // new words: the mouth moves while they arrive
    if (bubble.textContent !== before) talk();
  }

  function talk() {
    root.classList.add("is-talking");
    clearTimeout(talkTimer);
    talkTimer = setTimeout(() => root.classList.remove("is-talking"), 1200);
  }

  const pathOf = (el) => (el && el.dataset && el.dataset.p != null ? el.dataset.p.split(".").filter(Boolean).map(Number) : null);
  bubble.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t || !bubble.contains(t) || t.disabled) return;
    // (2026-12-21) "Upload your resume": the file picker opens in this same click (it needs the
    // click), while the app opens the chat at the question, where the file then lands
    if (t.dataset.pick === "file") { const f = document.querySelector("#ocFile"); if (f) f.click(); }
    S.event({ kind: "act", op: "click", p: pathOf(t), label: t.textContent || "" });
  });
  bubble.addEventListener("input", (e) => {
    const t = e.target;
    if (t && t.tagName === "INPUT") { rangeFill(t); S.event({ kind: "act", op: "input", p: pathOf(t), value: t.value }); }
  });
  // (2026-12-02) the fill's trail waits while the person's pointer rests on the bubble
  bubble.addEventListener("mouseenter", () => S.event({ kind: "hover", on: true }));
  bubble.addEventListener("mouseleave", () => S.event({ kind: "hover", on: false }));
  bubble.addEventListener("keydown", (e) => {
    const t = e.target;
    if (t && t.tagName === "INPUT" && e.key === "Enter") { e.preventDefault(); S.event({ kind: "act", op: "key", key: "Enter", p: pathOf(t) }); }
    // (2026-12-18) Esc in the bubble also tells the app page: it ends Maud's tour there
    if (e.key === "Escape") { ball.focus(); S.event({ kind: "act", op: "esc" }); }
  });

  // ---------------------------------------------------------------- sound: a soft two-note chime
  let audio = null;
  function chime() {
    if (data.muted) return;
    try {
      audio = audio || new AudioContext();
      const t0 = audio.currentTime;
      [[880, 0], [1318.5, 0.11]].forEach(([f, at]) => {
        const o = audio.createOscillator(), g = audio.createGain();
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0, t0 + at);
        g.gain.linearRampToValueAtTime(0.045, t0 + at + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.32);
        o.connect(g).connect(audio.destination);
        o.start(t0 + at); o.stop(t0 + at + 0.34);
      });
    } catch { /* no audio: fine */ }
  }

  // ---------------------------------------------------------------- the scenes (2026-11-30)
  // Loops: rest, write, type, sleep. Once: getwork -> write, putaway -> rest, getcomp -> type, putcomp -> rest,
  // doze -> sleep, wake -> whatever is wanted.
  // (2026-12-01, Kofi) two kinds of work: building a resume is WRITING (pen and board); Autofill and the apply
  // agent filling a form is TYPING (he pulls up a small beige 90s computer and types). The app says which
  // (data.work "type" or "write"); a switch between them puts the one away before getting the other out.
  // Busy (the app's "writing", "working" or "thinking" state): get to work once, then write. Every other
  // state: rest, awake and waiting for work.
  // (2026-12-02, Kofi) "it should never fall asleep when I am on the computer or moving the mouse around
  // in the app; only after about 5 mins of inactivity." Sleep follows the PERSON, not the app: the shell
  // reports how long the computer has had no keyboard or mouse input (Electron's powerMonitor, the
  // signal Teams uses for Away after 5 minutes) and whether the screen is locked (main.js, orb:idle).
  // No input for IDLE_SLEEP_S, or a locked screen, with no work, bubble or anything that needs the
  // person: doze, then sleep. The moment there is input again he wakes (the wake clip) and rests.
  // Quiet hours (the app's "sleeping") only silence him; he sleeps then by the same rule. Without the
  // shell's report (tests, a plain browser) input on this page is the signal. A click (a "poke") on
  // him while asleep wakes him and does nothing else.
  const V = { rest: $("#orbRest"), getwork: $("#orbGetwork"), putaway: $("#orbPutaway"), write: $("#orbWrite"), doze: $("#orbDoze"), sleep: $("#orbSleep"), wake: $("#orbWake"), scratch: $("#orbScratch"),
              getcomp: $("#orbGetcomp"), type: $("#orbType"), putcomp: $("#orbPutcomp"),
              deskturn: $("#orbDeskturn"), deskwait: $("#orbDeskwait"), deskturnback: $("#orbDeskturnback") };
  // each kind of work: its get-out clip, its loop, its put-away clip
  const WORK = { writing: { get: "getwork", loop: "write", put: "putaway" }, typing: { get: "getcomp", loop: "type", put: "putcomp" } };
  const LOOP_OF = { write: "writing", type: "typing" };
  const ONCE = new Set(["getwork", "putaway", "getcomp", "putcomp", "doze", "wake", "deskturn", "deskturnback"]);
  const isWork = (w) => w === "writing" || w === "typing";
  const IDLE_SLEEP_S = Number(window.__orbIdleSleepS) > 0 ? Number(window.__orbIdleSleepS) : 300;   // tests may shorten it
  const WAKE_S = Math.min(3, IDLE_SLEEP_S / 2);                              // input this recent ends a sleep
  // (2026-11-30, Kofi) idle life: now and then, while resting, he unfolds an arm and scratches his head
  const SCRATCH_MIN = (window.__orbScratchMs | 0) || 25000, SCRATCH_SPREAD = 25000;
  const reduceMotion = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  let cur = "", ready = false, away = false, scratchTimer = null;
  let looking = null;                                         // the gaze still showing over the rest clip (see below), or null
  // (2026-12-14, the owner) "desk": at the computer between the pages of one application, or while
  // the person answers something, NOT typing. No clip of its own: it is the typing loop (type.webm)
  // held still on its first frame, the "computer key" pose that getcomp ends on and putcomp starts
  // from, so getting to it, typing again and putting the computer away never jump.
  const CLIP_OF = { desk: "type" };
  // (2026-12-14, the owner: "isn't she supposed to be looking at me as if she is waiting for me to
  // complete my part, rather than looking at her screen?") "deskwait": the application waits on the
  // PERSON (the app's "needs": a question, a field only they can fill, the email or code step, a
  // sign-in wall). From the typing key frame she turns to look at them (deskturn), then waits
  // looking at them (deskwait, a loop that starts and ends on deskturn's last frame). When the fill
  // goes on she turns back to the screen (deskturnback, deskturn backwards, ending on the typing
  // key frame) and types, or waits at the desk, or puts the computer away. Higgsfield clips only.
  const hasDeskWait = () => !!(V.deskturn && V.deskwait && V.deskturnback);
  // deskwait is left at once, except during its blink (about 2.7 s to 3.3 s): the blink finishes first
  const WAIT_BLINK = [2.7, 3.3];
  function show(name) {
    if (looking || blinking) dropLook();                      // any scene change: the clip takes over at once
    cur = name;
    const clipName = CLIP_OF[name] || name;
    for (const [k, v] of Object.entries(V)) {
      if (!v) continue;
      const on = k === clipName;
      v.classList.toggle("is-on", on);
      if (!on && !v.paused) v.pause();
    }
    const v = V[clipName];
    if (!v) return;
    try { v.currentTime = 0; } catch { /* fine */ }
    if (name === "desk") { if (!v.paused) v.pause(); return; }   // held on the key frame: waiting, hands still
    if (name === "rest") setTimeout(lookAgain, 0);            // back at rest: straight back to where the pointer is
    if (reduceMotion && v.loop) return;                       // reduced motion: the loop's first frame, still
    v.play().catch(() => { /* fine */ });
  }
  // (2026-12-01, Kofi) any busy state plays the work scene, not only resume writing: during an
  // application the agent's "working"/"thinking" left him resting with folded arms
  const BUSY = new Set(["writing", "working", "thinking", "typing"]);
  const hasComputer = () => !!(V.getcomp && V.type && V.putcomp);
  // nothing for him to do: the app is idle, or in quiet hours (which never put him to sleep by themselves)
  const calm = () => data.state === "idle" || data.state === "sleeping" || !data.state;
  function wanted() {
    if (BUSY.has(data.state)) return (data.state === "typing" || data.work === "type") && hasComputer() ? "typing" : "writing";
    if (data.desk && hasComputer()) return data.state === "needs" && hasDeskWait() ? "deskwait" : "desk";   // one application still open: at the computer, waiting (on the person: looking at them)
    if (away && calm() && !data.bubble) return "sleeping";
    return "rest";
  }
  function update() {
    paintState();
    if (!ready) return;
    if (ONCE.has(cur)) return;                                              // a one-shot clip finishes first
    if (cur === "scratch" && !isWork(wanted())) return;                     // a scratch finishes first (work interrupts it)
    const w = wanted();
    if (LOOP_OF[cur] && LOOP_OF[cur] !== w && V[WORK[LOOP_OF[cur]].put]) { putAwaySoon(); return; }   // that work ended: put away first
    if (cur === "deskwait" && w !== "deskwait") { leaveWaitSoon(); return; }                        // turn back to the screen first
    if (cur === "desk" && w !== "desk") { show(w === "typing" ? "type" : w === "deskwait" ? "deskturn" : "putcomp"); return; }   // typing again, looking up at the person, or the computer away
    if (w === "desk" || w === "deskwait") { if (cur !== w) show(cur === "sleep" ? "wake" : "getcomp"); return; }
    if (isWork(w)) { if (cur !== WORK[w].loop) show(cur === "sleep" ? "wake" : WORK[w].get); }
    else if (w === "sleeping") { if (cur !== "sleep") show(cur === "rest" ? "doze" : "sleep"); }
    else if (cur === "sleep") show("wake");
    else if (cur !== "rest") show("rest");
    armScratch();
  }
  // the drawn ball's look (before the clips load, or without them): eyes closed only while he sleeps
  function paintState() {
    const s = data.state || "idle";
    root.dataset.state = s === "idle" || s === "sleeping" ? (wanted() === "sleeping" ? "sleeping" : "idle") : s;
  }
  // (2026-12-01, Kofi) put away: when the work ends he flips the board back over his head, puts the pen
  // behind his ear and folds his arms (get-to-work played backwards), instead of a cut to rest. He first
  // finishes the writing pass: the clip starts only where writing.webm is in its first frame's pose (same
  // gaze, no tongue), so there is no jump; at most about 7.3 s after the work ends. PUT_AT: those moments
  // in writing.webm, in seconds (mid-loop poses differ in gaze or show the tongue, measured 2026-12-01).
  // The typing loop (type.webm) starts and ends on the same frame (the computer key), so its put away
  // (putcomp) starts cleanly at the loop's first or last quarter second.
  const PUT_AT = [[0, 0.26], [7.58, 99]];
  const TYPE_AT = () => { const d = V.type && V.type.duration > 0 ? V.type.duration : 6; return [[0, 0.2], [d - 0.25, 99]]; };
  let putWait = false;
  function putAwaySoon() {
    if (putWait) return;
    putWait = true;
    const loop = cur, work = LOOP_OF[loop], v = V[loop];
    const at = loop === "type" ? TYPE_AT() : PUT_AT;
    // the typing pass ends at its seam: then the computer goes away, or (one application still open)
    // he stops on the key frame and waits at it
    const go = () => { putWait = false; const w = wanted(); if (cur === loop && w !== work) show(loop === "type" && (w === "desk" || w === "deskwait") ? (w === "desk" ? "desk" : "deskturn") : WORK[work].put); };
    const guard = setTimeout(go, 9000);                     // a hidden view may stop giving frames
    const tick = () => {
      if (!putWait) return;
      if (cur !== loop || wanted() === work) { putWait = false; clearTimeout(guard); return; }   // work came back
      const t = v.currentTime;
      if (v.paused || at.some(([a, b]) => t >= a && t <= b)) { clearTimeout(guard); go(); return; }
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(tick); else setTimeout(tick, 40);
    };
    tick();
  }
  // the person's part is done (or the application ended): from deskwait, outside its blink, she turns
  // back to the screen (deskturnback ends on the typing key frame, where type, desk and putcomp start)
  let leaveWait = false;
  function leaveWaitSoon() {
    if (leaveWait) return;
    leaveWait = true;
    const v = V.deskwait;
    const go = () => { leaveWait = false; if (cur === "deskwait" && wanted() !== "deskwait") show("deskturnback"); };
    const guard = setTimeout(go, 1200);
    const tick = () => {
      if (!leaveWait) return;
      if (cur !== "deskwait" || wanted() === "deskwait") { leaveWait = false; clearTimeout(guard); return; }   // asked again: keep waiting
      const t = v.currentTime;
      if (v.paused || t < WAIT_BLINK[0] || t > WAIT_BLINK[1]) { clearTimeout(guard); go(); return; }
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(tick); else setTimeout(tick, 40);
    };
    tick();
  }
  function armScratch() {
    clearTimeout(scratchTimer);
    if (!V.scratch || reduceMotion || cur !== "rest" || away || !calm() || data.bubble) return;
    scratchTimer = setTimeout(() => {
      // not while the pointer moves; a pointer at rest does not freeze him: the scratch, then his eyes back on it
      if (cur === "rest" && !away && calm() && !data.bubble && !blinking && (!looking || Date.now() - movedAt >= SCRATCH_STILL_MS)) show("scratch");
      else armScratch();
    }, SCRATCH_MIN + Math.random() * SCRATCH_SPREAD);
  }
  // ---- his eyes follow the mouse (2026-12-02, Kofi: "go ahead with the eyes following my mouse")
  // While he rests (folded arms, awake, no work, no scratch, no doze or sleep), nine stills of the rest
  // clip's first frame, identical but for the pupils (made from Higgsfield edits of the approved rest
  // picture, only the eyes pasted onto the shipped frame), show where the pointer is: eight 45-degree
  // sectors around his eyes, and "at you" when it is on or near him. A still fades in over the clip
  // (FADE_MS); he keeps looking while the pointer rests (the clip comes back only for a scene, from its first frame, which is
  // the centre still, so nothing jumps. A bubble does not stop it: he rests either way, and looking at
  // the pointer as it reaches for his buttons reads as attention. Work, a scratch, a doze or sleep take
  // over at once (show() drops the still). The shell sends the pointer's place on the whole screen
  // (main.js, orb:cursor, about 12 times a second and only when it moved); without it (a plain browser,
  // tests) only a pointer over this small page counts. Reduced motion: no fades, the eyes still follow.
  const LOOKS = ["c", "r", "ur", "u", "ul", "l", "dl", "d", "dr"];        // sector i (0 = right, counter-clockwise) is LOOKS[i + 1]
  const LOOK = {};
  for (const k of LOOKS) LOOK[k] = $("#orbLook-" + k);
  const EYE_X = 0.49, EYE_Y = 0.476;          // between his eyes, as a fraction of the ball's box (frame 778x740: 381, 352)
  const DEAD_IN = 64, DEAD_OUT = 76;          // CSS px from his eyes: nearer looks at you (hysteresis between the two)
  const SECTOR_SLACK = 8;                     // degrees past a sector's edge before the next sector wins
  const FADE_MS = 120;
  // (2026-12-02, Kofi's photos) he keeps looking while the pointer rests: the rest clip's own eyes wander
  // (often to the right), so going back to it after 2.5 s read as "the tracking breaks". 0 = hold; tests may set it.
  const LOOK_HOLD_MS = Number(window.__orbLookHoldMs) > 0 ? Number(window.__orbLookHoldMs) : 0;
  const SCRATCH_STILL_MS = 10000;             // the pointer still this long: a scratch may come even while he looks
  // (2026-12-14, the owner: "when i stop moving the mouse pointer, her eye stays fixed in that direction
  // forever ... make her blink and look straight at me if ... i stop for about 15secs") the pointer still
  // this long while she looks away: she blinks and looks at the person (look_c) until it moves again.
  // The blink is the rest clip's own (rest.webm frames 63 to 65, measured 2026-12-14: frame 63 only a
  // thin top lid, 64 half closed, 65 opening, 66 open again); nothing is drawn. The clip is started on
  // frame 62, still hidden under the gaze still; the still goes the moment frame 64 shows, so the pupils
  // change behind the half-closed lids (cut on frame 63 the swap showed a frame before the lids did), and
  // look_c (the clip's first frame) fades in once frame 66 shows.
  const IDLE_LOOK_MS = Number(window.__orbIdleLookMs) > 0 ? Number(window.__orbIdleLookMs) : 15000;   // tests may shorten it
  const BLINK_FROM = 2.59, BLINK_SHUT = 2.66, BLINK_OPEN = 2.745;   // rest.webm seconds: frame 62 (open), 64 (half closed), 66 (open)
  const BLINK_GUARD_MS = 500;                 // a hidden view may stop giving frames: look at the person anyway
  let lookTimer = null, fadeTimer = null, lookZ = 1, movedAt = 0, lastPtr = null;
  let idleLookTimer = null, blinking = 0, blinkGuard = null;   // blinking: 0, 1 (clip on frame 62 under the still), 2 (the blink shows)
  const hasLooks = () => LOOKS.every((k) => LOOK[k] && LOOK[k].complete !== false && LOOK[k].naturalWidth !== 0);
  const mayLook = () => ready && cur === "rest" && !away && !putWait && wanted() === "rest" && hasLooks();
  // which still for a pointer dx, dy (CSS px from his eyes, y down), given the one showing now
  function gazeFor(dx, dy, now) {
    const d = Math.hypot(dx, dy);
    if (d < DEAD_IN || (now === "c" && d < DEAD_OUT)) return "c";
    const ang = Math.atan2(-dy, dx) * 180 / Math.PI;                       // 0 right, 90 up
    const i = now && now !== "c" ? LOOKS.indexOf(now) - 1 : -1;
    if (i >= 0) {
      const off = Math.abs(((ang - i * 45) % 360 + 540) % 360 - 180);      // degrees from that sector's middle
      if (off <= 22.5 + SECTOR_SLACK) return now;                          // keep it: no flicker on a border
    }
    return LOOKS[((Math.round(ang / 45) % 8) + 8) % 8 + 1];
  }
  function lookAt(k) {
    stopBlink();
    clearTimeout(lookTimer);
    if (LOOK_HOLD_MS) lookTimer = setTimeout(lookBack, LOOK_HOLD_MS);
    if (k === looking) return;
    const was = looking, el = LOOK[k];
    looking = k;
    clearTimeout(fadeTimer);
    for (const o of LOOKS) if (o !== k && o !== was && LOOK[o]) LOOK[o].classList.remove("is-on", "is-leaving");
    el.classList.remove("is-leaving");
    el.style.zIndex = String(++lookZ);                                      // the new one fades in ON TOP of what shows
    el.classList.add("is-on");
    const settle = () => {
      if (was && was !== looking && LOOK[was]) LOOK[was].classList.remove("is-on");
      if (V.rest && looking && !V.rest.paused) { V.rest.pause(); try { V.rest.currentTime = 0; } catch { /* fine */ } }
    };
    if (reduceMotion) settle(); else fadeTimer = setTimeout(settle, FADE_MS);
  }
  // still for LOOK_HOLD_MS: the clip again from its first frame (the centre still), the still fades off it
  function lookBack() {
    clearTimeout(lookTimer); lookTimer = null;
    if (!looking) return;
    const el = LOOK[looking];
    looking = null;
    clearTimeout(fadeTimer);
    if (V.rest && cur === "rest") {
      try { V.rest.currentTime = 0; } catch { /* fine */ }
      if (!reduceMotion) V.rest.play().catch(() => { /* fine */ });
    }
    for (const o of LOOKS) if (LOOK[o] && LOOK[o] !== el) LOOK[o].classList.remove("is-on", "is-leaving");
    if (reduceMotion) { el.classList.remove("is-on"); return; }
    el.classList.remove("is-on");
    el.classList.add("is-leaving");                                         // fades out over the playing clip
    fadeTimer = setTimeout(() => el.classList.remove("is-leaving"), FADE_MS);
  }
  // a scene takes over: the stills go at once
  function dropLook() {
    const wasBlinking = !!blinking;
    stopBlink(); clearTimeout(idleLookTimer);
    clearTimeout(lookTimer); clearTimeout(fadeTimer); lookTimer = null;
    const was = looking || wasBlinking;
    looking = null;
    for (const k of LOOKS) if (LOOK[k]) LOOK[k].classList.remove("is-on", "is-leaving");
    if (was && cur === "rest" && V.rest && V.rest.paused && !reduceMotion) V.rest.play().catch(() => { /* fine */ });
  }
  // the pointer at (x, y) in this page's CSS px
  function pointerAt(x, y, again) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (!again) { movedAt = Date.now(); lastPtr = { x, y }; }
    if (!mayLook()) { if (looking || blinking) dropLook(); return; }
    if (data.tour) { if (looking !== "c" && !blinking) lookAt("c"); return; }   // the tour: at the person, whatever the pointer does
    const r = ball.getBoundingClientRect();
    if (!(r.width > 0)) return;
    const dx = x - ((r.left || 0) + r.width * EYE_X), dy = y - ((r.top || 0) + r.height * EYE_Y);
    lookAt(gazeFor(dx, dy, looking));
    armIdleLook();
  }
  // the shell sends only moves: back in rest (after a scratch, work, a wake) he looks at where it already
  // is, or, the pointer still for IDLE_LOOK_MS by then, at the person (look_c is the clip's first frame)
  function lookAgain() {
    if (cur !== "rest") return;
    if (data.tour) { if (mayLook() && looking !== "c") lookAt("c"); return; }   // (2026-12-20) the tour: at the person
    if (!lastPtr) return;
    if (Date.now() - movedAt >= IDLE_LOOK_MS && mayLook()) lookAt("c");
    else pointerAt(lastPtr.x, lastPtr.y, true);
  }
  // looking away and the pointer still: when IDLE_LOOK_MS has passed since it last moved, blink and look at the person
  function armIdleLook() {
    clearTimeout(idleLookTimer); idleLookTimer = null;
    if (!looking || looking === "c") return;
    idleLookTimer = setTimeout(idleLook, Math.max(0, movedAt + IDLE_LOOK_MS - Date.now()));
  }
  function idleLook() {
    idleLookTimer = null;
    if (!mayLook() || !looking || looking === "c" || blinking) return;
    if (Date.now() - movedAt < IDLE_LOOK_MS) { armIdleLook(); return; }
    if (reduceMotion || !V.rest) { lookAt("c"); return; }                  // reduced motion: straight to the person, no blink
    blink();
  }
  function stopBlink() {
    if (!blinking) return;
    const hidden = blinking === 1 && looking;                               // the clip still under the gaze still
    blinking = 0; clearTimeout(blinkGuard); blinkGuard = null;
    if (hidden && V.rest) { V.rest.pause(); try { V.rest.currentTime = 0; } catch { /* fine */ } }   // as it was
  }
  // the rest clip's own blink, then look_c (see IDLE_LOOK_MS)
  function blink() {
    const v = V.rest, el = LOOK[looking];
    clearTimeout(fadeTimer);
    blinking = 1;
    try { v.currentTime = BLINK_FROM; } catch { /* fine */ }
    v.play().catch(() => { /* fine */ });                                    // hidden under the still for now
    const shut = () => {                                                     // the lids half closed: the still goes at once
      blinking = 2;
      for (const k of LOOKS) if (LOOK[k]) LOOK[k].classList.remove("is-on", "is-leaving");
      looking = null;
    };
    const open = () => { stopBlink(); if (mayLook()) lookAt("c"); };         // eyes open again: at the person
    const guard = () => { if (blinking === 1) { stopBlink(); if (mayLook()) lookAt("c"); } else open(); };   // no frames yet: a plain fade to look_c
    blinkGuard = setTimeout(guard, BLINK_GUARD_MS);
    const tick = (_now, meta) => {
      if (!blinking) return;
      const t = meta && Number.isFinite(meta.mediaTime) ? meta.mediaTime : v.currentTime;
      if (blinking === 1 && t >= BLINK_SHUT && t < BLINK_OPEN + 0.2) shut();
      if (blinking === 2 && t >= BLINK_OPEN) { open(); return; }
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(tick); else setTimeout(tick, 40);
    };
    if (!el) shut();
    tick();
  }
  if (S.onCursor) S.onCursor((d) => pointerAt(Number(d && d.x), Number(d && d.y)));
  else window.addEventListener("pointermove", (e) => pointerAt(e.clientX, e.clientY), { passive: true });
  window.__orbGazeFor = gazeFor;                                            // tests
  // ---- is the person here? (seconds since the last keyboard or mouse input)
  let feed = null;                       // the shell's last report: { idle, locked, at }
  let inputAt = Date.now();              // the last input on this page
  let idleTimer = null;
  function idleSeconds() {
    const local = (Date.now() - inputAt) / 1000;
    if (!feed) return local;
    return Math.min(local, feed.idle + (Date.now() - feed.at) / 1000);
  }
  function checkIdle() {
    clearTimeout(idleTimer);
    const s = idleSeconds(), locked = !!(feed && feed.locked), was = away;
    if (locked || s >= IDLE_SLEEP_S) away = true;                         // away: he may sleep
    else if (s < WAKE_S) away = false;                                     // input again: awake at once
    if (away !== was) update();
    // no report from the shell: look again the moment the threshold would pass
    if (!away) idleTimer = setTimeout(checkIdle, Math.max(50, Math.ceil((IDLE_SLEEP_S - s) * 1000) + 20));
  }
  if (S.onIdle) S.onIdle((d) => {
    const idle = Number(d && d.idle);
    feed = { idle: Number.isFinite(idle) && idle >= 0 ? idle : 0, locked: !!(d && d.locked), at: Date.now() };
    checkIdle();
  });
  let pokeAsleep = false;                // the press that woke him: its click does nothing else
  function onInput(e) {
    if (e && e.type === "pointerdown") pokeAsleep = ready && isAsleep();
    inputAt = Date.now();
    if (away) checkIdle();
  }
  for (const t of ["pointermove", "pointerdown", "keydown", "wheel"]) window.addEventListener(t, onInput, { capture: true, passive: true });
  function wakeUp() { inputAt = Date.now(); checkIdle(); }
  checkIdle();
  for (const k of ONCE) {
    if (V[k]) V[k].addEventListener("ended", () => {
      if (cur !== k) return;
      for (const [work, c] of Object.entries(WORK)) {
        if (k === c.get) {
          if (wanted() === work) { show(c.loop); return; }
          if (work === "typing" && wanted() === "desk") { show("desk"); return; }   // out, and waiting at it
          if (work === "typing" && wanted() === "deskwait") { show("deskturn"); return; }   // out, and the person is asked: look at them
          if (V[c.put]) { show(c.put); return; }                       // the work ended mid get-out: same pose, put away
        }
        if (k === c.put) {
          if (wanted() === work || (work === "typing" && (wanted() === "desk" || wanted() === "deskwait"))) { show(c.get); return; }   // work came back: same pose, get out again
          show("rest"); update(); return;                              // ends in the rest pose; the other work or a doze follows
        }
      }
      if (k === "doze") { show(wanted() === "sleeping" ? "sleep" : "wake"); return; }   // back already: open the eyes again
      // (2026-12-14) looking at the person: wait there, or (no longer asked) straight back to the screen
      if (k === "deskturn") { show(wanted() === "deskwait" ? "deskwait" : "deskturnback"); return; }
      // back on the typing key frame: type, wait at the desk, look up again, or put the computer away
      if (k === "deskturnback") { const w = wanted(); show(w === "typing" ? "type" : w === "desk" ? "desk" : w === "deskwait" ? "deskturn" : "putcomp"); return; }
      cur = ""; update();
    });
  }
  // after a scratch: back to rest WITHOUT restarting the doze countdown (he still falls asleep)
  if (V.scratch) V.scratch.addEventListener("ended", () => {
    if (cur !== "scratch") return;
    if (wanted() === "rest") { show("rest"); armScratch(); }
    else { cur = "rest"; update(); }                                        // dozing: from rest into the doze clip
  });
  // (2026-12-01, Kofi) "the filling started before the orb grabbed its pen and board": Autofill asks
  // (orb_view.whenWriting) and waits for this before its first visible change. True once he is in
  // the loop of the work wanted (typing at the computer during Autofill, writing for a resume);
  // false at once when there is nothing to wait for (no scenes, reduced motion); false after ms, or
  // when the app has not called him busy within GRACE (it never will).
  const GRACE = 1500;
  window.__orbWhenWorking = (ms) => new Promise((resolve) => {
    if (!ready || reduceMotion || !V.write || !V.getwork) { resolve(false); return; }
    const t0 = Date.now(), cap = Math.max(0, Number(ms) || 0);
    const tick = () => {
      const w = wanted();
      if (isWork(w) && cur === WORK[w].loop) { resolve(true); return; }
      const busy = isWork(w) || ONCE.has(cur) && cur !== "doze";
      if (Date.now() - t0 >= cap || (!busy && Date.now() - t0 >= GRACE)) { resolve(false); return; }
      setTimeout(tick, 80);
    };
    tick();
  });
  window.__orbWhenWriting = window.__orbWhenWorking;      // the shell's older name
  // (2026-12-19, the owner: "the resume is ready on the screen before maud can pull out her board")
  // The tour's Tailor & apply waits until the work is SEEN: the get-out clip past the moment the
  // board (or the computer) is out and in use, or the loop itself, playing. Measured on the clips:
  // getwork.webm has the pen on the board from about 4.75 s (of 6.0 s); getcomp.webm has the hands
  // on the keys only at its end, so typing is the loop. Resolves { shown, left, put }: left is the
  // seconds the get-out clip still runs (0 in the loop), put the put-away clip's length, so the
  // tour can end the work inside the get-out clip (its put away then follows at once, never
  // waiting for the loop's seam). { shown: false } at once with nothing to wait for (no scenes,
  // reduced motion), when the app never called her busy (GRACE), or after ms.
  const SHOWN_AT = { getwork: 4.75 };
  window.__orbWorkShown = (ms) => new Promise((resolve) => {
    if (!ready || reduceMotion || !V.write || !V.getwork) { resolve({ shown: false }); return; }
    const t0 = Date.now(), cap = Math.max(0, Number(ms) || 0);
    const tick = () => {
      const w = wanted();
      if (isWork(w)) {
        const c = WORK[w], g = V[c.get], l = V[c.loop], p = V[c.put];
        const put = p && p.duration > 0 ? p.duration : 0;
        if (cur === c.loop && l && !l.paused && l.currentTime > 0) { resolve({ shown: true, left: 0, put }); return; }
        if (cur === c.get && g && !g.paused && SHOWN_AT[c.get] != null && g.currentTime >= SHOWN_AT[c.get]) {
          resolve({ shown: true, left: Math.max(0, (g.duration || 0) - g.currentTime), put }); return;
        }
      }
      const busy = isWork(w) || ONCE.has(cur) && cur !== "doze";
      if (Date.now() - t0 >= cap || (!busy && Date.now() - t0 >= GRACE)) { resolve({ shown: false }); return; }
      setTimeout(tick, 40);
    };
    tick();
  });
  // (2026-12-19, the owner: "when Maud is done typing on her computer for autofill, the computer
  // should go off screen before you click to the tracker page") resolves true once no computer clip
  // is on screen (getting it out, typing, waiting at it, turning, putting it away); true at once
  // with nothing to wait for (no scenes, no computer clips, reduced motion); false after ms. A put
  // away already playing at ms is let finish (it is one clip, PUTCOMP_MAX_MS at most), so the
  // computer is never cut off half way.
  const COMPUTER = new Set(["getcomp", "type", "desk", "deskwait", "deskturn", "deskturnback", "putcomp"]);
  const PUTCOMP_MAX_MS = 4000;
  window.__orbComputerAway = (ms) => new Promise((resolve) => {
    if (!ready || reduceMotion || !hasComputer()) { resolve(true); return; }
    const t0 = Date.now(), cap = Math.max(0, Number(ms) || 0);
    const tick = () => {
      if (!COMPUTER.has(cur)) { resolve(true); return; }
      const past = Date.now() - t0 - cap;
      if (past >= 0 && !(cur === "putcomp" && past < PUTCOMP_MAX_MS)) { resolve(false); return; }
      setTimeout(tick, 40);
    };
    tick();
  });
  function scenesReady() {
    if (ready) return;
    ready = true; root.classList.add("has-scenes"); update(); report();
  }
  // A cached clip can finish loading before this script listens, so check readyState as well.
  if (V.rest) {
    V.rest.addEventListener("loadeddata", scenesReady, { once: true });
    queueMicrotask(() => { if (V.rest.readyState >= 2) scenesReady(); });   // after the whole script has set up
  }
  function isAsleep() { return cur === "sleep" || cur === "doze"; }

  // ---------------------------------------------------------------- what to show
  function L(k, f) { return (data.labels && data.labels[k]) || f; }
  // (2026-12-20, the owner) while Maud's tour runs (the welcome to Done) she looks at the person
  // (look_c) and the pointer's moves are not followed; her clips (writing, typing) play as ever.
  // When it ends, her eyes go back to where the pointer is.
  let tourGaze = false;
  function tourLook() {
    const on = !!data.tour;
    if (on === tourGaze) { if (on && mayLook() && looking !== "c" && !blinking) lookAt("c"); return; }
    tourGaze = on;
    if (on) { if (mayLook() && !blinking) lookAt("c"); }
    else if (lastPtr && mayLook()) pointerAt(lastPtr.x, lastPtr.y, true);
  }
  function apply(d) {
    data = Object.assign({ labels: {} }, d || {});
    document.documentElement.setAttribute("data-theme", data.theme === "light" ? "light" : "dark");
    if (data.lang) document.documentElement.lang = data.lang;
    const place = data.place || {};
    root.dataset.side = place.side === "left" ? "left" : "right";
    root.dataset.vert = place.vert === "down" ? "down" : "up";
    update();
    const n = Number(data.count) || 0;
    badge.hidden = !n || !!data.bubble;
    badge.textContent = n > 9 ? "9+" : String(n);
    const name = L("assistant", "Maud");
    ball.setAttribute("aria-label", n ? name + ", " + (n === 1 ? L("waitingOne", "1 thing waiting for you") : L("waiting", "{n} waiting for you").replace("{n}", n)) : name);
    ball.title = name;
    $("#orbMute").textContent = data.muted ? L("unmute", "Unmute Maud") : L("mute", "Mute Maud");
    $("#orbOff").textContent = L("off", "Hide Maud");
    if ($("#orbReset")) $("#orbReset").textContent = L("reset", "Move to the corner");
    menu.setAttribute("aria-label", name);
    renderBubble(data.bubble || null);
    tourHold();
    // (2026-12-18) the app asks for the bubble to open further left (the tour's side panel demo):
    // Maud stays put, the clear gap between them lets clicks through to the app
    const shift = root.dataset.side === "right" ? Math.max(0, Math.min(1200, Number(data.shift) || 0)) : 0;
    bubble.style.marginRight = shift ? shift + "px" : "";
    if (data.chime && data.chime !== chimeSeen) { chimeSeen = data.chime; chime(); }
    setTimeout(tourLook, 0);                   // after update(): the scene is settled first
    report();
  }
  S.onUpdate(apply);

  // the page's size: the shell keeps the view this big and no bigger
  let sizeKey = "";
  function report() {
    requestAnimationFrame(() => {
      const r = root.getBoundingClientRect();
      const w = Math.ceil(r.width), h = Math.ceil(r.height);
      const key = w + "x" + h;
      if (key === sizeKey) return;
      sizeKey = key;
      S.size(w, h);
    });
  }
  new ResizeObserver(report).observe(root);

  // ---------------------------------------------------------------- the ball: click, drag, keys
  // A press that moves 4 px or more is a drag (the view follows, the spot is kept); less is a
  // click. (2026-12-02, owner approved) One click opens the mini chat (ui/static/orb_chat.js), at
  // once: no double click at all (it is hidden from people, fires by accident and made every single
  // click wait). The second click of a habitual double click is ignored, never a toggle back. "Put
  // back in the corner" is in the Orb's menu.
  let press = null, dragged = false, frame = 0;
  ball.addEventListener("pointerdown", (e) => {
    if (data.lock) { e.preventDefault(); return; }          // the tour: Maud is not dragged
    if (e.button !== 0) return;
    press = { x: e.screenX, y: e.screenY, id: e.pointerId };
    dragged = false;
    try { ball.setPointerCapture(e.pointerId); } catch { /* fine */ }
  });
  ball.addEventListener("pointermove", (e) => {
    if (!press || e.pointerId !== press.id) return;
    const dx = e.screenX - press.x, dy = e.screenY - press.y;
    if (!dragged && Math.hypot(dx, dy) < 4) return;
    if (!dragged) { dragged = true; closeMenu(); }
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => S.drag(dx, dy));
  });
  const endPress = (e) => {
    if (!press || (e && e.pointerId !== press.id)) return;
    press = null;
    try { ball.releasePointerCapture(e.pointerId); } catch { /* fine */ }
    if (dragged) { cancelAnimationFrame(frame); S.dragEnd(); S.event({ kind: "moved" }); }
  };
  ball.addEventListener("pointerup", endPress);
  ball.addEventListener("pointercancel", endPress);
  ball.addEventListener("click", (e) => {
    if (data.lock) { e.preventDefault(); nudgeNext(); return; }   // the tour: no chat, Next is shown
    if (dragged) { dragged = false; e.preventDefault(); return; }
    if (ready && (isAsleep() || pokeAsleep)) { pokeAsleep = false; e.preventDefault(); wakeUp(); return; }   // a poke wakes it, nothing else
    pokeAsleep = false;
    if (e.detail >= 2) return;                                                  // the same double click
    S.event({ kind: "open", how: e.detail === 0 ? "key" : "click" });          // 0: Enter or Space
  });
  ball.addEventListener("keydown", (e) => {
    if (data.lock) return;                                   // the tour: Tab and Enter belong to the bubble
    if (e.shiftKey && /^Arrow/.test(e.key)) {
      e.preventDefault();
      const step = 10;
      S.move(e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0,
             e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0);
      return;
    }
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); openMenu(); }
    if (e.key === "Escape") closeMenu();
  });
  ball.addEventListener("contextmenu", (e) => { e.preventDefault(); if (data.lock) { nudgeNext(); return; } menu.hidden ? openMenu() : closeMenu(); });

  function openMenu() {
    bubble.hidden = true;                      // one thing at a time: the menu, then the bubble again
    menu.hidden = false;
    report();
    $("#orbMute").focus();
  }
  function closeMenu() { if (!menu.hidden) { menu.hidden = true; bubble.hidden = !treeKey; report(); } }
  menu.addEventListener("keydown", (e) => {
    const items = [...menu.querySelectorAll(".orb-mi")];
    const i = items.indexOf(document.activeElement);
    if (e.key === "Escape") { closeMenu(); ball.focus(); }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus(); }
  });
  $("#orbMute").addEventListener("click", () => { closeMenu(); S.event({ kind: "menu", id: data.muted ? "unmute" : "mute" }); });
  $("#orbOff").addEventListener("click", () => { closeMenu(); S.event({ kind: "menu", id: "off" }); });
  const resetItem = $("#orbReset");
  if (resetItem) resetItem.addEventListener("click", () => { closeMenu(); S.reset(); S.event({ kind: "reset" }); });
  window.addEventListener("blur", closeMenu);

  // ---------------------------------------------------------------- the tour holds the app (2026-12-23)
  // From the hello to Done (data.lock, app.js tourLockSync) the bubble's buttons are the only way
  // on: Maud is not dragged, her menu and chat wait, Tab goes round the bubble's buttons only, and
  // the app hears how many buttons the bubble shows (no buttons for a while: the app lets go).
  // Each press the app blocked (data.nudge) shows Next with a short pulse. ui/static/tour_lock.js.
  const TL = window.TourLock || null;
  let nudgeSeen = 0;
  const bubbleButtons = () => (bubble.hidden || !bubble.querySelectorAll ? []
    : [...bubble.querySelectorAll("button")].filter((b) => !b.disabled && (!b.getClientRects || b.getClientRects().length > 0)));
  // the bubble's way on: Next, Done or Start the tour (its primary), else its last button
  const nextButton = () => { const bs = bubbleButtons(); return bs.find((b) => b.classList.contains("btn-primary")) || bs[bs.length - 1] || null; };
  function nudgeNext() {
    const b = nextButton();
    if (!b) return;
    b.classList.remove("is-nudge"); void b.offsetWidth; b.classList.add("is-nudge");
    setTimeout(() => b.classList.remove("is-nudge"), 760);
  }
  function tourHold() {
    if (root.classList) root.classList.toggle("is-locked", !!data.lock);
    if (data.lock && !menu.hidden) closeMenu();
    const n = bubbleButtons().length;
    if (data.lock || data.tour) S.event({ kind: "bubble", buttons: n });   // only the tour needs to know
    const k = Number(data.nudge) || 0;
    if (data.lock && k > nudgeSeen) nudgeNext();
    nudgeSeen = k;
  }
  // and again every 2 s while the tour is on: a lock lifted for a missing bubble comes back once it shows
  (function bubbleAgain() {
    if (data.lock || data.tour) S.event({ kind: "bubble", buttons: bubbleButtons().length });
    setTimeout(bubbleAgain, 2000);
  })();
  // the bubble's stops for Tab: its buttons and Maud's volume slider, in their order
  const bubbleStops = () => {
    const bs = bubbleButtons();
    return bs.length ? [...bubble.querySelectorAll("button, input")].filter((b) => b.tagName === "INPUT" || bs.includes(b)) : bs;
  };
  // Tab and Shift+Tab go round the bubble's buttons, never to Maud or out of the bubble
  window.addEventListener("keydown", (e) => {
    if (!data.lock || e.key !== "Tab") return;
    const bs = bubbleStops();
    e.preventDefault();
    if (!bs.length) return;
    const i = bs.indexOf(document.activeElement);
    const at = TL ? TL.trap(bs.length, i, e.shiftKey) : (i < 0 ? 0 : (i + (e.shiftKey ? bs.length - 1 : 1)) % bs.length);
    if (at >= 0) bs[at].focus();
  }, true);
  // the app page's Tab (tourLockFocus): the keyboard comes here, to the bubble's way on
  if (S.onFocusBubble) S.onFocusBubble(() => { const b = nextButton(); if (b) b.focus(); });

  S.event({ kind: "ready" });
})();

/* The footer's Maud comes alive (2026-12-21): the app's idle life (ui/static/orb.js), on the website.
   She rests (rest loop), looks toward the mouse pointer (nine stills of the rest clip's first frame,
   identical but for the pupils, shown over it), now and then scratches her head (25 to 50 s apart
   while resting), and after a minute with no mouse move, scroll, key or touch she dozes off and
   sleeps until any input wakes her. No work clips here: no board, pen, computer or typing.

   Manners: nothing loads until the footer is near the screen; every clip and timer stops while it
   is off screen or the tab is hidden; reduced motion keeps the still picture (the eyes still follow,
   swapped at once); a touch screen has no pointer to follow, so her eyes stay on the visitor.
   Clips with transparency: HEVC with alpha (.mov) for Safari first, VP9 with alpha (.webm) for the
   rest (Apple's pattern: Chrome and Firefox turn the HEVC source down). A browser that would show
   the clips without transparency (or will not play them) keeps the stills instead.
   The box (.foot-maud) keeps its size; the chat (maud-chat.js) makes it the button that opens it. */
(function () {
  "use strict";
  var box = document.querySelector(".foot-maud");
  if (!box || !("IntersectionObserver" in window)) return;
  var base = box.querySelector("img");

  var DIR = "/img/maud/";
  var CLIPS = ["rest", "scratch", "doze", "sleep", "wake"];
  var LOOP = { rest: true, sleep: true };
  var ONCE = { doze: true, wake: true };
  var LOOKS = ["c", "r", "ur", "u", "ul", "l", "dl", "d", "dr"];   // sector i (0 = right, counter-clockwise) is LOOKS[i + 1]
  function num(v, d) { v = Number(v); return v > 0 ? v : d; }
  var SLEEP_MS = num(window.__maudSleepMs, 60000);                  // no input this long: doze, then sleep (tests may shorten it)
  var SCRATCH_MIN = num(window.__maudScratchMs, 25000);
  var SCRATCH_SPREAD = window.__maudScratchMs ? 0 : 25000;
  var SCRATCH_STILL_MS = window.__maudScratchMs ? 0 : 10000;        // the pointer still this long: a scratch may come while she looks
  var IDLE_LOOK_MS = num(window.__maudIdleLookMs, 15000);           // the pointer still this long while she looks away: blink, look at you
  var EYE_X = 0.49, EYE_Y = 0.476;                                  // between her eyes, as a fraction of the box (frame 778x740: 381, 352)
  var DEAD_IN = 64 / 148, DEAD_OUT = 76 / 148;                      // the app's dead zone (CSS px in a 148 px box), as a share of the box
  var SECTOR_SLACK = 8, FADE_MS = 120;
  var BLINK_FROM = 2.59, BLINK_SHUT = 2.66, BLINK_OPEN = 2.745;     // rest clip seconds: frame 62 (open), 64 (half closed), 66 (open)
  var BLINK_GUARD_MS = 500;
  function mq(q) { return !!(window.matchMedia && window.matchMedia(q).matches); }
  var reduceMotion = mq("(prefers-reduced-motion: reduce)");

  var V = {}, LOOK = {}, looksEl = null, built = false;
  var cur = "", ready = false, still = false, away = false, onScreen = false, wasRunning = false;
  var inputAt = Date.now(), idleTimer = null, scratchTimer = null, showToken = 0;
  var looking = null, fadeTimer = null, lookZ = 1, movedAt = 0, lastPtr = null;
  var idleLookTimer = null, blinking = 0, blinkGuard = null;
  function running() { return onScreen && !document.hidden; }
  function noop() { /* fine */ }

  // ---------------------------------------------------------------- building (once, near the screen)
  function el(tag, cls) { var n = document.createElement(tag); n.className = cls; return n; }
  function clip(name) {
    var v = el("video", "fm-clip");
    v.muted = true; v.defaultMuted = true; v.playsInline = true; v.loop = !!LOOP[name]; v.preload = "auto";
    v.setAttribute("muted", ""); v.setAttribute("playsinline", "");
    v.setAttribute("disablepictureinpicture", ""); v.setAttribute("disableremoteplayback", "");
    var hevc = document.createElement("source");
    hevc.src = DIR + name + ".mov"; hevc.type = 'video/mp4; codecs="hvc1"';
    var vp9 = document.createElement("source");
    vp9.src = DIR + name + ".webm"; vp9.type = "video/webm";
    v.appendChild(hevc); v.appendChild(vp9);
    vp9.addEventListener("error", function () { toStill(); });   // no source it can play
    return v;
  }
  function build() {
    if (built) return;
    built = true;
    looksEl = el("div", "fm-looks");
    looksEl.setAttribute("aria-hidden", "true");
    var waiting = LOOKS.length;
    LOOKS.forEach(function (k) {
      var i = el("img", "fm-look");
      i.alt = ""; i.decoding = "async"; i.width = 480; i.height = 456;
      i.addEventListener("load", function () { if (--waiting === 0) looksLoaded(); });
      i.src = DIR + "look-" + k + ".webp";
      LOOK[k] = i; looksEl.appendChild(i);
    });
    if (reduceMotion) { still = true; box.classList.add("is-still"); box.appendChild(looksEl); return; }
    var stage = el("div", "fm-stage");
    stage.setAttribute("aria-hidden", "true");
    CLIPS.forEach(function (k) { V[k] = clip(k); stage.appendChild(V[k]); });
    box.appendChild(stage);
    box.appendChild(looksEl);
    V.doze.addEventListener("ended", function () { if (cur === "doze") show(wanted() === "sleeping" ? "sleep" : "wake"); });
    V.wake.addEventListener("ended", function () { if (cur === "wake") { cur = ""; update(); } });
    // after a scratch: back to rest WITHOUT restarting the doze countdown (she still falls asleep)
    V.scratch.addEventListener("ended", function () {
      if (cur !== "scratch") return;
      if (wanted() === "rest") { show("rest"); armScratch(); } else { cur = "rest"; update(); }
    });
    if (V.rest.readyState >= 2) restLoaded(); else V.rest.addEventListener("loadeddata", restLoaded, { once: true });
  }
  function looksLoaded() {
    LOOKS.ok = true;
    if (still) { box.classList.add("is-live"); lookAt("c"); if (lastPtr) pointerAt(lastPtr.x, lastPtr.y, true); }
  }
  function hasLooks() { return LOOKS.ok === true; }
  // The clip shows with its transparency? A VP9 clip in a browser that drops the alpha (Safari, when
  // it skipped the HEVC copy) paints the frame's clear corner opaque: then keep the stills.
  function alphaWorks(v) {
    if (!/\.webm(\?|$)/.test(v.currentSrc || "")) return true;     // the HEVC copy: only Safari takes it
    try {
      var c = document.createElement("canvas"); c.width = 1; c.height = 1;
      var g = c.getContext("2d");
      g.drawImage(v, 0, 0, 16, 16, 0, 0, 1, 1);
      return g.getImageData(0, 0, 1, 1).data[3] < 128;
    } catch (e) { return true; }
  }
  function restLoaded() {
    if (still || ready) return;
    if (!alphaWorks(V.rest)) { toStill(); return; }
    ready = true;
    box.classList.add("is-live");
    if (running()) { wasRunning = true; armIdle(); }
    update();
  }
  // the stills only (reduced motion, no transparency, or the browser will not play the clips)
  function toStill() {
    if (still) return;
    still = true; ready = false; cur = "";
    clearTimeout(scratchTimer); clearTimeout(idleTimer); idleTimer = null; stopBlink();
    CLIPS.forEach(function (k) { if (V[k]) { V[k].classList.remove("is-on"); try { V[k].pause(); } catch (e) { noop(); } } });
    box.classList.remove("is-live");
    box.classList.add("is-still");
    if (hasLooks()) looksLoaded();
  }

  // ---------------------------------------------------------------- the scenes (as in the app)
  function wanted() { return away ? "sleeping" : "rest"; }
  function play(v) {
    var p = v.play();
    if (p && p.catch) p.catch(function (e) { if (e && e.name === "NotAllowedError") toStill(); });   // autoplay refused (low power mode)
  }
  function show(name) {
    if (looking || blinking) dropLook();                     // any scene change: the clip takes over at once
    cur = name;
    var v = V[name], token = ++showToken, hasFrame = v.readyState >= 2;   // before the seek below, which may lower it
    try { v.currentTime = 0; } catch (e) { noop(); }
    // the clip shows once it has a frame; until then the one showing stays (its last frame)
    function swap() {
      if (token !== showToken) return;
      CLIPS.forEach(function (k) {
        var o = V[k];
        if (o === v) return;
        o.classList.remove("is-on");
        if (!o.paused) o.pause();
        if (o.currentTime) { try { o.currentTime = 0; } catch (e) { noop(); } }   // rewound while hidden: its next start never flashes an old frame
      });
      v.classList.add("is-on");
    }
    if (hasFrame) swap();
    else ["loadeddata", "seeked", "playing"].forEach(function (t) { v.addEventListener(t, swap, { once: true }); });
    if (name === "rest") setTimeout(lookAgain, 0);           // back at rest: straight back to where the pointer is
    if (running()) play(v);
  }
  function update() {
    if (!ready || still) return;
    if (ONCE[cur]) return;                                   // a one-shot clip finishes first
    if (cur === "scratch") return;                           // a scratch finishes first
    var w = wanted();
    if (w === "sleeping") { if (cur !== "sleep") show(cur === "rest" ? "doze" : "sleep"); }
    else if (cur === "sleep") show("wake");
    else if (cur !== "rest") show("rest");
    armScratch();
  }
  function armScratch() {
    clearTimeout(scratchTimer); scratchTimer = null;
    if (!ready || still || cur !== "rest" || away || !running()) return;
    scratchTimer = setTimeout(function () {
      // not while the pointer moves; a pointer at rest does not freeze her: the scratch, then her eyes back on it
      if (cur === "rest" && !away && running() && !blinking && (!looking || Date.now() - movedAt >= SCRATCH_STILL_MS)) show("scratch");
      else armScratch();
    }, SCRATCH_MIN + Math.random() * SCRATCH_SPREAD);
  }

  // ---------------------------------------------------------------- her eyes follow the mouse (as in the app)
  function mayLook() {
    if (!hasLooks() || !running()) return false;
    return still || (ready && cur === "rest" && !away);
  }
  function gazeFor(dx, dy, now, size) {
    var d = Math.sqrt(dx * dx + dy * dy);
    if (d < DEAD_IN * size || (now === "c" && d < DEAD_OUT * size)) return "c";
    var ang = Math.atan2(-dy, dx) * 180 / Math.PI;           // 0 right, 90 up
    var i = now && now !== "c" ? LOOKS.indexOf(now) - 1 : -1;
    if (i >= 0) {
      var off = Math.abs(((ang - i * 45) % 360 + 540) % 360 - 180);
      if (off <= 22.5 + SECTOR_SLACK) return now;            // keep it: no flicker on a border
    }
    return LOOKS[((Math.round(ang / 45) % 8) + 8) % 8 + 1];
  }
  function lookAt(k) {
    stopBlink();
    if (k === looking) return;
    var was = looking, img = LOOK[k];
    looking = k;
    clearTimeout(fadeTimer);
    LOOKS.forEach(function (o) { if (o !== k && o !== was) LOOK[o].classList.remove("is-on", "is-leaving"); });
    img.classList.remove("is-leaving");
    img.style.zIndex = String(++lookZ);                      // the new one fades in ON TOP of what shows
    img.classList.add("is-on");
    function settle() {
      if (was && was !== looking) LOOK[was].classList.remove("is-on");
      if (V.rest && looking && !V.rest.paused) { V.rest.pause(); try { V.rest.currentTime = 0; } catch (e) { noop(); } }
    }
    if (reduceMotion) settle(); else fadeTimer = setTimeout(settle, FADE_MS);
  }
  function dropLook() {
    var wasBlinking = !!blinking;
    stopBlink(); clearTimeout(idleLookTimer);
    clearTimeout(fadeTimer);
    var was = looking || wasBlinking;
    looking = null;
    LOOKS.forEach(function (k) { if (LOOK[k]) LOOK[k].classList.remove("is-on", "is-leaving"); });
    if (was && cur === "rest" && V.rest && V.rest.paused && running()) play(V.rest);
  }
  function pointerAt(x, y, again) {
    if (!isFinite(x) || !isFinite(y)) return;
    if (!again) { movedAt = Date.now(); lastPtr = { x: x, y: y }; }
    if (!mayLook()) { if (!still && (looking || blinking)) dropLook(); return; }
    var r = box.getBoundingClientRect();
    if (!(r.width > 0)) return;
    lookAt(gazeFor(x - (r.left + r.width * EYE_X), y - (r.top + r.height * EYE_Y), looking, r.width));
    armIdleLook();
  }
  function lookAgain() {
    if (cur !== "rest" || !lastPtr) return;
    if (Date.now() - movedAt >= IDLE_LOOK_MS && mayLook()) lookAt("c");
    else pointerAt(lastPtr.x, lastPtr.y, true);
  }
  function armIdleLook() {
    clearTimeout(idleLookTimer); idleLookTimer = null;
    if (!looking || looking === "c" || !running()) return;
    idleLookTimer = setTimeout(idleLook, Math.max(0, movedAt + IDLE_LOOK_MS - Date.now()));
  }
  function idleLook() {
    idleLookTimer = null;
    if (!mayLook() || !looking || looking === "c" || blinking) return;
    if (Date.now() - movedAt < IDLE_LOOK_MS) { armIdleLook(); return; }
    if (still || !V.rest) { lookAt("c"); return; }           // the stills: straight to the visitor, no blink
    blink();
  }
  function stopBlink() {
    if (!blinking) return;
    var hidden = blinking === 1 && looking;
    blinking = 0; clearTimeout(blinkGuard); blinkGuard = null;
    if (hidden && V.rest) { V.rest.pause(); try { V.rest.currentTime = 0; } catch (e) { noop(); } }
  }
  // the rest clip's own blink, then the still that looks at the visitor (nothing is drawn)
  function blink() {
    var v = V.rest, img = LOOK[looking];
    clearTimeout(fadeTimer);
    blinking = 1;
    try { v.currentTime = BLINK_FROM; } catch (e) { noop(); }
    play(v);                                                 // hidden under the still for now
    function shut() {
      blinking = 2;
      LOOKS.forEach(function (k) { LOOK[k].classList.remove("is-on", "is-leaving"); });
      looking = null;
    }
    function open() { stopBlink(); if (mayLook()) lookAt("c"); }
    blinkGuard = setTimeout(function () { if (blinking === 1) { stopBlink(); if (mayLook()) lookAt("c"); } else open(); }, BLINK_GUARD_MS);
    function tick(_now, meta) {
      if (!blinking) return;
      var t = meta && isFinite(meta.mediaTime) ? meta.mediaTime : v.currentTime;
      if (blinking === 1 && t >= BLINK_SHUT && t < BLINK_OPEN + 0.2) shut();
      if (blinking === 2 && t >= BLINK_OPEN) { open(); return; }
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(tick); else setTimeout(tick, 40);
    }
    if (!img) shut();
    tick();
  }
  // a mouse or pen only: a finger has no pointer to follow, so her eyes stay on the visitor
  window.addEventListener("pointermove", function (e) {
    if (e.pointerType === "mouse" || e.pointerType === "pen") pointerAt(e.clientX, e.clientY);
  }, { passive: true });

  // ---------------------------------------------------------------- is the visitor here?
  function armIdle() {
    if (idleTimer || away || !ready || !running()) return;
    idleTimer = setTimeout(function () {
      idleTimer = null;
      if (!running()) return;
      if (Date.now() - inputAt < SLEEP_MS) { armIdle(); return; }
      away = true;
      if (looking || blinking) dropLook();
      update();
    }, Math.max(0, inputAt + SLEEP_MS - Date.now()));
  }
  function onInput() {
    inputAt = Date.now();
    if (away) { away = false; update(); }
    armIdle();
  }
  ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "scroll"].forEach(function (t) {
    window.addEventListener(t, onInput, { capture: true, passive: true });
  });

  // ---------------------------------------------------------------- on screen, and the tab in front
  function setRunning() {
    var r = running();
    if (r === wasRunning) return;
    wasRunning = r;
    if (!ready) return;
    if (r) {
      var v = V[cur];
      if (v && !v.ended && !(cur === "rest" && looking)) play(v);
      armIdle(); armScratch();
    } else {
      CLIPS.forEach(function (k) { if (!V[k].paused) V[k].pause(); });
      clearTimeout(scratchTimer); scratchTimer = null;
      clearTimeout(idleTimer); idleTimer = null;
      clearTimeout(idleLookTimer); idleLookTimer = null;
      if (blinking) { stopBlink(); if (looking) lookAt(looking); }
    }
  }
  new IntersectionObserver(function (ents) {
    if (ents.some(function (x) { return x.isIntersecting; })) build();
  }, { rootMargin: "400px 0px" }).observe(box);
  new IntersectionObserver(function (ents) {
    onScreen = ents.some(function (x) { return x.isIntersecting; });
    if (onScreen) inputAt = Date.now();                    // she notices the visitor arrive: the minute starts again
    setRunning();
  }, { threshold: 0 }).observe(box);
  document.addEventListener("visibilitychange", setRunning);

  // tests: what she is doing now
  window.__maudAlive = function () {
    return { cur: cur, looking: looking, away: away, ready: ready, still: still, running: running(),
             src: V.rest ? V.rest.currentSrc : "", base: !!base };
  };
})();

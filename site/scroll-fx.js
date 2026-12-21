/* Tilt-up: at the top of the page the board leans back with only its top showing, exactly
   where it rests today. Over one screen of scrolling it swings up flat, grows a little, and
   the blue backdrop opens out to the edges of the window. Nothing is pinned; the page keeps
   scrolling normally. Reduced motion shows the finished, flat board. Once the board is flat the
   band gets .is-flat (and an "fx-flat" event), which is when script.js may start the tour video
   in it; the row of tour parts under the board moves with the board's bottom edge. */
(() => {
  const band = document.getElementById("fx-band");
  if (!band) return;
  const bg = band.querySelector(".band-bg");
  const shot = band.querySelector(".shot");
  const row = band.querySelector(".tv-chapters");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  let start = 0, span = 1, gx0 = 0, radius = 16, grow = 1, small = false, ticking = false, flat = null;

  const ease = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  function measure() {
    const r = band.getBoundingClientRect();
    const top = r.top + window.scrollY;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    small = vw < 900;
    gx0 = Math.max(0, (vw - r.width) / 2);
    radius = parseFloat(getComputedStyle(band).borderTopLeftRadius) || 16;
    // finish when the band reaches just under the sticky header
    start = 0;
    span = Math.max(240, top - 96 - start);
    // grow the board into the band's side padding, but keep it inside the window height
    const w = shot.offsetWidth, h = shot.offsetHeight;
    const pad = parseFloat(getComputedStyle(band).paddingLeft) || 0;
    grow = small ? 1 : Math.min(1 + (2 * pad * 0.6) / w, (vh - 150) / h, 1.1);
    grow = Math.max(1, grow);
  }

  function paint() {
    ticking = false;
    let p = still.matches ? 1 : Math.min(1, Math.max(0, (window.scrollY - start) / span));
    const e = ease(p);
    const tilt = (small ? 12 : 24) * (1 - e);
    const s = 1 + (grow - 1) * e;
    shot.style.transform = `perspective(1600px) rotateX(${tilt.toFixed(2)}deg) scale(${s.toFixed(4)})`;
    bg.style.setProperty("--fx-gx", (gx0 * (1 - e)).toFixed(1) + "px");
    bg.style.setProperty("--fx-gr", (radius * (1 - e)).toFixed(1) + "px");
    if (row) {   // follow the board's drawn bottom edge (the tilt lifts it, the growth lowers it)
      const drawn = shot.getBoundingClientRect().bottom;
      const laid = band.getBoundingClientRect().top + shot.offsetTop + shot.offsetHeight;
      row.style.transform = `translateY(${(drawn - laid).toFixed(1)}px)`;
    }
    const isFlat = e >= 0.995;
    if (isFlat !== flat) {
      flat = isFlat;
      band.classList.toggle("is-flat", isFlat);
      if (isFlat) band.dispatchEvent(new Event("fx-flat"));
    }
  }

  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(paint); } };
  const onResize = () => { measure(); paint(); };
  measure(); paint();
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onResize);
  still.addEventListener?.("change", paint);
  shot.querySelector("img")?.addEventListener("load", onResize);
})();

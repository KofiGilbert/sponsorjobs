/* Tilt-up: at the top of the page the board leans back with only its top showing, exactly
   where it rests today. Over one screen of scrolling it swings up flat, grows a little, and
   the blue backdrop opens out to the edges of the window. Nothing is pinned; the page keeps
   scrolling normally. Reduced motion shows the finished, flat board. */
(() => {
  const band = document.getElementById("fx-band");
  if (!band) return;
  const bg = band.querySelector(".band-bg");
  const shot = band.querySelector(".shot");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  // the coded copy of the app: scale the 1440x900 stage to the figure; phones show the visa record crop
  const phoneQ = window.matchMedia("(max-width: 600px)");
  const CROP = { x: 497, y: 173, w: 543 };
  function fit() {
    const w = shot.clientWidth, phone = phoneQ.matches;
    shot.querySelectorAll(".hshot-stage").forEach((st) => {
      const rec = st.classList.contains("hshot-hr");
      if (rec !== phone) return;
      st.style.transform = rec ? `scale(${w / CROP.w}) translate(${-CROP.x}px, ${-CROP.y}px)` : `scale(${w / 1440})`;
      st.querySelectorAll("[data-st]").forEach((e) => {
        const [t, l] = e.dataset.st.split(",").map(Number);
        e.scrollTop = t; e.scrollLeft = l;
      });
    });
  }
  let start = 0, span = 1, gx0 = 0, radius = 16, grow = 1, small = false, ticking = false;

  const ease = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  function measure() {
    fit();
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
  }

  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(paint); } };
  const onResize = () => { measure(); paint(); };
  measure(); paint();
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onResize);
  still.addEventListener?.("change", paint);
  phoneQ.addEventListener?.("change", onResize);
  if (window.ResizeObserver) new ResizeObserver(fit).observe(shot);   // the frame can settle after load
})();

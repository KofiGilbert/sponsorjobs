/* Tilt-up: the tour opens the page leaning back like a half-closed laptop, with only its top
   showing under the download button. Over the first screen of scrolling it swings up flat and grows
   to the full width of the window, landing just under the sticky header; scrolling back up tilts it
   back and pauses the tour (td-tilt); back at the very top it rewinds to the first tab (td-top). The room it grows into is reserved from the start, so the page height never changes. The
   first time it lands flat (the tab row below is sized to that full width) it marks itself (data-flat). tour-demo.js plays on visibility, not on this. On
   phones it stays flat after that, because the tour then moves it between its tabs. The tab labels
   fade in as it lands, so the tilted panel never sits over them. Reduced motion shows it flat and
   full size from the start. */
(() => {
  const pane = document.getElementById("td-pane");
  if (!pane) return;
  const tabs = document.getElementById("td-tabs");
  const head = document.querySelector(".site-head");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  let span = 1, small = false, grow = 1, h = 0, ticking = false, flat = false, top = true;

  const ease = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  function measure() {
    const vw = document.documentElement.clientWidth, vh = window.innerHeight;
    const top0 = head ? head.offsetHeight : 0;
    small = vw < 900;
    h = pane.offsetHeight;                          // layout size: transforms do not change it
    grow = Math.max(1, Math.min(vw / pane.offsetWidth, (vh - top0) / h));
    // room for the grown panel, reserved up front so the page height never changes while scrolling
    pane.style.marginBottom = ((grow - 1) * h).toFixed(1) + "px";
    if (flat && small) return;                     // phones keep it flat once it plays (below)
    pane.style.transform = "none";                 // measure where it rests, not where the tilt puts it
    const r = pane.getBoundingClientRect(), top = r.top + window.scrollY;
    if (tabs) {                                    // the tab row spans exactly the width the tour lands at
      tabs.style.width = ""; tabs.style.marginLeft = "";
      if (!small) {
        const w = r.width * grow, left = (r.left + r.right) / 2 - w / 2;
        tabs.style.width = w.toFixed(1) + "px";
        tabs.style.marginLeft = (left - tabs.getBoundingClientRect().left).toFixed(1) + "px";
      }
    }
    span = Math.max(240, top - top0);              // flat when it reaches the bottom of the sticky header
  }

  function apply(e) {
    const tilt = (small ? 12 : 18) * (1 - e);
    const s = 1 + (grow - 1) * e;
    pane.style.transform = (tilt > 0.01 ? `perspective(1600px) rotateX(${tilt.toFixed(2)}deg) ` : "") + `scale(${s.toFixed(4)})`;
    if (tabs) {
      const op = Math.min(1, Math.max(0, (e - 0.7) / 0.3));
      tabs.style.opacity = op.toFixed(3);
      tabs.style.visibility = op > 0 ? "" : "hidden";   // not reachable by keyboard while it cannot be seen
    }
  }

  function paint() {
    ticking = false;
    if (flat && small) { apply(1); return; }
    const p = still.matches ? 1 : Math.min(1, Math.max(0, window.scrollY / span));
    apply(ease(p));
    const atTop = window.scrollY < 2;
    if (atTop !== top) { top = atTop; if (top) window.dispatchEvent(new Event("td-top")); }
    const now = p >= 0.999;
    if (now === flat && pane.dataset.flat) return;
    const was = pane.dataset.flat === "1";
    flat = now;
    pane.dataset.flat = flat ? "1" : "0";
    if (flat) window.dispatchEvent(new Event("td-flat"));
    else if (was) window.dispatchEvent(new Event("td-tilt"));
  }

  const onScroll = () => { if (!(flat && small) && !ticking) { ticking = true; requestAnimationFrame(paint); } };
  const onResize = () => { measure(); paint(); };
  measure(); paint();
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onResize);
  still.addEventListener?.("change", paint);
})();

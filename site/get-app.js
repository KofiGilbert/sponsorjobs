/* The download band's app picture, coded: a copy of the tour's Jobs window (tour-demo.js has already
   filled it), so the text stays sharp at any size. It sits flat as the band scrolls into view and leans
   back into its resting tilt as the band reaches the middle of the screen; scrolling back reverses it.
   Reduced motion shows the resting tilt from the start. Phones hide the picture (styles.css). */
(() => {
  const peek = document.querySelector(".get-end .get-peek");
  const src = document.querySelector("#td-s0 .win");
  if (!peek || !src) return;
  const band = peek.closest(".get-card");
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");

  const win = src.cloneNode(true);
  win.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  win.querySelectorAll("img").forEach((img) => { img.loading = "eager"; img.alt = ""; });
  const app = document.createElement("div");
  app.className = "tdemo gp-app";
  app.appendChild(win);
  const stage = document.createElement("div");
  stage.className = "gp-stage";
  stage.appendChild(app);
  peek.textContent = "";
  peek.appendChild(stage);

  const W = 1060, H = 690;
  let ticking = false;

  function size() {
    const w = Math.min(1000, Math.max(600, band.clientWidth * 0.5));
    stage.style.width = w + "px";
    stage.style.height = (w * H / W) + "px";
    stage.style.setProperty("--gp-h", (w * H / W) + "px");
    app.style.transform = "scale(" + (w / W) + ")";
  }

  function tilt() {
    ticking = false;
    let p = 1;
    if (!still.matches) {
      const vh = window.innerHeight, r = band.getBoundingClientRect();
      // starts once a fifth of the band shows, lands as the band reaches the middle of the screen
      p = Math.min(1, Math.max(0, (vh * 0.8 - r.top) / (vh * 0.5)));
      p = p * p * (3 - 2 * p);                     // smoothstep: eases in and out
    }
    stage.style.transform =
      "perspective(1600px) rotateY(" + (-14 * p).toFixed(2) + "deg) rotateX(" + (6 * p).toFixed(2) + "deg)";
  }

  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(tilt); } };
  size(); tilt();
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", () => { size(); tilt(); });
  still.addEventListener("change", tilt);
})();

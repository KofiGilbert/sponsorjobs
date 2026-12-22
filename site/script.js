// SponsorJobs website. No analytics, no third-party scripts, no framework.
//
// Everything here is progressive: the HTML carries real numbers with an "as of" date, and the
// script replaces them with live ones when the fetch works. When it does not, the page keeps
// what it has and never shows a made-up figure.
//
//   1. Live numbers: roles and refresh time from the public job feed manifest, employers with
//      H-1B approvals from the sponsor index manifest.
//   2. "Check an employer": looks a name up in the same public sponsor index the browser
//      extension uses, in the browser, by downloading the one shard the name lives in.
//      sponsor_core.js (a verbatim copy of extension/sponsor_core.js) does the matching.
//   3. Download buttons: the visitor's own OS first; version, size and date from the GitHub
//      releases API, with the releases page as the fallback link.
//   4. GitHub card: live stars and last commit, with a non-numeric fallback.
//   5. Feature tabs on the home page. Without this script the first tab shows on its own.
//   6. The Autofill demo in the Apply step: plays the fill when the step comes into view.
//
// The ONE place the feed host lives; site/_headers connect-src must list the same host.
const FEED_BASE = "https://feed.sponsorjobs.ai";
const REPO = "KofiGilbert/sponsorjobs";
const REPO_URL = "https://github.com/" + REPO;

const $ = (id) => document.getElementById(id);
const fmt = (n) => Number(n).toLocaleString("en-US");

async function getJSON(url, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms || 6000);
  try {
    const res = await fetch(url, { signal: controller.signal, mode: "cors", cache: "no-store" });
    if (!res.ok) return null;
    return await res.json();
  } catch (_err) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function relativeTime(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return mins + (mins === 1 ? " minute ago" : " minutes ago");
  const hours = Math.round(mins / 60);
  if (hours < 48) return hours + (hours === 1 ? " hour ago" : " hours ago");
  const days = Math.round(hours / 24);
  return days + " days ago";
}

function shortDate(iso) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Date(t).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });
}

// ---- 1. live numbers ---------------------------------------------------------------------
// (2026-12-22, Kofi) The live count rolls up to its value once, the first time it is on screen, and slows
// as it nears the end (an ease-out, like CountUp.js's default). The span keeps the final number's width,
// so the centred heading never shifts; with reduced motion the number just stands.
function rollUp(el, target) {
  if (!(target > 0) || el.dataset.rolled || (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
  if (!("IntersectionObserver" in window) || !window.requestAnimationFrame) return;
  el.dataset.rolled = "1";
  el.dataset.target = String(target);
  el.classList.add("roll");
  el.style.width = el.getBoundingClientRect().width + "px";
  el.textContent = fmt(0);
  const io = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    io.disconnect();
    const ms = 2200, t0 = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 4);
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ms), goal = Number(el.dataset.target);
      el.textContent = fmt(Math.round(goal * ease(t)));
      if (t < 1) requestAnimationFrame(step);
      else { el.textContent = fmt(goal); el.dataset.rolled = "done"; el.style.width = ""; el.classList.remove("roll"); }
    };
    requestAnimationFrame(step);
  }, { threshold: 0.6 });
  io.observe(el);
}

async function liveNumbers() {
  const roles = $("live-roles");
  if (roles) {
    rollUp(roles, Number(roles.textContent.replace(/\D/g, "")));   // starts at once; the live figure lands it
    const m = await getJSON(FEED_BASE + "/feed/manifest.json");
    // "live roles at sponsoring employers": the feed also carries general jobs since 2026-11-20,
    // so this reads sponsor_count (jobs at employers with a sponsorship record) when the manifest
    // has it, and the older count otherwise.
    const count = m ? Number(m.sponsor_count != null ? m.sponsor_count : m.count) : NaN;
    if (Number.isFinite(count) && count > 0) {
      if (roles.dataset.rolled === "1") roles.dataset.target = String(count);   // still rolling: land here
      else roles.textContent = fmt(count);
      const when = m.generated_at ? relativeTime(String(m.generated_at)) : null;
      const refresh = $("live-refresh");
      if (refresh && when) refresh.textContent = when.charAt(0).toUpperCase() + when.slice(1);
    }
  }
  const h1b = $("live-h1b");
  if (h1b) {
    const s = await getJSON(FEED_BASE + "/feed/sponsors/manifest.json");
    const n = s && s.stats ? Number(s.stats.h1b) : NaN;
    if (Number.isFinite(n) && n > 0) h1b.textContent = fmt(n);
  }
}

// ---- 2. check an employer -------------------------------------------------------------------
const shards = new Map();     // shard key -> promise of a prepared shard

async function fetchShard(key) {
  const res = await fetch(FEED_BASE + "/feed/sponsors/" + key + ".json.gz", { mode: "cors" });
  if (!res.ok) throw new Error("shard " + key + " " + res.status);
  let buf = new Uint8Array(await res.arrayBuffer());
  // The bucket stores gzip. When it is served with Content-Encoding: gzip the browser has
  // already inflated it; when it comes through raw, inflate it here.
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    if (typeof DecompressionStream === "undefined") throw new Error("no DecompressionStream");
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
    buf = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  const doc = JSON.parse(new TextDecoder().decode(buf));
  return window.SponsorCore.prepareShard(doc.records);
}

function loadShard(key) {
  if (!shards.has(key)) {
    const p = fetchShard(key).catch((err) => { shards.delete(key); throw err; });
    shards.set(key, p);
  }
  return shards.get(key);
}

function fyLabel(rec) {
  if (!rec.h1b_approvals) return "";
  const first = rec.h1b_first_fy || rec.h1b_last_fy;
  return first === rec.h1b_last_fy ? "FY" + rec.h1b_last_fy : "FY" + first + " to FY" + rec.h1b_last_fy;
}

function renderEmployer(name, rec) {
  const verdict = $("emp-verdict");
  const forEl = $("emp-for");
  const since = $("emp-since");
  const set = (id, text, off) => { const el = $(id); if (!el) return; el.textContent = text; el.classList.toggle("off", !!off); };
  forEl.textContent = rec ? rec.display_name : name;
  if (!rec) {
    verdict.textContent = "No record";
    verdict.classList.remove("yes");
    since.textContent = "No H-1B, PERM or E-Verify filing under this name. Try the legal name, or the parent company.";
    set("emp-h1b", "0", true); set("emp-perm", "0", true); set("emp-last", "none", true); set("emp-everify", "not found", true);
    return;
  }
  const sponsors = rec.h1b_approvals > 0 || rec.perm_certs > 0;
  verdict.textContent = sponsors ? "Sponsors: yes" : "Sponsors: no record";
  verdict.classList.toggle("yes", sponsors);
  const bits = [];
  if (rec.h1b_approvals > 0) bits.push("H-1B approvals on record " + fyLabel(rec));
  if (rec.perm_certs > 0) bits.push("PERM certifications on record");
  if (!sponsors && rec.e_verify) bits.push("Enrolled in E-Verify, no H-1B or PERM filings found");
  if (rec.cap_exempt) bits.push("Cap-exempt: no H-1B lottery");
  since.textContent = bits.join(". ") + (bits.length ? "." : "");
  set("emp-h1b", fmt(rec.h1b_approvals), rec.h1b_approvals === 0);
  set("emp-perm", fmt(rec.perm_certs), rec.perm_certs === 0);
  set("emp-last", rec.h1b_last_fy ? "FY" + rec.h1b_last_fy : "none", !rec.h1b_last_fy);
  set("emp-everify", rec.e_verify ? "Enrolled" : "Not found", !rec.e_verify);
}

async function checkEmployer(name) {
  const panel = $("employer");
  const status = $("emp-status");
  const core = window.SponsorCore;
  name = String(name || "").trim();
  if (!panel || !core || !name) return;
  panel.setAttribute("aria-busy", "true");
  status.classList.remove("warn");
  status.textContent = "Reading the public index";
  try {
    const keys = core.shardsFor(name);
    const loaded = await Promise.all(keys.map(loadShard));
    const byKey = Object.fromEntries(keys.map((k, i) => [k, loaded[i]]));
    const rec = core.lookup(name, (k) => byKey[k] || null);
    renderEmployer(name, rec);
    status.textContent = rec ? "Matched to the employer's own filings." : "";
  } catch (_err) {
    status.classList.add("warn");
    status.textContent = "Could not reach the index right now. Try again in a moment.";
  } finally {
    panel.removeAttribute("aria-busy");
  }
}

function wireEmployerPanel() {
  const form = $("emp-form");
  const input = $("emp-q");
  if (!form || !input) return;
  form.addEventListener("submit", (e) => { e.preventDefault(); stopDemo(); checkEmployer(input.value); });
  document.querySelectorAll("[data-emp]").forEach((b) => {
    b.addEventListener("click", () => { stopDemo(); input.value = b.dataset.emp; checkEmployer(b.dataset.emp); input.focus(); });
  });

  // The typed demo: while nobody has touched the field, it types a sponsor's name letter by letter
  // with a blinking caret, runs the lookup so the record changes, holds, clears, and types the next.
  // It runs only while the panel is on screen, stops for good at the first click or key in the
  // field, and never runs for people who asked for less motion.
  const caret = $("emp-caret");
  const panel = $("employer");
  const NAMES = ["Stripe", "Epic Systems", "Mayo Clinic", "Netflix", "Databricks"];
  const lessMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let demo = !lessMotion && !!caret && !!panel;
  let visible = false, running = false, timer = 0;
  const wait = (ms) => new Promise((r) => { timer = setTimeout(r, ms); });
  const measure = (() => {
    const canvas = document.createElement("canvas");
    return (text) => { const c = canvas.getContext("2d"); if (!c) return 0; c.font = getComputedStyle(input).font; return c.measureText(text).width; };
  })();
  const show = (text) => { input.value = text; caret.style.setProperty("--w", measure(text) + "px"); };
  let whole = input.value;   // the name being typed or cleared, so a click mid-word leaves a whole name behind
  function stopDemo() { if (!demo) return; demo = false; clearTimeout(timer); caret.hidden = true; if (whole && whole.startsWith(input.value)) input.value = whole; }
  async function run() {
    if (running) return;
    running = true;
    try {
      await wait(1400);
      let i = 0;
      while (demo && visible) {
        const current = input.value;
        whole = current; caret.hidden = false;
        for (let n = current.length - 1; n >= 0 && demo && visible; n--) { show(current.slice(0, n)); await wait(28); }
        if (!demo || !visible) break;
        await wait(420);
        const name = NAMES[i % NAMES.length]; i++;
        whole = name;
        for (let n = 1; n <= name.length && demo && visible; n++) { show(name.slice(0, n)); await wait(55 + Math.random() * 50); }
        if (!demo || !visible) break;
        await wait(350);
        checkEmployer(name);
        await wait(2800);
      }
    } finally { running = false; if (demo) caret.hidden = true; }
  }
  ["pointerdown", "keydown", "focus", "input"].forEach((ev) => input.addEventListener(ev, stopDemo));
  if (demo && "IntersectionObserver" in window) {
    new IntersectionObserver((entries) => entries.forEach((e) => { visible = e.isIntersecting; if (visible && demo) run(); }), { threshold: 0.6 }).observe(panel);
  }
}

// ---- 3. downloads ------------------------------------------------------------------------
// A phone or tablet can't run the app. iPhones say "like Mac OS X" and iPads ask for the desktop
// site as a Mac, so both were being handed a .dmg; they now get "phone" (Cursor shows phones a
// plain Download, Linear one line naming the platforms).
function detectOS() {
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return "phone";
  if (/Windows/i.test(ua)) return "win";
  if (/Macintosh|Mac OS X/i.test(ua)) return "mac";
  if (/Linux|X11|CrOS/i.test(ua) && !/Android/i.test(ua)) return "linux";
  return null;
}

// ---- 3a. the hero download control --------------------------------------------------------
// Three OS tabs over a pill, the way jetbrains.com/idea/download does it. Windows and Linux get
// one "Download" button that opens a menu of files; macOS gets a split pill: "Download" on the
// left fetches whatever the right half has picked. The visitor's own OS is selected first.
// Links start at the GitHub releases page and are swapped for the exact files once the release
// API answers (setDownloadUrls, called from releaseInfo).
const DL_URLS = {
  "win-x64": REPO_URL + "/releases/latest",
  "mac-arm64": REPO_URL + "/releases/latest",
  "mac-x64": REPO_URL + "/releases/latest",
  "linux-deb": REPO_URL + "/releases/latest",
  "linux-appimage": REPO_URL + "/releases/latest",
};
const DL_MENU = {
  win: { split: false,
    items: [{ key: "win-x64", label: ".exe installer (64-bit)" }] },
  mac: { split: true,
    items: [
      { key: "mac-arm64", label: ".dmg (Apple Silicon)" },
      { key: "mac-x64", label: ".dmg (Intel)" },
    ] },
  linux: { split: false,
    items: [{ key: "linux-deb", label: ".deb (Ubuntu, Debian)" }, { key: "linux-appimage", label: ".AppImage (other Linux)" }] },
};
// An Intel Mac gets the Intel file first where the browser says so (Chrome and Edge do; Safari
// and Firefox report no chip, so they keep Apple Silicon, the most common Mac).
function macChip() {
  const uad = navigator.userAgentData;
  if (!uad || !uad.getHighEntropyValues || !/mac/i.test(uad.platform || "")) return Promise.resolve(null);
  return uad.getHighEntropyValues(["architecture"]).then((v) => (v && v.architecture === "x86" ? "x64" : "arm64"), () => null);
}
// (2026-12-21, Kofi) No install steps page: like Cursor, Linear and Slack, the button is the page.
// No line under the button either (Kofi, 2026-12-21): requirements and first-open steps live in
// Help and with Maud.
// (2026-12-18, Kofi) The site offers installers only, never the source code: people pay for the
// app rather than copy it. The code stays public on GitHub (AGPL), linked from the footer.
const dlRenders = [];   // one render per control on the page (the hero and the download card)

function setDownloadUrls(urls) {
  Object.assign(DL_URLS, urls);
  dlRenders.forEach((render) => render());
}

// Every ".dlc" on the page becomes a download control; each keeps its own chosen OS and file.
function wireDownloadControl() {
  document.querySelectorAll(".dlc").forEach((root, n) => wireOneDownloadControl(root, n));
}

function wireOneDownloadControl(root, n) {
  const tabs = [...root.querySelectorAll(".dlc-tab")];
  const pill = root.querySelector(".dlc-pill");
  const main = root.querySelector(".dlc-main");
  const pick = root.querySelector(".dlc-pick");
  const label = root.querySelector(".dlc-pick-label");
  const menu = root.querySelector(".dlc-menu");
  if (!tabs.length || !pill || !main || !pick || !label || !menu) return;
  menu.id = "dlc-menu-" + n; pick.setAttribute("aria-controls", menu.id);
  const dlState = { os: "mac", picked: { mac: "mac-arm64" } };
  const detected = detectOS();
  if (detected && DL_MENU[detected]) dlState.os = detected;
  if (detected === "phone" && !root.querySelector(".dlc-phone")) {
    const note = document.createElement("p");
    note.className = "dlc-note dlc-phone";
    note.textContent = "Available for macOS, Windows and Linux.";
    root.appendChild(note);
  }
  macChip().then((chip) => { if (chip === "x64") { dlState.picked.mac = "mac-x64"; render(); } });

  const check = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const closeMenu = () => { menu.hidden = true; pick.setAttribute("aria-expanded", "false"); };
  const openMenu = () => {
    menu.hidden = false; pick.setAttribute("aria-expanded", "true");
    const first = menu.querySelector('[aria-checked="true"]') || menu.querySelector(".dlc-item");
    if (first) first.focus();
  };

  function render() {
    const os = dlState.os;
    const spec = DL_MENU[os];
    tabs.forEach((t) => {
      const on = t.dataset.os === os;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
    });
    pill.classList.toggle("is-split", spec.split);
    menu.textContent = "";
    if (spec.split) {
      const picked = spec.items.find((i) => i.key === dlState.picked[os]) || spec.items[0];
      label.textContent = picked.label;
      main.href = DL_URLS[picked.key];
      main.setAttribute("aria-label", "Download " + picked.label);
      spec.items.forEach((item) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "dlc-item"; b.setAttribute("role", "menuitemradio");
        b.setAttribute("aria-checked", item.key === picked.key ? "true" : "false");
        b.innerHTML = "<span></span>" + check;
        b.firstChild.textContent = item.label;
        b.addEventListener("click", () => { dlState.picked[os] = item.key; closeMenu(); render(); pick.focus(); });
        menu.append(b);
      });
    } else {
      label.textContent = "Download";
      main.removeAttribute("aria-label");
      spec.items.forEach((item) => {
        const a = document.createElement("a");
        a.className = "dlc-item"; a.setAttribute("role", "menuitem"); a.href = DL_URLS[item.key];
        a.innerHTML = "<span></span>";
        a.firstChild.textContent = item.label;
        a.addEventListener("click", () => closeMenu());
        menu.append(a);
      });
    }
  }
  dlRenders.push(render);

  tabs.forEach((t, i) => {
    t.addEventListener("click", () => { closeMenu(); dlState.os = t.dataset.os; render(); });
    t.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
      dlState.os = next.dataset.os; render(); next.focus();
    });
  });
  pick.addEventListener("click", () => (menu.hidden ? openMenu() : closeMenu()));
  pick.addEventListener("keydown", (e) => { if (e.key === "ArrowDown") { e.preventDefault(); openMenu(); } });
  menu.addEventListener("keydown", (e) => {
    const items = [...menu.querySelectorAll(".dlc-item")];
    const at = items.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); closeMenu(); pick.focus(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); items[(at + 1) % items.length].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); items[(at - 1 + items.length) % items.length].focus(); }
    else if (e.key === "Tab") closeMenu();
  });
  document.addEventListener("click", (e) => { if (!menu.hidden && !pill.contains(e.target)) closeMenu(); });
  render();
}

// Older download buttons (the card at the foot of the home page and download.html) still ship
// with macOS as the main button. A Windows visitor gets Windows first.
function markPrimaryForThisOS() {
  const os = detectOS();
  if (os === "linux") {
    const p = $("dl-primary");
    if (p) { p.textContent = "Download for Linux (.deb)"; p.dataset.os = "linux-deb"; }
    const req = $("dl-req");
    if (req) req.textContent = "Ubuntu 22.04, Debian 12 or later, 64-bit.";
    const other = $("dl-other");
    if (other) { other.dataset.os = "mac"; other.textContent = "Download for macOS (Apple Silicon)"; }
    return;
  }
  if (os !== "win") return;
  ["dl-main", "dl-get", "dl-primary"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    if (os === "win") { el.textContent = "Download for Windows"; el.dataset.os = "win"; }
  });
  const alt = $("dl-alt");
  if (alt) {
    alt.textContent = "";
    const a = document.createElement("a");
    a.href = "download.html";
    a.textContent = "Also on macOS";
    alt.append(a, ".");
  }
  const note = $("dl-get-note");
  if (note && os === "win") note.firstChild.textContent = "Windows 10 or later. ";
  const other = $("dl-other");
  if (other && os === "win") { other.dataset.os = "mac"; other.textContent = "Download for macOS (Apple Silicon)"; }
  const req = $("dl-req");
  if (req && os === "win") req.textContent = "Windows 10 or later, 64-bit.";
}

function mb(bytes) {
  const n = Number(bytes);
  return Number.isFinite(n) && n > 0 ? (n / 1048576).toFixed(0) + " MB" : null;
}

async function releaseInfo() {
  const links = document.querySelectorAll("a[data-os]");
  const meta = $("dl-meta");
  if (!links.length && !document.querySelector(".dlc")) return;
  const rel = await getJSON("https://api.github.com/repos/" + REPO + "/releases/latest", 8000);
  if (!rel || !Array.isArray(rel.assets)) return;   // the links already point at releases/latest
  const version = String(rel.tag_name || "").replace(/^v/, "");
  const date = rel.published_at ? shortDate(String(rel.published_at)) : null;
  const pick = (test) => rel.assets.find((a) => test(String(a.name || "")));
  const assets = {
    mac: pick((n) => /arm64\.dmg$/i.test(n)) || pick((n) => /\.dmg$/i.test(n)),
    "mac-x64": pick((n) => /x64\.dmg$/i.test(n)),
    win: pick((n) => /Setup.*\.exe$/i.test(n)) || pick((n) => /\.exe$/i.test(n)),
    "linux-deb": pick((n) => /\.deb$/i.test(n)),
    "linux-appimage": pick((n) => /\.AppImage$/i.test(n)),
  };
  links.forEach((a) => {
    const asset = assets[a.dataset.os];
    if (asset && asset.browser_download_url) a.href = asset.browser_download_url;
  });
  const urls = {};
  if (assets.mac && assets.mac.browser_download_url) urls["mac-arm64"] = assets.mac.browser_download_url;
  if (assets.win && assets.win.browser_download_url) urls["win-x64"] = assets.win.browser_download_url;
  ["mac-x64", "linux-deb", "linux-appimage"].forEach((k) => {
    if (assets[k] && assets[k].browser_download_url) urls[k] = assets[k].browser_download_url;
  });
  setDownloadUrls(urls);
  if (!meta) return;
  const primary = $("dl-primary");
  const asset = primary ? assets[primary.dataset.os] : null;
  const parts = [];
  if (version) parts.push("Version " + version);
  const size = asset ? mb(asset.size) : null;
  if (size) parts.push(size);
  if (date) parts.push("released " + date);
  if (parts.length) meta.textContent = parts.join(", ") + ".";
}


// ---- 7. the header's scroll edge -------------------------------------------------------------
// The header is a floating layer; its edge shows only once content has scrolled under it.
function wireHeaderEdge() {
  const head = document.querySelector(".site-head");
  if (!head) return;
  let ticking = false;
  const update = () => { head.classList.toggle("is-scrolled", window.scrollY > 2); ticking = false; };
  window.addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  update();
}

wireHeaderEdge();
wireEmployerPanel();
wireDownloadControl();
markPrimaryForThisOS();
liveNumbers();
releaseInfo();

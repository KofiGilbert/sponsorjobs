/* Maud on the website: a chat bubble bottom-right on every page, and the chat panel it opens.
   The look copies the app's Maud chat (ui/static/orb_chat.css, after Chewy's Scout): a header with
   Maud's face, name and close; the messages; one input pill at the foot. Website tokens and its one font.

   Server contract (worker, /site/*):
     POST /site/chat     {session, message, turnstile?, lang?, page?, device?}
                         device: "mac" | "windows" | "linux" | "mobile" | "unknown" (deviceKind)
                         200 {reply, actions:[{type:"trial"}|{type:"handoff"}], mode?:"human"}
                         429 {reply, actions?}             too many messages at once
                         403 {reason:"bot_check"}          run the bot check again and retry once
                         503 {reply?, actions?}
     POST /site/handoff  {session, email, message, turnstile?}  200 {ok:true, ref}  400 bad email  429 too many
                         403 {reason:"bot_check"}          run the bot check again and retry once
     POST /site/event    {session, type:"open"|"trial_click"}  fire and forget
     GET  /site/case?session=  {ref, status, messages:[{sender:"user"|"maud"|"team", text, at, by?}]}  404 none
                         a team message's by: {id, name, photo} (photo: a /site/team-photo/ URL or null),
                         or null when the teammate has no chat name (shown as "SponsorJobs team")
   With mode:"human" the chat goes on with our team: each message is passed to them, and their
   replies come back through /site/case, polled every 30 s while the tab is in front, the panel open
   or closed (the server takes one poll per 15 s). A reply that comes while the panel is closed shows
   the way Intercom and Zendesk do (Kofi, 12-21): a count on Maud's button (and on the footer's Maud),
   a card above the button with the start of the reply (once per reply; X dismisses it, a click opens
   the chat), and "(1)" before the tab title. Opening the chat clears them. A case our team closed
   stops the polling until the visitor writes again. AI first (Kofi, 12-21, after Intercom Fin): the panel itself never offers a person;
   the only ways to our team are a handoff action the server sends under an answer, and its
   human mode. Copy rule (Kofi, 12-21): the widget shows only the server's reply words; it never shows
   a count, a limit, a reason code or how the hand-off works.

   Who you are talking to (Kofi, 12-21, after HubSpot's "HubBot / Powered by AI" and Intercom's
   "<Name> joined the chat"): the header says "Maud / AI assistant"; once the chat is with our team,
   "Waiting for a teammate" until someone replies; then the teammate's photo (or the person
   placeholder, never initials), name and "SponsorJobs team". The first reply from each teammate
   comes after a "<Name> joined the chat" line, and from then on Maud's messages carry a small
   "Maud, AI assistant" by-line. The opening line fits the page (Nielsen Norman Group): plans on
   the pricing page, sponsor jobs everywhere else.

   Server words are never parsed as HTML: every node is built here and filled with textContent. */
(function () {
  "use strict";

  // ---- config --------------------------------------------------------------------------------
  // Cloudflare Turnstile site key (public): widget "SponsorJobs website chat", Managed mode,
  // hostnames sponsorjobs.ai and www.sponsorjobs.ai. Its secret is the broker's TURNSTILE_SECRET.
  var TURNSTILE_SITE_KEY = "0x4AAAAAAG6vZ78KUWxFpncW";
  var API_BASE = "https://api.sponsorjobs.ai";
  var TURNSTILE_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  var POLL_MS = Number(window.__maudPollMs) > 0 ? Number(window.__maudPollMs) : 30000;   // tests may shorten it
  var MAX_LEN = 1000;
  var TRIAL_HREF = "/download.html";   // it picks the visitor's own computer by itself (script.js detectOS)

  // the greeting Kofi chose after research (one for every page); the same words Maud uses when greeted
  var PAGE_GREETING = "Hi! I'm Maud, your SponsorJobs assistant. How can I help you today?";
  // the starter questions fit the page (Kofi, 12-22, after Intercom's pricing-page chips; Drift and
  // HubSpot also pick by page). Pages not listed (terms, privacy, notices, accessibility) use Home's.
  var PAGE_CHIPS = {
    index: ["How do I start using SponsorJobs?", "How do I find jobs that sponsor visas?", "What does the free trial include?"],
    pricing: ["Which plan is right for me?", "What do I get with Pro?", "Is there a student plan?"],
    download: ["How do I start my free trial?", "Which computers does it work on?", "What happens after I install it?"],
    help: ["How do I fix my resume layout?", "How do I find STEM OPT jobs?", "Can I talk to a person?"],
    paid: ["What do I do next?", "How do I tailor my first resume?", "How do I find jobs that sponsor visas?"],
    notfound: ["Where do I download the app?", "How much does it cost?", "How do I find jobs that sponsor visas?"]
  };
  function pageKey() {
    if (document.body && document.body.getAttribute("data-page") === "notfound") return "notfound";
    var path = (location.pathname || "/").replace(/\/+$/, "");
    return path.slice(path.lastIndexOf("/") + 1).replace(/\.html$/, "") || "index";
  }
  var CHIPS = PAGE_CHIPS[pageKey()] || PAGE_CHIPS.index;

  // The visitor's computer, the way the download buttons read it (script.js detectOS): a phone or a
  // tablet first (iPhones say "like Mac OS X", iPads ask for the desktop site as a Mac; Client Hints'
  // userAgentData.mobile where the browser has it). The computer comes from the user agent, which
  // still names it after Chrome's reduction. It goes with each question, so Maud's steps say "your
  // Mac" or "your Windows PC" (Kofi, 12-25: testers did not know SponsorJobs is a desktop app), and
  // it names the download button under her answer.
  function deviceKind() {
    var ua = navigator.userAgent || "", uad = navigator.userAgentData;
    if ((uad && uad.mobile === true) || /iPhone|iPad|iPod|Android/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return "mobile";
    if (/Windows/i.test(ua)) return "windows";
    if (/Macintosh|Mac OS X/i.test(ua)) return "mac";
    if (/Linux|X11|CrOS/i.test(ua)) return "linux";
    return "unknown";
  }
  var DEVICE = deviceKind();
  var DOWNLOAD_LABEL = { mac: "Download for Mac", windows: "Download for Windows", linux: "Download for Linux", unknown: "Download SponsorJobs" };
  var SUB_AI = "AI assistant";
  var SUB_WAIT = "Waiting for a teammate";
  var SUB_TEAM = "SponsorJobs team";
  var MAUD_BY = "Maud, AI assistant";
  var PH_AI = "Ask a question";
  var PH_HUMAN = "Write to our team";
  var ERR_LINE = "I couldn't answer just now. Try again in a moment.";
  var EMAIL_ASK = "What's the best email to reach you?";
  var THANKS = "Thanks. Someone from our team will reply here and by email, usually within a day.";
  var SENT_NOTE = "Sent to our team.";
  var TEAM = "SponsorJobs team";

  var SCRIPT = document.currentScript;
  var IS_LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

  // ---- storage (sessionStorage only, and never required) -------------------------------------
  var mem = {};
  function sget(k) { try { var v = sessionStorage.getItem(k); return v == null ? mem[k] : v; } catch (e) { return mem[k]; } }
  function sset(k, v) { mem[k] = v; try { sessionStorage.setItem(k, v); } catch (e) { /* private mode: memory only */ } }
  function jget(k, d) { try { var v = sget(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function jset(k, v) { try { sset(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }

  // The API base: the live one, or on localhost a local fake (?maudapi=http://localhost:57481 or
  // data-maud-api on the script tag). The choice is kept for the visit so links keep it.
  function apiBase() {
    if (!IS_LOCAL) return API_BASE;
    var okLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
    var q = null;
    try { q = new URLSearchParams(location.search).get("maudapi"); } catch (e) { q = null; }
    var d = SCRIPT && SCRIPT.getAttribute("data-maud-api");
    var pick = [q, d, sget("sj_maud_api")].filter(function (x) { return x && okLocal.test(x); })[0];
    if (pick) { sset("sj_maud_api", pick); return pick; }
    return API_BASE;
  }
  var API = apiBase();

  function newSession() {
    var abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-", out = "";
    var bytes = new Uint8Array(24);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    for (var j = 0; j < bytes.length; j++) out += abc[bytes[j] & 63];
    return out;
  }
  var session = sget("sj_maud_session");
  if (!session || !/^[A-Za-z0-9_-]{22,64}$/.test(session)) { session = newSession(); sset("sj_maud_session", session); }

  // what the panel shows, kept only so it can be drawn again on the next page of the site
  var hist = jget("sj_maud_hist", []);
  if (!Array.isArray(hist)) hist = [];
  var st = jget("sj_maud_state", {});
  if (!st || typeof st !== "object") st = {};
  function save() { if (hist.length > 80) hist = hist.slice(-80); jset("sj_maud_hist", hist); jset("sj_maud_state", st); }

  // ---- tiny DOM helpers --------------------------------------------------------------------------
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  var SVGNS = "http://www.w3.org/2000/svg";
  function icon(paths) {
    var s = document.createElementNS(SVGNS, "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "2"); s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true"); s.setAttribute("focusable", "false");
    paths.forEach(function (d) { var p = document.createElementNS(SVGNS, "path"); p.setAttribute("d", d); s.appendChild(p); });
    return s;
  }
  function maudImg() {
    var i = el("img"); i.src = "/img/maud-look-c.webp"; i.alt = ""; i.width = 778; i.height = 740; i.decoding = "async";
    return i;
  }
  // a teammate with no photo: the app's grey person placeholder (never letter initials)
  function personIcon() {
    var s = document.createElementNS(SVGNS, "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); s.setAttribute("focusable", "false");
    var c = document.createElementNS(SVGNS, "circle");
    c.setAttribute("cx", "12"); c.setAttribute("cy", "8.5"); c.setAttribute("r", "4"); c.setAttribute("fill", "currentColor");
    var p = document.createElementNS(SVGNS, "path");
    p.setAttribute("d", "M4 20.5c0-3.9 3.6-6.5 8-6.5s8 2.6 8 6.5z"); p.setAttribute("fill", "currentColor");
    s.appendChild(c); s.appendChild(p);
    return s;
  }
  // a teammate's face in `box`: their photo, or the placeholder (also when the photo fails to load)
  function faceInto(box, by) {
    while (box.firstChild) box.removeChild(box.firstChild);
    box.classList.remove("is-photo");
    box.classList.add("is-person");
    if (by && by.photo) {
      var i = el("img"); i.alt = ""; i.decoding = "async";
      i.addEventListener("error", function () { faceInto(box, null); });
      i.src = by.photo;
      box.classList.add("is-photo");
      box.appendChild(i);
    } else {
      box.appendChild(personIcon());
    }
    return box;
  }
  // `by` from the server, kept only when it is plain: a short name, and a photo on our API host
  function cleanBy(b) {
    if (!b || typeof b !== "object") return null;
    var name = String(b.name == null ? "" : b.name).replace(/\s+/g, " ").trim().slice(0, 40);
    if (!name) return null;
    var photo = typeof b.photo === "string" && b.photo.indexOf(API + "/site/team-photo/") === 0 && /^[A-Za-z0-9:/._?=&%-]+$/.test(b.photo) ? b.photo : null;
    return { id: typeof b.id === "string" ? b.id.slice(0, 64) : "", name: name, photo: photo };
  }

  // ---- answers as safe blocks: paragraphs, "- " bullets, "1. " steps, and site links ----------------
  // The same shapes as the app's OrbChatCore.blocks. Links are kept only when they point at
  // sponsorjobs.ai or at a page of this site; anything else stays plain words.
  var BULLET = /^\s*[-*•]\s+/, NUM = /^\s*(\d{1,2})[.)]\s+/;
  function blocks(text) {
    var out = [], para = null, list = null, gap = false;
    function flushPara() { if (para) out.push({ type: "p", lines: para }); para = null; }
    function flushList() { if (list) out.push(list); list = null; }
    String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n").forEach(function (raw) {
      var line = raw.replace(/\s+$/, "");
      if (!line.trim()) { flushPara(); gap = true; return; }
      var num = NUM.exec(line);
      var kind = num ? "ol" : BULLET.test(line) ? "ul" : "";
      if (kind) {
        flushPara();
        if (!list || list.type !== kind) { flushList(); list = kind === "ol" ? { type: "ol", start: Number(num[1]) || 1, items: [] } : { type: "ul", items: [] }; }
        list.items.push([line.replace(kind === "ol" ? NUM : BULLET, "").trim()]);
      } else if (list && !gap && /^\s/.test(line)) {
        list.items[list.items.length - 1].push(line.trim());
      } else {
        flushList();
        if (!para) para = [];
        para.push(line.trim());
      }
      gap = false;
    });
    flushPara(); flushList();
    return out;
  }
  function safeHref(h) {
    h = String(h || "").trim();
    if (/^https:\/\/(www\.)?sponsorjobs\.ai(\/[^\s"<>]*)?$/i.test(h)) return h;
    if (/^\/(?!\/)[A-Za-z0-9_\-./#?=&%]*$/.test(h)) return h;
    if (/^#[A-Za-z0-9_-]+$/.test(h)) return h;
    if (/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*\.html(#[A-Za-z0-9_-]+)?$/.test(h)) return h;
    return null;
  }
  // one line of words: [label](href) and bare https://sponsorjobs.ai/... links become links, ** goes
  var INLINE = /\[([^\]\n]{1,120})\]\(([^)\s]{1,300})\)|(https:\/\/(?:www\.)?sponsorjobs\.ai(?:\/[^\s)<>"]*)?)/gi;
  function inline(parent, line) {
    line = line.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");
    var last = 0, m;
    INLINE.lastIndex = 0;
    while ((m = INLINE.exec(line))) {
      if (m.index > last) parent.appendChild(document.createTextNode(line.slice(last, m.index)));
      var label = m[1] || m[3], raw = m[2] || m[3], trail = "";
      if (m[3]) { var t = /[.,;:]+$/.exec(raw); if (t) { trail = t[0]; raw = raw.slice(0, -trail.length); label = raw; } }
      var href = safeHref(raw);
      if (href) { var a = el("a", "mc-link", label); a.href = href; parent.appendChild(a); }
      else parent.appendChild(document.createTextNode(label));
      if (trail) parent.appendChild(document.createTextNode(trail));
      last = INLINE.lastIndex;
    }
    if (last < line.length) parent.appendChild(document.createTextNode(line.slice(last)));
  }
  function lines(parent, arr) {
    arr.forEach(function (ln, i) { if (i) parent.appendChild(el("br")); inline(parent, ln); });
  }
  function richText(text) {
    var box = el("div", "mc-text");
    blocks(text).forEach(function (b) {
      if (b.type === "p") { var p = el("p"); lines(p, b.lines); box.appendChild(p); return; }
      var lst = el(b.type);
      if (b.type === "ol" && b.start !== 1) lst.start = b.start;
      b.items.forEach(function (it) { var li = el("li"); lines(li, it); lst.appendChild(li); });
      box.appendChild(lst);
    });
    return box;
  }

  // ---- network --------------------------------------------------------------------------------------
  function post(path, body, keepalive) {
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 30000) : null;
    return fetch(API + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      mode: "cors", credentials: "omit", keepalive: !!keepalive, signal: ctl ? ctl.signal : undefined
    }).then(function (r) {
      return r.text().then(function (t) { var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) { j = null; } return { status: r.status, data: j || {} }; });
    }).catch(function () { return { status: 0, data: {} }; })
      .then(function (res) { if (timer) clearTimeout(timer); return res; });
  }
  function event(type) { post("/site/event", { session: session, type: type }, true); }

  // ---- Turnstile: loaded the first time the panel opens, never on page load ---------------------------
  var ts = { asked: false, id: null, token: null, waiters: [] };
  var tsBox = el("div", "mc-ts");
  function tsFlush(tok) { var w = ts.waiters; ts.waiters = []; w.forEach(function (f) { f(tok); }); }
  function tsRender() {
    if (!window.turnstile || ts.id != null) return;
    try {
      ts.id = window.turnstile.render(tsBox, {
        sitekey: TURNSTILE_SITE_KEY, appearance: "interaction-only", action: "site_chat",
        callback: function (t) { ts.token = t; tsFlush(t); },
        "error-callback": function () { tsFlush(null); },
        "expired-callback": function () { ts.token = null; }
      });
    } catch (e) { tsFlush(null); }
  }
  function tsLoad() {
    if (ts.asked) return;
    ts.asked = true;
    var s = document.createElement("script");
    s.src = TURNSTILE_URL; s.async = true;
    s.onload = tsRender;
    s.onerror = function () { tsFlush(null); };
    document.head.appendChild(s);
  }
  function tsToken() {
    if (ts.token) { var t = ts.token; ts.token = null; return Promise.resolve(t); }
    tsLoad();
    return new Promise(function (res) {
      var done = false;
      var timer = setTimeout(function () { if (!done) { done = true; res(null); } }, 12000);
      ts.waiters.push(function (tok) { if (!done) { done = true; clearTimeout(timer); ts.token = null; res(tok); } });
    });
  }
  function tsReset() {
    ts.token = null;
    if (window.turnstile && ts.id != null) { try { window.turnstile.reset(ts.id); } catch (e) { /* ignore */ } }
    else tsRender();
  }

  // ---- the bubble and the panel -----------------------------------------------------------------------
  var bubble = el("button", "mc-bubble");
  bubble.type = "button";
  bubble.setAttribute("aria-label", "Chat with Maud");
  bubble.setAttribute("aria-haspopup", "dialog");
  bubble.setAttribute("aria-expanded", "false");
  bubble.setAttribute("aria-controls", "maud-chat");
  var bface = el("span", "mc-bface"); bface.appendChild(maudImg()); bubble.appendChild(bface);
  var LABEL = "Chat with Maud";
  function badge() { var b = el("span", "mc-badge"); b.hidden = true; b.setAttribute("aria-hidden", "true"); return b; }
  var bBadge = badge(); bubble.appendChild(bBadge);

  // a team reply that came while the panel was closed: a card above the button
  var toast = el("div", "mc-toast"); toast.hidden = true;
  var toastOpen = el("button", "mc-toast-open"); toastOpen.type = "button";
  var toastBy = el("span", "mc-toast-by", TEAM);
  var toastText = el("span", "mc-toast-text");
  toastOpen.appendChild(toastBy); toastOpen.appendChild(toastText);
  var toastX = el("button", "mc-toast-x"); toastX.type = "button"; toastX.setAttribute("aria-label", "Dismiss");
  toastX.appendChild(icon(["M6 6l12 12", "M18 6L6 18"]));
  toast.appendChild(toastOpen); toast.appendChild(toastX);
  var live = el("p", "vh mc-live"); live.setAttribute("role", "status"); live.setAttribute("aria-live", "polite");

  // the page's own questions, out above the button a few seconds after each page opens (Kofi 12-23,
  // after Intercom's pricing page): the greeting as a card, the chips under it. A chip opens the chat
  // and asks it; the card opens the chat; the cross puts it away for the rest of the visit. It stays
  // away once the person has asked anything, while the chat or a team card is open, and while the
  // footer's Maud is on screen. Tests set window.__maudPeekMs (a negative number turns it off).
  var PEEK_MS = window.__maudPeekMs != null && !isNaN(Number(window.__maudPeekMs)) ? Number(window.__maudPeekMs) : 4000;
  var peek = el("div", "mc-peek"); peek.hidden = true;
  peek.setAttribute("role", "region"); peek.setAttribute("aria-label", "Questions for Maud");
  var peekRow = el("div", "mc-peek-row");
  var peekCard = el("button", "mc-peek-card"); peekCard.type = "button";
  var peekAv = el("span", "mc-av"); peekAv.appendChild(maudImg());
  var peekWords = el("span", "mc-peek-words");
  peekWords.appendChild(el("span", "mc-peek-hi", "Hi! I'm Maud."));
  peekWords.appendChild(el("span", "mc-peek-q", "How can I help you today?"));
  peekCard.appendChild(peekAv); peekCard.appendChild(peekWords);
  var peekX = el("button", "mc-peek-x"); peekX.type = "button"; peekX.setAttribute("aria-label", "Dismiss");
  peekX.appendChild(icon(["M6 6l12 12", "M18 6L6 18"]));
  peekRow.appendChild(peekCard); peekRow.appendChild(peekX); peek.appendChild(peekRow);
  CHIPS.forEach(function (c) {
    var b = el("button", "mc-pq", c); b.type = "button";
    b.addEventListener("click", function () { hidePeek(); open(bubble); send(c); });
    peek.appendChild(b);
  });

  var panel = el("div", "mc-panel");
  panel.id = "maud-chat";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-labelledby", "mc-name");
  panel.setAttribute("aria-describedby", "mc-sub");

  var head = el("div", "mc-head");
  var av = el("span", "mc-av"); av.appendChild(maudImg());
  var who = el("div", "mc-who");
  var nameEl = el("h2", "mc-name", "Maud"); nameEl.id = "mc-name";
  var subEl = el("p", "mc-sub", SUB_AI); subEl.id = "mc-sub";
  who.appendChild(nameEl); who.appendChild(subEl);
  var closeBtn = el("button", "mc-x"); closeBtn.type = "button"; closeBtn.setAttribute("aria-label", "Close chat");
  closeBtn.appendChild(icon(["M6 6l12 12", "M18 6L6 18"]));
  head.appendChild(av); head.appendChild(who); head.appendChild(closeBtn);

  var list = el("ol", "mc-list");
  list.setAttribute("role", "log");
  list.setAttribute("aria-live", "polite");
  list.setAttribute("aria-label", "Messages");
  list.tabIndex = 0;

  var chipsBox = el("div", "mc-chips");

  var ask = el("form", "mc-ask");
  ask.setAttribute("novalidate", "");
  var lab = el("label", "vh", "Message"); lab.htmlFor = "mc-in";
  var input = el("textarea", "mc-in"); input.id = "mc-in"; input.rows = 1; input.maxLength = MAX_LEN;
  input.placeholder = PH_AI; input.setAttribute("autocomplete", "off");
  var sendBtn = el("button", "mc-send"); sendBtn.type = "submit"; sendBtn.setAttribute("aria-label", "Send"); sendBtn.disabled = true;
  sendBtn.appendChild(icon(["M12 19V5", "M5 12l7-7 7 7"]));
  ask.appendChild(lab); ask.appendChild(input); ask.appendChild(sendBtn);


  panel.appendChild(head); panel.appendChild(list); panel.appendChild(chipsBox); panel.appendChild(tsBox);
  panel.appendChild(ask);

  var isOpen = false, busy = false, opener = null, pollTimer = null, rendered = false;
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function lastQuestion() {
    for (var i = hist.length - 1; i >= 0; i--) if (hist[i].k === "user") return hist[i].t;
    return "";
  }
  function scrollEnd() { list.scrollTop = list.scrollHeight; }
  // the team can write here once the chat is with them, or once a person was asked for
  function withTeam() { return st.mode === "human" || !!st.email; }

  // the header: Maud, or (with our team) "Waiting for a teammate", then the teammate who replied last
  function drawHead() {
    var human = st.mode === "human";
    var agent = human && st.agent && st.agent.name ? st.agent : null;
    if (agent || (human && st.teamReplied)) {
      faceInto(av, agent);
      nameEl.textContent = agent ? agent.name : TEAM;
      subEl.textContent = agent ? SUB_TEAM : "";
      subEl.hidden = !agent;
    } else {
      while (av.firstChild) av.removeChild(av.firstChild);
      av.classList.remove("is-person", "is-photo");
      av.appendChild(maudImg());
      nameEl.textContent = "Maud";
      subEl.textContent = human ? SUB_WAIT : SUB_AI;
      subEl.hidden = false;
    }
  }
  function anyJoined() { return !!(st.joined && Object.keys(st.joined).length); }
  // once a teammate has joined, Maud's earlier messages keep a label too
  function labelMaud() {
    Array.prototype.forEach.call(list.querySelectorAll(".mc-msg.is-maud:not(.is-typing)"), function (li) {
      if (!li.querySelector(".mc-by")) li.insertBefore(el("p", "mc-by", MAUD_BY), li.firstChild);
    });
  }

  function setMode(mode) {
    st.mode = mode === "human" ? "human" : "ai";
    var human = st.mode === "human";
    drawHead();
    input.placeholder = human ? PH_HUMAN : PH_AI;
    panel.classList.toggle("is-human", human);
    if (withTeam()) startPoll(); else stopPoll();
  }

  // one entry of the chat as a list item
  function drawEntry(e) {
    var li = el("li", "mc-msg");
    if (e.k === "user") {
      li.classList.add("is-user");
      li.appendChild(el("div", "mc-text", e.t));
    } else if (e.k === "note") {
      li.classList.add("is-note");
      li.appendChild(el("p", "mc-note", e.t));
    } else if (e.k === "joined") {
      li.classList.add("is-note", "is-joined");
      li.appendChild(el("p", "mc-note", e.t + " joined the chat"));
    } else if (e.k === "team") {
      li.classList.add("is-team");
      var by = el("p", "mc-by");
      if (e.by && e.by.name) {
        by.appendChild(faceInto(el("span", "mc-by-av"), e.by));
        by.appendChild(el("span", "mc-by-name", e.by.name));
      } else {
        by.textContent = TEAM;
      }
      li.appendChild(by);
      li.appendChild(richText(e.t));
    } else {
      li.classList.add("is-maud");
      if (anyJoined()) li.appendChild(el("p", "mc-by", MAUD_BY));
      li.appendChild(richText(e.t));
      if (e.ref) li.appendChild(el("p", "mc-ref", "Reference " + e.ref));
      drawActions(li, e.actions);
    }
    return li;
  }
  function drawActions(li, actions) {
    if (!Array.isArray(actions) || !actions.length) return;
    var row = el("div", "mc-acts");
    actions.forEach(function (a) {
      if (!a || typeof a !== "object") return;
      // the download button Maud's steps point to; none on a phone or tablet, which cannot run the app
      if (a.type === "trial" && DOWNLOAD_LABEL[DEVICE]) {
        var cta = el("a", "mc-cta", DOWNLOAD_LABEL[DEVICE]);
        cta.href = TRIAL_HREF;
        cta.addEventListener("click", function () { event("trial_click"); });
        row.appendChild(cta);
      } else if (a.type === "handoff" && st.mode !== "human" && !st.email) {
        var b = el("button", "mc-pill", "Talk to a person"); b.type = "button";
        b.addEventListener("click", function () { b.remove(); openForm(false); });
        row.appendChild(b);
      }
    });
    if (row.childNodes.length) li.appendChild(row);
  }
  function push(e) {
    hist.push(e); save();
    var li = drawEntry(e);
    var before = typing.parentNode === list ? typing : (formLi && formLi.parentNode === list && (e.k === "team" || e.k === "joined") ? formLi : null);
    list.insertBefore(li, before);
    scrollEnd();
    return li;
  }

  function drawAll() {
    while (list.firstChild) list.removeChild(list.firstChild);
    // the opening line of the page the chat started on (it stays the same on the next pages)
    list.appendChild(drawEntry({ k: "maud", t: st.greet || PAGE_GREETING }));
    hist.forEach(function (e) { list.appendChild(drawEntry(e)); });
    drawChips();
    setMode(st.mode);
    if (st.mode === "human" && !st.email) openForm(true);
    rendered = true;
    scrollEnd();
  }
  function drawChips() {
    while (chipsBox.firstChild) chipsBox.removeChild(chipsBox.firstChild);
    var show = !st.chipsGone && !hist.some(function (e) { return e.k === "user"; });
    chipsBox.hidden = !show;
    if (!show) return;
    CHIPS.forEach(function (c) {
      var b = el("button", "mc-chip", c); b.type = "button";
      b.addEventListener("click", function () { send(c); });
      chipsBox.appendChild(b);
    });
  }

  // the typing dots while Maud writes
  var typing = el("li", "mc-msg is-maud is-typing");
  (function () {
    var t = el("div", "mc-text");
    var dots = el("span", "mc-dots"); dots.setAttribute("aria-hidden", "true");
    dots.appendChild(el("span")); dots.appendChild(el("span")); dots.appendChild(el("span"));
    t.appendChild(dots); t.appendChild(el("span", "vh", "Maud is writing"));
    typing.appendChild(t);
  })();
  function showTyping(on) {
    if (on) { list.appendChild(typing); scrollEnd(); }
    else if (typing.parentNode) typing.parentNode.removeChild(typing);
  }

  // ---- the talk-to-a-person form, inline in the chat -------------------------------------------------
  // emailOnly: the chat is already with our team, so only the email is asked for.
  var formLi = null;
  function openForm(emailOnly) {
    if (formLi && formLi.parentNode) { var f0 = formLi.querySelector("input"); if (f0) f0.focus(); return; }
    formLi = el("li", "mc-msg is-form");
    var form = el("form", "mc-card"); form.setAttribute("novalidate", "");
    var title = el("p", "mc-card-t", emailOnly ? EMAIL_ASK : "Talk to a person");
    title.id = "mc-form-t";
    form.appendChild(title);
    var eLab = el("label", "mc-field");
    eLab.appendChild(el("span", emailOnly ? "vh" : "mc-field-t", "Your email"));
    var email = el("input"); email.type = "email"; email.name = "email"; email.required = true;
    email.autocomplete = "email"; email.maxLength = 254; email.setAttribute("inputmode", "email");
    email.placeholder = "you@example.com";
    eLab.appendChild(email); form.appendChild(eLab);
    var msg = null;
    if (!emailOnly) {
      var mLab = el("label", "mc-field");
      mLab.appendChild(el("span", "mc-field-t", "Message"));
      msg = el("textarea"); msg.name = "message"; msg.rows = 3; msg.maxLength = MAX_LEN; msg.value = lastQuestion();
      mLab.appendChild(msg); form.appendChild(mLab);
    }
    var err = el("p", "mc-err"); err.setAttribute("role", "alert"); err.hidden = true; form.appendChild(err);
    var row = el("div", "mc-row");
    var go = el("button", "mc-go", "Send"); go.type = "submit"; row.appendChild(go);
    if (!emailOnly) {
      var cancel = el("button", "mc-quiet", "Cancel"); cancel.type = "button";
      cancel.addEventListener("click", function () { closeForm(); input.focus(); });
      row.appendChild(cancel);
    }
    form.appendChild(row);
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var addr = email.value.trim();
      var text = msg ? msg.value.trim() : lastQuestion();
      err.hidden = true;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) { err.textContent = "Enter a valid email address."; err.hidden = false; email.focus(); return; }
      if (msg && !text) { err.textContent = "Write a short message."; err.hidden = false; msg.focus(); return; }
      go.disabled = true;
      var hand = { session: session, email: addr, message: text };
      post("/site/handoff", hand).then(function (r) {
        // The bot check holds only on the network that passed it: after a network change, check again once.
        if (r.status === 403 && r.data && r.data.reason === "bot_check") {
          tsReset();
          return tsToken().then(function (tok) { if (tok) hand.turnstile = tok; return post("/site/handoff", hand); });
        }
        return r;
      }).then(function (r) {
        go.disabled = false;
        if (r.status === 200 && r.data && r.data.ok) {
          st.email = true; save();
          closeForm();
          Array.prototype.forEach.call(list.querySelectorAll(".mc-pill"), function (n) { n.remove(); });
          push({ k: "maud", t: THANKS, ref: typeof r.data.ref === "string" ? r.data.ref.slice(0, 24) : "" });
          setMode(st.mode);
          input.focus();
          return;
        }
        err.textContent = r.status === 400 ? "Check the email address." : "That didn't send. Try again in a moment.";
        err.hidden = false;
      });
    });
    formLi.appendChild(form);
    list.appendChild(formLi);
    scrollEnd();
    if (isOpen) email.focus();
  }
  function closeForm() { if (formLi && formLi.parentNode) formLi.parentNode.removeChild(formLi); formLi = null; }

  // ---- sending -------------------------------------------------------------------------------------
  function chatOnce(text, token) {
    var body = { session: session, message: text, lang: navigator.language || "", page: location.pathname, device: DEVICE };
    if (token) body.turnstile = token;
    return post("/site/chat", body);
  }
  function send(raw) {
    var text = String(raw || "").trim().slice(0, MAX_LEN);
    if (!text || busy) return;
    busy = true;
    st.caseClosed = false;
    var wasHuman = st.mode === "human";
    st.chipsGone = true;
    if (!st.greet) st.greet = PAGE_GREETING;
    chipsBox.hidden = true;
    input.value = ""; autosize(); sendBtn.disabled = true;
    push({ k: "user", t: text });
    showTyping(true);
    var first = st.verified ? Promise.resolve(null) : tsToken();
    first.then(function (tok) { return chatOnce(text, tok); }).then(function (r) {
      if (r.status === 403 && r.data && r.data.reason === "bot_check") {
        tsReset();
        return tsToken().then(function (tok) { return chatOnce(text, tok); });
      }
      return r;
    }).then(function (r) {
      busy = false;
      showTyping(false);
      var d = r.data || {};
      var reply = typeof d.reply === "string" ? d.reply.trim() : "";
      var actions = Array.isArray(d.actions) ? d.actions : [];
      if (r.status === 200) {
        st.verified = true;
        var human = d.mode === "human";
        if (human !== (st.mode === "human")) setMode(human ? "human" : "ai");
        if (human && wasHuman) push({ k: "note", t: reply || SENT_NOTE });
        else push({ k: "maud", t: reply || ERR_LINE, actions: actions });
        if (human && !st.email) openForm(true);
      } else if (r.status === 429) {
        push({ k: "note", t: reply || "Thanks, our team has your messages and will reply soon." });
      } else {
        // 503, a second bot check, or no connection: the server's words and actions if it sent any
        push({ k: "maud", t: (r.status === 503 && reply) || ERR_LINE, actions: actions });
      }
      save();
      sendBtn.disabled = !input.value.trim();
    });
  }

  // ---- the team's replies --------------------------------------------------------------------------
  function seenKey(m) { return String(m.at || "") + "|" + String(m.t || ""); }
  function poll() {
    if (!withTeam() || document.hidden || (st.caseClosed && !isOpen)) return;
    var ctl = window.AbortController ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 15000) : null;
    fetch(API + "/site/case?session=" + encodeURIComponent(session), { mode: "cors", credentials: "omit", signal: ctl ? ctl.signal : undefined })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !Array.isArray(d.messages)) return;
        var closedNow = d.status === "closed";
        if (closedNow !== !!st.caseClosed) { st.caseClosed = closedNow; save(); }
        var seen = {}, fresh = null, joined = false, any = false;
        hist.forEach(function (e) { if (e.k === "team") seen[seenKey(e)] = 1; });
        d.messages.forEach(function (m) {
          if (!m || m.sender !== "team" || typeof m.text !== "string" || !m.text.trim()) return;
          var by = cleanBy(m.by);
          var e = { k: "team", t: m.text.slice(0, 4000), at: String(m.at || "") };
          if (by) e.by = by;
          if (seen[seenKey(e)]) return;
          seen[seenKey(e)] = 1;
          any = true;
          st.teamReplied = true;
          if (by) {
            // the first reply from each teammate: "<Name> joined the chat" just before it
            var key = by.id || by.name;
            if (!st.joined || typeof st.joined !== "object") st.joined = {};
            if (!st.joined[key]) { st.joined[key] = 1; joined = true; push({ k: "joined", t: by.name }); }
            st.agent = by;
          }
          push(e);
          if (!isOpen) { st.unread = (st.unread || 0) + 1; fresh = e; }
        });
        if (joined) labelMaud();
        if (any) { save(); drawHead(); scrollEnd(); }
        if (fresh) { showUnread(); showToast(fresh); }
        if (st.caseClosed && !isOpen) stopPoll();
      })
      .catch(function () { /* quiet: try again next time */ })
      .then(function () { if (timer) clearTimeout(timer); });
  }
  function startPoll() {
    if (pollTimer) return;
    poll();
    pollTimer = setInterval(poll, POLL_MS);
  }

  // ---- unread team replies while the panel is closed ------------------------------------------------
  var baseTitle = document.title.replace(/^\(\d+\+?\) /, "");
  function showUnread() {
    var n = isOpen ? 0 : (st.unread || 0);
    var txt = n > 9 ? "9+" : String(n);
    [bBadge, fBadge].forEach(function (b) { if (b) { b.textContent = txt; b.hidden = !n; } });
    var label = n ? LABEL + ", " + n + (n === 1 ? " new message" : " new messages") : LABEL;
    bubble.setAttribute("aria-label", label);
    if (footMaud) footMaud.setAttribute("aria-label", label);
    document.title = n ? "(" + txt + ") " + baseTitle : baseTitle;
  }
  function firstLine(t) {
    var line = String(t).split(/\n/).filter(function (x) { return x.trim(); })[0] || "";
    line = line.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`#>]+/g, "").trim();
    return line.length > 120 ? line.slice(0, 117).replace(/\s+\S*$/, "") + "..." : line;
  }
  function showToast(e) {
    if (isOpen) return;
    var who = e.by && e.by.name ? e.by.name : TEAM;
    toastBy.textContent = who;
    toastText.textContent = firstLine(e.t);
    live.textContent = who + ": " + toastText.textContent;
    hidePeek();
    toast.hidden = false;
    if (!reduced) { toast.classList.remove("is-in"); void toast.offsetWidth; toast.classList.add("is-in"); }
  }
  function hideToast() { toast.hidden = true; toast.classList.remove("is-in"); }
  function asked() { return st.chipsGone || hist.some(function (e) { return e.k === "user"; }); }
  function showPeek() {
    if (isOpen || st.peekGone || asked() || withTeam() || !toast.hidden) return;
    peek.hidden = false;
    if (!reduced) { peek.classList.remove("is-in"); void peek.offsetWidth; peek.classList.add("is-in"); }
  }
  function hidePeek() { peek.hidden = true; peek.classList.remove("is-in"); }
  peekCard.addEventListener("click", function () { hidePeek(); open(bubble); });
  peekX.addEventListener("click", function () {
    st.peekGone = true; save(); hidePeek();
    var to = bubble.classList.contains("is-away") && footMaud ? footMaud : bubble;
    to.focus({ preventScroll: true });
  });
  peek.addEventListener("keydown", function (e) { if (e.key === "Escape") { e.preventDefault(); peekX.click(); } });
  toastOpen.addEventListener("click", function () { open(bubble); });
  toastX.addEventListener("click", function () {
    hideToast();
    var to = bubble.classList.contains("is-away") && footMaud ? footMaud : bubble;
    to.focus({ preventScroll: true });
  });
  function stopPoll() { if (pollTimer) clearInterval(pollTimer); pollTimer = null; }
  document.addEventListener("visibilitychange", function () { if (!document.hidden) poll(); });

  // ---- open and close ------------------------------------------------------------------------------------
  var footMaud = document.querySelector(".foot-maud"), fBadge = null;
  function open(from) {
    if (isOpen) return;
    isOpen = true;
    opener = from || bubble;
    if (!rendered) drawAll();
    panel.hidden = false;
    document.documentElement.classList.add("mc-open");
    bubble.setAttribute("aria-expanded", "true");
    if (!reduced) { panel.classList.remove("is-in"); void panel.offsetWidth; panel.classList.add("is-in"); }
    tsLoad();
    event("open");
    hideToast();
    hidePeek();
    if (st.unread) { st.unread = 0; save(); }
    showUnread();
    // a reply may already be waiting: look now, not at the next 30 s check
    if (withTeam()) { if (pollTimer) poll(); else startPoll(); }
    scrollEnd();
    var f = formLi && formLi.querySelector("input");
    (f || input).focus({ preventScroll: true });
  }
  function close() {
    if (!isOpen) return;
    isOpen = false;
    if (st.caseClosed) stopPoll();
    panel.hidden = true;
    panel.classList.remove("is-in");
    document.documentElement.classList.remove("mc-open");
    bubble.setAttribute("aria-expanded", "false");
    // focus goes back to what opened the chat; the bubble, unless it has stepped aside for the footer's Maud
    var back = opener === footMaud && footMaud ? footMaud : bubble;
    if (back === bubble && bubble.classList.contains("is-away") && footMaud) back = footMaud;
    back.focus({ preventScroll: true });
  }

  bubble.addEventListener("click", function () { open(bubble); });
  closeBtn.addEventListener("click", close);

  function focusables() {
    return Array.prototype.filter.call(
      panel.querySelectorAll("a[href], button:not([disabled]), input, textarea, [tabindex]:not([tabindex='-1'])"),
      function (n) { return n.getClientRects().length && !n.closest("[hidden]") && !n.closest(".mc-ts"); });
  }
  panel.addEventListener("keydown", function (e) {
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    if (e.key !== "Tab") return;
    var f = focusables();
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  // keyboard focus that leaves the open panel (a click on the page, a screen reader jump) comes back
  document.addEventListener("focusin", function (e) {
    if (isOpen && !panel.contains(e.target) && !tsBox.contains(e.target)) {
      var f = focusables(); if (f.length) f[0].focus();
    }
  });

  function autosize() {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
  }
  input.addEventListener("input", function () { autosize(); sendBtn.disabled = busy || !input.value.trim(); });
  input.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); }
  });
  ask.addEventListener("submit", function (e) { e.preventDefault(); send(input.value); });

  // ---- the footer's Maud: while it is on screen the bubble steps aside, and it opens the chat ------
  if (footMaud) {
    footMaud.setAttribute("role", "button");
    footMaud.setAttribute("tabindex", "0");
    footMaud.setAttribute("aria-label", "Chat with Maud");
    footMaud.setAttribute("aria-haspopup", "dialog");
    footMaud.classList.add("is-chat");
    fBadge = badge(); fBadge.classList.add("is-foot"); footMaud.appendChild(fBadge);
    footMaud.addEventListener("click", function () { open(footMaud); });
    footMaud.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(footMaud); }
    });
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (ents) {
        var on = ents.some(function (x) { return x.isIntersecting; });
        bubble.classList.toggle("is-away", on);
        peek.classList.toggle("is-away", on);
        if (on) bubble.setAttribute("tabindex", "-1"); else bubble.removeAttribute("tabindex");
      }, { threshold: 0 }).observe(footMaud);
    }
  }

  document.body.appendChild(bubble);
  document.body.appendChild(toast);
  document.body.appendChild(peek);
  document.body.appendChild(live);
  document.body.appendChild(panel);

  // a case with our team carries on across the pages of the site: keep listening, and show what came
  showUnread();
  if (withTeam() && !st.caseClosed) setTimeout(startPoll, 1500);
  if (PEEK_MS >= 0) setTimeout(showPeek, PEEK_MS);
})();

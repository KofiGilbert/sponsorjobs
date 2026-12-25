// A local fake of the website chat's server (/site/chat, /site/handoff, /site/event, /site/case), for
// trying site/maud-chat.js without the worker or a model. Not shipped: it lives in tests/js.
//
//   node tests/js/site_maud_fake.js
//     serves site/ on http://localhost:57480 and the fake API on http://localhost:57481, then open
//     http://localhost:57480/index.html?maudapi=http://localhost:57481
//
// Canned replies by the words of the message:
//   "get started" or "start using"
//                       the five numbered steps from the download to Jobs, worded for body.device
//                       (the website prompt's GETTING STARTED), with the download button
//   "sponsor visas"     the same five steps, then 6 and 7 for the Jobs filter, and one line after
//   "tailor"            the same five steps, then the Home steps from 6
//   "choose a plan" or "which plan"
//                       a one-line answer, then a short list (never steps)
//   "cost" or "price"   an answer with bullets and the download button
//   "trial"             the same (the "What does the free trial include?" chip)
//   "person" or "human" first time: Maud asks what they need; again: a Talk to a person button
//   "team"              the chat moves to our team (mode "human"); later messages: a short receipt
//   "spam"              429, too many messages at once
//   "botcheck"          403 bot_check the first time in a session, then an answer
//   "down"              503
//   "markup"            HTML and unsafe links in the reply (they must show as plain words)
//   anything else       a short answer with a link to the pricing page
// Team replies carry `by` {id, name, photo} like the worker's (src/team_profiles.ts); the photo is
// served at /site/team-photo/<id> (a drawn PNG, not a real person).
// The test (tests/js/test_site_maud_chat.js) uses `createFake().handle` directly.
"use strict";
const http = require("http"), fs = require("fs"), path = require("path"), zlib = require("zlib");

// ---- a small drawn PNG for the team photo (a coloured disc on a soft background) ----------------------
const CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function drawPng(size = 96) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const dx = x - size / 2, dy = y - size * 0.42, head = dx * dx + dy * dy < (size * 0.2) ** 2;
      const hair = dx * dx + (y - size * 0.36) ** 2 < (size * 0.22) ** 2 && y < size * 0.36;
      const body = y > size * 0.68 && Math.abs(dx) < size * 0.42 - (size - y) * 0.25;
      const o = y * (size * 3 + 1) + 1 + x * 3;
      const [r, g, b] = hair ? [43, 30, 24] : head ? [205, 150, 112] : body ? [46, 125, 120] : [250 - y / 2, 226 - y / 3, 160 - y / 4];
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const TEAM_PHOTO = drawPng();
const PHOTO_PATH = /^\/site\/team-photo\/([a-f0-9]{24})$/;
/** A teammate as the worker describes one: `photo` is null or a URL on the API host. */
const teammate = (api, id, name, photo = true) => ({ id, name, photo: photo ? `${api}/site/team-photo/${id}?v=1766300000` : null });

function createFake() {
  const sessions = new Map();
  const log = [];          // every request, for the test
  let refN = 4821;
  const S = (id) => {
    if (!sessions.has(id)) sessions.set(id, { human: false, botcheck: 0, ref: null, msgs: [], email: null });
    return sessions.get(id);
  };
  const at = () => new Date().toISOString();

  // steps 1 to 5 as the website prompt words them for each device (scripts/build_site_kb.py)
  const STEP12 = {
    mac: ["Download SponsorJobs for your Mac with the button below.", "Open the file and drag SponsorJobs to Applications."],
    windows: ["Download SponsorJobs for your Windows PC with the button below.", "Open SponsorJobs-Setup.exe and follow the steps."],
    linux: ["Download SponsorJobs for Linux with the button below.", "Open the .deb file, or run the .AppImage."],
    unknown: ["Download SponsorJobs for your computer with the button below.", "On a Mac, drag SponsorJobs to Applications. On Windows, open SponsorJobs-Setup.exe."],
    mobile: ["On your computer, download SponsorJobs from sponsorjobs.ai.", "On a Mac, drag SponsorJobs to Applications. On Windows, open SponsorJobs-Setup.exe."],
  };
  const STEP35 = ["Open SponsorJobs and enter your email. Type the 6-digit code we send you. Your 7-day free trial starts, no card needed.",
    "Tell us your visa and the jobs you want, and add your resume.", "Follow the short tour. It ends on Home."];
  function steps(device, more, after) {
    const d = STEP12[device] ? device : "unknown";
    const list = [...STEP12[d], ...STEP35, ...(more || [])].map((t, i) => (i + 1) + ". " + t).join("\n");
    const lead = d === "mobile" ? "SponsorJobs is an app for your computer. Open sponsorjobs.ai on your laptop to download it.\n\n" : "";
    return [200, { reply: lead + list + (after ? "\n\n" + after : ""), actions: [{ type: "trial" }] }];
  }

  function chat(b) {
    const s = S(b.session);
    const m = String(b.message || "").toLowerCase();
    s.msgs.push({ sender: "user", text: String(b.message || ""), at: at() });
    if (m.includes("spam")) return [429, { reply: "Thanks, our team has your messages and will reply soon." }];
    if (m.includes("botcheck") && s.botcheck++ === 0) return [403, { reason: "bot_check" }];
    if (m.includes("down")) return [503, { reason: "model_error" }];
    if (m.includes("markup")) {
      return [200, { reply: "<b>bold</b> <img src=x onerror=\"window.__pwned=1\"> [bad](javascript:window.__pwned=2) [also bad](https://evil.example/x) [Pricing](/pricing.html)", actions: [] }];
    }
    if (s.human) {
      return [200, { reply: "Got it. Our team will reply here and by email.", actions: [], mode: "human" }];
    }
    if (m.includes("team")) {
      s.human = true;
      if (!s.ref) s.ref = "SJ-" + refN++;
      return [200, { reply: "Let me bring in someone from our team so you get the right answer. What's the best email to reach you?",
        actions: [{ type: "handoff" }], mode: "human" }];
    }
    if (m.includes("get started") || m.includes("start using")) return steps(b.device, ["Click Jobs on the left."]);
    if (m.includes("sponsor visas")) {
      return steps(b.device, ["Click Jobs on the left.", "In the Sponsorship filter at the top, pick your visa, such as H-1B or STEM OPT.",
        "Click a job to see the employer's sponsorship record."], "A record is a guide, not a promise, so confirm with the employer.");
    }
    if (m.includes("tailor")) {
      return steps(b.device, ["Paste a job description or a link to the posting into the box.", "Click Start tailoring."]);
    }
    if (m.includes("choose a plan") || m.includes("which plan")) {
      return [200, { reply: "Standard fits if you apply every week.\n\n- Standard, $49 a month: 60 tailored resumes and Autofill\n- Pro, $119 a month: more resumes and interviews\n- Pay as you go: 150 credits for $15\n\nThe [pricing page](https://sponsorjobs.ai/pricing.html) has the current prices.",
        actions: [{ type: "trial" }] }];
    }
    if (m.includes("cost") || m.includes("price") || m.includes("trial")) {
      return [200, { reply: "There are three ways to pay:\n- Standard, $49 a month\n- Pro, $119 a month\n- Pay as you go, 150 credits for $15\n\nStudents get Standard for $29 a month. See [Pricing](https://sponsorjobs.ai/pricing.html).",
        actions: [{ type: "trial" }] }];
    }
    if (m.includes("person") || m.includes("human")) {
      // AI first: the first ask gets Maud's own help; asking again offers the team
      if (!s.askedPerson) {
        s.askedPerson = true;
        return [200, { reply: "I can help with most questions about SponsorJobs. What do you need help with?", actions: [] }];
      }
      return [200, { reply: "I can pass this to our team.", actions: [{ type: "handoff" }] }];
    }
    return [200, { reply: "SponsorJobs finds jobs at employers with real H-1B records and tailors your resume to each one. The free trial lasts 7 days or 3 tailored resumes.\n\nMore on the [Help page](/help.html).",
      actions: [] }];
  }

  function handle(method, url, body) {
    const u = new URL(url, "http://fake");
    log.push({ method, path: u.pathname, body });
    if (method === "POST" && u.pathname === "/site/chat") return chat(body || {});
    if (method === "POST" && u.pathname === "/site/handoff") {
      const s = S(body.session);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email || "")) || /invalid/.test(body.email)) return [400, { reason: "bad_email" }];
      s.email = body.email;
      if (!s.ref) s.ref = "SJ-" + refN++;
      return [200, { ok: true, ref: s.ref }];
    }
    if (method === "POST" && u.pathname === "/site/event") return [200, { ok: true }];
    if (method === "GET" && u.pathname === "/site/case") {
      const s = sessions.get(u.searchParams.get("session") || "");
      if (!s || !s.ref) return [404, { reason: "no_case" }];
      return [200, { ref: s.ref, status: s.status || "open", messages: s.msgs }];
    }
    return [404, { reason: "not_found" }];
  }

  // the team writes back (the test calls this; the standalone server does it 20 s after the email).
  // `by`: the teammate (teammate() above), or leave it out for a reply with no author (shown as the team)
  function teamSays(session, text, by) { S(session).msgs.push({ sender: "team", text, at: at(), ...(by === undefined ? {} : { by }) }); }
  // the team closes the case: the closed chat stops asking
  function teamCloses(session) { S(session).status = "closed"; }

  return { handle, teamSays, teamCloses, sessions, log };
}

// ---- a static server for site/ with the site's real headers (CSP included) ----------------------------
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml",
  ".webp": "image/webp", ".png": "image/png", ".avif": "image/avif", ".woff2": "font/woff2", ".mp4": "video/mp4",
  ".webm": "video/webm", ".mov": "video/quicktime", ".json": "application/json", ".txt": "text/plain", ".vtt": "text/vtt; charset=utf-8" };
function siteHeaders(siteDir, { csp = true } = {}) {
  const txt = fs.readFileSync(path.join(siteDir, "_headers"), "utf8");
  const block = txt.split(/\n(?=\S)/)[0].split("\n").slice(1);
  const out = {};
  for (const line of block) {
    const m = /^\s+([\w-]+):\s*(.+)$/.exec(line);
    if (!m || m[1] === "Strict-Transport-Security") continue;
    // localhost is plain http: the upgrade would send every request to https
    out[m[1]] = m[1] === "Content-Security-Policy" ? m[2].replace(/;\s*upgrade-insecure-requests/, "") : m[2];
  }
  if (!csp) delete out["Content-Security-Policy"];
  return out;
}
function serveSite(siteDir, port, opts = {}) {
  const headers = siteHeaders(siteDir, opts);
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p.endsWith("/")) p += "index.html";
    const f = path.join(siteDir, path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
    if (!f.startsWith(siteDir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
      res.writeHead(404, { ...headers, "Content-Type": TYPES[".html"] });
      return res.end(fs.readFileSync(path.join(siteDir, "404.html")));
    }
    const type = { ...headers, "Content-Type": TYPES[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-store", "Accept-Ranges": "bytes" };
    const size = fs.statSync(f).size;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");   // video seeks ask for byte ranges, as from the real host
    if (range && (range[1] || range[2])) {
      const a = range[1] ? +range[1] : Math.max(0, size - +range[2]);
      const b = range[1] && range[2] ? Math.min(+range[2], size - 1) : size - 1;
      res.writeHead(206, { ...type, "Content-Range": `bytes ${a}-${b}/${size}`, "Content-Length": b - a + 1 });
      return fs.createReadStream(f, { start: a, end: b }).pipe(res);
    }
    res.writeHead(200, { ...type, "Content-Length": size });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((ok) => srv.listen(port, "127.0.0.1", () => ok(srv)));
}

function serveApi(fake, port, { teamDelayMs = 20000 } = {}) {
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type", "Content-Type": "application/json" };
  const srv = http.createServer((req, res) => {
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    if (PHOTO_PATH.test(new URL(req.url, "http://x").pathname)) {
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" });
      return res.end(TEAM_PHOTO);
    }
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch (e) { body = {}; }
      const [status, json] = fake.handle(req.method, req.url, body);
      if (req.url.startsWith("/site/handoff") && status === 200) {
        const api = `http://localhost:${srv.address().port}`;
        setTimeout(() => fake.teamSays(body.session, "Hi, this is Ama from SponsorJobs. Happy to help with that.",
          teammate(api, "a1b2c3d4e5f6a7b8c9d0e1f2", "Ama")), teamDelayMs);
      }
      setTimeout(() => { res.writeHead(status, cors); res.end(JSON.stringify(json)); }, req.url.startsWith("/site/chat") ? 700 : 150);
    });
  });
  return new Promise((ok) => srv.listen(port, "127.0.0.1", () => ok(srv)));
}

module.exports = { createFake, serveSite, serveApi, siteHeaders, TEAM_PHOTO, PHOTO_PATH, teammate };

if (require.main === module) {
  const SITE = path.join(__dirname, "..", "..", "site");
  // the CSP only allows the live API, so the manual run serves the site without it
  Promise.all([serveSite(SITE, 57480, { csp: false }), serveApi(createFake(), 57481)]).then(() => {
    console.log("site  http://localhost:57480/index.html?maudapi=http://localhost:57481");
    console.log("api   http://localhost:57481/site/*  (Ctrl+C to stop)");
  });
}

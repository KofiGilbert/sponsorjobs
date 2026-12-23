/* Crash reports (2026-12-23, owner decision "use our own server for the crash reports").
 *
 * The standard desktop pattern (VS Code, Slack, Discord): catch the crash, keep a small local log,
 * and on the NEXT launch ask once whether to send a report. Nothing is sent without "Send report".
 *
 *   - Crashpad (Electron's crashReporter) writes a minidump when a process of the app crashes. It
 *     never uploads anything itself (uploadToServer: false); the dump stays in the crashDumps folder.
 *   - A small "running" file is written at launch and removed on a clean quit. Found at the next
 *     launch, the last run ended without quitting: the app closed unexpectedly (unless the computer
 *     restarted since, which is not a crash).
 *   - A crash the app survived (the window's page crashed and was reloaded, the engine stopped and
 *     was restarted) is noted in "pending.json" with the logs of that moment, and asked about at the
 *     next launch, so the person is never interrupted twice for one problem.
 *
 * What a report holds (buildReport): the app version, the system (os, version, architecture), what
 * crashed (main, renderer, engine), when, why (the exit reason), the last lines of the app's two
 * logs (crash_log.js cleans every line), and the minidump, gzipped, when that is at most MAX_DUMP_BYTES.
 *
 * Electron is passed in (create({app, crashReporter})), so tests can drive this with stand-ins.
 */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { RotatingLog, lineSplitter, redact, tailLines } = require("./crash_log");

const MAX_DUMP_BYTES = 1024 * 1024;   // the minidump is sent gzipped; bigger than this gzipped, it is left out
const MAX_RAW_DUMP_BYTES = 32 * 1024 * 1024;   // never read more than this into memory
const LOG_LINES = 200;                 // lines of log a report carries (both logs together)
const MAX_LOG_CHARS = 60_000;          // and never more text than this
const KINDS = ["main", "renderer", "engine", "other"];
// which one wins when one run had two problems: the one that ended the app
const RANK = { main: 3, engine: 2, renderer: 1, other: 0 };

const osName = (p) => (p === "win32" ? "windows" : p === "darwin" ? "macos" : p === "linux" ? "linux" : String(p || "other"));

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return null; }
}
function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + ".tmp", JSON.stringify(data));
    fs.renameSync(file + ".tmp", file);
  } catch (e) { /* best effort */ }
}
const mtimeMs = (f) => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } };

/** Every minidump under `dir` (Crashpad keeps them in "pending", "completed" or "new"). */
function listDumps(dir) {
  const out = [];
  const walk = (d, depth) => {
    let names = [];
    try { names = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const n of names) {
      const p = path.join(d, n.name);
      if (n.isDirectory() && depth < 3) walk(p, depth + 1);
      else if (n.isFile() && /\.dmp$/i.test(n.name)) {
        try { const st = fs.statSync(p); out.push({ file: p, mtimeMs: st.mtimeMs, size: st.size }); } catch (e) { /* gone */ }
      }
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function create({ app, crashReporter, env = process.env, platform = process.platform, uptimeS = () => os.uptime(),
                  now = () => Date.now(), osVersion = null }) {
  const runId = crypto.randomBytes(8).toString("hex");
  const startedAt = now();
  let dirs = null;
  let mainLog = null, engineLog = null;
  let earlier = null;          // the report waiting from an earlier run, if any

  const paths = () => {
    if (dirs) return dirs;
    const userData = app.getPath("userData");
    let logs = env.TAILOR_LOG_DIR || "";
    if (!logs) { try { logs = app.getPath("logs"); } catch (e) { logs = path.join(userData, "logs"); } }
    let dumps = "";
    try { dumps = app.getPath("crashDumps"); } catch (e) { dumps = path.join(userData, "Crashpad"); }
    const state = path.join(userData, "crash");
    dirs = { logs, dumps, running: path.join(state, "running.json"), pending: path.join(state, "pending.json") };
    return dirs;
  };

  const version = () => { try { return app.getVersion(); } catch (e) { return ""; } };
  const sysVersion = () => {
    if (osVersion) return osVersion;
    try { if (typeof process.getSystemVersion === "function") return process.getSystemVersion(); } catch (e) { /* fall through */ }
    return os.release();
  };

  /** Both logs' last lines, labelled, at most LOG_LINES together. */
  function logTail() {
    const p = paths();
    const main = tailLines(path.join(p.logs, "main.log"), LOG_LINES / 2);
    const eng = tailLines(path.join(p.logs, "engine.log"), LOG_LINES / 2);
    let text = ["--- app ---", ...main, "--- engine ---", ...eng].join("\n");
    if (text.length > MAX_LOG_CHARS) text = text.slice(text.length - MAX_LOG_CHARS);
    return text;
  }

  /** Note a crash for the next launch, with the logs as they are now. A run keeps its worst one. */
  function record(kind, reason, extra = {}) {
    kind = KINDS.includes(kind) ? kind : "other";
    const p = paths();
    const cur = readJson(p.pending);
    if (cur && cur.run === runId && (RANK[cur.kind] ?? 0) > (RANK[kind] ?? 0)) return cur;
    const rec = { run: runId, since: startedAt, kind, reason: redact(String(reason || "")).slice(0, 120),
                  crashed_at: Math.floor(now() / 1000), version: version(), log: logTail(), ...extra };
    writeJson(p.pending, rec);
    return rec;
  }

  /** At launch: start Crashpad, open the logs, copy console output into main.log, and find out
   * whether the last run ended badly. Call before app "ready". */
  function start() {
    const p = paths();
    try {
      crashReporter.start({ productName: "SponsorJobs", submitURL: "", uploadToServer: false, compress: true,
                            ignoreSystemCrashHandler: false });
    } catch (e) { /* the app runs without minidumps */ }
    mainLog = new RotatingLog(path.join(p.logs, "main.log"));
    engineLog = new RotatingLog(path.join(p.logs, "engine.log"));
    for (const level of ["log", "info", "warn", "error"]) {
      const orig = console[level].bind(console);
      console[level] = (...args) => {
        try { mainLog.write(`[${level}] ` + args.map((a) => (a instanceof Error ? a.stack || a.message : typeof a === "string" ? a : safeJson(a))).join(" ")); } catch (e) { /* fine */ }
        orig(...args);
      };
    }
    // the last run: did it quit?
    const last = readJson(p.running);
    const pending = readJson(p.pending);
    if (last && last.run && last.run !== runId) {
      const bootedAt = now() - uptimeS() * 1000;
      const restartedSince = bootedAt > (Number(last.started) || 0);
      if (!restartedSince && (!pending || pending.run !== last.run || (RANK[pending.kind] ?? 0) < RANK.main)) {
        const dump = pickDump({ since: Number(last.started) || 0, until: now() });
        const at = dump ? dump.mtimeMs : Math.max(mtimeMs(path.join(p.logs, "main.log")), Number(last.started) || 0);
        writeJson(p.pending, { run: last.run, since: Number(last.started) || 0, kind: "main",
                               reason: dump ? "crashed" : "closed unexpectedly", crashed_at: Math.floor(at / 1000),
                               version: String(last.version || ""), log: logTail() });
      }
    }
    const now2 = readJson(p.pending);
    earlier = now2 && now2.run !== runId ? now2 : null;
    writeJson(p.running, { run: runId, started: startedAt, version: version(), pid: process.pid });
    mainLog.write(`[shell] SponsorJobs ${version()} started on ${osName(platform)} ${sysVersion()} ${process.arch}` +
                  (earlier ? `; the last run ended badly (${earlier.kind})` : ""));
  }

  /** The newest minidump written between since and until (ms), with a little slack. */
  function pickDump({ since, until }) {
    const all = listDumps(paths().dumps);
    return all.find((d) => d.mtimeMs >= since - 5_000 && d.mtimeMs <= until + 120_000) || null;
  }

  /** Copy a child's stdout and stderr into engine.log. The pipes must be read, or the child stalls. */
  function pipeEngine(child) {
    if (!child || !engineLog) return;
    for (const [stream, tag] of [[child.stdout, ""], [child.stderr, ""]]) {
      if (!stream) continue;
      const split = lineSplitter(engineLog, tag);
      stream.on("data", (c) => split.push(c));
      stream.on("end", () => split.flush());
      stream.on("error", () => { /* fine */ });
    }
  }

  /** What the page asks at launch: a report from an earlier run waiting for an answer. */
  function pendingFromEarlierRun() {
    if (!earlier) return null;
    const cur = readJson(paths().pending);
    if (!cur || cur.run !== earlier.run) { earlier = null; return null; }
    return { kind: cur.kind, crashed_at: cur.crashed_at };
  }

  /** The report body for POST /crash, from the waiting report. null when there is none. */
  function buildReport() {
    const cur = earlier && readJson(paths().pending);
    if (!cur || cur.run === runId) return null;
    const body = {
      kind: cur.kind, reason: cur.reason || "", app_version: cur.version || version(), os: osName(platform),
      os_version: sysVersion(), arch: process.arch, crashed_at: cur.crashed_at || 0, log: String(cur.log || ""),
    };
    const dump = pickDump({ since: Number(cur.since) || 0, until: (Number(cur.crashed_at) || 0) * 1000 });
    if (dump && dump.size > 0 && dump.size <= MAX_RAW_DUMP_BYTES && cur.kind !== "engine") {
      try {
        const gz = zlib.gzipSync(fs.readFileSync(dump.file), { level: 9 });
        if (gz.length <= MAX_DUMP_BYTES) {
          body.dump_b64 = gz.toString("base64"); body.dump_encoding = "gzip"; body.dump_bytes = dump.size;
        }
      } catch (e) { /* sent without it */ }
    }
    return body;
  }

  /** Sent or "Not now": the waiting report and the minidumps of earlier runs are deleted. */
  function clearEarlier() {
    const p = paths();
    const cur = readJson(p.pending);
    if (cur && cur.run !== runId) { try { fs.rmSync(p.pending, { force: true }); } catch (e) { /* fine */ } }
    for (const d of listDumps(p.dumps)) {
      if (d.mtimeMs < startedAt) { try { fs.rmSync(d.file, { force: true }); } catch (e) { /* fine */ } }
    }
    earlier = null;
  }

  /** A clean quit: the next launch must not think this run crashed. */
  function cleanExit() {
    try { fs.rmSync(paths().running, { force: true }); } catch (e) { /* fine */ }
    if (mainLog) mainLog.write("[shell] quit");
  }

  return {
    start, record, pipeEngine, pendingFromEarlierRun, buildReport, clearEarlier, cleanExit, logTail,
    log: (line) => { if (mainLog) mainLog.write(line); },
    paths, runId,
  };
}

function safeJson(v) {
  try { return JSON.stringify(v); } catch (e) { return String(v); }
}

module.exports = { create, listDumps, osName, MAX_DUMP_BYTES, KINDS };

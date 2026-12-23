/* Local logs for crash reports (2026-12-23): the shell's own log and the engine's output, written to
 * small rotating files in the app's logs folder, so a crash leaves something to read.
 *
 * The standard desktop pattern (VS Code, Slack, Discord): a few files of a fixed size, the oldest
 * dropped. Here: main.log and engine.log, each at most MAX_BYTES, with one older copy (.1) each.
 *
 * Every line is cleaned before it is written (redact): e-mail addresses, sign-in tokens, keys and
 * passwords, the query part of web addresses, long secret-looking strings and the person's home
 * folder name are taken out, and a line is cut at MAX_LINE characters, so a long run of text (a
 * resume or a job description an engine message happened to carry) never lands in a log whole.
 * The engine's routine "GET /api/... 200" request lines are not written at all.
 *
 * Pure Node (no Electron), so tests/js/test_crash_log.js can run it directly.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const MAX_BYTES = 2 * 1024 * 1024;   // per file; with its .1 copy, 4 MB a log at most
const MAX_LINE = 240;                 // characters kept of one line

let HOME = "";
try { HOME = os.homedir() || ""; } catch (e) { HOME = ""; }
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const HOME_RE = HOME && HOME.length > 3 ? new RegExp(esc(HOME), "gi") : null;
// the same folder written with the other slash (Windows logs mix them)
const HOME_RE2 = HOME && HOME.length > 3 ? new RegExp(esc(HOME.replace(/\\/g, "/")), "gi") : null;

// Terminal colour codes (the engine's web server colours its request lines).
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

const RULES = [
  // e-mail addresses
  [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/g, "[email]"],
  // Authorization headers, bearer tokens
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]"],
  // key=value and "key": "value" pairs whose name says secret
  [/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|pwd|session|cookie|authorization|code|otp|signature)["']?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi, "$1[redacted]"],
  // well-known key shapes: Anthropic/OpenAI/Stripe keys, GitHub tokens, Slack tokens, JWTs
  [/\b(sk|pk|rk)[-_](live|test|ant|proj)?[-_]?[A-Za-z0-9_-]{12,}/g, "[key]"],
  [/\b(gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}/g, "[key]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[key]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[token]"],
  // the query and fragment of a web address (search words, ids, codes)
  [/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi, "$1?[redacted]"],
  [/((?:^|\s|")\/[A-Za-z0-9_./-]*)\?[^\s"']+/g, "$1?[redacted]"],
  // long hex or base64-looking runs (tokens, hashes, keys)
  [/\b[A-Fa-f0-9]{32,}\b/g, "[hex]"],
  [/[A-Za-z0-9+_-]{32,}={0,2}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? "[long]" : m)],
  // phone numbers (10 or more digits written with separators; a bare number such as an exit code stays)
  [/(?<![\w.])\+?\d[\d ().-]{8,}\d(?![\w.])/g, (m) => (m.replace(/\D/g, "").length >= 10 && /[ ().+-]/.test(m) && !/\d{4}-\d\d-\d\d/.test(m) ? "[number]" : m)],
];

/** One log line, cleaned: no e-mails, tokens, keys, passwords, address queries or home folder name,
 * no control characters, at most MAX_LINE characters. */
function redact(line) {
  // Only the first MAX_LINE characters are kept, so cut a very long line before the
  // patterns run (with room so a secret near the cut is still matched whole).
  let s = String(line == null ? "" : line).slice(0, MAX_LINE * 4).replace(ANSI, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ");
  if (HOME_RE) s = s.replace(HOME_RE, "~");
  if (HOME_RE2) s = s.replace(HOME_RE2, "~");
  // a user folder named in a path that is not this account's (another account, a test runner)
  s = s.replace(/([\\/](?:Users|home)[\\/])[^\\/\s"']+/gi, "$1[user]");
  s = s.replace(/([A-Za-z]:\\Users\\)[^\\\s"']+/gi, "$1[user]");
  for (const [re, to] of RULES) s = s.replace(re, to);
  s = s.trimEnd();
  if (s.length > MAX_LINE) s = s.slice(0, MAX_LINE) + " [cut]";
  return s;
}

// The engine's web server logs one line per request ("127.0.0.1 - - [date] "GET /api/x HTTP/1.1"
// 200 -"). The successful ones say nothing about a crash and would push everything else out.
const ACCESS_OK = /"(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) [^"]* HTTP\/[\d.]+" (?:[23]\d\d)\b/;
const isRoutineLine = (line) => ACCESS_OK.test(String(line).replace(ANSI, ""));

/** A log file of at most maxBytes, with one older copy (name.1). Writes are synchronous and small;
 * a write that fails (a full disk, a locked file) is dropped, never thrown. */
class RotatingLog {
  constructor(file, maxBytes = MAX_BYTES) {
    this.file = file;
    this.maxBytes = maxBytes;
    this.size = 0;
    try { this.size = fs.statSync(file).size; } catch (e) { this.size = 0; }
  }
  rotate() {
    try { fs.rmSync(this.file + ".1", { force: true }); } catch (e) { /* fine */ }
    try { fs.renameSync(this.file, this.file + ".1"); } catch (e) { /* fine */ }
    this.size = 0;
  }
  write(text) {
    const lines = String(text == null ? "" : text).split(/\r?\n/).filter((l) => l.trim() && !isRoutineLine(l));
    if (!lines.length) return;
    const stamp = new Date().toISOString();
    const out = lines.map((l) => `${stamp} ${redact(l)}\n`).join("");
    const n = Buffer.byteLength(out);
    if (this.size + n > this.maxBytes) this.rotate();
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.appendFileSync(this.file, out);
      this.size += n;
    } catch (e) { /* a log must never break the app */ }
  }
}

/** Stream text that arrives in chunks (a child's stdout) into whole lines for a RotatingLog. */
function lineSplitter(log, prefix = "") {
  let rest = "";
  return {
    push(chunk) {
      rest += chunk.toString();
      const i = rest.lastIndexOf("\n");
      if (i < 0) {
        if (rest.length > 8192) { log.write(prefix + rest); rest = ""; }
        return;
      }
      const whole = rest.slice(0, i);
      rest = rest.slice(i + 1);
      log.write(whole.split("\n").map((l) => prefix + l).join("\n"));
    },
    flush() { if (rest) { log.write(prefix + rest); rest = ""; } },
  };
}

/** The last `n` lines of a log (its .1 copy first, then the file), already redacted when written;
 * redacted again here, so a file from an older version is safe to send too. */
function tailLines(file, n = 200) {
  const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch (e) { return ""; } };
  const all = (read(file + ".1") + read(file)).split(/\r?\n/).filter((l) => l.trim() && !isRoutineLine(l));
  return all.slice(-n).map(redact);
}

module.exports = { MAX_BYTES, MAX_LINE, RotatingLog, isRoutineLine, lineSplitter, redact, tailLines };

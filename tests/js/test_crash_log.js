// Crash reports, the shell side (shell-electron/crash_log.js and crash_watch.js, 2026-12-23), run by
// tests/test_crash_reports.py. Plain Node: crash_watch is driven with stand-ins for Electron's app and
// crashReporter, in a throwaway folder. Prints "ok" at the end.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..");
const { RotatingLog, redact, tailLines, lineSplitter, isRoutineLine, MAX_LINE } = require(path.join(ROOT, "shell-electron", "crash_log.js"));
const crashWatch = require(path.join(ROOT, "shell-electron", "crash_watch.js"));

// ---- redact: nothing personal or secret survives ------------------------------------------------
const home = os.homedir();
const cases = [
  ["sent to jane.doe+jobs@example.co.uk today", "jane.doe", "[email]"],
  ["Authorization: Bearer abcDEF1234567890xyz", "abcDEF1234567890xyz", "[redacted]"],
  ['{"token": "tok_live_123456", "x": 1}', "tok_live_123456", "[redacted]"],
  ["password=hunter2&next=1", "hunter2", "[redacted]"],
  ["key sk-ant-api03-ABCDEFGHIJKLMNOPQRST used", "ABCDEFGHIJKLMNOP", "[key]"],
  ["GET https://api.sponsorjobs.ai/v1/jobs/search?q=nurse&loc=chicago failed", "nurse", "?[redacted]"],
  ['"POST /api/resume/build?id=42 HTTP/1.1" 500 -', "id=42", "?[redacted]"],
  ["hash 0123456789abcdef0123456789abcdef01 seen", "0123456789abcdef0123456789abcdef01", "[hex]"],
  ["call me at +1 (312) 555-0199 now", "555-0199", "[number]"],
  [`File "${home}/Library/app.py", line 3`, home, "~/Library/app.py"],
  ['File "C:\\Users\\Kofi Mensah\\AppData\\x.py"', "Kofi Mensah", "[user]"],
];
for (const [input, gone, kept] of cases) {
  const out = redact(input);
  assert.ok(!out.includes(gone), `${input} -> ${out}`);
  assert.ok(out.includes(kept), `${input} -> ${out} (wanted ${kept})`);
}
// what helps fix a crash stays
const tb = 'Traceback: File "/Applications/SponsorJobs.app/Contents/Resources/engine/_internal/ui/app.py", line 120, in build_resume_package';
assert.strictEqual(redact(tb), tb);
assert.strictEqual(redact("2026-12-23 10:11:12,345 ERROR boom"), "2026-12-23 10:11:12,345 ERROR boom");
assert.strictEqual(redact("[engine] stopped (exit 3221225477)"), "[engine] stopped (exit 3221225477)");
// a long line (a job description, a resume) is cut
const long = redact("x ".repeat(2000));
assert.ok(long.length <= MAX_LINE + 6 && long.endsWith("[cut]"), long.length);
// routine request lines are not logged; failures are
assert.ok(isRoutineLine('127.0.0.1 - - [23/Dec/2026 10:00:00] "GET /api/health HTTP/1.1" 200 -'));
assert.ok(!isRoutineLine('127.0.0.1 - - [23/Dec/2026 10:00:00] "POST /api/build HTTP/1.1" 500 -'));
assert.ok(isRoutineLine('127.0.0.1 - - [23/Dec/2026 13:36:21] "\u001b[35m\u001b[1mGET /static/x.mp3 HTTP/1.1\u001b[0m" 206 -'));
assert.strictEqual(redact("\u001b[31mERROR\u001b[0m boom"), "ERROR boom");

// ---- RotatingLog: two small files, never more ----------------------------------------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sj-crash-test-"));
const log = new RotatingLog(path.join(dir, "main.log"), 4000);
for (let i = 0; i < 400; i++) log.write(`line ${i} for someone@example.com`);
const size = (f) => (fs.existsSync(f) ? fs.statSync(f).size : 0);
assert.ok(size(path.join(dir, "main.log")) <= 4000 && size(path.join(dir, "main.log.1")) <= 4000);
assert.ok(!fs.existsSync(path.join(dir, "main.log.2")));
const tail = tailLines(path.join(dir, "main.log"), 5);
assert.strictEqual(tail.length, 5);
assert.ok(tail[4].endsWith("line 399 for [email]"), tail[4]);
// chunks split mid-line come out whole
const eng = new RotatingLog(path.join(dir, "engine.log"));
const sp = lineSplitter(eng);
sp.push(Buffer.from("Traceback (most rec")); sp.push(Buffer.from("ent call last):\nValueError: bad\n")); sp.flush();
assert.deepStrictEqual(tailLines(path.join(dir, "engine.log"), 5).map((l) => l.replace(/^\S+ /, "")),
  ["Traceback (most recent call last):", "ValueError: bad"]);

// ---- crash_watch: the next launch after a crash ------------------------------------------------
function fakeApp(base) {
  return { getPath: (n) => path.join(base, n === "userData" ? "data" : n), getVersion: () => "0.1.5" };
}
const started = [];
const reporter = { start: (o) => started.push(o) };
const quiet = () => { for (const l of ["log", "info", "warn", "error"]) console[l] = () => {}; };
const realConsole = { ...console };
const base = fs.mkdtempSync(path.join(os.tmpdir(), "sj-crash-watch-"));
const env = { TAILOR_LOG_DIR: path.join(base, "logs") };

// run 1: starts, notes nothing, quits cleanly -> run 2 asks nothing
quiet();
let w = crashWatch.create({ app: fakeApp(base), crashReporter: reporter, env, uptimeS: () => 1e6 });
w.start();
assert.strictEqual(started[0].uploadToServer, false);
w.cleanExit();
w = crashWatch.create({ app: fakeApp(base), crashReporter: reporter, env, uptimeS: () => 1e6 });
w.start();
assert.strictEqual(w.pendingFromEarlierRun(), null);

// run 2 ends without quitting (a main crash), with a minidump -> run 3 asks, the report has it
console.error("[shell] something broke for a.person@example.com");
fs.mkdirSync(path.join(base, "crashDumps", "completed"), { recursive: true });
fs.writeFileSync(path.join(base, "crashDumps", "completed", "abc.dmp"), Buffer.alloc(2048, 7));
const sec = (Date.now() - 1000) / 1000;                 // written a moment before the next launch
fs.utimesSync(path.join(base, "crashDumps", "completed", "abc.dmp"), sec, sec);
let w3 = crashWatch.create({ app: fakeApp(base), crashReporter: reporter, env, uptimeS: () => 1e6 });
w3.start();
assert.deepStrictEqual(Object.keys(w3.pendingFromEarlierRun()).sort(), ["crashed_at", "kind"]);
assert.strictEqual(w3.pendingFromEarlierRun().kind, "main");
const rep = w3.buildReport();
assert.strictEqual(rep.kind, "main");
assert.strictEqual(rep.reason, "crashed");
assert.strictEqual(rep.app_version, "0.1.5");
assert.ok(["macos", "windows", "linux"].includes(rep.os) && rep.arch && rep.os_version);
assert.strictEqual(rep.dump_bytes, 2048);
assert.strictEqual(rep.dump_encoding, "gzip");
assert.strictEqual(require("zlib").gunzipSync(Buffer.from(rep.dump_b64, "base64")).length, 2048);
assert.ok(rep.log.includes("something broke for [email]") && !rep.log.includes("a.person@"), rep.log);
// a dump still over 1 MB gzipped is left out (random bytes do not shrink)
fs.writeFileSync(path.join(base, "crashDumps", "completed", "big.dmp"), require("crypto").randomBytes(crashWatch.MAX_DUMP_BYTES + 1));
assert.strictEqual(w3.buildReport().dump_b64, undefined);
fs.rmSync(path.join(base, "crashDumps", "completed", "big.dmp"));
// "Send report" or "Not now": the report and the old dumps are gone
w3.clearEarlier();
assert.strictEqual(w3.pendingFromEarlierRun(), null);
assert.strictEqual(w3.buildReport(), null);
assert.ok(!fs.existsSync(path.join(base, "crashDumps", "completed", "abc.dmp")));

// run 3 survives a page crash and an engine stop, then quits cleanly -> run 4 asks about the engine
w3.record("renderer", "oom");
w3.record("engine", "exit 1");
w3.record("renderer", "crashed");                       // a run keeps its worst
assert.strictEqual(w3.pendingFromEarlierRun(), null);   // not asked in the same run
w3.cleanExit();
const w4 = crashWatch.create({ app: fakeApp(base), crashReporter: reporter, env, uptimeS: () => 1e6 });
w4.start();
assert.strictEqual(w4.pendingFromEarlierRun().kind, "engine");
assert.strictEqual(w4.buildReport().reason, "exit 1");
w4.clearEarlier();

// run 4 ends without quitting, but the computer restarted since: not a crash
const w5 = crashWatch.create({ app: fakeApp(base), crashReporter: reporter, env, uptimeS: () => 1, now: () => Date.now() + 60_000 });
w5.start();
assert.strictEqual(w5.pendingFromEarlierRun(), null);

Object.assign(console, realConsole);
fs.rmSync(dir, { recursive: true, force: true });
fs.rmSync(base, { recursive: true, force: true });
console.log("ok");

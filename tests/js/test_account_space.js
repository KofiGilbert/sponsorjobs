// The shell's private profile per account (shell-electron/account_space.js, 2026-12-25), run by
// tests/test_two_accounts.py. Plain Node, a stand-in for Electron's app, a throwaway folder.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..");
const space = require(path.join(ROOT, "shell-electron", "account_space.js"));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sj-space-"));
const base = path.join(tmp, "profile"), logs = path.join(tmp, "logs");
fs.mkdirSync(base); fs.mkdirSync(logs);
function app() {
  const p = { userData: base, logs };
  return { p, getPath: (n) => p[n], setPath: (n, v) => { p[n] = v; } };
}
const read = (f) => fs.readFileSync(f, "utf8");
const setState = (d) => fs.writeFileSync(path.join(base, "account.json"), JSON.stringify(d));

// an install from before: one profile per computer
fs.writeFileSync(path.join(base, "job-site-signins.bin"), "ANNA");
fs.mkdirSync(path.join(base, "Partitions")); fs.writeFileSync(path.join(base, "Partitions", "Cookies"), "ANNA");
fs.writeFileSync(path.join(logs, "engine.log"), "ANNA");
let a = app();
const anna = space.open({ app: a, env: {} });
assert.ok(space.validKey(anna.key));
assert.strictEqual(a.p.userData, path.join(base, "accounts", anna.key));
for (const n of ["sessionData"]) assert.strictEqual(a.p[n], a.p.userData);
assert.ok(a.p.crashDumps.startsWith(a.p.userData) && a.p.logs.endsWith(anna.key));
assert.strictEqual(read(path.join(a.p.userData, "job-site-signins.bin")), "ANNA");
assert.strictEqual(read(path.join(a.p.userData, "Partitions", "Cookies")), "ANNA");
assert.deepStrictEqual(fs.readdirSync(base).sort(), ["account.json", "accounts"]);
assert.deepStrictEqual(fs.readdirSync(logs), ["accounts"]);

// the same account next time: the same profile
a = app(); assert.strictEqual(space.open({ app: a, env: {} }).key, anna.key);

// the engine opened another account: an empty profile, and hers untouched
const ben = "b".repeat(24);
setState({ v: 1, active: ben });
a = app(); space.open({ app: a, env: {} });
assert.deepStrictEqual(fs.readdirSync(a.p.userData), []);
assert.ok(fs.existsSync(path.join(base, "accounts", anna.key, "job-site-signins.bin")));

// she deleted her account: her profile and logs are gone; names that are not account keys are ignored
const keep = path.join(tmp, "keep"); fs.mkdirSync(keep);
setState({ v: 1, active: ben, erased: [anna.key, "../../keep", ben, ""] });
a = app(); space.open({ app: a, env: {} });
assert.deepStrictEqual(fs.readdirSync(path.join(base, "accounts")), [ben]);
assert.deepStrictEqual(fs.readdirSync(path.join(logs, "accounts")), [ben]);
assert.ok(fs.existsSync(keep));

// a broken state file: a new empty profile, never the last person's
fs.writeFileSync(path.join(base, "accounts", ben, "Cookies"), "BEN");
fs.writeFileSync(path.join(base, "account.json"), "{oops");
a = app(); const c = space.open({ app: a, env: {} });
assert.notStrictEqual(c.key, ben);
assert.deepStrictEqual(fs.readdirSync(a.p.userData), []);

assert.deepStrictEqual(space.relaunchOptions({ APPIMAGE: "/x/S.AppImage" }, ["/tmp/m/s", "--a"]),
  { execPath: "/x/S.AppImage", args: ["--a"] });
assert.deepStrictEqual(space.relaunchOptions({}, ["/x/s", "--a"]), { args: ["--a"] });

// main.js opens the profile before any of its own modules ask where it is, and restarts on the code
const main = read(path.join(ROOT, "shell-electron", "main.js"));
assert.ok(main.indexOf("accountSpace.open({ app })") < main.indexOf('getPath("userData")'));
assert.ok(main.indexOf("accountSpace.open({ app })") < main.indexOf('require("./session_keep")'));
assert.ok(/code === accountSpace\.RESTART_CODE\) \{ restartForAccount\(\)/.test(main));
// a copy started with its own profile (a test beside the installed app) never touches the shared logs
{
  const own = path.join(tmp, "copy"), shared = path.join(tmp, "shared");
  fs.mkdirSync(own); fs.mkdirSync(shared); fs.writeFileSync(path.join(shared, "engine.log"), "THE INSTALLED APP");
  const p = { userData: own, logs: shared };
  const copy = space.open({ app: { getPath: (n) => p[n], setPath: (n, v) => { p[n] = v; },
                                   commandLine: { hasSwitch: (n) => n === "user-data-dir" } }, env: {} });
  assert.deepStrictEqual(fs.readdirSync(shared), ["engine.log"]);
  assert.strictEqual(p.logs, path.join(own, "logs", "accounts", copy.key));
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log("ok");

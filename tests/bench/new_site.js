// A page the app saved for the bench (SJ_BENCH_CAPTURE=1, shell-electron/bench_capture.js) becomes a
// bench site in one command:
//
//   node tests/bench/new_site.js <capture.html> <site id> [--name "Company (System)"]
//
// It copies the page to tests/bench/pages/<site id>.html, writes tests/bench/sites/<site id>.json
// with the page's real address (from the capture's first line), runs the bench on it once to read
// every question the planner is asked there, and fills the site's "plan" with those questions
// (value "TODO") and its "key" with one entry per question (want "TODO", read by its label). Then:
// write what the planner answers and what each field must hold (the test person:
// tests/bench/profile/profile.json), and the site is scored from the next run on. A site with a
// "TODO" left fails the bench's pytest, so nothing half-written slips in.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const HERE = __dirname;
const [src, id] = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--name");
const ni = process.argv.indexOf("--name");
const name = ni > 0 ? process.argv[ni + 1] : "";
if (!src || !id || !/^[a-z0-9_]+$/.test(id)) {
  console.error("usage: node tests/bench/new_site.js <capture.html> <site_id (a-z, 0-9, _)> [--name \"Company (System)\"]");
  process.exit(2);
}
const html = fs.readFileSync(src, "utf8");
const m = /^<!-- bench capture: (\S+)/.exec(html);
const url = m ? m[1] : "https://example.invalid/" + id;
const page = id + ".html";
fs.writeFileSync(path.join(HERE, "pages", page), html.replace(/^<!-- bench capture:[^\n]*\n/, "<!-- Saved by the app's bench capture from " + url.replace(/--/g, "") + "; values and the person's own words removed. -->\n"));
const siteFile = path.join(HERE, "sites", id + ".json");
const site = { name: name || id, record_id: 90, budget_ms: 180000, pages: [{ url, file: page, plan: {}, key: [] }] };
fs.writeFileSync(siteFile, JSON.stringify(site, null, 1) + "\n");

const out = execFileSync(process.execPath, [path.join(HERE, "run_bench.js"), "--site", id, "--quiet"], { encoding: "utf8", maxBuffer: 64 << 20 });
const res = JSON.parse(out.trim().split("\n").pop());
const asked = (res.sites[0] && res.sites[0].pages[0].unplanned) || [];
for (const q of asked) {
  site.pages[0].plan[q] = "TODO";
  site.pages[0].key.push({ id: q, read: "css:TODO", want: "TODO" });
}
fs.writeFileSync(siteFile, JSON.stringify(site, null, 1) + "\n");
console.log("wrote " + path.relative(process.cwd(), siteFile) + ": " + asked.length + " questions to answer (TODO)");

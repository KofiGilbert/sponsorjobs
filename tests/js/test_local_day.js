// (2026-12-17) "Applied Dec 18" for an application sent at 6:11 PM Chicago on Dec 17: the card
// dates must be the person's own calendar day, not the UTC day.
const fs = require("fs");
const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "..", "..", "ui", "static", "app.js"), "utf8");
function cut(name) {
  const a = src.indexOf(`  function ${name}(iso) {`);
  const b = src.indexOf("\n  }\n", a);
  return src.slice(a, b + 4);
}
let fails = 0;
for (const name of ["sessDay", "trkDay"]) {
  const fn = new Function(cut(name) + `; return ${name};`)();
  const cases = [
    ["2026-12-18T00:11:10+00:00", "Dec 17"],
    ["2026-12-18 00:11:10", "Dec 17"],
    ["2026-12-17", "Dec 17"],
    ["2026-12-17T15:00:00Z", "Dec 17"],
    ["", ""],
  ];
  for (const [iso, want] of cases) {
    const got = fn(iso);
    if (got !== want) { fails++; console.log(`FAIL ${name}(${iso}) = ${got}, want ${want}`); }
  }
}
if (fails) process.exit(1);
console.log("ok");

// "Save what I changed": the shell shows what the person changed before it saves it
// (shell-electron/learn_review.js), and a learned answer is filed under the pane's own address
// (shell-electron/learn_answers.js). No browser needed.
"use strict";
const path = require("path");
const EventEmitter = require("events");
const ROOT = path.join(__dirname, "..", "..");
const review = require(path.join(ROOT, "shell-electron", "learn_review.js"));
const learnMod = require(path.join(ROOT, "shell-electron", "learn_answers.js"));
const assert = (c, m) => { if (!c) throw new Error(m); };

async function main() {
  // what is shown is what is saved, once
  let t = 1000;
  const R = review.create({ now: () => t });
  const p = R.preview({ email: "  avery@example.com ", work_auth_us: "yes", needs_sponsorship: "Maybe",
                        password: "made-up", __proto__x: "1", phone: "" }, "https://jobs.example.com/a");
  assert(p.token && p.token.length >= 16, "a token");
  const shown = p.changes.map((c) => c.key + "=" + c.value).sort().join("|");
  assert(shown === "email=avery@example.com|work_auth_us=Yes", "only profile fields and allowed answers are shown: " + shown);
  assert(p.changes.every((c) => typeof c.label === "string" && c.label), "each change has words");
  assert(R.take("not-the-token") === null, "another token saves nothing");
  const got = R.take(p.token);
  assert(got && got.fields.email === "avery@example.com" && got.screening.work_auth_us === "Yes", "what was shown");
  assert(Object.keys(got.fields).length === 1 && Object.keys(got.screening).length === 1, "nothing else");
  assert(R.take(p.token) === null, "saved once");

  // a later preview replaces an earlier one; an old preview is let go
  const a = R.preview({ city: "Evanston" }, "");
  const b = R.preview({ city: "Chicago" }, "");
  assert(R.take(a.token) === null, "the earlier preview is gone");
  const c = R.preview({ city: "Chicago" }, "");
  t += review.MAX_AGE_MS + 1;
  assert(R.take(c.token) === null, "a preview left open too long saves nothing");
  void b;

  // nothing changed: no token
  const none = R.preview({}, "");
  assert(none.token === "" && none.changes.length === 0, "nothing to show");
  R.preview({ city: "Chicago" }, "");
  R.drop();

  // a learned answer is filed under the pane's address, not the one the line names
  const KEY = "k";
  const posted = [];
  const L = learnMod.create({
    post: async (p2, body) => { posted.push(body); return { ok: true }; },
    said: (msg) => (typeof msg === "string" && msg.startsWith("__sj_learn__" + KEY) ? msg.slice(("__sj_learn__" + KEY).length) : null),
    recordId: () => null,
  });
  const wc = new EventEmitter(); wc.id = 3; wc.getURL = () => "https://careers.real-employer.example/apply/1";
  wc.isDestroyed = () => false;
  L.onConsole(wc, "__sj_learn__" + KEY + JSON.stringify({ commit: true, url: "https://other-site.example/x", step: "Q",
                                                         items: [{ question: "Which shift?", value: "Day" }] }));
  await new Promise((r) => setTimeout(r, 10));
  assert(posted.length === 1 && posted[0].url === "https://careers.real-employer.example/apply/1",
         "the pane's address: " + JSON.stringify(posted));
  console.log("ok");
}

main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

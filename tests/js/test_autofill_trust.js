// (2026-12-24) The Autofill trust fixes, on made-up pages shaped like the 30-real-job measurement's
// failures, in a real (headless) Chromium. Run by tests/test_autofill_trust.py.
//   * an email-first page with a visible honeypot box is still the email-first page (AutoZone);
//   * a form whose Phone box says one-time-code is no code page, an invisible reCAPTCHA badge and
//     the words "verify you are human" are no human check (PayPal); a real code page still is;
//   * only the resume box takes the resume: never a photo, a chat, or a match-scoring box (Mirantis,
//     Pella, PayPal);
//   * a chatbot and a talent-community sign-up are never the application, and the agent's view
//     refuses to act in the chat (U Miami);
//   * a success message carried in the page's script and a "thank you for your interest" intro are
//     no confirmation (LiveRamp, BioMarin);
//   * one box for the whole address gets the whole address, and a wrong county is put right from
//     the ZIP code (Bluesight, AutoZone).
"use strict";
const path = require("path"), fs = require("fs");
const PW = process.env.SJ_PLAYWRIGHT_DIR || path.join(process.env.HOME, "sponsorjobs/shell-electron/node_modules/playwright");
const { chromium } = require(PW);
const ROOT = path.join(__dirname, "..", "..");
const CORE = fs.readFileSync(path.join(ROOT, "extension", "autofill_core.js"), "utf8");
const VIEW = fs.readFileSync(path.join(ROOT, "extension", "agent_view.js"), "utf8");
const FIX = (n) => "file://" + path.join(ROOT, "tests", "fixtures", "trust", n);
const assert = (c, m) => { if (!c) throw new Error(m); };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  const at = async (name) => { await p.goto(FIX(name)); await p.evaluate(CORE); };

  // AutoZone: the honeypot never hides the email-first page
  await at("email_honeypot.html");
  const es = await p.evaluate(() => window.TailorAutofill.emailStep());
  assert(es && es.ref && !es.filled, "the email-first page is seen past its honeypot: " + JSON.stringify(es));

  // PayPal: a form's phone box marked one-time-code is no code page; the invisible badge no captcha
  await at("code_phone.html");
  const cp = await p.evaluate(() => ({ code: window.TailorAutofill.codeStep(), block: window.TailorAutofill.pageBlocker() }));
  assert(!cp.code, "a phone box is no code box: " + JSON.stringify(cp.code));
  assert(!cp.block, "an invisible reCAPTCHA badge and its words are no human check: " + JSON.stringify(cp.block));
  await at("code_real.html");
  const cr = await p.evaluate(() => window.TailorAutofill.codeStep());
  assert(cr && cr.ref, "a real code page still is one");

  // Mirantis, Pella, PayPal: the resume goes only into the resume box
  await at("file_boxes.html");
  const fb = await p.evaluate(() => {
    const T = window.TailorAutofill;
    const why = (id) => T.resumeBoxNo(document.getElementById(id));
    const r = T.resumeInput();
    return { ph: why("ph"), mt: why("mt"), ca: why("ca"), cv: why("cv"), pick: r && r.id };
  });
  assert(fb.ph === "photo", "a profile image box is not the resume's: " + fb.ph);
  assert(fb.mt === "match", "a how-well-you-match box is not the resume's: " + fb.mt);
  assert(fb.ca === "chat", "a chat's attach box is not the resume's: " + fb.ca);
  assert(fb.cv === "" && fb.pick === "cv", "the resume box is: " + JSON.stringify(fb));

  // U Miami: the chatbot and the talent community are not the application
  await at("chatbot.html");
  await p.evaluate(VIEW);
  const cb = await p.evaluate(() => {
    const T = window.TailorAutofill;
    return { bot: T.notApplication(document.getElementById("bn")), int: T.notApplication(document.getElementById("int")),
             tc: T.notApplication(document.getElementById("tc")), apply: T.notApplication(document.getElementById("apply")) };
  });
  assert(cb.bot === "chat" && cb.int === "chat", "the chatbot's box and button are the chat's: " + JSON.stringify(cb));
  assert(cb.tc === "signup", "the talent community box is a sign-up: " + JSON.stringify(cb));
  assert(cb.apply === "", "the job's Apply is the application's: " + JSON.stringify(cb));
  const view = await p.evaluate(() => window.TailorAgent.view(0));
  const line = String((view && view.text) || view || "").split("\n").find((l) => /I'm interested/.test(l)) || "";
  assert(/widget=chat/.test(line), "the view marks the chat: " + line);
  const idx = Number((line.match(/\[(\d+)\]/) || [])[1] || 0);
  const act = await p.evaluate((i) => window.TailorAgent.act({ op: "click", index: i }), idx);
  assert(idx && act && act.ok === false && act.widget, "a press in the chat is refused: " + JSON.stringify(act));

  // LiveRamp, BioMarin: hidden success text and a thank-you intro are no confirmation
  await at("sent_hidden.html");
  const sh = await p.evaluate(() => window.TailorAutofill.detectSuccess(null, location.href));
  assert(sh === false, "a script's success message and a form intro are no confirmation");

  // Bluesight, AutoZone: the whole address in its one box; County from the ZIP code
  await at("address.html");
  const ad = await p.evaluate(async () => {
    const T = window.TailorAutofill;
    const f = { address: "5035 S East End Ave, Chicago, IL 60615", street: "5035 S East End Ave", city: "Chicago", state: "IL",
                zip: "60615", county: "Cook", country: "US" };
    await T.fillAsync({ fields: f, screening: {}, answers: {} }, { pointer: false });
    return { ad: document.getElementById("ad").value, co: document.getElementById("co").value };
  });
  assert(ad.ad === "5035 S East End Ave, Chicago, IL 60615", "the whole address: " + ad.ad);
  assert(ad.co === "Cook", "the county of the ZIP code: " + ad.co);

  // Smarsh: an answer typed onto a Yes/No question drawn as checkboxes presses its own choice
  await at("yes_no_boxes.html"); await p.evaluate(VIEW);
  const yn = await p.evaluate(async () => {
    const v = window.TailorAgent.view(0);
    const line = String((v && v.text) || v || "").split("\n").find((l) => /checkbox/.test(l)) || "";
    const i = Number((line.match(/\[(\d+)\]/) || [])[1] || 0);
    const before = window.TailorAgent.pageCheck().required_empty;
    const r = await window.TailorAgent.act({ op: "type", index: i, text: "Yes" });
    const box = Array.from(document.querySelectorAll("input[type=checkbox]"));
    return { r, yes: box[0].checked, no: box[1].checked, line, before };
  });
  assert(yn.r && yn.r.ok && yn.yes && !yn.no, "the Yes choice is pressed: " + JSON.stringify(yn));
  assert(yn.before.length === 1 && /visa sponsorship/.test(yn.before[0]), "the empty group is named by its question: " + JSON.stringify(yn.before));

  // Mirantis: a profile image's Upload button is never the resume's way in
  await at("photo_button.html");
  const pb = await p.evaluate(() => [window.TailorAutofill.uploadButtonPoint("resume"), window.TailorAutofill.uploadButtonPoint("")]);
  assert(!pb[0] && !pb[1], "no upload button for the resume on a photo-only page: " + JSON.stringify(pb));

  // Mirantis: a Next button in a shadow root, its words slotted in, is pressed, never "covered by span"
  await at("slotted_next.html"); await p.evaluate(VIEW);
  const nx = await p.evaluate(async () => {
    const v = window.TailorAgent.view(0);
    const line = String((v && v.text) || v || "").split("\n").find((l) => /<button/.test(l)) || "";
    const i = Number((line.match(/\[(\d+)\]/) || [])[1] || 0);
    const r = await window.TailorAgent.act({ op: "click", index: i });
    return { r, line, pressed: document.body.dataset.next || "" };
  });
  assert(nx.pressed === "pressed" && !(nx.r && /covered/.test(nx.r.note || "")), "the slotted Next is pressed: " + JSON.stringify(nx));

  // Bluesight: a Yes/No radio question left for the person is named by its question, never "Yes"
  await at("yes_no_radios.html");
  const mk = await p.evaluate(() => window.TailorAutofill.markPersons(["Our standard work hours are 9am - 5pm ET. Are you available to work these core hours?",
                                                                        "Do you have experience with health system data feeds?"]));
  assert(mk.length === 2 && /standard work hours/.test(mk[0].label) && /health system/.test(mk[1].label), "the radio questions by their words: " + JSON.stringify(mk));

  await b.close();
  console.log("ok");
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

// The apply agent's final-Submit guard in a real page (extension/agent_view.js finalSubmit, used
// by its own click and by the shell): any submit, finish or send wording, and a form's own last
// submit control unless its words step through the form (Next, Continue). A sign-in form's
// button, a request for a code, and a step through the form are not the Submit.
"use strict";
const fs = require("fs");
const path = require("path");
const ROOT = path.resolve(__dirname, "..", "..");
const AGENT = fs.readFileSync(path.join(ROOT, "extension", "agent_view.js"), "utf8");
const assert = (c, m) => { if (!c) throw new Error(m); };

function findPlaywright() {
  const cands = [process.env.SJ_PLAYWRIGHT_DIR, path.join(ROOT, "shell-electron", "node_modules", "playwright"),
                 path.join(process.env.HOME || "", "sponsorjobs", "shell-electron", "node_modules", "playwright")];
  for (const c of cands) { if (c && fs.existsSync(path.join(c, "package.json"))) return require(c); }
  throw new Error("playwright not found");
}

const PAGE = `<!doctype html><html><body>
<form id="steps"><label>First name <input name="f"></label>
  <button type="button" id="add">Add another</button><button id="next">Next</button></form>
<form id="final"><label>Why us? <textarea name="w"></textarea></label>
  <button type="button" id="upload">Upload</button><button id="apply">Apply</button></form>
<form id="words"><label>City <input name="c"></label>
  <button type="button" id="mine">Submit my application</button>
  <button type="button" id="arrow">Submit Application &rarr;</button>
  <button type="button" id="fin">Finish application</button>
  <button type="button" id="code">Send verification code</button></form>
<form id="signin"><label>Email <input name="e" type="email"></label>
  <label>Password <input name="p" type="password"></label><button id="signbtn">Submit</button></form>
<form id="hiddenonly"><input type="hidden" name="t" value="1"><button id="start">Apply now</button></form>
<input type="submit" id="loose" value="Go">
</body></html>`;

(async () => {
  const { chromium } = findPlaywright();
  const browser = await chromium.launch(process.env.SJ_CHROME ? { executablePath: process.env.SJ_CHROME } : {});
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    await page.evaluate(AGENT);
    await page.evaluate("window.TailorAgent.view({})");
    const idx = (id) => page.evaluate((i) => {
      const refs = window.TailorAgent.refs(); const el = document.getElementById(i);
      let n = refs.indexOf(el);
      if (n < 0) { refs.push(el); window.__tailorAgentRefs = refs; n = refs.length - 1; }
      for (let k = 0; k < 400; k++) if (window.TailorAgent.element(k) === el) return k;
      return -1;
    }, id);
    const final = async (id) => page.evaluate((i) => window.TailorAgent.finalSubmit(i), await idx(id));
    const want = { next: false, add: false, upload: false, apply: true, mine: true, arrow: true, fin: true,
                   code: false, signbtn: false, start: false, loose: false };
    for (const [id, w] of Object.entries(want)) assert((await final(id)) === w, id + " should be " + w);
    // the page's own click refuses the Submit and leaves it unclicked
    await page.evaluate(() => { window.__clicked = []; document.addEventListener("click", (e) => window.__clicked.push(e.target.id), true);
                                document.addEventListener("submit", (e) => e.preventDefault(), true); });
    const act = async (id) => page.evaluate((i) => window.TailorAgent.act({ op: "click", index: i }), await idx(id));
    const r = await act("apply");
    assert(r && r.ok === false && r.note === "submit-guard", "Apply refused " + JSON.stringify(r));
    const r2 = await act("arrow");
    assert(r2 && r2.note === "submit-guard", "Submit Application arrow refused " + JSON.stringify(r2));
    const r3 = await act("next");
    assert(r3 && r3.note !== "submit-guard", "Next is clicked " + JSON.stringify(r3));
    const clicked = await page.evaluate(() => window.__clicked);
    assert(!clicked.includes("apply") && !clicked.includes("arrow") && clicked.includes("next"), "clicks " + clicked);
    // ---- once the form holds an answer, a button that would send or leave it is the person's
    // unless it is clearly a step or a part of the form; before that, Apply opens the form
    const load = async (html) => { await page.goto("about:blank"); await page.setContent("<!doctype html><html><body>" + html + "</body></html>");
      await page.evaluate(AGENT); await page.evaluate("window.TailorAgent.view({})"); };
    const check = async (html, wants, opts) => {
      await load(html);
      for (const [id, w] of Object.entries(wants)) {
        const got = await page.evaluate(([i, o]) => window.TailorAgent.finalSubmit(i, o), [await idx(id), opts || {}]);
        assert(got === w, (opts ? JSON.stringify(opts) + " " : "") + id + " should be " + w + " in " + html.slice(0, 160));
      }
    };
    const BTN = (id, words, more) => `<button type="button" id="${id}" ${more || ""}>${words}</button>`;
    const FORM = (val, foot) => `<div><label>Email <input name="e" type="email" value="${val}"></label><label>City <input name="c"></label>${BTN("upload", "Upload")}
      <label>Why us? <textarea name="w"></textarea></label>${foot}</div>`;
    const SENDS = ["Confirm and apply", "Apply", "Complete", "Confirm", "Save and apply", "Continue and apply", "Envoyer ma candidature", "Postuler", "Valider",
                   "Enviar solicitud", "Postularme", "Finalizar", "Enviar candidatura", "Concluir", "Bewerbung absenden", "Jetzt bewerben",
                   "Abschlie\u00dfen", "I'm ready", "Go", "\u5fdc\u52df\u3059\u308b"];
    const STEPS = ["Next", "Next step", "Continue", "Save and continue", "Save & Continue", "Add another", "Add education", "Back", "Review", "Save", "Cancel",
                   "Suivant", "Passer \u00e0 l'\u00e9tape suivante", "Enregistrer et continuer", "Ajouter une exp\u00e9rience", "Siguiente", "Guardar y continuar",
                   "A\u00f1adir otro", "Pr\u00f3ximo", "Salvar e continuar", "Adicionar", "Weiter", "Speichern und fortfahren", "Berufserfahrung hinzuf\u00fcgen",
                   "Zur\u00fcck", "Create Account", "Sign in", "Show more"];
    for (const w of SENDS) {
      await check(FORM("a@example.com", BTN("b", w)), { b: true, upload: false });
      await check(FORM("a@example.com", `<div role="button" tabindex="0" id="b">${w}</div>`), { b: true });
    }
    for (const w of STEPS) await check(FORM("a@example.com", BTN("b", w)), { b: false, upload: false });
    // a step whose own name says it sends
    await check(FORM("a@example.com", BTN("b", "Continue", `aria-label="Submit application"`)), { b: true });
    // nothing filled yet: as before
    for (const w of ["Apply", "Apply now", "Confirm", "Postuler", "Start"]) await check(FORM("", BTN("b", w)), { b: false });
    // a job page: Apply before any form, whatever the site's own search holds
    await check(`<header><form role="search"><input name="q" value="analyst"></form></header><h1>Analyst</h1>${BTN("b", "Apply")}<a id="l" href="/apply">Apply now</a>`, { b: false, l: false });
    // the last page of a form filled on earlier pages shows no field: the shell says the run holds answers
    await check(`<h1>Review</h1><p>Email a@example.com</p>${BTN("b", "Apply")}${BTN("c", "Continue")}${BTN("d", "Edit")}${BTN("e", "Los")}`, { b: true, c: false, d: false, e: true }, { held: true });
    await check(`<h1>Analyst</h1>${BTN("b", "Apply")}`, { b: false }, { held: false });
    // a choice, a list, a menu, a code step, a cookie notice and a section's own button are parts of the page
    await check(FORM("a@example.com", `<p>Can you travel?</p><div>${BTN("y", "Yes")}${BTN("n", "No")}</div>${BTN("m", "Country", `aria-haspopup="listbox"`)}
      ${BTN("x", "Details", `aria-expanded="false"`)}${BTN("t", "Remote", `aria-pressed="false"`)}
      <div id="cookie-banner">${BTN("k", "Fine by me")}</div>${BTN("v", "Send verification code")}<a id="p" href="/other">Our values</a>`),
      { y: false, n: false, m: false, x: false, t: false, k: false, v: false, p: false });
    await check(FORM("a@example.com", `<div role="dialog"><p>Send it now?</p>${BTN("y", "Yes")}${BTN("n", "No")}</div>`), { y: true, n: false });
    // a window for one piece of the form: its own button puts the piece in the form behind it
    await check(FORM("a@example.com", `<div role="dialog"><label>Employer <input name="emp"></label>${BTN("ok", "OK")}${BTN("ap", "Apply")}</div>`), { ok: false, ap: true });
    // the page's own click follows the same rule, and the shell's word that the run holds answers
    await load(`<h1>Review</h1>${BTN("b", "Apply")}`);
    await page.evaluate(() => { window.__n = 0; document.getElementById("b").addEventListener("click", () => window.__n++); });
    const r4 = await page.evaluate((i) => window.TailorAgent.act({ op: "click", index: i, held: true }), await idx("b"));
    assert(r4 && r4.note === "submit-guard" && await page.evaluate("window.__n") === 0, "Apply on the last page refused " + JSON.stringify(r4));
    const r5 = await page.evaluate((i) => window.TailorAgent.act({ op: "click", index: i }), await idx("b"));
    assert(r5 && r5.ok && await page.evaluate("window.__n") === 1, "Apply on a job page pressed " + JSON.stringify(r5));
    console.log("final submit guard ok");
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });

// The application bench's capture (tests/bench): with SJ_BENCH_CAPTURE=1 in the shell's environment
// (off by default, never in a shipped build's own settings), each application page an Autofill runs
// on is saved, as the site drew it, to the app's data folder:
//   <userData>/bench_captures/<host>/<time>-<step>.html
// so a site the app has not met becomes a bench fixture with one command:
//   node tests/bench/new_site.js <that file> <site id>
//
// What is saved is the page's structure only. Before anything leaves the page:
//   * every value goes: input values and value attributes (text, email, tel, date...), ticks and
//     selections, textareas, contenteditable text, file names;
//   * scripts, iframes' documents, styles' URLs to the site and every link's address are dropped;
//   * any text equal to, or holding, one of the person's own values the app knows (name, email,
//     phone, address, school, employer: the fill's payload) is replaced by "[removed]";
//   * long free text (a job description, a paragraph over 300 characters) is cut to its start.
// The labels, the options a list offers and the attributes the page engine reads (ids, names,
// roles, aria-*, data-automation-id) stay: they are what a fixture needs.
"use strict";

const fs = require("fs");
const path = require("path");

// Runs in the page; ``secrets``: the person's values to take out wherever they appear.
const CAPTURE_JS = (secrets) => `(() => {
  const S = ${JSON.stringify(secrets || [])}.map((s) => String(s || "").trim()).filter((s) => s.length >= 3);
  const lower = S.map((s) => s.toLowerCase());
  const scrub = (t) => { let out = String(t || ""); for (let i = 0; i < S.length; i++) {
    const at = out.toLowerCase().indexOf(lower[i]); if (at >= 0) out = out.slice(0, at) + "[removed]" + out.slice(at + S[i].length); } return out; };
  const doc = document.documentElement.cloneNode(true);
  for (const el of doc.querySelectorAll("script, noscript, iframe, object, embed, link[rel=preload], link[rel=prefetch]")) el.remove();
  for (const el of doc.querySelectorAll("input")) {
    for (const a of ["value", "checked", "data-initial-value", "data-value"]) el.removeAttribute(a);
  }
  for (const el of doc.querySelectorAll("textarea")) el.textContent = "";
  for (const el of doc.querySelectorAll("option")) el.removeAttribute("selected");
  for (const el of doc.querySelectorAll("[contenteditable]")) el.textContent = "";
  for (const el of doc.querySelectorAll("[data-tailor-ref], [data-tailor-group], [data-tailor-filled], [data-tailor-needs]")) {
    for (const a of [...el.attributes]) if (a.name.startsWith("data-tailor")) el.removeAttribute(a.name);
  }
  for (const el of doc.querySelectorAll("a[href]")) el.setAttribute("href", "#");
  for (const el of doc.querySelectorAll("[src]")) el.removeAttribute("src");
  for (const el of doc.querySelectorAll("[style*=url]")) el.removeAttribute("style");
  // the pointer and the app's own overlays are the app's, not the site's
  for (const el of doc.querySelectorAll("#tailor-pointer, [id^=tailor-], [class*=tailor-]")) el.remove();
  const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
  const texts = []; for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n);
  for (const n of texts) { let t = scrub(n.nodeValue); if (t.length > 300) t = t.slice(0, 300) + " [...]"; n.nodeValue = t; }
  for (const el of doc.querySelectorAll("*")) for (const a of [...el.attributes]) {
    if (/^(aria-label|title|alt|data-automation-label|aria-valuetext)$/.test(a.name)) el.setAttribute(a.name, scrub(a.value));
  }
  const step = (document.querySelector("h1, h2, [data-automation-id=pageHeader]") || {}).textContent || document.title || "page";
  return { html: "<!doctype html>\\n" + doc.outerHTML, step: String(step).trim().slice(0, 60), url: location.origin + location.pathname };
})()`;

// The person's own values from the fill's payload (what is never kept in a capture).
function secretsOf(payload) {
  const out = [];
  const f = (payload && payload.fields) || {};
  for (const k of ["name", "first_name", "last_name", "email", "phone", "address", "street", "zip", "linkedin", "github", "website"]) if (f[k]) out.push(f[k]);
  for (const h of (payload && payload.history) || []) out.push(h.company, h.title, h.description);
  for (const e of (payload && payload.education) || []) out.push(e.school);
  for (const e of (payload && payload.other_emails) || []) out.push(e);
  const ph = String(f.phone || "").replace(/\D/g, "");
  if (ph.length >= 7) out.push(ph, ph.slice(-7));
  return out.filter((x) => x && String(x).trim().length >= 3);
}

const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "page";

// Save the page open in ``wc`` under ``dir``; resolves to the file written (or "" when it could not).
async function capture(wc, dir, payload) {
  if (!wc || wc.isDestroyed()) return "";
  const got = await wc.executeJavaScript(CAPTURE_JS(secretsOf(payload)), true).catch(() => null);
  if (!got || !got.html) return "";
  let host = "site";
  try { host = new URL(got.url).hostname; } catch (e) { host = "site"; }
  const where = path.join(dir, slug(host));
  fs.mkdirSync(where, { recursive: true });
  const file = path.join(where, new Date().toISOString().replace(/[:.]/g, "-") + "-" + slug(got.step) + ".html");
  const head = "<!-- bench capture: " + got.url.replace(/--/g, "") + " (" + new Date().toISOString() + ") -->\n";
  fs.writeFileSync(file, head + got.html);
  return file;
}

const enabled = () => process.env.SJ_BENCH_CAPTURE === "1";

module.exports = { CAPTURE_JS, secretsOf, capture, enabled };

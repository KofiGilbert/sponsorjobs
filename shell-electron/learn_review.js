// "Save what I changed" in two steps: the shell reads what the person changed on the form,
// shows it to them, and saves exactly that after they say yes.
//
//   preview(corrections, url)  -> { token, changes: [{ key, label, value }] }  (kept here)
//   take(token)                -> { fields, screening, url } once, or null
//
// What is saved is what was shown: the values are kept here between the two steps and never read
// from the page again. A work-authorization answer is kept only as one of the answers the
// profile takes (Yes / No, and Future for sponsorship). Kept apart from main.js so it is tested
// without Electron.
"use strict";

const crypto = require("crypto");

const MAX_AGE_MS = 10 * 60 * 1000;          // a preview the person left open this long is let go
const SCREENING = ["work_auth_us", "work_authorized", "needs_sponsorship"];
const LABELS = {
  name: "Full name", first_name: "First name", last_name: "Last name", email: "Email", phone: "Phone",
  address: "Address", street: "Street", city: "City", state: "State", zip: "ZIP code", country: "Country",
  linkedin: "LinkedIn", github: "GitHub", website: "Website",
  work_auth_us: "Allowed to work in the US", work_authorized: "Allowed to work",
  needs_sponsorship: "Needs visa sponsorship",
};
const MAX_VALUE = 200;

function split(corrections) {
  const fields = {}, screening = {};
  for (const [k, v] of Object.entries(corrections || {})) {
    if (typeof k !== "string" || !k) continue;
    if (SCREENING.includes(k)) {
      const a = String(v == null ? "" : v).trim().toLowerCase();
      const ok = a === "yes" || a === "no" || (a === "future" && k === "needs_sponsorship");
      if (ok) screening[k] = a[0].toUpperCase() + a.slice(1);
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(LABELS, k)) continue;     // only the profile's own fields
    const s = String(v == null ? "" : v).trim().slice(0, MAX_VALUE);
    if (s) fields[k] = s;
  }
  return { fields, screening };
}

function create(opts) {
  const now = (opts && opts.now) || Date.now;
  let held = null;                           // { token, at, url, fields, screening }

  function preview(corrections, url) {
    const { fields, screening } = split(corrections);
    const changes = [];
    for (const [k, v] of Object.entries(fields)) changes.push({ key: k, label: LABELS[k], value: v });
    for (const [k, v] of Object.entries(screening)) changes.push({ key: k, label: LABELS[k], value: v });
    if (!changes.length) { held = null; return { token: "", changes }; }
    const token = crypto.randomBytes(12).toString("hex");
    held = { token, at: now(), url: String(url || ""), fields, screening };
    return { token, changes };
  }

  function take(token) {
    const h = held;
    if (!h || typeof token !== "string" || !token || token !== h.token) return null;
    held = null;
    if (now() - h.at > MAX_AGE_MS) return null;
    return { fields: h.fields, screening: h.screening, url: h.url };
  }

  function drop() { held = null; }

  return { preview, take, drop };
}

module.exports = { create, split, LABELS, MAX_AGE_MS };

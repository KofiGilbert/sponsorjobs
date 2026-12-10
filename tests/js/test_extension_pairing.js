// The extension's pairing key (extension/background.js): every call to the local app carries
// the key the person pasted in the popup, a "not_paired" refusal says so (the reply and the
// toolbar icon), and a saved key is used at once. Runs background.js in a tiny fake of the
// chrome APIs and fetch.
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const ROOT = path.resolve(__dirname, "..", "..");
const store = {};
const listeners = { message: null, changed: [] };
const badge = { text: "", title: "" };
const sent = [];
let APP_KEY = "sjx_the_right_key_0123456789";

const chrome = {
  storage: {
    local: {
      get: async (k) => ({ [k]: store[k] }),
      set: async (o) => { const old = { ...store }; Object.assign(store, o);
        for (const cb of listeners.changed) cb(Object.fromEntries(Object.keys(o).map((k) => [k, { oldValue: old[k], newValue: o[k] }])), "local"); },
      remove: async (k) => { delete store[k]; },
    },
    onChanged: { addListener: (cb) => listeners.changed.push(cb) },
  },
  runtime: { onMessage: { addListener: (cb) => { listeners.message = cb; } } },
  action: { setBadgeText: (o) => { badge.text = o.text; }, setTitle: (o) => { badge.title = o.title; } },
  permissions: { contains: async () => false },
};
async function fetch(url, opts = {}) {
  const key = (opts.headers || {})["X-Tailor-Extension"];
  sent.push({ url, key });
  const ok = key === APP_KEY;
  return { ok, status: ok ? 200 : 403,
           json: async () => (ok ? { employers: 3 } : { error: "pair", reason: "not_paired" }) };
}
const ctx = { chrome, fetch, console, setTimeout, Map, Date, URL, TextDecoder, Uint8Array, Promise,
              importScripts: () => {}, indexedDB: {}, SponsorCore: {}, TailorBoards: { BOARDS: [], byId: () => null } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, "extension", "background.js"), "utf8"), ctx);

const ask = (msg) => new Promise((resolve) => { listeners.message(msg, {}, resolve); });

(async () => {
  // An install from before pairing: refused, said plainly, and the icon shows it.
  let r = await ask({ type: "status" });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, "not_paired");
  assert.strictEqual(badge.text, "!");
  assert.ok(/pair with the app/i.test(badge.title));
  assert.notStrictEqual(sent[0].key, "1");
  r = await ask({ type: "pair_get" });
  assert.deepStrictEqual([r.paired, r.needed], [false, true]);
  // A wrong key: still not paired.
  r = await ask({ type: "pair_set", key: "sjx_wrong" });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.error, "not_paired");
  // The key from the app: every call carries it, and the icon clears.
  r = await ask({ type: "pair_set", key: "  " + APP_KEY + " " });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(store.sj_pair_key, APP_KEY);
  assert.strictEqual(badge.text, "");
  r = await ask({ type: "tracking" });
  assert.strictEqual(sent[sent.length - 1].key, APP_KEY);
  console.log("ok extension pairing");
})().catch((e) => { console.error(e); process.exit(1); });

// (2026-12-25) Two framed applications one after the other: the second one's frame, announced while
// the first one's session is still held and nobody is looking, is found all the same.
"use strict";
const assert = require("assert"), path = require("path"), { EventEmitter } = require("events");
const frames = require(path.join(__dirname, "..", "..", "shell-electron", "frames.js"));
const dbg = new EventEmitter();
let tree = "one";
const say = (method, params) => dbg.emit("message", {}, method, params);
const appears = (id) => say("Target.attachedToTarget", { sessionId: "s-" + id, targetInfo: { type: "iframe" } });
let on = false;
dbg.sendCommand = async (method, params, sid) => {
  if (method === "Target.setAutoAttach") { if (!on) { on = true; appears(tree); } return {}; }      // announced once
  if (method === "Page.getFrameTree") {
    if (!sid) return { frameTree: { frame: { id: "top", url: "https://jobs.example/" + tree, securityOrigin: "https://jobs.example" } } };
    if (sid !== "s-" + tree) throw new Error("no such session");
    return { frameTree: { frame: { id: "f-" + tree, url: "https://forms.example/" + tree, securityOrigin: "https://forms.example" } } };
  }
  if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
  return {};
};
(async () => {
  const first = frames.electronCdp(dbg);
  assert.deepStrictEqual((await frames.crossOriginFrames(first)).map((c) => c.frameId), ["f-one"]);
  say("Target.detachedFromTarget", { sessionId: "s-one" });
  tree = "two"; appears("two");                                                    // the next application opens
  const next = frames.electronCdp(dbg);
  assert.deepStrictEqual((await frames.crossOriginFrames(next)).map((c) => c.frameId), ["f-two"]);
  assert.deepStrictEqual(next.frameSessions(), ["s-two"]);
  dbg.emit("detach");
  assert.deepStrictEqual(next.frameSessions(), []);
  console.log("ok");
})().catch((e) => { console.error(e); process.exit(1); });

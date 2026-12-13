// (2026-12-12, Chewy on Phenom) A site's own pop-up (window.alert / confirm / prompt) stops the page
// until someone answers it: every script call into the page waits, so a fill that attached the resume
// and got "You have Uploaded Resume Successfully. OK" stood still with Maud on "Attached your resume..."
// for good. Pure decision, used by main.js on the pane debugger's Page.javascriptDialogOpening:
//  - a notice (alert) the app's own work raised: OK, it says something and asks nothing;
//  - a question (confirm, prompt): never answered by the app, the person decides;
//  - anything while the person drives, and the "Leave site?" check (will-prevent-unload has it): left.
"use strict";

function decide(params, appDriving) {
  const type = String((params && params.type) || "");
  if (!appDriving) return "leave";
  if (type === "alert") return "ok";
  if (type === "confirm" || type === "prompt") return "person";
  return "leave";
}

function quote(params) {
  return String((params && params.message) || "").replace(/\s+/g, " ").trim().slice(0, 140);
}

module.exports = { decide, quote };

// (2026-12-14, Walmart) What the pane does when a page asks "Leave site?" (beforeunload).
// Electron cancels the move unless someone allows it, and the only way to ask is a box that
// holds the whole app until it is answered: Maud, Stop and the pane all wait on it. Twice the
// box sat behind other windows (the app was not in front) and the app looked frozen.
//   - the app's own fill or agent is moving the page: leave;
//   - the person did not just click or type in the pane: the SITE is moving on by itself (a
//     sign-in that ran out sends the page to its login), and staying keeps a form that can no
//     longer be sent, so leave;
//   - the person just acted: ask, with the window brought to the front first.
"use strict";

const PERSON_MS = 4000;   // a click or key this recent caused the move

function decide({ appDriving, sincePersonInput }) {
  if (appDriving) return "leave";
  if (!(sincePersonInput >= 0) || sincePersonInput > PERSON_MS) return "leave";
  return "ask";
}

module.exports = { decide, PERSON_MS };

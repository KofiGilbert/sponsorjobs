"""The plan card (2026-12-24): a page's AI part the free trial does not cover, said by that page.

The broker refuses any AI call that is not a resume build with 402 trial_chat_used once the
trial's share is spent (the trial still runs), and with trial_ended once it is over (the plan
pop-up opens). The engine used to swap the broker's words for Maud's CHAT sentence on every page,
and pages dumped it as a grey line or an empty box with no button. Pinned here:
  * the engine carries the reason with a neutral line, never the chat sentence or "used up";
  * one card helper (planCard) words it per part, with one button; trial_ended says the trial
    has ended only then, and adds nothing after the pop-up on toast-only spots;
  * every page that asked uses it (Projects, Jobs, keywords, interview, tracker, settings,
    LinkedIn), the live and recorded scores lose Try again for it, Maud's upload says it in her
    chat, and the ideas cap with no ideas says its line once;
  * every new string is in all five languages, short, with no dashes, counts or "used up".
"""
from __future__ import annotations

import io
import json
import re
import shutil
import subprocess
import urllib.error
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP_JS = (ROOT / "ui" / "static" / "app.js").read_text(encoding="utf-8")
CSS = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
LOCALES = ROOT / "ui" / "static" / "locales"
LANGS = ("en", "de", "es", "fr", "pt")
DASH = re.compile("[–—]")

PARTS_BLOCK = APP_JS[APP_JS.index("  const PLAN_PARTS = {"):APP_JS.index("  // The Round 1 report, Free only")]
PART_KEYS = re.findall(r'"(plan\.(?:part|keep)\.[a-zA-Z]+)"', PARTS_BLOCK)
NEW_KEYS = sorted(set(PART_KEYS) | {"plan.keep.ended", "plan.trialCovers", "plan.testCovers",
                                    "trial.chatUsed", "trial.chatUsedTester"})


def _loc(lang):
    return json.loads((LOCALES / f"{lang}.json").read_text(encoding="utf-8"))


# --------------------------------------------------------------------------- the engine's words
def test_the_engine_carries_the_reason_not_the_chat_sentence():
    import llm.broker_client as bc

    def err(code, body):
        return urllib.error.HTTPError("u", code, "x", {}, io.BytesIO(json.dumps(body).encode()))
    msg, reason, _ = bc.BrokerLLM._error(err(402, {"error": "Chat is used up for this trial.",
                                                    "reason": "trial_chat_used"}))
    assert reason == "trial_chat_used"
    low = msg.lower()
    assert "chat" not in low and "used up" not in low and "resume" in low
    assert not DASH.search(msg)


def test_the_engines_other_text_for_it_is_neutral_too():
    import ui.app as A
    line = A._FAILURE_TEXT["trial_chat_used"].lower()
    assert "chat" not in line and "used up" not in line


# --------------------------------------------------------------------------- the helper
def test_one_helper_with_one_button_and_no_new_colours():
    for name in ("function planReason(err)", "function planWords(part, reason)", "function planCard(part, reason, mode)",
                 "function planPut(box, part, err, mode)", "function planAfter(anchor, part, err, mode)",
                 "function planClear(anchor)", "function planToast(part, err)"):
        assert name in APP_JS, name
    card = APP_JS[APP_JS.index("function planCard(part, reason, mode)"):APP_JS.index("function planPut(")]
    assert card.count('el("button"') == 1 and "btn btn-primary btn-sm" in card and "r1-btn r1-btn-primary" in card
    # black and white: the card uses the app's own tokens only
    rules = CSS[CSS.index(".plan-card {"):CSS.index("@keyframes proj-rise")]
    assert not re.search(r"#[0-9a-fA-F]{3,6}\b|rgb\(", rules)
    # toast-only spots: a running trial gets the part's line and See plans; an ended one nothing
    # more (the plan pop-up is already open)
    toast = APP_JS[APP_JS.index("function planToast(part, err)"):APP_JS.index("  // The Round 1 report")]
    assert 'if (reason === "trial_ended") return true;' in toast
    assert "toast(w.h + \".\", { label: w.btn, run: w.run }, 12000);" in toast


def _node_words(js_tail):
    """Runs planReason/planWords in node with T as the identity on the English fallback."""
    if not shutil.which("node"):
        pytest.skip("node not installed")
    block = PARTS_BLOCK[:PARTS_BLOCK.index("  // The card itself.")]
    src = ("let TESTER = false, SJ_ACCT = null; const testerOn = () => TESTER;\n"
           "const T = (k, f) => f; const window = { SJTrial: { cancelled: (a) => !!(a && a.cancelled) } };\n"
           "const SJTrial = window.SJTrial;\n" + block + "\n" + js_tail)
    out = subprocess.run(["node", "-e", src], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


def test_the_words_per_reason():
    r = _node_words("""
      const pick = (w) => ({ h: w.h, p: w.p, btn: w.btn });
      const out = {
        used: pick(planWords("ideas", "trial_chat_used")),
        ended: pick(planWords("ideas", "trial_ended")),
        gaps: pick(planWords("gaps", "trial_chat_used")),
        reasons: [planReason({ reason: "trial_chat_used" }), planReason({ data: { reason: "trial_ended" } }),
                  planReason({ reason: "out_of_credit" }), planReason(null)],
      };
      SJ_ACCT = { cancelled: true }; out.cancelled = pick(planWords("quiz", "trial_ended"));
      SJ_ACCT = null; TESTER = true; out.tester = pick(planWords("score", "trial_chat_used"));
      console.log(JSON.stringify(out));
    """)
    assert r["used"] == {"h": "New project ideas come with a plan",
                         "p": "Your trial covers your resumes. Saved ideas and projects still work.", "btn": "See plans"}
    assert r["ended"] == {"h": "Your free trial has ended",
                          "p": "New project ideas come with a plan. Everything you made is still here.", "btn": "See plans"}
    assert r["gaps"]["p"] == "Your trial covers your resumes."
    assert r["reasons"] == ["trial_chat_used", "trial_ended", "", ""]
    assert r["cancelled"]["h"] == "Your subscription was cancelled" and r["cancelled"]["btn"] == "Renew"
    assert r["tester"]["btn"] == "Send feedback" and r["tester"]["p"].startswith("Your test covers your resumes.")
    # a running trial is never told it has ended
    assert "ended" not in (r["used"]["h"] + r["used"]["p"]).lower()


# --------------------------------------------------------------------------- every page
@pytest.mark.parametrize("snippet", [
    'grid?.insertAdjacentElement("afterbegin", card);',   # Projects ideas
    'else if (!planToast("ideas", err)) toast(',                                         # More ideas
    'if (planPut($("#projLearnCard"), "learn", err)) { planFill($("#projLearnCard .plan-card")); return; }',                           # Learn it
    'if (!planToast("learn", err)) toast(',                                              # Learn check
    'if (planPut($("#projQuizCard"), "quiz", err)) { planFill($("#projQuizCard .plan-card")); return; }',                             # Defend it
    'if (!planToast("quiz", err)) toast(',                                               # quiz submit
    'if (!planPut(ansBox, "coach", err, true))',                                         # build coach
    'if (planPut(box, "gaps", e, true)) { btn.hidden = true; return; }',                 # Jobs gaps plan
    'if (!planToast("email", err)) toast(',                                              # Tracker email
    'if (!planPut(out, "memory", err, true))',                                           # Settings memory
    'if (!planAfter(n, "linkedin", e, true))',                                           # LinkedIn rescore
    'if (!planAfter(msg && msg.parentElement, "prep", err, true))',                      # interview prep
    'if (planAfter(msg && msg.parentElement, "prep", err, "stage")) return;',            # recorded start
    'if (!planPut(box, "score", err, true))',                                            # recorded coach
])
def test_each_page_says_it_with_the_card(snippet):
    assert snippet in APP_JS


def test_the_keyword_card_offers_plans_and_ignore():
    kw = APP_JS[APP_JS.index("function kwPlan(term, err) {"):APP_JS.index("async function kwPreview(")]
    assert 'planCard("keywords", reason, true)' in kw and 'id="kwIgnore"' in kw and 'classList.add("is-bare")' in kw
    assert APP_JS.count("if (kwPlan(term, err)) return;") == 2 and "if (kwPlan(p.term, err)) return;" in APP_JS
    assert "if (!kwPlan(term, err)) kwCard(" in APP_JS


def test_the_scores_lose_try_again_for_it():
    r1 = APP_JS[APP_JS.index("async function finishR1(retry) {"):APP_JS.index('id="r1Retry"')]
    assert 'if (sub && body && planReason(err)) { sub.hidden = true; planPut(body, "score", err, "stage"); return; }' in r1
    r2 = APP_JS[APP_JS.index("async function r2Finish(id, opt) {"):APP_JS.index('id="r2Retry"')]
    assert 'if (sub && body && planReason(err)) { sub.hidden = true; planPut(body, "score", err, "stage"); return; }' in r2
    # a later scoring shows its line again
    assert "sub.hidden = false;" in r1 and "sub.hidden = false;" in r2


def test_maud_says_it_for_an_upload_too():
    up = APP_JS[APP_JS.index("async function uploadDoc(file, note) {"):APP_JS.index("function uplSaid(r, mine) {")]
    assert 'chatUsed: !!(r && r.reason === "trial_chat_used")' in up
    assert "if (r && r.chatUsed) { chatUsedBubble(); return; }" in up
    api = APP_JS[APP_JS.index("async function uplApi(path, body) {"):APP_JS.index("function uplRefusal(")]
    assert 'if (r.reason === "trial_chat_used") chatUsedBubble(); else planGate("chat");' in api


def test_the_ideas_cap_says_its_line_once():
    li = APP_JS[APP_JS.index("async function loadIdeas(body) {"):APP_JS.index("async function loadMoreIdeas() {")]
    assert 'grid.innerHTML = capped ? "" :' in li


# --------------------------------------------------------------------------- the words
def test_every_new_string_in_every_language_and_plain():
    assert len(set(PART_KEYS)) >= 18
    for lang in LANGS:
        d = _loc(lang)
        for k in NEW_KEYS:
            v = d.get(k)
            assert v, (lang, k)
            assert not DASH.search(v) and not re.search(r"\d", v), (lang, k, v)
            assert v.count(".") <= 2, (lang, k, v)
    en = _loc("en")
    for k in NEW_KEYS:
        v = en[k].lower()
        assert "used up" not in v and not re.search(r"\bcvs?\b|résumé", v), k
    # the fallbacks in app.js are the English file's words
    for key, text in re.findall(r'T\("((?:plan\.(?:part|keep)|plan\.t(?:rial|est)Covers)[^"]*)", "([^"]+)"\)', APP_JS):
        assert en[key] == text, key
    for key, text in re.findall(r'\["(plan\.(?:part|keep)\.[a-zA-Z]+)", "([^"]+)"', PARTS_BLOCK):
        assert en[key] == text, key
    for key, text in re.findall(r'"(plan\.keep\.[a-zA-Z]+)", "([^"]+)"\]', PARTS_BLOCK):
        assert en[key] == text, key


def test_a_card_alone_on_the_page_sits_in_the_middle():
    # (Kofi, 2026-12-24) never stuck to the top of an empty page
    assert "function planFill(card)" in APP_JS
    assert "if (!IDEAS.ideas.length) planFill(card);" in APP_JS
    css = (ROOT / "ui" / "static" / "styles.css").read_text(encoding="utf-8")
    assert ".plan-fill {" in css and "justify-content: center" in css

"""(2026-12-24, Smarsh on Lever) A Yes/No work-authorization question drawn as two checkboxes reads
as "Question: Yes" / "Question: No" (the engine's checkboxLabel). The plan answers it like the choice
it is: the profile's answer, or the person's saved one, picked among the group's boxes, and only that
box ticked. Never both boxes from the answer's polarity, and the other box is not the person's."""
from __future__ import annotations

from autoapply.fields import FormField
from autoapply.planner import KnownContext, plan_known

Q = "Will you require visa sponsorship now or in the future?✱"
BOXES = [FormField(ref="t0", label=Q + ": Yes", type="checkbox", required=False),
         FormField(ref="t1", label=Q + ": No", type="checkbox", required=False)]


def _wa(now, future):
    return {"countries": {"US": {"status": "F1_OPT", "authorized": "Yes", "sponsor_now": now, "sponsor_future": future}}}


def _plan(**ctx):
    r = plan_known(list(BOXES), KnownContext(**ctx))
    return [(a.ref, a.op, a.value) for a in r.actions], [f.ref for f in r.left]


def test_the_yes_box_alone_is_ticked_when_sponsorship_is_needed():
    assert _plan(work_auth=_wa("Yes", "Yes")) == ([("t0", "check", "Yes")], [])


def test_the_no_box_alone_is_ticked_when_it_is_not():
    assert _plan(work_auth=_wa("No", "No")) == ([("t1", "check", "Yes")], [])


def test_with_nothing_saved_the_question_is_the_persons_once():
    acts, left = _plan(work_auth={})
    assert acts == [] and left == ["t0"]


def test_the_persons_saved_answer_picks_the_box():
    class Lib:
        def lookup(self, q):
            return {"key": "sponsor", "answer": "Yes"} if q == Q else None
    acts, left = _plan(work_auth={}, library=Lib())
    assert acts == [("t0", "check", "Yes")] and left == []


def test_a_second_round_that_reads_the_other_box_alone_never_ticks_it():
    """(live, Smarsh 2026-12-24) the walk ticked Yes, read the page again (the ticked box left out),
    and the lone "Question: No" box was ticked from the answer's polarity: both boxes ticked."""
    r = plan_known([BOXES[1]], KnownContext(work_auth=_wa("Yes", "Yes")))
    assert r.actions == [] and r.left == []
    r = plan_known([BOXES[0]], KnownContext(work_auth=_wa("No", "No")))
    assert r.actions == [] and r.left == []
    r = plan_known([BOXES[0]], KnownContext(work_auth=_wa("Yes", "Yes")))
    assert [(a.ref, a.op) for a in r.actions] == [("t0", "check")]

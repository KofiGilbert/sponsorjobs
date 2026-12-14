"""Walmart (2026-12-13, live): the text-message consent box "By entering your mobile number and
checking the box, you agree to receive ... text messages" got the phone number as its answer. The
box was ticked, the read-back compared the tick with the number, and Maud told the person she had
"picked the wrong choice". A tick box or a radio choice never holds a contact detail."""
from __future__ import annotations

from autoapply.fields import FormField
from autoapply.planner import KnownContext, parse_plan, plan_known

SMS = ("By entering your mobile number and checking the box, you agree to receive multiple automated "
       "text messages about the status of your Walmart job application. Read more")


class _Lib:
    def lookup(self, q):
        return None

    def list(self):
        return []


def test_the_consent_box_is_not_the_phone_question():
    fields = [FormField("p", "Mobile number", "tel", [], True), FormField("c", SMS, "checkbox", [], False)]
    res = plan_known(fields, KnownContext(library=_Lib(), company="Walmart", applicant={"phone": "6302051184"}))
    got = {a.ref: a.source for a in res.actions}
    assert got.get("p") == "phone", got
    assert "c" not in got, got


def test_the_model_cannot_put_a_contact_key_in_a_tick_box():
    fields = [FormField("c", SMS, "checkbox", [], False), FormField("e", "Email", "email", [], True)]
    plan = parse_plan({"actions": [{"ref": "c", "op": "check", "source": "phone"},
                                   {"ref": "e", "op": "fill", "source": "email"}]}, fields)
    assert [(a.ref, a.source) for a in plan] == [("e", "email")]

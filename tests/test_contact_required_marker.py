"""A required marker after a contact label is furniture, not the question (Walmart, 2026-12-14:
"Address Line 1 ( Required )" was not read as the address, so the AI typed the whole address
into line 1)."""
import pytest

from autoapply.planner import contact_key


@pytest.mark.parametrize("label, key", [
    ("Address Line 1 ( Required )", "address"),
    ("Address Line 1 (required)", "address"),
    ("City ( Required )", "city"),
    ("Country (Required)", "country"),
    ("Full name *", "full_name"),
    ("Email Address", "email"),
])
def test_required_marker_does_not_hide_the_contact_key(label, key):
    assert contact_key(label) == key


@pytest.mark.parametrize("label", ["Address Line 2 ( Required )", "Visa sponsorship required", "Required", ""])
def test_not_a_contact_field(label):
    assert contact_key(label) == ""

"""Write tests/bench/profile/payload.json: what the engine's /api/profile/autofill would send the
shell for the bench's test person (tests/bench/profile/profile.json), made by the engine's own
autoapply.history.form_history so the work history and education read exactly as a real fill's.
Run it after the profile or form_history changes:  python tests/bench/make_payload.py"""
from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))

from autoapply.history import form_history  # noqa: E402


def main() -> None:
    prof = json.loads((HERE / "profile" / "profile.json").read_text(encoding="utf-8"))
    ident = prof["identity"]
    first, last = ident["name"].split(" ", 1)
    hist = form_history(prof)
    payload = {
        "ok": True, "loaded": True,
        "fields": {"name": ident["name"], "first_name": first, "last_name": last, "email": ident["email"],
                   "phone": "".join(c for c in ident["phone"] if c.isdigit()), "address": ident["address"],
                   "street": "100 W Example St", "city": "Chicago", "state": "IL", "zip": "60601",
                   "linkedin": ident["linkedin"]},
        "screening": {"work_auth_us": "Yes", "work_authorized": "Yes", "needs_sponsorship": "Yes",
                      "over_18": "Yes", "willing_to_relocate": "Yes"},
        "answers": {},
        "history": hist["history"], "education": hist["education"], "skills": hist["skills"],
        "languages": [{"language": "English", "fluent": True}], "eeo_decline": False, "other_emails": [],
    }
    (HERE / "profile" / "payload.json").write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print("wrote", HERE / "profile" / "payload.json", len(payload["history"]), "jobs", len(payload["education"]), "schools")


if __name__ == "__main__":
    main()

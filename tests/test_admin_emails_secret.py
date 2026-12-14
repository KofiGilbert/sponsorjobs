"""The admin dashboard's allowed e-mails are a Worker secret, never a public var in wrangler.jsonc."""
import json
import re
from pathlib import Path

WRANGLER = Path(__file__).resolve().parents[1] / "worker" / "wrangler.jsonc"


def _jsonc(text: str) -> dict:
    text = re.sub(r"(?m)^\s*//.*$", "", text)          # whole-line comments
    text = re.sub(r",(\s*[}\]])", r"\1", text)          # trailing commas
    return json.loads(text)


def test_admin_emails_not_in_public_vars():
    cfg = _jsonc(WRANGLER.read_text(encoding="utf-8"))
    envs = [cfg] + list((cfg.get("env") or {}).values())
    for e in envs:
        assert "ADMIN_EMAILS" not in (e.get("vars") or {})


def test_no_email_address_in_wrangler_config():
    text = WRANGLER.read_text(encoding="utf-8")
    assert not re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", text)

"""The installed app must hold every module it uses (v0.1.11 and v0.1.12 shipped without html.parser,
so every message to Maud failed, 2026-12-25)."""
from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHIPPED = ("agent", "applicant", "autoapply", "drafting", "intake", "interview", "llm", "orb",
           "packaging", "sourcing", "submit", "tailoring", "ui")


def test_no_import_is_hidden_from_the_packager():
    """PyInstaller cannot see __import__("a.b"): a dotted module named that way is left out."""
    bad = [f"{p.relative_to(ROOT)}: {m.group(0)}" for d in SHIPPED for p in (ROOT / d).rglob("*.py")
           for m in re.finditer(r"""__import__\(\s*["'][\w]+\.[\w.]+["']""", p.read_text(encoding="utf-8"))]
    assert not bad, bad


def test_the_release_build_loads_every_module_before_publishing():
    wf = (ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    assert wf.index("pyinstaller packaging/tailor.spec") < wf.index("--selftest-imports") < wf.index("npx electron-builder")


def test_the_selftest_covers_every_package_and_passes_here():
    sys.path.insert(0, str(ROOT / "packaging"))
    try:
        import launcher
    finally:
        sys.path.pop(0)
    assert set(launcher.OWN_PACKAGES) == set(SHIPPED) - {"packaging"}
    env = {k: v for k, v in os.environ.items() if not k.startswith(("RESUME_AGENT_", "TAILOR_"))}
    r = subprocess.run([sys.executable, str(ROOT / "packaging" / "launcher.py"), "--selftest-imports"],
                       capture_output=True, text=True, env=env, timeout=180)
    assert r.returncode == 0, r.stdout[-3000:] + r.stderr[-2000:]

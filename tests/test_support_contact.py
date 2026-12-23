"""Support contact: support@sponsorjobs.ai is the one public contact address.

The website links only the support inbox (never a personal or company mailbox), the app's
account menu has a "Help" item that opens Maud's small chat in help mode (tests/test_help_in_app.py)
with the address as one small line to copy, and the desktop
shell hands only the support mailto and Gmail compose links to the operating system
(shell-electron/links.js, kept for other features).
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
SUPPORT = "support@sponsorjobs.ai"
PAGES = sorted(SITE.glob("*.html")) + [ROOT / "scripts" / "site_partials" / "footer.html"]
PERSONAL = re.compile(r"kofig@blackorigin\.org|[A-Za-z0-9._%+-]+@gmail\.com", re.I)


@pytest.mark.parametrize("page", PAGES, ids=[p.name for p in PAGES])
def test_site_links_no_personal_address(page: Path):
    html = page.read_text(encoding="utf-8")
    hit = PERSONAL.search(html)
    assert not hit, f"{page.name} shows {hit.group(0)}; use {SUPPORT}"
    for addr in re.findall(r'href="mailto:([^"?]+)', html):
        assert addr == SUPPORT, f"{page.name} links mailto:{addr}"


def test_footer_and_legal_pages_name_support():
    # (2026-12-18) the footer's contact link opens the help page's contact section, which shows the
    # address; a bare mailto opened the visitor's mail app instead of a page (named Contact us, 12-23)
    assert 'href="help.html#more">Contact us<' in (ROOT / "scripts" / "site_partials" / "footer.html").read_text("utf-8")
    help_html = (SITE / "help.html").read_text("utf-8")
    assert 'id="more"' in help_html and f'href="mailto:{SUPPORT}"' in help_html
    for name in ("privacy.html", "terms.html"):
        html = (SITE / name).read_text("utf-8")
        assert f'href="mailto:{SUPPORT}"' in html and "BlackOrigin, Inc." in html, name


def test_app_menu_has_help_item_in_every_locale():
    html = (ROOT / "ui" / "templates" / "index.html").read_text("utf-8")
    menu = html[html.index('id="acctMenu"'):]
    # the account menu's middle group (2026-12-09): My profile, Settings, Language, Help
    group = menu[menu.index('id="menuSettings"'):menu.index('id="menuSignin"')]
    assert 'id="menuHelp"' in group and "acct-menu-sep" not in group.split('id="menuHelp"')[0], "Help sits with Settings"
    js = (ROOT / "ui" / "static" / "app.js").read_text("utf-8")
    # (2026-12-17) Help no longer opens a mail app or Gmail (tests/test_help_in_app.py)
    assert "openSupportMail" not in js and "openSupportGmail" not in js
    for loc in sorted((ROOT / "ui" / "static" / "locales").glob("*.json")):
        d = json.loads(loc.read_text("utf-8"))
        val = d.get("acct.helpItem")                  # the menu item ("Help"); it opens Maud's chat
        assert val and not re.search(r"[—–-]", val) and not re.search(r"\bCV\b", val), loc.name


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_shell_allows_only_the_support_mailto():
    cases = {
        f"mailto:{SUPPORT}": True,
        f"mailto:{SUPPORT}?subject=SponsorJobs%20help&body=%0A%0AApp%20version%3A%200.1.0": True,
        f"mailto:{SUPPORT}?subject=hi": True,
        f"mailto:{SUPPORT}?cc=someone@example.com": False,
        f"mailto:{SUPPORT}?subject=a&subject=b": False,
        f"mailto:{SUPPORT},other@example.com": False,
        f"mailto:{SUPPORT}.evil.com": False,
        "mailto:someone@example.com": False,
        "file:///etc/passwd": False,
        "https://sponsorjobs.ai": False,
        "": False,
    }
    script = (
        "const { isSupportMailto } = require(process.argv[1]);"
        "const cases = JSON.parse(process.argv[2]);"
        "console.log(JSON.stringify(Object.keys(cases).map(u => [u, isSupportMailto(u)])));"
    )
    out = subprocess.run(["node", "-e", script, str(ROOT / "shell-electron" / "links.js"), json.dumps(cases)],
                         capture_output=True, text=True, check=True).stdout
    for url, got in json.loads(out):
        assert got is cases[url], url
    main = (ROOT / "shell-electron" / "main.js").read_text("utf-8")
    assert 'ipcMain.on("support:mail"' in main and "isSupportMailto(url)) shell.openExternal(url)" in main
    # links.js must ship in the installer (packed by build.files; see tests/test_shell_packaging.py).
    import fnmatch
    files = json.loads((ROOT / "shell-electron" / "package.json").read_text("utf-8"))["build"]["files"]
    assert any(fnmatch.fnmatch("links.js", f) for f in files if not f.startswith("!"))


def test_help_opens_maud_not_the_mail_handler():
    """(2026-12-17) Help opens Maud's chat in help mode: no pop-up of its own, no "Open in Gmail" or
    "Use my mail app"; the address is one small line in her chat with Copy (tests/test_help_in_app.py)."""
    html = (ROOT / "ui" / "templates" / "index.html").read_text("utf-8")
    assert 'id="helpModal"' not in html and 'id="helpGmail"' not in html and 'id="helpMailApp"' not in html
    js = (ROOT / "ui" / "static" / "app.js").read_text("utf-8")
    i = js.index('$("#menuHelp")')
    handler = js[i:js.index("\n", i)]
    assert "openHelp" in handler
    assert "navigator.clipboard.writeText(SUPPORT_EMAIL)" in js and 'execCommand("copy")' in js


GMAIL = "https://mail.google.com/mail/?"


@pytest.mark.skipif(not shutil.which("node"), reason="needs node")
def test_shell_allows_only_the_support_gmail_compose():
    to = "to=support%40sponsorjobs.ai"
    cases = {
        f"{GMAIL}view=cm&fs=1&{to}&su=SponsorJobs%20help&body=%0A%0AApp%20version%3A%200.1.0": True,
        f"{GMAIL}view=cm&fs=1&to={SUPPORT}": True,
        f"{GMAIL}view=cm&{to}": True,
        f"{GMAIL}{to}&view=cm&su=hi": True,
        f"{GMAIL}{to}": False,                                     # not the compose view
        f"{GMAIL}view=cm&fs=2&{to}": False,
        f"{GMAIL}view=cm&to=someone%40example.com": False,         # other recipient
        f"{GMAIL}view=cm&to=support%40sponsorjobs.ai%2Cother%40example.com": False,
        f"{GMAIL}view=cm&{to}&{to}": False,                         # repeated
        f"{GMAIL}view=cm&{to}&cc=someone%40example.com": False,     # extra params
        f"{GMAIL}view=cm&{to}&bcc=someone%40example.com": False,
        f"{GMAIL}view=cm&{to}&tf=1": False,
        f"{GMAIL}view=cm&{to}#inbox": False,
        f"https://mail.google.com/mail/u/0/?view=cm&{to}": False,   # other path
        f"https://mail.google.com.evil.com/mail/?view=cm&{to}": False,
        f"https://evil.com/mail/?view=cm&{to}": False,
        f"https://mail.google.com@evil.com/mail/?view=cm&{to}": False,
        f"https://mail.google.com:8443/mail/?view=cm&{to}": False,
        f"http://mail.google.com/mail/?view=cm&{to}": False,
        f"https://accounts.google.com/mail/?view=cm&{to}": False,
        f"mailto:{SUPPORT}": False,
        "": False,
    }
    script = (
        "const { isSupportGmailCompose } = require(process.argv[1]);"
        "const cases = JSON.parse(process.argv[2]);"
        "console.log(JSON.stringify(Object.keys(cases).map(u => [u, isSupportGmailCompose(u)])));"
    )
    out = subprocess.run(["node", "-e", script, str(ROOT / "shell-electron" / "links.js"), json.dumps(cases)],
                         capture_output=True, text=True, check=True).stdout
    for url, got in json.loads(out):
        assert got is cases[url], url
    main = (ROOT / "shell-electron" / "main.js").read_text("utf-8")
    assert 'ipcMain.on("support:gmail"' in main and "isSupportGmailCompose(url)) shell.openExternal(url)" in main
    # Window-open and navigation also send it to the own browser, ahead of the in-app pane.
    assert main.count("isSupportMailto(url) || isSupportGmailCompose(url)") == 2  # (drafts follow on the same lines)
    pre = (ROOT / "shell-electron" / "preload.js").read_text("utf-8")
    assert 'openSupportGmail: (url) => ipcRenderer.send("support:gmail", url)' in pre


def test_shell_opens_tracker_drafts_to_one_address():
    """(2026-12-11) The Tracker's "Draft an email": the person's own mail app (mailto:) or Gmail's
    compose screen, addressed to ONE plain address or none. The person sends it; nothing else opens."""
    cases = {
        "mailto:jane.doe@acme.com?subject=Following%20up&body=Hi%20Jane%2C%0A%0AThanks": True,
        "mailto:?subject=Hi&body=Hello": True,                          # no contact picked
        "mailto:recruiter%40acme.co.uk?subject=Hi": True,
        "mailto:a@b.com,c@d.com?subject=Hi": False,                     # two recipients
        "mailto:a@b.com%2Cc@d.com": False,
        "mailto:a@b.com?cc=c@d.com": False,
        "mailto:a@b.com?bcc=c@d.com": False,
        "mailto:a@b.com?to=c@d.com": False,
        "mailto:a@b.com?subject=a&subject=b": False,
        "mailto:not-an-address": False,
        "mailto:a@b": False,
        "mailto:<a@b.com>": False,
        "file:///etc/passwd": False,
        "": False,
    }
    gm = "https://mail.google.com/mail/?view=cm&fs=1"
    gcases = {
        f"{gm}&to=jane.doe%40acme.com&su=Hi&body=Hello%20there": True,
        f"{gm}&su=Hi&body=Hello": True,                                  # no contact picked
        "https://mail.google.com/mail/?view=cm&to=jane%40acme.com": True,
        f"{gm}&to=a%40b.com%2Cc%40d.com": False,                         # two recipients
        f"{gm}&to=a%40b.com&cc=c%40d.com": False,
        f"{gm}&to=a%40b.com&bcc=c%40d.com": False,
        f"{gm}&to=a%40b.com&to=c%40d.com": False,
        f"{gm}&to=not-an-address": False,
        "https://mail.google.com/mail/?to=a%40b.com": False,              # not the compose view
        "https://mail.google.com/mail/u/0/?view=cm&to=a%40b.com": False,
        "https://mail.google.com.evil.com/mail/?view=cm&to=a%40b.com": False,
        "https://mail.google.com@evil.com/mail/?view=cm&to=a%40b.com": False,
        "http://mail.google.com/mail/?view=cm&to=a%40b.com": False,
        f"{gm}&to=a%40b.com#inbox": False,
    }
    script = (
        "const L = require(process.argv[1]);"
        "const a = JSON.parse(process.argv[2]), b = JSON.parse(process.argv[3]);"
        "console.log(JSON.stringify([Object.keys(a).map(u => [u, L.isDraftMailto(u)]),"
        " Object.keys(b).map(u => [u, L.isDraftGmailCompose(u)])]));"
    )
    out = subprocess.run(["node", "-e", script, str(ROOT / "shell-electron" / "links.js"), json.dumps(cases), json.dumps(gcases)],
                         capture_output=True, text=True, check=True).stdout
    mail, gmail = json.loads(out)
    for url, got in mail:
        assert got is cases[url], url
    for url, got in gmail:
        assert got is gcases[url], url
    main = (ROOT / "shell-electron" / "main.js").read_text("utf-8")
    assert main.count("isDraftMailto(url) || isDraftGmailCompose(url)") == 2
    js = (ROOT / "ui" / "static" / "app.js").read_text("utf-8")
    assert 'id="trkMailGmail" target="_blank"' in js and 'T("tracker.emailGmail", "Open in Gmail")' in js.replace("trkT(", "T(")

"""Files attached in Maud's chat (owner rules, 2026-12-17).

1. Any file may be attached. Maud reads it (text only) and says what it is in one line.
2. When the person said what it is for (words sent with the file), that is done; otherwise she asks,
   with the buttons that fit the kind (intake.doc_safety.CHOICES).
3. Nothing changes the saved profile or a resume until the person confirms a review that lists
   exactly what would be taken, item by item. Additive only: nothing is deleted or overwritten,
   and only their "Save" saves. A file arriving never rebuilds a resume.
4. Every line says exactly what was used, including "I found nothing I can use in it."
5. No pane opens because of an upload (the page decides that; this side never asks for it).
6. PDF, Word (.docx), plain text and images (PNG, JPEG, WebP, read by the app's own OCR). 10 MB
   and 30 pages. The file stays on this computer, in the uploads folder, until the person deletes
   it from the chat.

The guard rails live in intake/doc_safety.py (type from the bytes, child-process parsing, hidden
text, instruction lines, private numbers, the file as DATA for the model). This module is the flow:
receive, identify, act on a choice, build the review, save what was ticked, answer questions about
the file, delete it. It never writes a resume or the profile except in ``save``.

The routes (ui/app.py, /api/uploads...) pass a small ``ctx`` with what this needs from the app:
``llm()`` (the chat's model; may raise), ``saved()`` / ``save(profile, essentials)`` (the saved
profile), ``session()`` (the open resume chat or None), ``gpa()`` / ``save_gpa(text)`` and
``brain(before, after)``.
"""

from __future__ import annotations

import copy
import json
import re
import secrets
import time
from pathlib import Path

from intake import doc_safety as D
from tailoring.linefit import split_terms as _split_terms

ID_RE = re.compile(r"^[a-f0-9]{16}$")
NAME_MAX = 120
MAX_ITEMS = 22               # what one review lists (the chat shows each as a button)
QA_TURNS = 6


# ----------------------------------------------------------------------------- the store
def _dir(root: Path) -> Path:
    d = Path(root) / "chat"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _meta_path(root: Path, uid: str) -> Path:
    return _dir(root) / f"{uid}.json"


def _load(root: Path, uid: str) -> dict | None:
    if not ID_RE.match(str(uid or "")):
        return None
    p = _meta_path(root, uid)
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _store(root: Path, meta: dict) -> None:
    p = _meta_path(root, meta["id"])
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(meta), encoding="utf-8")
    tmp.replace(p)


def _clean_name(name: str) -> str:
    from werkzeug.utils import secure_filename
    n = secure_filename(str(name or "")) or "file"
    return n[-NAME_MAX:]


def public(meta: dict) -> dict:
    """What the page may show about a file: never its text."""
    return {"id": meta["id"], "name": meta.get("name", ""), "size": meta.get("size", 0),
            "kind": meta.get("kind", "other"), "type": meta.get("type", "")}


# ----------------------------------------------------------------------------- receive
def save_stream(root: Path, stream, filename: str) -> tuple[dict, Path]:
    """Write the upload to the uploads folder, refusing it past the size limit WHILE it is read
    (a huge file never lands on disk)."""
    uid = secrets.token_hex(8)
    name = _clean_name(filename)
    dest = _dir(root) / f"{uid}__{name}"
    n = 0
    with open(dest, "wb") as fh:
        while True:
            chunk = stream.read(256 * 1024)
            if not chunk:
                break
            n += len(chunk)
            if n > D.MAX_BYTES:
                fh.close()
                dest.unlink(missing_ok=True)
                raise D.Refused("too_big", limit_mb=D.MAX_BYTES // (1024 * 1024))
            fh.write(chunk)
    return {"id": uid, "name": name, "file": dest.name, "size": n, "at": int(time.time())}, dest


def _stage(ctx, name: str) -> None:
    """Tell the page where the read is ("reading", "filling"), for its progress bar. Only the resume
    import listens (ui/app.py _ImportCtx.stage); a bar that can't be told never stops the read."""
    fn = getattr(ctx, "stage", None)
    if callable(fn):
        try:
            fn(name)
        except Exception:                                # noqa: BLE001 - the read goes on
            pass


def receive(root: Path, stream, filename: str, note: str, lang: str, ctx) -> dict:
    """Read a new file and say what it is. Changes nothing but the uploads folder.
    {ok, upload, said: {kind, line, hidden, instructions, masked, empty, truncated}, choices,
    then: the result of the choice the person's own words named, if any}."""
    note = " ".join(str(note or "").split())[:1000]
    try:
        meta, dest = save_stream(root, stream, filename)
    except D.Refused as r:
        return {"ok": False, "refused": r.code, **r.info, "name": _clean_name(filename)}
    try:
        info = D.read_file(dest)
    except D.Refused as r:
        dest.unlink(missing_ok=True)                 # nothing usable: nothing kept
        return {"ok": False, "refused": r.code, **r.info, "name": meta["name"]}
    meta.update({k: info[k] for k in ("type", "text", "hidden", "instructions", "masked", "pages",
                                      "links", "truncated", "ocr")})
    meta["qa"] = []
    empty = not info["text"].strip()
    kind, line, what = "other", "", ""
    if not empty:
        _stage(ctx, "reading")
        kind, line, what = _identify(info["text"], meta["id"], note, lang, ctx)
    meta.update({"kind": kind, "what": what, "line": line, "state": "asked"})
    _store(root, meta)
    out = {"ok": True, "upload": public(meta),
           "said": {"kind": kind, "line": line, "what": what, "hidden": info["hidden"],
                    "instructions": info["instructions"], "masked": info["masked"], "empty": empty,
                    "truncated": info["truncated"]},
           "choices": [] if empty else _choices(kind, ctx)}
    choice = D.intent_of(note, kind) if not empty else ""
    # (2026-12-20, Kofi: "you asked me for a resume, i uploaded it now you are asking stupid
    # question underneath") Maud's opening asked a new person for their resume: the resume that
    # comes next IS the answer, so it goes straight to this job's review (still nothing saved
    # until they press Save), never "What would you like me to do with it?".
    if not choice and not empty and kind == "resume" and _asked_for_resume(ctx.session()):
        choice = "job"
    if choice and choice in out["choices"]:
        out["then"] = act(root, meta["id"], choice, ctx, question=note if choice == "ask" else "", lang=lang)
        out["choices"] = []
    return out


_URL = re.compile(r"(https?://|www\.)\S+|\b\S+\.(com|org|net|io|ai|co)\b\S*", re.I)


def _asked_for_resume(s) -> bool:
    """The open resume chat is a new person's, still waiting for their background: Maud's opening
    asked them to upload a resume and no job or school is on file yet."""
    if s is None or getattr(s, "returning", False) or not isinstance(getattr(s, "essentials", None), dict):
        return False
    e = s.essentials
    return not (e.get("experience") or e.get("education"))


def _identify(text: str, uid: str, note: str, lang: str, ctx) -> tuple[str, str, str]:
    """(kind, Maud's one line, what). The model reads the file as DATA with no tools; its kind
    is kept only when it is one we know, and its line only when it is one plain sentence."""
    kind, line, what = D.classify(text), "", ""
    try:
        llm = ctx.llm()
        got = llm.read_document(D.as_data(text, uid, limit=8000), note, lang) or {}
    except Exception:                                    # noqa: BLE001 - the code's own reading stands
        got = {}
    k = str(got.get("kind") or "").strip().lower()
    if k in D.KINDS:
        kind = k
    line = " ".join(str(got.get("line") or "").split())
    what = " ".join(str(got.get("what") or "").split())[:60]
    if not line or len(line) > 160 or _URL.search(line) or line.count(".") > 2 or "<" in line:
        line = ""
    if _URL.search(what) or "<" in what:
        what = ""
    return kind, line, what


def _choices(kind: str, ctx) -> list[str]:
    out = list(D.CHOICES.get(kind, ["ask"]))
    if "job" in out and ctx.session() is None:
        out.remove("job")                                # "this job's resume" needs one open
    return out


# ----------------------------------------------------------------------------- act
def act(root: Path, uid: str, choice: str, ctx, question: str = "", lang: str = "en") -> dict:
    """The person's choice for a file. Builds a review (nothing saved), starts the Q&A, or hands
    the posting's text back for a tailoring the person asked for."""
    meta = _load(root, uid)
    if meta is None:
        return {"ok": False, "gone": True}
    if not choice:                         # typed words instead of a button: what they name, else a question
        choice = D.intent_of(question, meta.get("kind", "other")) or "ask"
        if choice == "job" and ctx.session() is None:
            choice = "ask"
        if choice != "ask":
            question = ""
    if choice not in D.CHOICES.get(meta.get("kind", "other"), ["ask"]):
        return {"ok": False, "error": "not_for_this_file"}
    meta["choice"] = choice
    if choice == "ask":
        meta["state"] = "ask"
        _store(root, meta)
        if question:
            return {"ok": True, "choice": "ask", **ask(root, uid, question, lang, ctx)}
        return {"ok": True, "choice": "ask"}
    if choice == "tailor":
        meta["state"] = "done"
        _store(root, meta)
        return {"ok": True, "choice": "tailor", "jd": meta.get("text", "")[:20000]}
    if choice == "job" and ctx.session() is None:
        return {"ok": False, "error": "no_resume_open"}
    try:
        review = _review(root, meta, choice, ctx)
    except Exception as exc:                             # noqa: BLE001 - say it, change nothing
        return {"ok": False, "error": "model", "reason": getattr(exc, "reason", ""), "message": str(exc)[:200]}
    return {"ok": True, "choice": choice, "review": review}


def _review(root: Path, meta: dict, choice: str, ctx) -> dict:
    """Build and keep the review for ``choice`` (nothing saved). A model failure raises."""
    items, already = _review_items(meta, choice, ctx)
    meta["choice"] = choice
    meta["review"] = {"choice": choice, "items": items}
    meta["state"] = "review"
    _store(root, meta)
    return {"target": "job" if choice == "job" else "profile",
            "items": [_pub_item(it) for it in items], "already": already[:12], "empty": not items}


def _pub_item(it: dict) -> dict:
    out = {"id": it["id"], "field": it["field"], "label": it["label"]}
    if it["field"] == "identity":
        out["key"] = it["data"].get("key", "")       # the onboarding's check screen fills its fields
        out["value"] = it["data"].get("value", "")
    return out


def _review_items(meta: dict, choice: str, ctx) -> tuple[list, list]:
    text = meta.get("text", "")
    doc = D.as_data(text, meta["id"])
    if choice in ("profile", "job"):
        parsed = ctx.llm().extract_profile_from_doc(doc) or {}
        have = _have_from_session(ctx.session()) if choice == "job" else _have_from_saved(ctx.saved())
        return _resume_items(parsed, text, meta.get("links") or [], have)
    if choice == "courses":
        got = ctx.llm().read_transcript(doc) or {}
        return _transcript_items(got, text, ctx)
    if choice == "credential":
        return _credential_items(text, ctx)
    if choice == "project":
        parsed = ctx.llm().extract_profile_from_doc(doc) or {}
        have = _have_from_saved(ctx.saved())
        items, already = _resume_items({"projects": parsed.get("projects") or []}, text, [], have)
        return items, already
    return [], []


def _k(*parts) -> str:
    return " ".join(D._norm(p) for p in parts if str(p or "").strip())


def _have_from_saved(saved: dict | None) -> dict:
    saved = saved or {}
    prof, ess = saved.get("profile") or {}, saved.get("essentials") or {}
    roles = set()
    for e in prof.get("experience") or []:
        if not isinstance(e, dict):
            continue
        for r in (e.get("roles") if isinstance(e.get("roles"), list) else [e]):
            if isinstance(r, dict):
                roles.add(_k(e.get("org") or e.get("company"), r.get("title")))
    skills = set()
    for v in (prof.get("skills") or {}).values():
        skills |= {D._norm(t) for t in _split_terms(v) if t.strip()}
    skills |= {D._norm(t) for t in ess.get("skills_input") or []}
    return {"identity": dict(prof.get("identity") or {}), "roles": roles,
            "schools": {_k(d.get("school")) for d in prof.get("education") or [] if isinstance(d, dict)},
            "projects": {_k(p.get("title") or p.get("org")) for p in prof.get("projects") or [] if isinstance(p, dict)},
            "skills": skills,
            "certs": {D._norm(c) for c in ess.get("certifications") or []}}


def _have_from_session(s) -> dict:
    e = getattr(s, "essentials", None) or {}
    return {"identity": dict(e.get("identity") or {}),
            "roles": {_k(j.get("org"), j.get("title")) for j in e.get("experience") or [] if isinstance(j, dict)},
            "schools": {_k(d.get("school")) for d in e.get("education") or [] if isinstance(d, dict)},
            "projects": {_k(p.get("org") or p.get("title")) for p in e.get("projects") or [] if isinstance(p, dict)},
            "skills": {D._norm(t) for t in e.get("skills_input") or []},
            "certs": {D._norm(c) for c in e.get("certifications") or []}}


_ID_LABEL = {"name": "Name", "email": "Email", "phone": "Phone", "address": "Address",
             "linkedin": "LinkedIn", "github": "GitHub", "blog": "Website"}


def _resume_items(parsed: dict, text: str, links: list, have: dict) -> tuple[list, list]:
    """The review: each thing the file shows that is not in the profile yet, and the names of what
    is already there. Every value must be in the file's VISIBLE text (or a visible link): what the
    model adds on its own, or read from hidden text, never reaches the review."""
    items, already = [], []
    urls = {str(lk.get("url") or "") for lk in links}
    n = 0

    def add(field, label, data):
        nonlocal n
        if len(items) < MAX_ITEMS:
            n += 1
            items.append({"id": f"i{n}", "field": field, "label": label[:140], "data": data})

    ident = dict(parsed.get("identity")) if isinstance(parsed.get("identity"), dict) else {}
    if links:
        # a PDF's LinkedIn or GitHub address sits behind visible anchor text ("LinkedIn"): the
        # link itself, read from the file on this computer, never the model's guess
        from intake.links import resume_links
        for key, url in (resume_links(links).get("identity") or {}).items():
            if key in ("linkedin", "github") and url in urls and not str(ident.get(key) or "").strip():
                ident[key] = url
    for key in ("name", "email", "phone", "address", "linkedin", "github", "blog"):
        val = " ".join(str(ident.get(key) or "").split())
        if not val:
            continue
        seen = D.in_text(val, text) or (key in ("linkedin", "github", "blog") and val in urls)
        if not seen:
            continue
        if str(have["identity"].get(key) or "").strip():
            continue                                      # never overwritten
        add("identity", f"{_ID_LABEL[key]}: {val}", {"key": key, "value": val})
    for e in parsed.get("experience") or []:
        if not isinstance(e, dict):
            continue
        org = " ".join(str(e.get("org") or e.get("company") or "").split())
        roles = e.get("roles") if isinstance(e.get("roles"), list) else [e]
        for r in roles:
            if not isinstance(r, dict):
                continue
            title = " ".join(str(r.get("title") or "").split())
            if not (org and title and D.in_text(org, text) and D.in_text(title, text)):
                continue
            label = f"{title}, {org}" + (f" ({r.get('dates')})" if str(r.get("dates") or "").strip() else "")
            if _k(org, title) in have["roles"]:
                already.append(f"{title}, {org}")
                continue
            bullets = [b for b in (r.get("bullets") or []) if isinstance(b, str) and D.in_text(b, text)]
            dates = str(r.get("dates") or "") if D.in_text(str(r.get("dates") or ""), text) else ""
            add("experience", label, {"org": org, "location": str(e.get("location") or "") if D.in_text(
                str(e.get("location") or ""), text) else "", "title": title, "dates": dates, "bullets": bullets[:8]})
    for d in parsed.get("education") or []:
        if not isinstance(d, dict):
            continue
        school = " ".join(str(d.get("school") or "").split())
        if not (school and D.in_text(school, text)):
            continue
        degree = str(d.get("degree") or "") if D.in_text(str(d.get("degree") or ""), text) else ""
        label = ", ".join(x for x in (degree, school) if x)
        if _k(school) in have["schools"]:
            already.append(label)
            continue
        add("education", label, {"school": school, "degree": degree,
                                 "date": str(d.get("date") or "") if D.in_text(str(d.get("date") or ""), text) else "",
                                 "location": "", "courses": ""})
    for p in parsed.get("projects") or []:
        if not isinstance(p, dict):
            continue
        title = " ".join(str(p.get("title") or p.get("org") or "").split())
        if not (title and D.in_text(title, text)):
            continue
        if _k(title) in have["projects"]:
            already.append(title)
            continue
        link = str(p.get("link") or "")
        add("projects", title, {"title": title, "tools": str(p.get("tools") or "") if D.in_text(str(p.get("tools") or ""), text) else "",
                                "dates": str(p.get("dates") or "") if D.in_text(str(p.get("dates") or ""), text) else "",
                                "link": link if link in urls else "",
                                "bullets": [b for b in (p.get("bullets") or []) if isinstance(b, str) and D.in_text(b, text)][:4]})
    terms = []
    sk = parsed.get("skills")
    for v in (sk.values() if isinstance(sk, dict) else sk if isinstance(sk, list) else []):
        terms += _split_terms(v)          # "Python (pandas, NumPy)" stays one skill
    for t in dict.fromkeys(terms):
        if len(t) > 60 or not D.in_text(t, text):
            continue
        if D._norm(t) in have["skills"]:
            continue
        add("skills", t, {"term": t})
    return items, list(dict.fromkeys(already))


def _transcript_items(got: dict, text: str, ctx) -> tuple[list, list]:
    items, already = [], []
    gpa = str(got.get("gpa") or "").strip()
    if gpa and re.fullmatch(r"[0-4](\.\d{1,2})?", gpa) and D.in_text(gpa, text):
        if ctx.gpa():
            already.append(f"GPA {ctx.gpa()}")
        else:
            items.append({"id": "i1", "field": "gpa", "label": f"GPA {gpa}", "data": {"gpa": gpa}})
    saved = ctx.saved() or {}
    edu = [d for d in (saved.get("profile") or {}).get("education") or [] if isinstance(d, dict)]
    have = set()
    for d in edu:
        have |= {D._norm(c) for c in str(d.get("courses") or "").split(",") if c.strip()}
    school = str(got.get("school") or "")
    n = len(items)
    for c in dict.fromkeys(" ".join(str(c).split()) for c in got.get("courses") or [] if str(c).strip()):
        if len(c) > 80 or not D.in_text(c, text):
            continue
        if D._norm(c) in have:
            already.append(c)
            continue
        if len(items) >= MAX_ITEMS:
            break
        n += 1
        items.append({"id": f"i{n}", "field": "courses", "label": c, "data": {"course": c, "school": school}})
    return items, already


def _credential_items(text: str, ctx) -> tuple[list, list]:
    from ui.session import _certificate_name
    name = _certificate_name(text, "")
    if not name or not D.in_text(name, text):
        return [], []
    have = _have_from_saved(ctx.saved())["certs"]
    if D._norm(name) in have:
        return [], [name]
    return [{"id": "i1", "field": "certifications", "label": name, "data": {"name": name}}], []


# ----------------------------------------------------------------------------- "Add your resume"
# (2026-12-17, the owner extended the rules above to every resume import: the Add resume buttons,
# the onboarding's resume step, My profile's upload.) The same reading and guard rails, with no
# "what is it for" question: the button already says. A file that is clearly not a resume is said
# in one line, with the action that fits it (if any), "Use it anyway" or "Cancel"; nothing is ever
# imported silently. A resume goes straight to the same review, and only Save saves.
OFFERS = ("courses", "credential", "project", "tailor")


def profile_empty(saved: dict | None) -> bool:
    """Nothing saved yet: no contact details, roles, schools, projects or skills."""
    prof = (saved or {}).get("profile") or {}
    ident = prof.get("identity") if isinstance(prof.get("identity"), dict) else {}
    if any(str(v or "").strip() for v in ident.values()):
        return False
    if any(prof.get(k) for k in ("experience", "education", "projects")):
        return False
    sk = prof.get("skills")
    return not (isinstance(sk, dict) and any(str(v or "").strip() for v in sk.values()))


def import_resume(root: Path, stream, filename: str, lang: str, ctx) -> dict:
    """A file from an "Add your resume" button. {ok, upload, said, first, review} for a resume
    (``first``: nothing is saved yet), {ok, upload, said, not_resume, offer} for anything else,
    or a refusal like ``receive``. Saves nothing; a model failure building the review raises."""
    out = receive(root, stream, filename, "", lang, ctx)
    if not out.get("ok"):
        return out
    out.pop("choices", None)
    out.pop("then", None)
    up, said = out["upload"], out["said"]
    out["first"] = profile_empty(ctx.saved())
    if said["empty"]:
        remove(root, up["id"])                        # nothing usable: nothing kept
        out["review"] = {"target": "profile", "items": [], "already": [], "empty": True}
        return out
    if said["kind"] != "resume":
        out["not_resume"] = True
        out["offer"] = next((c for c in D.CHOICES.get(said["kind"], []) if c in OFFERS), "")
        return out
    _stage(ctx, "filling")
    out["review"] = _review(root, _load(root, up["id"]), "profile", ctx)
    return out


def import_act(root: Path, uid: str, choice: str, ctx) -> dict:
    """The person's answer to "this is not a resume": "profile" (Use it anyway) builds the resume
    review all the same; the action that fits the file builds its review, or hands back a
    posting's text to tailor. Saves nothing; a model failure raises."""
    meta = _load(root, uid)
    if meta is None:
        return {"ok": False, "gone": True}
    kind = meta.get("kind", "other")
    if choice != "profile" and not (choice in OFFERS and choice in D.CHOICES.get(kind, [])):
        return {"ok": False, "error": "not_for_this_file"}
    if choice == "tailor":
        meta["choice"], meta["state"] = "tailor", "done"
        _store(root, meta)
        return {"ok": True, "choice": "tailor", "jd": meta.get("text", "")[:20000]}
    return {"ok": True, "choice": choice, "first": profile_empty(ctx.saved()),
            "review": _review(root, meta, choice, ctx)}


# ----------------------------------------------------------------------------- save
def save(root: Path, uid: str, keep: list, ctx) -> dict:
    """Save the ticked items of a file's review. Additive: a blank contact field is filled, new
    entries and skills are added, nothing is removed or written over. {ok, saved: [labels],
    target, state?: the open resume's state after a "this job" save}."""
    meta = _load(root, uid)
    if meta is None:
        return {"ok": False, "gone": True}
    rev = meta.get("review") or {}
    keep = {str(k) for k in keep or []}
    chosen = [it for it in rev.get("items") or [] if it["id"] in keep]
    if not chosen:
        return {"ok": False, "error": "nothing_picked"}
    choice = rev.get("choice")
    if choice == "job":
        s = ctx.session()
        if s is None:
            return {"ok": False, "error": "no_resume_open"}
        st = s.add_from_upload(chosen, meta.get("name", ""))
        _done(root, meta)
        return {"ok": True, "target": "job", "saved": [it["label"] for it in chosen], "state": st}
    saved = ctx.saved() or {}
    profile = copy.deepcopy(saved.get("profile") or {})
    before = copy.deepcopy(profile)
    ess = copy.deepcopy(saved.get("essentials") or {})
    used = []
    for it in chosen:
        if _apply(profile, ess, it, ctx):
            used.append(it["label"])
    if used:
        ctx.save(profile, ess)
        ctx.brain(before, profile)
    _done(root, meta)
    return {"ok": True, "target": "profile", "saved": used}


def _done(root: Path, meta: dict) -> None:
    meta["state"] = "done"
    meta.pop("review", None)
    _store(root, meta)


def _apply(profile: dict, ess: dict, it: dict, ctx) -> bool:
    f, d = it["field"], it["data"]
    if f == "identity":
        ident = profile.setdefault("identity", {})
        if str(ident.get(d["key"]) or "").strip():
            return False
        ident[d["key"]] = d["value"]
        ei = ess.setdefault("identity", {})
        if not str(ei.get(d["key"]) or "").strip():
            ei[d["key"]] = d["value"]
        return True
    if f == "experience":
        exp = profile.setdefault("experience", [])
        role = {"title": d["title"], "dates": d["dates"], "bullets": list(d["bullets"])}
        org = next((e for e in exp if isinstance(e, dict) and D._norm(e.get("org") or e.get("company")) == D._norm(d["org"])), None)
        if org is not None and isinstance(org.get("roles"), list):
            org["roles"].append(role)
        else:
            exp.append({"org": d["org"], "location": d["location"], "roles": [role]})
        ess.setdefault("experience", []).append({"org": d["org"], "location": d["location"], **role})
        return True
    if f == "education":
        profile.setdefault("education", []).append(dict(d))
        ess.setdefault("education", []).append(dict(d))
        return True
    if f == "projects":
        profile.setdefault("projects", []).append({**d, "location": d.get("tools") or "Personal Project"})
        return True
    if f == "skills":
        sk = profile.setdefault("skills", {})
        if not isinstance(sk, dict):
            sk = profile["skills"] = {}
        label = next(reversed(sk), "Skills") if sk else "Skills"
        from tailoring.linefit import split_terms
        cur = split_terms(sk.get(label) or "")
        sk[label] = ", ".join(cur + [d["term"]])
        si = ess.setdefault("skills_input", [])
        if D._norm(d["term"]) not in {D._norm(x) for x in si}:
            si.append(d["term"])
        return True
    if f == "certifications":
        certs = ess.setdefault("certifications", [])
        if D._norm(d["name"]) in {D._norm(c) for c in certs}:
            return False
        certs.append(d["name"])
        return True
    if f == "gpa":
        if ctx.gpa():
            return False
        ctx.save_gpa(d["gpa"])
        return True
    if f == "courses":
        edu = [x for x in profile.setdefault("education", []) if isinstance(x, dict)]
        if not edu:
            return False
        school = D._norm(d.get("school"))
        tgt = next((x for x in edu if school and (D._norm(x.get("school")) in school or school in D._norm(x.get("school")))), edu[0])
        cur = [c.strip() for c in str(tgt.get("courses") or "").split(",") if c.strip()]
        if D._norm(d["course"]) in {D._norm(c) for c in cur}:
            return False
        tgt["courses"] = ", ".join(cur + [d["course"]])
        for x in ess.get("education") or []:
            if isinstance(x, dict) and D._norm(x.get("school")) == D._norm(tgt.get("school")):
                x["courses"] = tgt["courses"]
        return True
    return False


# ----------------------------------------------------------------------------- questions
def ask(root: Path, uid: str, question: str, lang: str, ctx) -> dict:
    """Answer a question about the file from the file alone. No tools, no actions, no links; the
    answer and the question stay on this computer (never in the support hand-off)."""
    meta = _load(root, uid)
    if meta is None:
        return {"ok": False, "gone": True}
    q = " ".join(str(question or "").split())[:1500]
    if not q:
        return {"ok": False, "error": "empty"}
    try:
        text = ctx.llm().ask_document(D.as_data(meta.get("text", ""), uid), q, meta.get("qa") or [], lang)
    except Exception as exc:                             # noqa: BLE001
        return {"ok": False, "error": "model", "reason": getattr(exc, "reason", ""), "message": str(exc)[:200]}
    text = _URL.sub("", str(text or "")).strip()[:1500]
    meta["qa"] = ((meta.get("qa") or []) + [{"role": "user", "content": q}, {"role": "agent", "content": text}])[-2 * QA_TURNS:]
    meta["state"] = "ask"
    _store(root, meta)
    return {"ok": True, "text": text}


# ----------------------------------------------------------------------------- delete
def remove(root: Path, uid: str) -> dict:
    """Delete the file and what was kept about it, from this computer."""
    meta = _load(root, uid)
    if meta is None:
        return {"ok": True, "deleted": False}
    f = _dir(root) / str(meta.get("file") or "")
    if f.parent == _dir(root) and f.name.startswith(uid + "__"):
        f.unlink(missing_ok=True)
    _meta_path(root, uid).unlink(missing_ok=True)
    return {"ok": True, "deleted": True}

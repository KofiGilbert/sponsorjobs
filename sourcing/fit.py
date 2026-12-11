"""How well a role fits the person's saved profile: the one number the Jobs list, the job page,
Home and the Tracker show ("82% match"), and the title words it leans on when an ad names few
skills. Moved here from the Telegram alerts (notify/alerts.py) on 2026-12-11, unchanged, when
Telegram was removed: job matching never depended on Telegram."""

from __future__ import annotations

import re

_STOP = frozenset("""a an and the of for in at to with on or i ii iii iv
senior sr jr junior lead staff principal associate intern internship new grad
remote hybrid onsite us usa full time part contract temporary level entry mid""".split())


def _tokens(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9+#]+", (text or "").lower())
            if len(t) > 1 and t not in _STOP]



def profile_titles(profile: dict) -> list[str]:
    """The person's own role titles (every role at every employer, project titles, and any
    target titles), for title similarity."""
    titles = []
    for org in (profile or {}).get("experience") or []:
        for role in (org or {}).get("roles") or []:
            titles.append((role or {}).get("title") or "")
        if (org or {}).get("title"):
            titles.append(org.get("title"))
    for p in (profile or {}).get("projects") or []:
        titles.append((p or {}).get("title") or "")
    for t in (profile or {}).get("target_titles") or []:
        titles.append(str(t))
    return [t for t in titles if t]


def profile_targets(profile: dict) -> dict:
    """The cheap pre-score's view of the profile: role-title words and skill words."""
    titles, skills = profile_titles(profile), []
    sk = (profile or {}).get("skills") or {}
    if isinstance(sk, dict):
        for v in sk.values():
            skills.extend(v if isinstance(v, list) else str(v).split(","))
    elif isinstance(sk, list):
        skills.extend(str(s) for s in sk)
    return {"title_words": set(_tokens(" ".join(titles))),
            "skill_words": {w for s in skills for w in _tokens(s)}}


def prescore(row: dict, targets: dict) -> int:
    """0..100 from the job TITLE alone vs the profile's role titles and skills. Cheap: no JD."""
    words = set(_tokens(row.get("title") or ""))
    if not words:
        return 0
    tw, sw = targets.get("title_words") or set(), targets.get("skill_words") or set()
    hit = len(words & tw) + 0.5 * len((words - tw) & sw)
    return int(round(100 * min(1.0, hit / max(1, len(words)))))


# Below this many skills named in the ad, keyword coverage alone is too thin to trust: an ad that
# names two skills the person happens to have scored 100% for a "Cybersecurity Architect" on a
# product/AI profile. A thin ad leans on title similarity instead (see match_percent).
THIN_JD_SKILLS = 8
# Below this many skills the ad does not name enough to score at all: each skill would move the
# number by 20 points or more, so one lucky term reads as a 100% fit (a hotel "Assistant F&B
# Manager" ad naming only "Forecasting" did; so did a "Research Assistant I" ad naming only
# "Reporting"). Such an ad shows no percent ("Not enough in the ad to score") and is never picked
# on its score. 5, not THIN_JD_SKILLS: in a sample of 800 feed ads about a third named fewer than
# 5 skills and well over half fewer than 8, so 8 would leave most roles unscored, while 5..7
# still blend toward title fit (below).
MIN_SCORED_SKILLS = 5
# Must-haves weigh most only when the "required" part of the ad names at least this many skills.
# A required section that names one skill (a data scientist ad listed 14 skills, one of them under
# "Minimum qualifications") let that single miss take 60% of the score and read 5%.
MIN_REQUIRED_SKILLS = 3
# Bumped whenever match_percent changes, so a fit stored on an application under an older rule
# is worked out again on read (ui/app.py _record_fit) instead of shown as it was.
FIT_RULE = 2

_SENIOR_TITLE = re.compile(r"\b(senior|sr|staff|principal|lead|director|head|architect|vp|chief)\b", re.I)


def title_fit(title: str, targets: dict, profile_titles: list[str] | None = None) -> float | None:
    """0..1: how close this role's TITLE is to the person's own role titles (the cheap prescore),
    lowered when the role is senior and none of their titles is. None when the profile names no
    titles, so a missing signal is never read as a mismatch."""
    if not (targets or {}).get("title_words"):
        return None
    fit = prescore({"title": title or ""}, targets) / 100.0
    if _SENIOR_TITLE.search(title or "") and not any(
            _SENIOR_TITLE.search(t or "") for t in (profile_titles or [])):
        fit *= 0.75
    return round(fit, 3)


def match_percent(match: dict | None) -> int | None:
    """One honest number from ui/app.py's _job_match: the share of the skills the ad names that
    the person's saved profile shows, with must-haves weighing most (60%) when the ad's required
    part names at least MIN_REQUIRED_SKILLS of them. None when the ad names fewer than
    MIN_SCORED_SKILLS skills (too thin to judge). With 5 to 7 skills the score blends toward the
    title fit and can only go down from the skill share; with a rich ad the title only trims it
    a little. It is the person's fit for the job, not how many of the ad's words made it onto
    the one-page resume (that is "Keywords" in the editor)."""
    if not match:
        return None
    total = int(match.get("total") or 0)
    if total < MIN_SCORED_SKILLS:
        return None                      # too thin to judge: see too_thin_to_score
    ratio = float(match.get("ratio") or 0.0)
    req_total = int(match.get("required_total") or 0)
    req = (int(match.get("required_covered") or 0) / req_total) if req_total >= MIN_REQUIRED_SKILLS else ratio
    base = 0.6 * req + 0.4 * ratio
    tf = match.get("title_fit")
    if tf is None:
        if 0 < total < THIN_JD_SKILLS:
            base = min(base, 1.0 - 0.05 * (THIN_JD_SKILLS - total))
        return int(round(100 * base))
    tf = max(0.0, min(1.0, float(tf)))
    if total >= THIN_JD_SKILLS:
        score = base * (0.8 + 0.2 * tf)
    else:
        conf = total / THIN_JD_SKILLS
        score = conf * base + (1 - conf) * min(base, tf)
    return int(round(100 * score))


def too_thin_to_score(match: dict | None) -> bool:
    """The ad names some skills, but too few to score (MIN_SCORED_SKILLS): the page says "Not
    enough in the ad to score" instead of a percent."""
    return bool(match) and 0 < int(match.get("total") or 0) < MIN_SCORED_SKILLS

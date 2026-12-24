#!/usr/bin/env python3
"""One row of the job feed's run history (`feed_run`, worker/migrations-search/0003_feed_run.sql)
for the admin dashboard, written at the end of every `feed` workflow run (2026-12-24).

Runs as the last step of the build-and-upload job with `if: always()`, so a run the guard refused or
a step that failed is recorded too, with what is known: the build's health report
(scripts/build_feed.py --health-out), the guard's result (scripts/feed_state.py guard --result-out)
and every step's outcome (the workflow passes `toJSON(steps)`). It writes through the same D1 HTTP
API and token as the search loader and the Cloudflare usage snapshot (scripts/load_search_index.D1,
scripts/cf_usage_snapshot.py). Nothing here can fail the run: an error is a warning.

    python scripts/feed_run_record.py --health .state/health.json --guard .state/guard.json \\
        --steps "$STEPS_JSON" --run-id 51568175144 --attempt 1
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

COLUMNS = ("run_id", "attempt", "started_at", "finished_at", "result", "published", "built_total",
           "built_sponsor", "published_total", "published_sponsor", "previous_total", "previous_sponsor",
           "inflow", "inflow_db", "outflow", "outflow_aged", "outflow_not_listed", "outflow_unexplained",
           "pruned_stale", "pruned_unlisted", "held_rows", "sources", "funnel", "newest_at",
           "fresh_7d_pct", "median_age_days", "guard_result", "guard_message", "override_reason",
           "failed_step", "run_url")

# The steps (by id in .github/workflows/feed.yml) in the order they run, in plain words.
STEPS = (("restore", "Restore the crawl state"), ("build", "Merge and build the feed"),
         ("guard", "Check the feed did not shrink"), ("save", "Save the crawl state"),
         ("sponsors", "Build the sponsor index"), ("upload", "Upload to R2"),
         ("pages", "Package for GitHub Pages"))
PUBLISH_STEPS = ("upload", "pages")


def _load(path) -> dict | None:
    try:
        d = json.loads(Path(path).read_text()) if path else None
    except (OSError, ValueError):
        return None
    return d if isinstance(d, dict) else None


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def row(*, run_id: str, attempt: int, health: dict | None, guard: dict | None, steps: dict | None,
        started_at: str | None, reason: str = "", run_url: str = "", now: datetime | None = None) -> dict:
    """The feed_run row for one run, from whatever the run left behind."""
    steps = steps or {}
    outcome = {k: str((steps.get(k) or {}).get("outcome") or "") for k, _ in STEPS}
    failed = next((label for k, label in STEPS if outcome[k] == "failure"), None)
    g = (guard or {}).get("result")
    published = any(outcome[k] == "success" for k in PUBLISH_STEPS) and g != "block" and failed is None
    if g == "block":
        result = "refused"
    elif not published:
        result = "failed"
        failed = failed or ("The run stopped before publishing" if health else "The build did not finish")
    elif g == "override":
        result = "override"
    elif g == "warn":
        result = "warn"
    else:
        result = "published"
    h = health or {}
    t = (now or datetime.now(timezone.utc)).strftime("%Y-%m-%dT%H:%M:%SZ")
    out = {
        "run_id": str(run_id), "attempt": int(attempt or 1), "started_at": started_at, "finished_at": t,
        "result": result, "published": 1 if published else 0,
        "guard_result": g, "guard_message": ((guard or {}).get("message") or "")[:1000] or None,
        "override_reason": (reason or (guard or {}).get("reason") or "")[:500] or None if g == "override" else None,
        "failed_step": failed if result in ("failed",) else None, "run_url": run_url or None,
    }
    for k in ("built_total", "built_sponsor", "previous_total", "previous_sponsor", "inflow", "inflow_db",
              "outflow", "outflow_aged", "outflow_not_listed", "outflow_unexplained", "pruned_stale",
              "pruned_unlisted", "held_rows", "fresh_7d_pct", "median_age_days"):
        out[k] = _num(h.get(k))
    # What actually went out: the written manifest's counts (the guard step judged those).
    out["published_total"] = _num(h.get("manifest_count")) if h.get("manifest_count") is not None else _num(h.get("published_total"))
    out["published_sponsor"] = (_num(h.get("manifest_sponsor_count")) if h.get("manifest_sponsor_count") is not None
                                else _num(h.get("published_sponsor")))
    out["newest_at"] = h.get("newest_at") if isinstance(h.get("newest_at"), str) else None
    if isinstance(h.get("sources"), dict):
        keep = ("prev", "prev_sponsor", "built", "built_sponsor", "published", "published_sponsor", "added",
                "removed", "aged_out", "not_listed", "unexplained", "status", "note")
        out["sources"] = json.dumps({n: {k: s.get(k) for k in keep if k in s} for n, s in sorted(h["sources"].items())},
                                    separators=(",", ":"))
    else:
        out["sources"] = None
    out["funnel"] = json.dumps(h["funnel"], separators=(",", ":"), sort_keys=True) if isinstance(h.get("funnel"), dict) else None
    return out


def _lit(v) -> str:
    if isinstance(v, float):
        return repr(v)
    from scripts.load_search_index import lit
    return lit(v)


def upsert_statement(values: dict) -> str:
    cols = [c for c in COLUMNS if c in values]
    sets = ", ".join(f"{c} = excluded.{c}" for c in cols if c not in ("run_id", "attempt"))
    return (f"INSERT INTO feed_run ({', '.join(cols)}) VALUES ({', '.join(_lit(values[c]) for c in cols)}) "
            f"ON CONFLICT(run_id, attempt) DO UPDATE SET {sets}")


def run_started_at(run_id: str, *, repo: str, token: str, opener=urllib.request.urlopen) -> str | None:
    """When the workflow run started (GitHub's run_started_at), or None when it cannot be read."""
    if not repo or not run_id:
        return None
    req = urllib.request.Request(f"https://api.github.com/repos/{repo}/actions/runs/{run_id}",
                                 headers={"Accept": "application/vnd.github+json", "User-Agent": "sponsorjobs-feed",
                                          **({"Authorization": f"Bearer {token}"} if token else {})})
    try:
        with opener(req, timeout=20) as r:
            v = json.loads(r.read().decode("utf-8")).get("run_started_at")
        return v if isinstance(v, str) else None
    except Exception:  # noqa: BLE001 - a nicety only
        return None


def record(client, values: dict, out=sys.stdout) -> bool:
    try:
        client.query(upsert_statement(values))
    except Exception as e:  # noqa: BLE001 - never fails the run
        print(f"::warning title=Feed run history::[feed-run] the run's row was not saved: {e}", file=out)
        return False
    print(f"[feed-run] {values['run_id']}/{values['attempt']}: {values['result']} "
          f"built={values.get('built_total')} published={values.get('published_total')} "
          f"guard={values.get('guard_result')}", file=out)
    return True


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--health", default="")
    ap.add_argument("--guard", default="")
    ap.add_argument("--steps", default="", help="the workflow's toJSON(steps)")
    ap.add_argument("--run-id", default=os.environ.get("GITHUB_RUN_ID", ""))
    ap.add_argument("--attempt", type=int, default=int(os.environ.get("GITHUB_RUN_ATTEMPT") or 1))
    ap.add_argument("--print", action="store_true", help="print the row; write nothing")
    a = ap.parse_args(argv)
    try:
        steps = json.loads(a.steps) if a.steps else {}
    except ValueError:
        steps = {}
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    server = os.environ.get("GITHUB_SERVER_URL", "https://github.com")
    values = row(run_id=a.run_id, attempt=a.attempt, health=_load(a.health), guard=_load(a.guard), steps=steps,
                 started_at=run_started_at(a.run_id, repo=repo, token=os.environ.get("GITHUB_TOKEN", "")),
                 reason=os.environ.get("FEED_DROP_REASON", ""),
                 run_url=f"{server}/{repo}/actions/runs/{a.run_id}" if repo and a.run_id else "")
    if a.print:
        print(json.dumps(values, indent=1))
        return 0
    url = os.environ.get("SEARCH_D1_API_URL") or None          # a local stand-in, for testing
    env = {k: os.environ.get(k, "") for k in ("SEARCH_D1_ACCOUNT_ID", "SEARCH_D1_DATABASE_ID", "SEARCH_D1_TOKEN")}
    if not url and not all(env.values()):
        print("::warning title=Feed run history::[feed-run] the search database is not configured; "
              "the run's row was not saved")
        return 0
    from scripts.load_search_index import D1
    client = D1(env["SEARCH_D1_ACCOUNT_ID"], env["SEARCH_D1_DATABASE_ID"], env["SEARCH_D1_TOKEN"],
                url=url, spacing=0.0 if url else 0.3)
    record(client, values)
    return 0


if __name__ == "__main__":
    sys.exit(main())

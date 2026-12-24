// The admin Job list page (2026-12-24): the numbers it reads from the run history (feedHistory),
// how it draws them, and "Publish anyway" (src/admin_actions.ts publishAnyway / publishState):
// a typed reason, one GitHub dispatch with allow_drop, every try in the audit log, and the button
// turned off when there is no token or GitHub refused it. GitHub is stubbed (no network).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { type FeedRun, feedHistory } from "../src/feed_health";
import { feedPage } from "../src/admin_pages";
import { ActionError, publishAnyway, publishState } from "../src/admin_actions";
import { multiBars } from "../src/admin_ui";
import { env } from "./helpers";

const NOW = Math.floor(Date.UTC(2026, 11, 24, 14) / 1000);
const H = 3600, D = 86_400;
const iso = (s: number) => new Date(s * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

function run(id: string, hoursAgo: number, total: number | null, o: Partial<FeedRun> = {}): FeedRun {
  return {
    run_id: id, attempt: 1, started_at: null, finished_at: iso(NOW - hoursAgo * H), result: "published", published: 1,
    built_total: total, built_sponsor: total && total - 50_000, published_total: total, published_sponsor: total && total - 50_000,
    previous_total: null, previous_sponsor: null, inflow: 5_000, inflow_db: 5_500, outflow: 2_000, outflow_aged: 1_500,
    outflow_not_listed: 500, outflow_unexplained: 0, pruned_stale: 1_500, pruned_unlisted: 500, held_rows: 0,
    sources: total ? JSON.stringify({ workday: { published: Math.round(total / 2), status: "ok" }, greenhouse: { published: Math.round(total / 2), status: "ok" } }) : null,
    funnel: null, newest_at: iso(NOW - hoursAgo * H - 600), fresh_7d_pct: 30, median_age_days: 12, guard_result: "pass",
    guard_message: null, override_reason: null, failed_step: null, run_url: `https://github.com/x/actions/runs/${id}`, ...o,
  };
}
const refused = (id: string, hoursAgo: number, built: number) => run(id, hoursAgo, null, {
  result: "refused", published: 0, built_total: built, built_sponsor: built - 50_000, guard_result: "block",
  guard_message: `${built.toLocaleString("en-US")} jobs vs 370,000 last time (-24%), under 80%`,
  sources: JSON.stringify({ workday: { built: 17_000, status: "held", note: "17,000 jobs vs 185,000 last time" }, greenhouse: { built: 262_000, status: "ok" } }) });

// Dec 22-like: a week of growth to 370,000, then three refused runs.
const HISTORY: FeedRun[] = [
  refused("9", 2, 279_000), refused("8", 20, 283_000), refused("7", 40, 278_000),
  run("6", 58, 370_000), run("5", 80, 366_000), run("4", 110, 362_000), run("3", 140, 356_000),
  run("2", 165, 350_000), run("1", 190, 340_000),
];

describe("feedHistory", () => {
  it("reads what is live, the change, and the per-day series off the run history", () => {
    const h = feedHistory(HISTORY, NOW);
    expect(h.live).toBe(370_000);
    expect(h.sponsor).toBe(320_000);
    expect(h.liveVsDay).toBe(0);                     // nothing published in the last day
    expect(h.liveVs7d).toBe(370_000 - 340_000);      // the list live 7 days (168 h) ago is run 1 (190 h ago)
    expect(h.lastGood?.run_id).toBe("6");
    expect(h.in24).toBe(0);
    expect(h.out24).toBe(0);
    // Net per day is measured up to now: the days with nothing published count as no growth.
    expect(h.netPerDay).toBeCloseTo(30_000 / (190 / 24), 0);
    expect(h.goalAt).toBeNull();                     // nothing published for 58 hours: "Not on track"
    expect(h.sources.find((s) => s.name === "workday")).toMatchObject({ count: 17_000, status: "held" });
    expect(h.healthy).toBe(1);
    expect(h.topSources.sort()).toEqual(["greenhouse", "workday"]);
    // One point a day; the live line carries over the refused days, which are marked.
    const last = h.days[h.days.length - 1]!;
    expect(last.live).toBe(370_000);
    expect(last.refused).toBe(1);
    expect(h.days.filter((d) => d.refused).length).toBeGreaterThanOrEqual(2);
    expect(h.days.reduce((a, d) => a + d.inflow, 0)).toBe(6 * 5_000);
  });

  it("says when the goal is not on track and copes with an empty or tiny history", () => {
    const shrinking = feedHistory([run("2", 1, 300_000), run("1", 50, 320_000)], NOW);
    expect(shrinking.netPerDay).toBeLessThan(0);
    expect(shrinking.goalAt).toBeNull();
    // Growing and published in the last day: a date. The same trend a day later with no publish: none.
    const growing = [run("3", 2, 380_000), run("2", 100, 370_000), run("1", 190, 340_000)];
    expect(feedHistory(growing, NOW).goalAt).toBeGreaterThan(NOW);
    expect(feedHistory(growing, NOW + 23 * 3600).goalAt).toBeNull();
    const one = feedHistory([run("1", 1, 300_000)], NOW);
    expect(one.netPerDay).toBeNull();
    expect(feedHistory([], NOW).live).toBeNull();
    expect(feedHistory([run("1", 1, 300_000)], NOW, { live: 301_000 }).live).toBe(301_000);
  });
});

describe("the Job list page", () => {
  const feed = { ok: true, generated_at: NOW - 58 * H, jobs: 370_000, employers: 21_000, sponsors_at: NOW - 58 * H };
  const runs = { ok: true, latest: [] };
  const off = { can: false, note: "Off: the Worker has no GitHub token.", last: null };

  it("shows the numbers, the three charts, the runs and the refused reason", () => {
    const html = feedPage({ feed, runs, now: NOW, hist: feedHistory(HISTORY, NOW), alert: null, publish: off });
    for (const t of ["Job list", "Live Jobs", "370,000", "Jobs In, 24h", "Jobs Out, 24h", "Net per Day", "New in 7 Days", "Last Good Publish",
      "Sources Healthy", "1 of 2", "Goal 500,000", "74.0%", "Jobs In and Out", "Jobs by Source", "Recent Runs", "Refused",
      "279,000 jobs vs 370,000 last time", "17,000 jobs vs 185,000 last time", "Publish Anyway"]) {
      expect(html).toContain(t);
    }
    expect(html).toContain('class="lmark"');                         // refused runs marked on the line
    expect(html).toContain('class="cap"');                           // the 500,000 line
    expect(html).toContain("Off: the Worker has no GitHub token.");
    expect(html).toMatch(/<button class="btn primary" type="submit" disabled>Publish anyway<\/button>/);
  });

  it("turns the button on when it can start the run, and works with no history", () => {
    const on = feedPage({ feed, runs, now: NOW, hist: feedHistory(HISTORY, NOW), alert: null, publish: { can: true, note: "", last: null } });
    expect(on).toContain('<form class="act" method="post" action="/feed/publish-anyway">');
    expect(on).toMatch(/<button class="btn primary" type="submit">Publish anyway<\/button>/);
    const empty = feedPage({ feed, runs, now: NOW, hist: null, alert: null, publish: off });
    expect(empty).toContain("No feed runs recorded yet");
    expect(empty).toContain("370,000");
  });

  it("draws grouped and stacked bars with a legend", () => {
    const g = multiBars({ labels: ["Dec 1", ""], aria: "x", series: [{ label: "In", values: [10, 0], cls: "p6" }, { label: "Out", values: [5, 2], cls: "p1" }] });
    expect(g.match(/class="mb /g)).toHaveLength(4);
    expect(g).toContain("In 10, Out 5");
    const s = multiBars({ labels: ["a"], aria: "x", stack: true, series: [{ label: "A", values: [3], cls: "p3" }, { label: "B", values: [3], cls: "p4" }] });
    expect(s).toContain('class="mpile"');
    expect(s).toContain("height:50.00%");                           // each 3 of the 6-high axis
  });
});

describe("Publish anyway", () => {
  const TOKEN = "github_pat_test_not_real";
  const e = (extra: Partial<Env> = {}) => ({ ...env, GITHUB_TOKEN: TOKEN, ...extra } as Env);
  const form = (reason: string) => new URLSearchParams({ reason });
  let calls: Array<{ url: string; auth: string; body: any }> = [];
  let status = 204;
  const audits = async () => (await env.DB.prepare("SELECT admin, target, detail, reason FROM admin_actions WHERE action = 'feed_publish_anyway' ORDER BY id").all()).results;

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM admin_actions WHERE action = 'feed_publish_anyway'").run();
    await env.DB.prepare("DELETE FROM admin_settings WHERE key = 'feed_dispatch_denied'").run();
    calls = []; status = 204;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input as RequestInfo, init as RequestInit);
      calls.push({ url: req.url, auth: req.headers.get("authorization") ?? "", body: await req.json() });
      return new Response(null, { status });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("starts the feed workflow with allow_drop and the reason, once per 10 minutes, and logs it", async () => {
    const msg = await publishAnyway(e(), "owner@example.com", form("  Workday jobs aged out,  the drop is real "), NOW);
    expect(msg).toMatch(/^The feed is running/);
    expect(calls).toEqual([{ url: "https://api.github.com/repos/KofiGilbert/sponsorjobs/actions/workflows/feed.yml/dispatches",
      auth: `Bearer ${TOKEN}`, body: { ref: "main", inputs: { allow_drop: true, reason: "Workday jobs aged out, the drop is real" } } }]);
    expect(await audits()).toEqual([{ admin: "owner@example.com", target: "started", detail: "Started the feed workflow with allow_drop",
      reason: "Workday jobs aged out, the drop is real" }]);
    await expect(publishAnyway(e(), "owner@example.com", form("again please"), NOW + 60)).rejects.toThrow(/started 1 min ago/);
    expect(calls).toHaveLength(1);
    await publishAnyway(e(), "owner@example.com", form("later run"), NOW + 700);
    expect(calls).toHaveLength(2);
    expect((await publishState(e())).last?.reason).toBe("later run");
  });

  it("needs a reason and a token", async () => {
    await expect(publishAnyway(e(), "a@example.com", form(" "), NOW)).rejects.toBeInstanceOf(ActionError);
    await expect(publishAnyway(e({ GITHUB_TOKEN: "" }), "a@example.com", form("a reason"), NOW)).rejects.toThrow(/no GitHub token/);
    expect(calls).toHaveLength(0);
    const s = await publishState(e({ GITHUB_TOKEN: undefined }));
    expect(s.can).toBe(false);
    expect(s.note).toContain("Actions read and write");
  });

  it("turns itself off when GitHub refuses the token, until the token changes", async () => {
    status = 403;
    await expect(publishAnyway(e(), "a@example.com", form("a reason"), NOW)).rejects.toThrow(/refused the token/);
    expect(await audits()).toEqual([{ admin: "a@example.com", target: "not_started", detail: "GitHub refused the token (HTTP 403)", reason: "a reason" }]);
    const s = await publishState(e());
    expect(s.can).toBe(false);
    expect(s.note).toContain("refused the Worker's token");
    await expect(publishAnyway(e(), "a@example.com", form("a reason"), NOW + 1000)).rejects.toThrow(/refused this token before/);
    expect(calls).toHaveLength(1);
    expect((await publishState(e({ GITHUB_TOKEN: "github_pat_new_one" }))).can).toBe(true);
    expect((await publishState(e())).can).toBe(false);
  });

  it("says so when GitHub does not answer, and keeps the button on", async () => {
    status = 502;
    await expect(publishAnyway(e(), "a@example.com", form("a reason"), NOW)).rejects.toThrow(/HTTP 502/);
    expect((await audits())[0]).toMatchObject({ target: "not_started", detail: "GitHub did not start the run (HTTP 502)" });
    expect((await publishState(e())).can).toBe(true);
  });
});

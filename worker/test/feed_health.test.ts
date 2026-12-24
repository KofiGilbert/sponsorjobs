// The job feed's admin alert (src/feed_health.ts): the hourly check reads the feed workflow's run
// history (feed_run, search database), opens ONE incident when a run is refused or fails, nothing has
// published for 8 hours, a source is held or the list shrank twice in a row, e-mails the admin once,
// shows it on the Overview, and closes it on a good publish. Resend is stubbed (no network).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { RESEND_API } from "../src/mailer";
import { alertMail, checkFeed, type FeedRun, feedAlert, feedAlertTo, feedProblems } from "../src/feed_health";
import { attention, feedBanner } from "../src/admin_pages";
import { env } from "./helpers";

const NOW = Math.floor(Date.UTC(2026, 11, 24, 12) / 1000);
const iso = (s: number) => new Date(s * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
const H = 3600;

function run(id: string, hoursAgo: number, o: Partial<FeedRun> = {}): FeedRun {
  return {
    run_id: id, attempt: 1, started_at: null, finished_at: iso(NOW - hoursAgo * H), result: "published", published: 1,
    built_total: 370_000, built_sponsor: 320_000, published_total: 370_000, published_sponsor: 320_000, previous_total: 369_000,
    previous_sponsor: 319_000, inflow: 7_000, inflow_db: 8_000, outflow: 6_000, outflow_aged: 1_000, outflow_not_listed: 5_000,
    outflow_unexplained: 0, pruned_stale: 1_000, pruned_unlisted: 500, held_rows: 0, sources: null, funnel: null,
    newest_at: null, fresh_7d_pct: 12, median_age_days: 15, guard_result: "pass", guard_message: null, override_reason: null,
    failed_step: null, run_url: null, ...o,
  };
}
const refused = (id: string, h: number) => run(id, h, { result: "refused", published: 0, guard_result: "block",
  guard_message: "278,874 jobs is under 80% of the 370,116 published last time", built_total: 278_874, published_total: 278_874 });

describe("feedProblems", () => {
  it("is quiet while runs publish", () => {
    expect(feedProblems([run("3", 1), run("2", 4), run("1", 7)], NOW)).toEqual([]);
    expect(feedProblems([], NOW)).toEqual([]);
  });

  it("names a refused run, then the hours with nothing published (the Dec 22 case)", () => {
    const p = feedProblems([refused("4", 1), refused("3", 4), refused("2", 7), run("1", 10)], NOW);
    expect(p.map((x) => x.kind)).toEqual(["refused", "stale"]);
    expect(p[0]!.text).toContain("refused, so nothing was published: 278,874 jobs");
    expect(p[1]!.text).toBe("No new job list published for 10 hours");
  });

  it("names a failed step, a held source and two shrinking runs", () => {
    expect(feedProblems([run("2", 1, { result: "failed", published: 0, failed_step: "Restore the crawl state" }), run("1", 3)], NOW)[0]!.text)
      .toBe('The last feed run failed at "Restore the crawl state"');
    const held = run("1", 1, { result: "warn", sources: JSON.stringify({ greenhouse: { status: "held" }, workday: { status: "expected" } }) });
    expect(feedProblems([held], NOW).map((x) => [x.kind, x.level])).toEqual([["held", "warn"]]);
    const shrink = feedProblems([run("3", 1, { published_total: 280_000 }), run("2", 4, { published_total: 285_000 }),
      run("1", 7, { published_total: 290_000 })], NOW);
    expect(shrink.map((x) => x.kind)).toEqual(["shrink"]);
    expect(shrink[0]!.text).toContain("290,000, 285,000, then 280,000");
  });
});

describe("the hourly check", () => {
  const MAIL: Partial<Env> = { RESEND_API_KEY: "re_test_not_real", ADMIN_EMAILS: "owner@example.com, second@example.com" };
  const e = (extra: Partial<Env> = {}) => ({ ...env, ...MAIL, ...extra } as Env);
  let sent: Array<{ to: string[]; subject: string; text: string }> = [];

  beforeEach(async () => {
    await env.SEARCH_DB!.prepare("DELETE FROM feed_run").run();
    await env.DB.prepare("DELETE FROM feed_alert").run();
    await env.DB.prepare("DELETE FROM admin_actions WHERE action IN ('feed_alert', 'feed_ok')").run();
    await env.DB.prepare("DELETE FROM email_sends").run();
    sent = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = new Request(input as RequestInfo, init as RequestInit);
      if (req.url !== RESEND_API) throw new Error(`unexpected fetch ${req.url}`);
      sent.push(await req.json());
      return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  async function put(...runs: FeedRun[]) {
    for (const r of runs) {
      const cols = Object.keys(r);
      await env.SEARCH_DB!.prepare(`INSERT OR REPLACE INTO feed_run (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
        .bind(...cols.map((c) => (r as unknown as Record<string, unknown>)[c] ?? null)).run();
    }
  }
  const logged = async () => (await env.DB.prepare("SELECT action, admin FROM admin_actions WHERE action IN ('feed_alert', 'feed_ok') ORDER BY id")
    .all<{ action: string; admin: string }>()).results;

  it("opens one incident, e-mails the admin once, and closes it on a good publish", async () => {
    await put(run("1", 10), refused("2", 7), refused("3", 4), refused("4", 1));
    expect(await checkFeed(e(), NOW)).toContain("opened");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual(["owner@example.com"]);              // the admin's own address, only
    expect(sent[0]!.subject).toContain("Job feed: The last feed run was refused");
    expect(sent[0]!.text).toContain("https://admin.sponsorjobs.ai/feed");
    const a = await feedAlert(env.DB);
    expect(a).toMatchObject({ active: 1, kinds: "refused,stale", since: NOW, mailed_at: NOW });
    // An hour later, still broken: no second e-mail, no second log row.
    await put(refused("5", 0));
    expect(await checkFeed(e(), NOW + H)).toContain("already e-mailed");
    expect(sent).toHaveLength(1);
    expect(await logged()).toEqual([{ action: "feed_alert", admin: "system" }]);
    // The e-mail counts against the day like every other one.
    expect(await env.DB.prepare("SELECT n FROM email_sends").first()).toEqual({ n: 1 });
    // A good publish closes it.
    await put(run("6", -1));
    expect(await checkFeed(e(), NOW + 2 * H)).toContain("closed");
    expect((await feedAlert(env.DB))!.active).toBe(0);
    expect((await logged()).map((r) => r.action)).toEqual(["feed_alert", "feed_ok"]);
    expect(sent).toHaveLength(1);
  });

  it("keeps the e-mail for later when the day's e-mail limit is used up", async () => {
    await env.DB.prepare("INSERT INTO email_sends(day, n, team_n, team_month) VALUES(?, 100, 0, 0)").bind(iso(NOW).slice(0, 10)).run();
    await put(refused("1", 1));
    expect(await checkFeed(e(), NOW)).toContain("limit");
    expect(sent).toHaveLength(0);
    expect(await feedAlert(env.DB)).toMatchObject({ active: 1, mailed_at: null });
    expect((await feedAlert(env.DB))!.mail_note).toContain("e-mail limit (100) is used up");
  });

  it("sends nothing without an admin address, and is quiet with no history", async () => {
    expect(await checkFeed(e(), NOW)).toBe("no feed runs recorded yet");
    await put(refused("1", 1));
    await checkFeed(e({ ADMIN_EMAILS: "" }), NOW);
    expect(sent).toHaveLength(0);
    expect((await feedAlert(env.DB))!.mail_note).toContain("no admin address");
    expect(feedAlertTo(e({ FEED_ALERT_TO: "ops@example.com" }))).toBe("ops@example.com");
  });

  it("shows the open incident on the Overview and in Notifications, and drops the old feed lines", async () => {
    await put(refused("1", 9));
    await checkFeed(e(), NOW);
    const a = await feedAlert(env.DB);
    const banner = feedBanner(a, NOW);
    expect(banner).toContain("The last feed run was refused");
    expect(banner).toContain('href="/feed"');
    expect(feedBanner(null, NOW)).toBe("");
    const stats = { ai: { state: "ok", since: 0 }, free_pool_today: { tokens: 0 }, sign_in_emails: { level: "ok" } } as never;
    const att = attention({ stats, pool: { cap: 1 } as never, revenue: { payments: [], ok: true, mode: "live" } as never,
      feed: { ok: true, generated_at: NOW - 60 * H, jobs: 370_116, employers: null, sponsors_at: null },
      runs: { ok: true, latest: [{ workflow: "feed", conclusion: "failure", status: "completed", at: NOW, url: "", branch: "main" }] },
      env: e(), now: NOW, suspended: 0, feedAlert: a });
    expect(att[0]!.text).toContain("The last feed run was refused");
    expect(att.some((x) => x.text === "The job feed is out of date" || x.text.startsWith('GitHub "feed"'))).toBe(false);
  });

  it("writes a short plain e-mail", () => {
    const m = alertMail([{ kind: "stale", level: "bad", text: "No new job list published for 26 hours" }], NOW, "admin.sponsorjobs.ai");
    expect(m.subject).toBe("Job feed: No new job list published for 26 hours");
    expect(m.text).toContain("- No new job list published for 26 hours");
    expect(m.text).toContain("This is the only e-mail for this problem");
  });
});

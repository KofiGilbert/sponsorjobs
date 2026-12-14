// Where Autofill and the apply agent stop (src/stoplog.ts, migration 0019): the app's small batches
// at POST /v1/autofill/events, kept 90 days, capped per account a day, grouped for the admin page.
// No personal value is stored: unknown fields are dropped and the texts lose anything that looks
// like an email, a link or a long digit run.
import { describe, expect, it } from "vitest";
import { clean, DAILY_CAP, EVENT_TYPES, GLOBAL_DAILY_CAP, MAX_BATCH, MAX_DID, MAX_LABEL, MAX_LEFT, OUTCOMES, qnorm, runOutcomes, sanitize, stopGroups,
  stopHosts, stopTypes, stopWrites, storeEvents } from "../src/stoplog";
import { stopsPage } from "../src/admin_pages";
import { call, env, newAccount } from "./helpers";

const ev = (o: Record<string, unknown> = {}) => ({ type: "asked_person", ats: "workday", host: "acme.wd1.myworkdayjobs.com",
  page_kind: "form", question: "Please confirm your veteran status:", options: ["Yes", "No"], reason: "No saved answer fits",
  steps: 7, cost: 0.0412, version: "0.9.1", ...o });

describe("POST /v1/autofill/events", () => {
  it("needs an account", async () => {
    expect((await call("/v1/autofill/events", { body: { events: [ev()] } })).status).toBe(401);
  });

  it("keeps the listed fields only, cleaned and cut; no personal value survives", async () => {
    const { id, token } = await newAccount();
    const r = await call("/v1/autofill/events", { token, body: { events: [ev({
      question: "Is avery.example@mail.test your email? Call +1 (555) 010-2000 or see https://acme.test/x",
      reason: "x".repeat(400), options: Array.from({ length: 12 }, (_, i) => `Option ${i}`),
      name: "Avery Example", email: "avery.example@mail.test", answer: "Male", resume: "lots of text", type: "asked_person" })] } });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ ok: true, kept: 1 });
    const row = await env.DB.prepare("SELECT * FROM autofill_events WHERE account = ?").bind(id).first<Record<string, unknown>>();
    const all = JSON.stringify(row);
    for (const bad of ["avery.example@mail.test", "555", "010-2000", "acme.test", "Avery Example", "lots of text"]) expect(all).not.toContain(bad);
    expect(row!.question).toBe("Is [x] your email? Call [x] or see [link]");
    expect(String(row!.reason).length).toBe(160);
    expect(JSON.parse(String(row!.options)).length).toBe(8);
    expect(Object.keys(row!).sort()).toEqual(["account", "at", "ats", "cost", "day", "detail", "filled", "host", "id", "left_labels",
      "options", "outcome", "page_kind", "pages", "qnorm", "question", "reason", "run_id", "steps", "type", "version"]);
    // a stop: no run, outcome, pages, filled or labels (migration 0028's defaults)
    expect([row!.run_id, row!.outcome, row!.pages, row!.filled, row!.left_labels, row!.detail]).toEqual(["", "", 0, 0, "[]", "{}"]);
  });

  it("drops an unknown type, takes at most 50 a request and 300 an account a day", async () => {
    const { id, token } = await newAccount();
    const r = await call("/v1/autofill/events", { token, body: { events: [ev({ type: "drop_table" }), ...Array.from({ length: 60 }, () => ev())] } });
    expect(r.data).toMatchObject({ ok: true, kept: MAX_BATCH - 1, dropped: 1 });
    const day = new Date().toISOString().slice(0, 10);
    await env.DB.prepare("UPDATE autofill_events SET day = day WHERE account = ?").bind(id).run();
    // fill the day to the cap, then the rest is turned away
    for (let i = 0; i < 6; i++) await call("/v1/autofill/events", { token, body: { events: Array.from({ length: 50 }, () => ev()) } });
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM autofill_events WHERE account = ? AND day = ?").bind(id, day).first<{ n: number }>();
    expect(n!.n).toBe(DAILY_CAP);
    const over = await call("/v1/autofill/events", { token, body: { events: [ev()] } });
    expect(over.data).toMatchObject({ ok: true, kept: 0, capped: 1 });
  });

  it("prunes rows past 90 days on a write", async () => {
    const { id } = await newAccount();
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO autofill_events(account, at, day, type) VALUES(?, ?, '2000-01-01', 'other')").bind(id, now - 91 * 86_400).run();
    await storeEvents(env.DB, id, [ev()], now, "2026-11-26", () => 0);           // the prune always runs here
    const old = await env.DB.prepare("SELECT COUNT(*) AS n FROM autofill_events WHERE at < ?").bind(now - 90 * 86_400).first<{ n: number }>();
    expect(old!.n).toBe(0);
  });
});

describe("the event rules", () => {
  it("clean and qnorm", () => {
    expect(clean("  a@b.co   called 07700 900123 ", 100)).toBe("[x] called [x]");
    expect(qnorm("Veteran Status (please select one): 2024")).toBe("veteran status please select one");
    expect(sanitize({ type: "nope" })).toBeNull();
    expect(sanitize({ type: "captcha", page_kind: "weird" })!.page_kind).toBe("other");
  });

  it("groups by question (else host), seen most first, with the newest reason; and the admin page shows them", async () => {
    const acct = "acct-stops";
    const now = Math.floor(Date.now() / 1000), day = new Date().toISOString().slice(0, 10);
    await storeEvents(env.DB, acct, [ev(), ev(), ev({ reason: "Newest reason" })], now, day, () => 1);
    await storeEvents(env.DB, acct, [ev({ type: "captcha", question: "", host: "jobs.example.org", ats: "careersite" })], now, day, () => 1);
    const groups = await stopGroups(env.DB, now);
    const vet = groups.find((g) => g.type === "asked_person" && g.qnorm === "please confirm your veteran status");
    expect(vet && vet.n30).toBeGreaterThanOrEqual(3);
    expect(vet!.reason).toBe("Newest reason");
    expect(groups[0]!.n30).toBeGreaterThanOrEqual(groups[groups.length - 1]!.n30);
    const types = await stopTypes(env.DB, now);
    expect(types.find((t) => t.type === "captcha")!.n7).toBeGreaterThanOrEqual(1);
    const hosts = await stopHosts(env.DB, now);
    const writes = await stopWrites(env.DB, day, day);
    expect(writes.today).toBeGreaterThanOrEqual(4);
    const html = stopsPage({ types, groups, hosts, type: "", now, writes });
    expect(html).toContain("Autofill stops");
    expect(html).toContain("Please confirm your veteran status:");
    expect(html).toContain("Newest reason");
    expect(html).toContain("Asked the person");
    expect(html).not.toMatch(/—|–/);
  });
});

describe("the daily cap holds under parallel requests", () => {
  it("all accounts together store at most GLOBAL_DAILY_CAP rows a day", async () => {
    const day = new Date().toISOString().slice(0, 10);
    await env.DB.prepare("INSERT INTO limit_counts(key, day, n) VALUES('stoplog:*', ?, ?) " +
                         "ON CONFLICT(key, day) DO UPDATE SET n = excluded.n").bind(day, GLOBAL_DAILY_CAP - 2).run();
    const { id, token } = await newAccount();
    const r = await call("/v1/autofill/events", { token, body: { events: [ev(), ev(), ev()] } });
    expect(r.data.kept).toBe(0);
    const two = await call("/v1/autofill/events", { token, body: { events: [ev(), ev()] } });
    expect(two.data.kept).toBe(2);
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM autofill_events WHERE account = ?").bind(id).first<{ n: number }>();
    expect(row!.n).toBe(2);
    await env.DB.prepare("DELETE FROM limit_counts WHERE key = 'stoplog:*'").run();
  });

  it("parallel batches from one account never store more than DAILY_CAP rows a day", async () => {
    const { id, token } = await newAccount();
    const batch = { events: Array.from({ length: MAX_BATCH }, () => ev()) };
    const rs = await Promise.all(Array.from({ length: 10 }, () => call("/v1/autofill/events", { token, body: batch })));
    const kept = rs.reduce((n, r) => n + (r.data.kept as number), 0);
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM autofill_events WHERE account = ?").bind(id).first<{ n: number }>();
    expect(row!.n).toBe(DAILY_CAP);
    expect(kept).toBe(DAILY_CAP);
  });
});

describe("run logging (migration 0028)", () => {
  const RID = "runabcdefghj";
  const fin = (o: Record<string, unknown> = {}) => ({ type: "run_finished", run_id: RID, ats: "greenhouse", host: "job-boards.greenhouse.io",
    page_kind: "form", outcome: "needs_person", pages: 2, filled: 11, left: ["Desired salary", "Why us?"], steps: 6, cost: 0.12,
    version: "0.9.1", detail: { part: 1, agent: "sent" }, ...o });

  it("the new types are known, the run types stay off the stop counts", () => {
    for (const t of ["popup_stop", "run_finished", "finish_decision"]) expect(EVENT_TYPES as readonly string[]).toContain(t);
    expect(OUTCOMES as readonly string[]).toContain("ready_to_submit");
  });

  it("stores a run's end: its id, outcome, counts and labels, cleaned and capped; a bad id or word is dropped", async () => {
    const { id, token } = await newAccount();
    const left = ["Email (avery.example@mail.test)", 42, "", ...Array.from({ length: 30 }, (_, i) => `Question ${i} ` + "y".repeat(200))];
    const r = await call("/v1/autofill/events", { token, body: { events: [
      fin({ left, detail: { part: 2, agent: "sent", values: { email: "avery.example@mail.test" } }, answers: { a: "Male" } }),
      fin({ run_id: "5550102000", outcome: "hacked", pages: 5000, filled: -1, left: "nope", detail: { part: 0, agent: "maybe" } }),
      { type: "finish_decision", run_id: RID, ats: "greenhouse", outcome: "refused",
        detail: { why: "empty", refused: "paid_only", left: 2, handed: 1, invalid: 0, next: true, modal: false, label: "x" } },
      { type: "popup_stop", run_id: RID, question: "Cookie settings", page_kind: "form" },
      { type: "captcha", run_id: RID, host: "job-boards.greenhouse.io" },
    ] } });
    expect(r.data).toMatchObject({ ok: true, kept: 5 });
    const rows = (await env.DB.prepare("SELECT * FROM autofill_events WHERE account = ? ORDER BY id").bind(id).all<Record<string, unknown>>()).results;
    const all = JSON.stringify(rows);
    for (const bad of ["avery.example@mail.test", "Male", "5550102000"]) expect(all).not.toContain(bad);
    const [a, b, d, p, c] = rows;
    expect([a!.type, a!.run_id, a!.outcome, a!.pages, a!.filled]).toEqual(["run_finished", RID, "needs_person", 2, 11]);
    const labels = JSON.parse(String(a!.left_labels)) as string[];
    expect(labels.length).toBe(MAX_LEFT);
    expect(labels[0]).toBe("Email ([x])");
    expect(Math.max(...labels.map((x) => x.length))).toBeLessThanOrEqual(MAX_LABEL);
    expect(JSON.parse(String(a!.detail))).toEqual({ part: 2, agent: "sent", did: [], replies: [] });
    expect([b!.run_id, b!.outcome, b!.pages, b!.filled, b!.left_labels]).toEqual(["", "other", 99, 0, "[]"]);
    expect(JSON.parse(String(b!.detail))).toEqual({ part: 1, agent: "", did: [], replies: [] });
    expect([d!.type, d!.outcome]).toEqual(["finish_decision", "refused"]);
    expect(JSON.parse(String(d!.detail))).toEqual({ why: "empty", refused: "paid_only", left: 2, handed: 1, invalid: 0, next: true, modal: false });
    expect([p!.type, p!.question, p!.run_id, p!.outcome]).toEqual(["popup_stop", "Cookie settings", RID, ""]);
    expect([c!.type, c!.run_id, c!.detail]).toEqual(["captcha", RID, "{}"]);
    expect(sanitize({ type: "finish_decision", outcome: "launch", detail: { why: "because" } })).toMatchObject({ outcome: "skipped", detail: { why: "", refused: "" } });
  });

  it("keeps a run's What I did lines and the site's replies after each press, cleaned and capped (2026-12-10)", () => {
    const e = sanitize(fin({ detail: { part: 1, agent: "sent",
      did: ["Typed your email", "Pressed Continue once", "Walmart showed an error: \u201cavery.example@mail.test is taken\u201d", 7, ...Array.from({ length: 40 }, (_, i) => "line " + i)],
      replies: [{ button: "Continue", saw: "error", text: "Call 555 010 2000", page: 2 }, { button: "Next", saw: "launched" }, "x"] } }))!;
    const d = e.detail as { did: string[]; replies: { button: string; saw: string; text: string; page: number }[] };
    expect(d.did.slice(0, 2)).toEqual(["Typed your email", "Pressed Continue once"]);
    expect(d.did.length).toBe(MAX_DID);
    expect(JSON.stringify(d)).not.toContain("avery.example@mail.test");
    expect(d.replies).toEqual([{ button: "Continue", saw: "error", text: "Call [x]", page: 2 }]);
  });

  it("the admin page: runs by how they ended (the last part), completion, labels left most; stops leave the run rows out", async () => {
    const acct = "acct-runs";
    const now = Math.floor(Date.now() / 1000), day = new Date().toISOString().slice(0, 10);
    await env.DB.prepare("DELETE FROM autofill_events").run();
    await storeEvents(env.DB, acct, [
      fin({ run_id: "runoneaaaaaa", outcome: "next_page", left: [] }),
      fin({ run_id: "runoneaaaaaa", outcome: "ready_to_submit", left: [], detail: { part: 2 } }),
      fin({ run_id: "runtwoaaaaaa", outcome: "needs_person", left: ["Desired salary"] }),
      fin({ run_id: "runthreeaaaa", outcome: "ready_to_submit", left: ["Desired salary"] }),
      { type: "finish_decision", run_id: "runtwoaaaaaa", outcome: "sent", detail: { why: "empty" } },
      { type: "popup_stop", run_id: "runtwoaaaaaa", question: "Cookie settings" },
    ], now, day, () => 1);
    const runs = await runOutcomes(env.DB, now);
    expect(runs.runs30).toBe(3);
    expect(runs.complete30).toBe(1);
    expect(Object.fromEntries(runs.outcomes.map((o) => [o.outcome, o.n30]))).toEqual({ ready_to_submit: 2, needs_person: 1 });
    expect(runs.topLeft[0]).toEqual({ label: "Desired salary", n: 2 });
    const types = await stopTypes(env.DB, now);
    expect(types.map((t) => t.type)).toEqual(["popup_stop"]);
    const groups = await stopGroups(env.DB, now);
    expect(groups.every((g) => g.type === "popup_stop")).toBe(true);
    expect((await stopHosts(env.DB, now)).reduce((n, h) => n + h.n30, 0)).toBe(1);
    const html = stopsPage({ types, groups, hosts: [], type: "", now, writes: { today: 6, peak: 6 }, runs });
    expect(html).toContain("Autofill runs, 30 days: 3, ready with nothing left 33%");
    expect(html).toContain("Desired salary");
    expect(html).toContain("Site pop-up");
    expect(html).not.toMatch(/—|–/);
  });
});

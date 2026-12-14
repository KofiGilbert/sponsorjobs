// Live interviews on the company Tavus key: start, metering, end + transcript. Tavus is stubbed;
// no key and no network are involved.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AVATAR_FIRST_BEAT_SECONDS, AVATAR_JOIN_SECONDS, DAY_SECONDS, INTERVIEW_SECONDS, TRIAL_CALL_SAFETY_SECONDS, TRIAL_INTERVIEW_SECONDS,
} from "../src/metering";
import { parseTranscriptEvents } from "../src/tavus";
import { sweepAvatarRooms } from "../src/store";
import { call, env, givePass, newAccount, previewAccount, startTrial } from "./helpers";

afterEach(() => vi.restoreAllMocks());

const TAVUS = { TAVUS_API_KEY: "tvs-test-not-real" };

interface Sent { url: string; method: string; headers: Record<string, string>; body: any }
function stubTavus(handler: (s: Sent) => { status?: number; body: unknown }) {
  const sent: Sent[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    const text = await req.text();
    const s = { url: req.url, method: req.method, headers: Object.fromEntries(req.headers),
                body: text ? JSON.parse(text) : null };
    sent.push(s);
    const r = handler(s);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  });
  return sent;
}
const room = () => ({ body: { conversation_id: "c_123", conversation_url: "https://tavus.daily.co/c_123",
                              meeting_token: "mt_abc" } });

describe("live interviews", () => {
  it("answer 'not configured' until the company key is set", async () => {
    const { token } = await newAccount();
    const r = await call("/avatar/session/start", { token, body: {} });
    expect(r.status).toBe(503);
    expect(r.data.error).toBe("live interviews are not configured");
  });

  it("a preview account (no plan, no trial) gets 402 pass_required and Tavus is never called", async () => {
    const sent = stubTavus(room);
    const { token } = await previewAccount();
    const r = await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    expect(r.status).toBe(402);
    expect(r.data).toMatchObject({ reason: "pass_required", tier: "free", access: "preview" });
    expect(r.data.error).toBe("live interviews come with a paid plan");
    expect(r.text).not.toMatch(/own Tavus key|your own/i);          // paid only: no bring-your-own key
    expect(sent).toHaveLength(0);
  });

  it("a pass whose interviews are used up, without an e-mail to buy credit with, gets 402 no_interviews", async () => {
    const sent = stubTavus(room);
    const { id, token } = await newAccount();
    await givePass(id);
    await env.DB.prepare("UPDATE users SET pass_seconds = 0, credit_seconds = 0 WHERE user = ?").bind(id).run();
    const r = await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    expect(r.status).toBe(402);
    expect(r.data).toMatchObject({ reason: "no_interviews", tier: "pass30", access: "paid" });
    expect(r.data.error).toBe("this plan's live interviews are used up");
    expect(r.text).not.toMatch(/own Tavus key|your own/i);
    expect(sent).toHaveLength(0);
  });

  it("a pass holder gets a private room capped at 20 minutes, with the briefing and the key server-side", async () => {
    const sent = stubTavus(room);
    const { id, token } = await newAccount();
    await givePass(id);
    const r = await call("/avatar/session/start",
      { token, body: { context: { prompt: "Interview for Data Analyst", greeting: "Hi there" } }, env: TAVUS });
    expect(r.status).toBe(200);
    expect(r.data.session_url).toBe("https://tavus.daily.co/c_123?t=mt_abc");
    expect(r.data.provider_session_id).toBe("c_123");
    expect(r.data.remaining).toBe(3 * INTERVIEW_SECONDS);
    expect(r.text).not.toContain("tvs-test-not-real");               // the key never reaches the app
    expect(sent[0]!.url).toBe("https://tavusapi.com/v2/conversations");
    expect(sent[0]!.headers["x-api-key"]).toBe("tvs-test-not-real");
    expect(sent[0]!.body.require_auth).toBe(true);
    expect(sent[0]!.body.properties.max_call_duration).toBe(1260);          // safety net one minute past 20:00
    expect(sent[0]!.body.conversational_context).toBe("Interview for Data Analyst");
    expect(sent[0]!.body.custom_greeting).toBe("Hi there");
    expect(sent[0]!.body.face_id).toBeTruthy();
  });

  it("heartbeats draw the pass down and say stop at zero, never below", async () => {
    stubTavus(room);
    const { id, token } = await newAccount();
    await givePass(id);
    const beat = (seconds: number) => call("/avatar/heartbeat", { token, body: { seconds }, env: TAVUS });
    let r = await beat(60);
    expect(r.data).toEqual({ remaining: 3 * INTERVIEW_SECONDS - 60, stop: false, charged: 60 });
    await env.DB.prepare("UPDATE users SET pass_seconds = 30 WHERE user = ?").bind(id).run();
    r = await beat(45);
    expect(r.data).toEqual({ remaining: 0, stop: true, charged: 45 });
    const row = await env.DB.prepare("SELECT pass_seconds, credit_seconds FROM users WHERE user = ?").bind(id).first();
    expect(row).toEqual({ pass_seconds: 0, credit_seconds: 0 });
    expect((await beat(-5)).data.remaining).toBe(0);
    expect((await call("/avatar/heartbeat", { token, body: { seconds: "x" }, env: TAVUS })).status).toBe(400);
  });

  it("the pass is spent before purchased credits", async () => {
    const { id, token } = await newAccount();
    await givePass(id);
    await env.DB.prepare("UPDATE users SET pass_seconds = 100, credit_seconds = 900 WHERE user = ?").bind(id).run();
    const r = await call("/avatar/heartbeat", { token, body: { seconds: 150 }, env: TAVUS });
    expect(r.data.remaining).toBe(850);
    const row = await env.DB.prepare("SELECT pass_seconds, credit_seconds FROM users WHERE user = ?").bind(id).first();
    expect(row).toEqual({ pass_seconds: 0, credit_seconds: 850 });
  });

  it("end hands back the transcript, and only to the account that started the interview", async () => {
    const sent = stubTavus((s) => {
      if (s.method === "POST" && s.url.endsWith("/conversations")) return room();
      if (s.url.endsWith("/end")) return { body: {} };
      return { body: { events: [{ event_type: "application.transcription_ready", properties: { transcript: [
        { role: "system", content: "hidden" },
        { role: "assistant", content: "Tell me about yourself." },
        { role: "user", content: "I build dashboards." },
      ] } }] } };
    });
    const a = await newAccount();
    await givePass(a.id);
    await call("/avatar/session/start", { token: a.token, body: {}, env: TAVUS });
    const b = await newAccount();
    expect((await call("/avatar/session/end", { token: b.token, body: { conversation_id: "c_123" }, env: TAVUS })).status).toBe(404);
    const r = await call("/avatar/session/end", { token: a.token, body: { conversation_id: "c_123" }, env: TAVUS });
    expect(r.status).toBe(200);
    expect(r.data.transcript.map((t: any) => [t.role, t.content])).toEqual([
      ["interviewer", "Tell me about yourself."], ["candidate", "I build dashboards."]]);
    expect(sent.some(s => s.url.endsWith("/conversations/c_123/end"))).toBe(true);
  });

  it("one interview never charges more than 20 minutes, however long the wrap-up runs", async () => {
    stubTavus(room);
    const { id, token } = await newAccount();
    await givePass(id);
    await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    const beat = (seconds: number) =>
      call("/avatar/heartbeat", { token, body: { seconds, conversation_id: "c_123" }, env: TAVUS });
    const beats = INTERVIEW_SECONDS / 30;
    for (let i = 0; i < beats - 1; i++) await beat(30);              // up to 30 s before the end
    let r = await beat(30);                                          // the full interview
    expect(r.data).toMatchObject({ remaining: 2 * INTERVIEW_SECONDS, charged: 30, stop: false });
    r = await beat(30);                                              // 30 s past it: the wrap-up is free
    expect(r.data).toMatchObject({ remaining: 2 * INTERVIEW_SECONDS, charged: 0, stop: false });
    const other = await newAccount();
    expect((await call("/avatar/heartbeat",
      { token: other.token, body: { seconds: 30, conversation_id: "c_123" }, env: TAVUS })).status).toBe(404);
  });

  it("a Tavus failure is a clean 502 that says nothing about the key", async () => {
    stubTavus(() => ({ status: 401, body: { message: "invalid key tvs-test-not-real" } }));
    const { id, token } = await newAccount();
    await givePass(id);
    const r = await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    expect(r.status).toBe(502);
    expect(r.text).not.toContain("tvs-test");
  });

  it("a pass holder's room and heartbeats are unchanged by the trial rules", async () => {
    const sent = stubTavus(() => ({ body: { conversation_id: "c_paid", conversation_url: "https://tavus.daily.co/c_paid" } }));
    const { id, token } = await newAccount();                        // on a trial too, then a pass
    await givePass(id);
    const r = await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    expect(r.status).toBe(200);
    expect(r.data.trial).toBeUndefined();
    expect(r.data.max_seconds).toBeUndefined();
    expect(sent[0]!.body.properties.max_call_duration).toBe(1260);
    const b = await call("/avatar/heartbeat", { token, body: { seconds: 400, conversation_id: "c_paid" }, env: TAVUS });
    expect(b.data).toEqual({ remaining: 3 * INTERVIEW_SECONDS - 400, stop: false, charged: 400 });
    const u = (await call("/me/usage", { token })).data;
    expect(u.trial_interview_seconds).toBe(0);
    const row = await env.DB.prepare("SELECT trial_interview_at FROM accounts WHERE account_id = ?").bind(id).first();
    expect(row).toEqual({ trial_interview_at: null });              // a paid room never uses the trial's
  });

  it("transcript parsing ignores system turns and empty lines", () => {
    expect(parseTranscriptEvents([{ event_type: "other" }, { event_type: "application.transcription_ready",
      properties: { transcript: [{ role: "user", content: "  " }, { role: "assistant", content: "Hi" }] } }]))
      .toEqual([{ role: "interviewer", content: "Hi", seconds_from_start: undefined, duration: undefined }]);
  });
});

describe("the free trial's one live interview (5 minutes)", () => {
  let seq = 0;
  const trialRoom = () => {
    const id = `c_trial_${++seq}_${Date.now()}`;
    return { id, reply: () => ({ body: { conversation_id: id, conversation_url: `https://tavus.daily.co/${id}`,
                                         meeting_token: "mt_t" } }) };
  };
  const usage = async (token: string) => (await call("/me/usage", { token })).data;

  it("mints once with a 6 minute hard stop; the second start gets trial_interview_used", async () => {
    const r1 = trialRoom();
    const sent = stubTavus(r1.reply);
    const { id, token } = await newAccount();
    let u = await usage(token);
    expect(u.trial_interview_seconds).toBe(300);
    expect(u.avatar_seconds_left).toBe(0);                          // never folded into the paid balance
    expect(u.interviews_left).toBe(0);
    const r = await call("/avatar/session/start", { token, body: { context: { prompt: "Data Analyst" } }, env: TAVUS });
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ remaining: TRIAL_INTERVIEW_SECONDS, session_url: `https://tavus.daily.co/${r1.id}?t=mt_t`,
                             token: "mt_t", provider_session_id: r1.id, trial: true, max_seconds: 300 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.properties.max_call_duration).toBe(360);
    expect(TRIAL_CALL_SAFETY_SECONDS).toBe(360);
    u = await usage(token);
    expect(u.trial_interview_seconds).toBe(0);
    const again = await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    expect(again.status).toBe(402);
    expect(again.data).toMatchObject({ reason: "trial_interview_used", tier: "free", access: "trial",
                                       error: "Your free trial's live interview is used. Choose a plan to keep going." });
    expect(again.data.error).not.toMatch(/[\u2013\u2014]/);
    expect(sent).toHaveLength(1);                                    // Tavus was not called again
    const row = await env.DB.prepare("SELECT pass_seconds, credit_seconds FROM users WHERE user = ?").bind(id).first();
    expect(row ?? { pass_seconds: 0, credit_seconds: 0 }).toEqual({ pass_seconds: 0, credit_seconds: 0 });
  });

  it("two starts at the same moment: only one room", async () => {
    let n = 0;
    const sent = stubTavus(() => {
      const cid = `c_race_${++n}_${Date.now()}`;
      return { body: { conversation_id: cid, conversation_url: `https://tavus.daily.co/${cid}` } };
    });
    const { token } = await newAccount();
    const both = await Promise.all([0, 1].map(() => call("/avatar/session/start", { token, body: {}, env: TAVUS })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 402]);
    expect(both.find((r) => r.status === 402)!.data.reason).toBe("trial_interview_used");
    expect(sent).toHaveLength(1);
  });

  it("heartbeats draw down no balance, and say stop once the call passes 6 minutes", async () => {
    const r1 = trialRoom();
    stubTavus(r1.reply);
    const { id, token } = await newAccount();
    await env.DB.prepare("INSERT OR IGNORE INTO users(user, plan, pass_until, pass_seconds, pass_packages, credit_seconds) " +
      "VALUES(?, 'free', 0, 0, 0, 0)").bind(id).run();
    await env.DB.prepare("UPDATE users SET credit_seconds = 777 WHERE user = ?").bind(id).run();   // a stray credit stays put
    expect((await call("/avatar/session/start", { token, body: {}, env: TAVUS })).status).toBe(200);
    const beat = (seconds: number) =>
      call("/avatar/heartbeat", { token, body: { seconds, conversation_id: r1.id }, env: TAVUS });
    let r = await beat(60);
    expect(r.data).toEqual({ remaining: 240, stop: false, charged: 0, trial: true });
    for (let i = 0; i < 4; i++) r = await beat(60);                  // 5:00
    expect(r.data).toEqual({ remaining: 0, stop: false, charged: 0, trial: true });
    r = await beat(30);                                              // 5:30: the goodbye still runs
    expect(r.data.stop).toBe(false);
    r = await beat(30);                                              // 6:00: Tavus's hard stop
    expect(r.data).toEqual({ remaining: 0, stop: true, charged: 0, trial: true });
    r = await beat(30);
    expect(r.data.stop).toBe(true);
    const row = await env.DB.prepare("SELECT credit_seconds FROM users WHERE user = ?").bind(id).first();
    expect(row).toEqual({ credit_seconds: 777 });
    const other = await newAccount();
    expect((await call("/avatar/heartbeat",
      { token: other.token, body: { seconds: 30, conversation_id: r1.id }, env: TAVUS })).status).toBe(404);
  });

  it("a Tavus failure gives the trial's interview back", async () => {
    stubTavus(() => ({ status: 500, body: { message: "down" } }));
    const { token } = await newAccount();
    expect((await call("/avatar/session/start", { token, body: {}, env: TAVUS })).status).toBe(502);
    expect((await usage(token)).trial_interview_seconds).toBe(300);
    vi.restoreAllMocks();
    stubTavus(trialRoom().reply);
    expect((await call("/avatar/session/start", { token, body: {}, env: TAVUS })).status).toBe(200);
  });

  // ---- a call that counted under a minute is given back, at most twice ---------------------- //
  const rooms = () => {
    const ids: string[] = [];
    const sent = stubTavus(() => {
      const cid = `c_gb_${ids.length + 1}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      ids.push(cid);
      return { body: { conversation_id: cid, conversation_url: `https://tavus.daily.co/${cid}` } };
    });
    return { ids, sent };
  };
  const start = (token: string) => call("/avatar/session/start", { token, body: {}, env: TAVUS });
  const beat = (token: string, cid: string, seconds: number) =>
    call("/avatar/heartbeat", { token, body: { seconds, conversation_id: cid }, env: TAVUS });
  const endRoom = (cid: string) =>
    env.DB.prepare("UPDATE avatar_sessions SET ended = ? WHERE conversation_id = ?").bind(Math.floor(Date.now() / 1000), cid).run();
  /** Move the claim and its room `secs` into the past, as if the call started that long ago. */
  const age = async (user: string, cid: string, secs: number) => {
    await env.DB.prepare("UPDATE accounts SET trial_interview_at = trial_interview_at - ? WHERE account_id = ?").bind(secs, user).run();
    await env.DB.prepare("UPDATE avatar_sessions SET started = started - ? WHERE conversation_id = ?").bind(secs, cid).run();
  };
  const retries = async (user: string) => (await env.DB.prepare(
    "SELECT trial_interview_retries AS n FROM accounts WHERE account_id = ?").bind(user).first<{ n: number }>())!.n;

  it("a call that counted under a minute and ended is given back: offered again, and a new room opens", async () => {
    const { ids, sent } = rooms();
    const { id, token } = await newAccount();
    expect((await start(token)).status).toBe(200);
    await beat(token, ids[0]!, 30);
    await beat(token, ids[0]!, 29);                                  // 59 s counted
    expect((await usage(token)).trial_interview_seconds).toBe(0);    // still running: not offered
    await endRoom(ids[0]!);
    expect((await usage(token)).trial_interview_seconds).toBe(300);
    const r = await start(token);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ trial: true, max_seconds: 300, provider_session_id: ids[1] });
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body.properties.max_call_duration).toBe(360);
    expect(await retries(id)).toBe(1);
    expect((await usage(token)).trial_interview_seconds).toBe(0);    // the new room is running
  });

  it("given back at most twice", async () => {
    const { ids, sent } = rooms();
    const { id, token } = await newAccount();
    for (let i = 0; i < 3; i++) {                                    // the claim, then 2 give-backs
      expect((await start(token)).status).toBe(200);
      await beat(token, ids[i]!, 10);
      await endRoom(ids[i]!);
    }
    expect(await retries(id)).toBe(2);
    expect((await usage(token)).trial_interview_seconds).toBe(0);
    const r = await start(token);
    expect(r.status).toBe(402);
    expect(r.data.reason).toBe("trial_interview_used");
    expect(sent).toHaveLength(3);
  });

  it("a call that counted a minute or more is not given back (61 s, and exactly 60 s)", async () => {
    for (const secs of [61, 60]) {
      const { ids, sent } = rooms();
      const { token } = await newAccount();
      expect((await start(token)).status).toBe(200);
      await beat(token, ids[0]!, 30);
      await beat(token, ids[0]!, secs - 30);
      await endRoom(ids[0]!);
      expect((await usage(token)).trial_interview_seconds).toBe(0);
      const r = await start(token);
      expect(r.status).toBe(402);
      expect(r.data.reason).toBe("trial_interview_used");
      expect(sent).toHaveLength(1);
      vi.restoreAllMocks();
    }
  });

  it("a room still running blocks a second start; one that ran to the hard stop without an end is used", async () => {
    const { ids, sent } = rooms();
    const { id, token } = await newAccount();
    expect((await start(token)).status).toBe(200);
    await beat(token, ids[0]!, 10);                                  // never ended by the app
    let r = await start(token);
    expect(r.status).toBe(402);
    expect(r.data.reason).toBe("trial_interview_used");
    await age(id, ids[0]!, 300);                                     // 5 minutes in: still inside the hard stop
    expect((await start(token)).status).toBe(402);
    expect((await usage(token)).trial_interview_seconds).toBe(0);
    await age(id, ids[0]!, 61);                                      // 6:01: Tavus has ended it
    expect((await usage(token)).trial_interview_seconds).toBe(0);    // the server cannot tell it was short
    r = await start(token);
    expect(r.status).toBe(402);
    expect(sent).toHaveLength(1);
  });

  it("no give-back when the client sends no heartbeats and the room ran on (server time decides)", async () => {
    const { ids, sent } = rooms();
    const { id, token } = await newAccount();
    expect((await start(token)).status).toBe(200);
    await age(id, ids[0]!, 300);                                     // 5 minutes of call, 0 s reported
    expect((await call("/avatar/session/end", { token, body: { conversation_id: ids[0] }, env: TAVUS })).status).toBe(200);
    expect((await usage(token)).trial_interview_seconds).toBe(0);
    expect((await start(token)).data.reason).toBe("trial_interview_used");
    expect(sent.filter((x) => x.url.endsWith("/conversations"))).toHaveLength(1);
  });

  it("a room the server ended after its heartbeats stopped is not given back", async () => {
    const { ids } = rooms();
    const { id, token } = await newAccount();
    expect((await start(token)).status).toBe(200);
    await beat(token, ids[0]!, 10);
    await env.DB.prepare("UPDATE avatar_sessions SET last_beat = last_beat - 120, started = started - 125 WHERE conversation_id = ?")
      .bind(ids[0]).run();
    await env.DB.prepare("UPDATE accounts SET trial_interview_at = trial_interview_at - 125 WHERE account_id = ?").bind(id).run();
    expect(await sweepAvatarRooms(env.DB, Math.floor(Date.now() / 1000), null)).toBeGreaterThanOrEqual(1);
    const row = await env.DB.prepare("SELECT end_by, settled FROM avatar_sessions WHERE conversation_id = ?").bind(ids[0]).first();
    expect(row).toEqual({ end_by: "server", settled: 1 });
    expect((await usage(token)).trial_interview_seconds).toBe(0);
  });

  it("two give-back starts at the same moment: exactly one room", async () => {
    const { ids, sent } = rooms();
    const { id, token } = await newAccount();
    expect((await start(token)).status).toBe(200);
    await endRoom(ids[0]!);                                          // 0 s counted: the interviewer never appeared
    const both = await Promise.all([start(token), start(token)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 402]);
    expect(both.find((r) => r.status === 402)!.data.reason).toBe("trial_interview_used");
    expect(sent).toHaveLength(2);
    expect(await retries(id)).toBe(1);
  });

  it("a Tavus failure on a give-back leaves it available", async () => {
    const { ids } = rooms();
    const { id, token } = await newAccount();
    expect((await start(token)).status).toBe(200);
    await endRoom(ids[0]!);
    vi.restoreAllMocks();
    stubTavus(() => ({ status: 500, body: { message: "down" } }));
    expect((await start(token)).status).toBe(502);
    expect(await retries(id)).toBe(0);
    expect((await usage(token)).trial_interview_seconds).toBe(300);
  });

  it("an ended trial gets no interview and shows 0", async () => {
    const sent = stubTavus(trialRoom().reply);
    const { id, token } = await newAccount();
    await startTrial(id, 7 * DAY_SECONDS + 5);
    expect((await usage(token)).trial_interview_seconds).toBe(0);
    const r = await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    expect(r.status).toBe(402);
    expect(r.data).toMatchObject({ reason: "pass_required", access: "preview" });
    const used = await newAccount();
    await startTrial(used.id, 0, 3);                                 // ended by its 3 resumes
    expect((await usage(used.token)).trial_interview_seconds).toBe(0);
    expect((await call("/avatar/session/start", { token: used.token, body: {}, env: TAVUS })).data.reason).toBe("pass_required");
    expect(sent).toHaveLength(0);
  });
});

describe("paid interview time is held at the start and settled from the server's clock", () => {
  let seq = 0;
  const paidRooms = () => {
    const ids: string[] = [];
    const sent = stubTavus((s) => {
      if (s.url.endsWith("/end")) return { body: {} };
      if (s.method === "GET") return { body: { events: [] } };
      const cid = `c_hold_${++seq}_${Date.now()}`;
      ids.push(cid);
      return { body: { conversation_id: cid, conversation_url: `https://tavus.daily.co/${cid}` } };
    });
    return { ids, sent };
  };
  const balance = async (id: string) => await env.DB.prepare("SELECT pass_seconds, credit_seconds FROM users WHERE user = ?")
    .bind(id).first<{ pass_seconds: number; credit_seconds: number }>();
  const back = (cid: string, secs: number) =>
    env.DB.prepare("UPDATE avatar_sessions SET started = started - ? WHERE conversation_id = ?").bind(secs, cid).run();
  const now = () => Math.floor(Date.now() / 1000);

  it("a start takes a whole interview from the balance before the room exists", async () => {
    paidRooms();
    const { id, token } = await newAccount();
    await givePass(id);
    const r = await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    expect(r.status).toBe(200);
    expect(r.data.remaining).toBe(3 * INTERVIEW_SECONDS);             // the answer is unchanged
    expect(await balance(id)).toEqual({ pass_seconds: 2 * INTERVIEW_SECONDS, credit_seconds: 0 });
  });

  it("a client that sends no heartbeats is charged the room's server-measured length at the end", async () => {
    const { ids } = paidRooms();
    const { id, token } = await newAccount();
    await givePass(id);
    await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    await back(ids[0]!, 600);                                         // 10 minutes of call, 0 s reported
    expect((await call("/avatar/session/end", { token, body: { conversation_id: ids[0] }, env: TAVUS })).status).toBe(200);
    expect((await balance(id))!.pass_seconds).toBe(3 * INTERVIEW_SECONDS - (600 - AVATAR_JOIN_SECONDS));
    // A second end changes nothing.
    await call("/avatar/session/end", { token, body: { conversation_id: ids[0] }, env: TAVUS });
    expect((await balance(id))!.pass_seconds).toBe(3 * INTERVIEW_SECONDS - (600 - AVATAR_JOIN_SECONDS));
  });

  it("a short call that heartbeats normally is charged what it counted, and the rest comes back", async () => {
    const { ids } = paidRooms();
    const { id, token } = await newAccount();
    await givePass(id);
    await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    const b = await call("/avatar/heartbeat", { token, body: { seconds: 30, conversation_id: ids[0] }, env: TAVUS });
    expect(b.data).toEqual({ remaining: 3 * INTERVIEW_SECONDS - 30, stop: false, charged: 30 });
    await call("/avatar/session/end", { token, body: { conversation_id: ids[0] }, env: TAVUS });
    expect((await balance(id))!.pass_seconds).toBe(3 * INTERVIEW_SECONDS - 30);
  });

  it("a room never ended and never heard from is ended by the sweep and charged in full", async () => {
    const { ids, sent } = paidRooms();
    const { id, token } = await newAccount();
    await givePass(id);
    await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    expect(await sweepAvatarRooms(env.DB, now(), null)).toBe(0);       // just made: left alone
    await back(ids[0]!, AVATAR_FIRST_BEAT_SECONDS + 5);
    const ended: string[] = [];
    expect(await sweepAvatarRooms(env.DB, now(), async (cid) => { ended.push(cid); })).toBe(1);
    expect(ended).toEqual([ids[0]]);
    expect((await balance(id))!.pass_seconds).toBe(3 * INTERVIEW_SECONDS - (AVATAR_FIRST_BEAT_SECONDS - AVATAR_JOIN_SECONDS));
    const b = await call("/avatar/heartbeat", { token, body: { seconds: 30, conversation_id: ids[0] }, env: TAVUS });
    expect(b.data.stop).toBe(true);                                   // the server ended it
    expect(sent.length).toBeGreaterThan(0);
  });

  it("a room past its hard stop is charged at most one interview", async () => {
    const { ids } = paidRooms();
    const { id, token } = await newAccount();
    await givePass(id);
    await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    await call("/avatar/heartbeat", { token, body: { seconds: 900, conversation_id: ids[0] }, env: TAVUS });
    await back(ids[0]!, 5000);                                        // kept beating, then went quiet long ago
    await env.DB.prepare("UPDATE avatar_sessions SET last_beat = started + 1250 WHERE conversation_id = ?").bind(ids[0]).run();
    expect(await sweepAvatarRooms(env.DB, now(), null)).toBe(1);
    expect((await balance(id))!.pass_seconds).toBe(2 * INTERVIEW_SECONDS);
  });

  it("two starts at once on one interview's balance: only one room", async () => {
    const { sent } = paidRooms();
    const { id, token } = await newAccount();
    await givePass(id);
    await env.DB.prepare("UPDATE users SET pass_seconds = ? WHERE user = ?").bind(INTERVIEW_SECONDS, id).run();
    const rs = await Promise.all([0, 1, 2].map(() => call("/avatar/session/start", { token, body: {}, env: TAVUS })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(sent.filter((x) => x.url.endsWith("/conversations"))).toHaveLength(1);
    expect(await balance(id)).toEqual({ pass_seconds: 0, credit_seconds: 0 });
  });

  it("a Tavus failure gives the held time back", async () => {
    stubTavus(() => ({ status: 500, body: { message: "down" } }));
    const { id, token } = await newAccount();
    await givePass(id);
    expect((await call("/avatar/session/start", { token, body: {}, env: TAVUS })).status).toBe(502);
    expect(await balance(id)).toEqual({ pass_seconds: 3 * INTERVIEW_SECONDS, credit_seconds: 0 });
  });

  it("plan seconds are held first, purchased seconds next, and each goes back where it came from", async () => {
    const { ids } = paidRooms();
    const { id, token } = await newAccount();
    await givePass(id);
    await env.DB.prepare("UPDATE users SET pass_seconds = 1000, credit_seconds = 900 WHERE user = ?").bind(id).run();
    await call("/avatar/session/start", { token, body: {}, env: TAVUS });
    expect(await balance(id)).toEqual({ pass_seconds: 0, credit_seconds: 700 });
    await call("/avatar/heartbeat", { token, body: { seconds: 300, conversation_id: ids[0] }, env: TAVUS });
    await call("/avatar/session/end", { token, body: { conversation_id: ids[0] }, env: TAVUS });
    expect(await balance(id)).toEqual({ pass_seconds: 700, credit_seconds: 900 });
  });
});

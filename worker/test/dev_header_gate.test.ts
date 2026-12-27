// The X-Tailor-User dev fallback must never be honoured on the deployed edge, even if
// DEV_HEADER_AUTH is mistakenly "1" in production. devHeaderUser gates the header off for the
// production hosts (*.sponsorjobs.ai) while keeping it for local dev (localhost) and the tests
// (broker.test / api.test). Defence in depth on top of the var being "0" in prod.
import { describe, expect, it } from "vitest";
import { devHeaderUser } from "../src/accounts";
import type { Env } from "../src/env";

const reqAt = (url: string) =>
  new Request(url, { headers: { "X-Tailor-User": "acct_victim" } });
const withDev = (v: string) => ({ DEV_HEADER_AUTH: v } as unknown as Env);

describe("devHeaderUser host gate", () => {
  it("honours the dev header on non-production hosts when DEV_HEADER_AUTH=1", () => {
    expect(devHeaderUser(reqAt("https://broker.test/v1/jobs"), withDev("1"))).toBe("acct_victim");
    expect(devHeaderUser(reqAt("https://api.test/v1/jobs"), withDev("1"))).toBe("acct_victim");
    expect(devHeaderUser(reqAt("http://localhost:8787/v1/jobs"), withDev("1"))).toBe("acct_victim");
    expect(devHeaderUser(reqAt("http://127.0.0.1:8787/v1/jobs"), withDev("1"))).toBe("acct_victim");
  });

  it("IGNORES the dev header on production hosts even when DEV_HEADER_AUTH=1", () => {
    expect(devHeaderUser(reqAt("https://api.sponsorjobs.ai/v1/jobs"), withDev("1"))).toBeNull();
    expect(devHeaderUser(reqAt("https://admin.sponsorjobs.ai/"), withDev("1"))).toBeNull();
    expect(devHeaderUser(reqAt("https://sponsorjobs.ai/.well-known/x"), withDev("1"))).toBeNull();
    // Case-insensitive, and no subdomain can wriggle past the suffix check.
    expect(devHeaderUser(reqAt("https://API.SponsorJobs.ai/v1/jobs"), withDev("1"))).toBeNull();
    expect(devHeaderUser(reqAt("https://feed.sponsorjobs.ai/feed/x"), withDev("1"))).toBeNull();
  });

  it("never honours the header when DEV_HEADER_AUTH is not exactly 1", () => {
    expect(devHeaderUser(reqAt("https://broker.test/v1/jobs"), withDev("0"))).toBeNull();
    expect(devHeaderUser(reqAt("https://broker.test/v1/jobs"), withDev(""))).toBeNull();
  });

  it("returns null when the dev header is absent even on a dev host", () => {
    const bare = new Request("https://broker.test/v1/jobs");
    expect(devHeaderUser(bare, withDev("1"))).toBeNull();
  });
});

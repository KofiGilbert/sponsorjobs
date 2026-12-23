// limits.ts takeAll: every slot or none, in one batch, so parallel takes cannot pass a cap together
// and a refused take leaves no count behind (security batch 1, 2026-12-22).
import { describe, expect, it } from "vitest";
import { giveBack, takeAll } from "../src/limits";
import { env } from "./helpers";

let seq = 0;
const key = (p: string) => `test:${p}:${++seq}:${Date.now()}`;
const n = async (k: string) => (await env.DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM limit_counts WHERE key = ?").bind(k)
  .first<{ n: number }>())!.n;
const now = () => Math.floor(Date.now() / 1000);

describe("takeAll", () => {
  it("parallel takes never pass a cap", async () => {
    const a = key("a"), b = key("b");
    const rs = await Promise.all(Array.from({ length: 10 }, () => takeAll(env.DB, [{ key: a, cap: 3 }, { key: b, cap: 100 }], now())));
    expect(rs.filter(Boolean)).toHaveLength(3);
    expect(await n(a)).toBe(3);
    expect(await n(b)).toBe(3);                       // the refused ones counted nothing on b either
  });

  it("a refused take counts nothing on any slot, hourly send_limits rows included", async () => {
    const full = key("full"), other = key("other"), hourly = key("hourly");
    expect(await takeAll(env.DB, [{ key: full, cap: 1 }], now())).toBe(true);
    expect(await takeAll(env.DB, [{ key: other, cap: 5 }, { key: hourly, cap: 5, per: "send_hour" }, { key: full, cap: 1 }], now())).toBe(false);
    expect(await n(other)).toBe(0);
    const h = await env.DB.prepare("SELECT COUNT(*) AS c FROM send_limits WHERE key = ?").bind(hourly).first<{ c: number }>();
    expect(h!.c).toBe(0);
    // no marker rows are left behind
    const m = await env.DB.prepare("SELECT COUNT(*) AS c FROM limit_counts WHERE day = '~'").first<{ c: number }>();
    expect(m!.c).toBe(0);
  });

  it("giveBack undoes a take and never goes below zero", async () => {
    const k = key("g");
    expect(await takeAll(env.DB, [{ key: k, cap: 1 }], now())).toBe(true);
    expect(await takeAll(env.DB, [{ key: k, cap: 1 }], now())).toBe(false);
    await giveBack(env.DB, [{ key: k, cap: 1 }], now());
    await giveBack(env.DB, [{ key: k, cap: 1 }], now());
    expect(await n(k)).toBe(0);
    expect(await takeAll(env.DB, [{ key: k, cap: 1 }], now())).toBe(true);
  });
});

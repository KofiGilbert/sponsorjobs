// The company Anthropic credit, counted down (2026-12-21, Kofi: "notify admins once the company's
// anthropic credit falls below $10, or whatever value the admin sets, so that it does not fail
// silently in prod").
//
// Anthropic offers no way to read the prepaid balance (the Admin API reports spend, not what is
// left). So an admin types the balance the Console shows after each top-up, and a "warn me under"
// amount; the broker adds the list-price cost of every model call it makes (src/anthropic.ts
// complete -> cost_micro) and the dashboard shows what is left. Under the warning amount the
// Notifications column says so until the balance is set again, and the crossing is written ONCE to
// the admin log (by "system"), so it also shows on the Alerts page. Calls made with the same
// Anthropic organization elsewhere (a developer's own key) are not seen here: the real balance can
// be lower, which is why the count resets each time the balance is typed in.
//
// Money is kept in micro-dollars (1e-6 USD) as integers. One D1 row, key "ai".

import type { Env } from "./env";

const audit = (db: D1Database, now: number, admin: string, action: string, target: string, detail: string, reason: string) =>
  db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) VALUES(?, ?, ?, ?, ?, ?)")
    .bind(now, admin, action, target, detail, reason);

export const MICRO = 1_000_000;
export const DEFAULT_WARN_USD = 10;
export const MAX_BALANCE_USD = 1_000_000;

// Anthropic list prices, $ per 1M tokens (input, output), checked 2026-12-21. Cache writes cost
// 1.25x input and cache reads 0.1x input. A model not listed is priced as the dearest Opus, so the
// count errs toward warning early, never late.
const PRICES: Array<[prefix: string, inPerM: number, outPerM: number]> = [
  ["claude-fable-5-2", 8, 40], ["claude-mythos-5-2", 8, 40],
  ["claude-fable-5", 10, 50], ["claude-mythos-5", 10, 50],
  ["claude-opus-5-5", 4, 20], ["claude-opus-5", 5, 25], ["claude-opus-4", 5, 25],
  ["claude-sonnet-5-5", 2, 10], ["claude-sonnet-5", 2, 10], ["claude-sonnet-4", 3, 15],
  ["claude-haiku-5-5", 0.1, 0.5], ["claude-haiku-4-5", 1, 5],
];
const UNKNOWN: [number, number] = [5, 25];
// Claude Haiku 5.5 costs more once a prompt passes 100K tokens.
const HAIKU55_LONG = 100_000;

export function priceOf(model: string): [inPerM: number, outPerM: number] {
  const m = String(model || "").toLowerCase();
  let best: [string, number, number] | null = null;
  for (const p of PRICES) if (m.startsWith(p[0]) && (!best || p[0].length > best[0].length)) best = p;
  return best ? [best[1], best[2]] : UNKNOWN;
}

export interface RawUsage {
  input_tokens?: unknown; output_tokens?: unknown;
  cache_creation_input_tokens?: unknown; cache_read_input_tokens?: unknown;
}

/** What one call cost at list price, in micro-dollars (rounded up). */
export function costMicro(model: string, u: RawUsage): number {
  const n = (x: unknown) => Math.max(0, Number(x) || 0);
  const plain = n(u.input_tokens), write = n(u.cache_creation_input_tokens), read = n(u.cache_read_input_tokens);
  const out = n(u.output_tokens);
  let [inPerM, outPerM] = priceOf(model);
  if (String(model).toLowerCase().startsWith("claude-haiku-5-5") && plain + write + read > HAIKU55_LONG) {
    inPerM = 0.5; outPerM = 2.5;
  }
  // $ per 1M tokens is micro-dollars per token
  return Math.ceil(inPerM * (plain + 1.25 * write + 0.1 * read) + outPerM * out);
}

export interface CreditView {
  set: boolean;               // an admin has typed a balance in
  balance: number;            // USD typed in
  spent: number;              // USD counted since then
  left: number;               // balance - spent (can go below 0)
  warn: number;               // USD: warn under this
  low: boolean;               // left < warn
  set_at: number | null;      // unix seconds
  set_by: string;
  warned_at: number | null;   // when the crossing was logged
}

interface Row { balance_micro: number; spent_micro: number; warn_micro: number; set_at: number; set_by: string; warned_at: number | null }

export async function creditView(db: D1Database): Promise<CreditView> {
  const r = await db.prepare("SELECT balance_micro, spent_micro, warn_micro, set_at, set_by, warned_at FROM ai_credit WHERE key = 'ai'")
    .first<Row>();
  if (!r) {
    return { set: false, balance: 0, spent: 0, left: 0, warn: DEFAULT_WARN_USD, low: false, set_at: null, set_by: "", warned_at: null };
  }
  const left = (r.balance_micro - r.spent_micro) / MICRO;
  const warn = r.warn_micro / MICRO;
  return { set: true, balance: r.balance_micro / MICRO, spent: r.spent_micro / MICRO, left, warn, low: left < warn,
           set_at: r.set_at, set_by: r.set_by, warned_at: r.warned_at };
}

export const usd2 = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;

/** Count one call's cost. When this call takes the balance under the warning amount, log it once.
 * Never throws: counting must not break a model call. */
export async function addSpend(env: Env, micro: number, now: number): Promise<void> {
  if (!(micro > 0)) return;
  try {
    const db = env.DB;
    const crossed = await db.prepare(
      "UPDATE ai_credit SET spent_micro = spent_micro + ?1, " +
      "warned_at = CASE WHEN warned_at IS NULL AND balance_micro - spent_micro - ?1 < warn_micro THEN ?2 ELSE warned_at END " +
      "WHERE key = 'ai' RETURNING warned_at, balance_micro, spent_micro, warn_micro").bind(Math.round(micro), now)
      .first<{ warned_at: number | null; balance_micro: number; spent_micro: number; warn_micro: number }>();
    if (crossed && crossed.warned_at === now) {
      const left = (crossed.balance_micro - crossed.spent_micro) / MICRO;
      await audit(db, now, "system", "ai_credit_low", "",
        `AI credit is low: about ${usd2(left)} left (warning set at ${usd2(crossed.warn_micro / MICRO)}). Top up in the Anthropic Console, then type the new balance on the Alerts page.`,
        "").run();
    }
  } catch (err) {
    console.warn("ai credit count failed:", err instanceof Error ? err.message : err);
  }
}

export class CreditError extends Error {}

const dollars = (raw: string | null): number | null => {
  const s = String(raw ?? "").replace(/[$,\s]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};

/** The admin form: "Credit balance now" and "Warn me under". Typing the balance starts the count again. */
export async function setCredit(env: Env, admin: string, f: URLSearchParams, now: number): Promise<string> {
  const balance = dollars(f.get("balance"));
  const warnIn = dollars(f.get("warn"));
  if (balance === null || Number.isNaN(balance) || balance < 0 || balance > MAX_BALANCE_USD) {
    throw new CreditError("Type the balance the Anthropic Console shows, for example 100 or 52.40.");
  }
  const warn = warnIn === null ? DEFAULT_WARN_USD : warnIn;
  if (Number.isNaN(warn) || warn < 0 || warn > MAX_BALANCE_USD) throw new CreditError("Type the warning amount in dollars, for example 10.");
  const db = env.DB;
  const b = Math.round(balance * MICRO), w = Math.round(warn * MICRO);
  await db.batch([
    db.prepare("INSERT INTO ai_credit(key, balance_micro, spent_micro, warn_micro, set_at, set_by, warned_at) VALUES('ai', ?1, 0, ?2, ?3, ?4, NULL) " +
               "ON CONFLICT(key) DO UPDATE SET balance_micro = ?1, spent_micro = 0, warn_micro = ?2, set_at = ?3, set_by = ?4, warned_at = NULL")
      .bind(b, w, now, admin),
    audit(db, now, admin, "set_ai_credit", "", `Balance ${usd2(balance)}, warn under ${usd2(warn)}`, ""),
  ]);
  return balance < warn
    ? `Saved. ${usd2(balance)} is already under ${usd2(warn)}, so the warning stays on until you top up.`
    : `Saved. You'll be warned when about ${usd2(warn)} is left.`;
}

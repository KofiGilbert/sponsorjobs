// Daily counters for limits that are not tied to one table (migrations/0025_limits.sql). Each take
// is one guarded upsert: the check and the count are one step, so parallel requests cannot pass a
// limit together.

/** UTC day key ("2026-12-10") for unix seconds. */
export const dayKey = (now: number): string => new Date(now * 1000).toISOString().slice(0, 10);

/** Count `amount` against `key` for the day `now` falls in, unless that would pass `cap`. True when
 * it was counted. A cap of 0 or less never allows. About one call in 50 also drops rows older than
 * three days. */
export async function takeDaily(db: D1Database, key: string, now: number, cap: number, amount = 1): Promise<boolean> {
  return take(db, key, dayKey(now), now, cap, amount);
}

/** UTC hour key ("2026-12-10T13"); it sorts after its own day, so the same pruning drops it. */
export const hourKey = (now: number): string => new Date(now * 1000).toISOString().slice(0, 13);

/** As takeDaily, for the hour `now` falls in. */
export async function takeHourly(db: D1Database, key: string, now: number, cap: number, amount = 1): Promise<boolean> {
  return take(db, key, hourKey(now), now, cap, amount);
}

async function take(db: D1Database, key: string, day: string, now: number, cap: number, amount: number): Promise<boolean> {
  if (cap <= 0 || amount > cap) return false;
  const row = await db.prepare(
    "INSERT INTO limit_counts(key, day, n) VALUES(?1, ?2, ?3) " +
    "ON CONFLICT(key, day) DO UPDATE SET n = n + excluded.n WHERE n + excluded.n <= ?4 RETURNING n")
    .bind(key, day, amount, cap).first();
  if (Math.random() < 0.02) {
    await db.prepare("DELETE FROM limit_counts WHERE day < ?").bind(dayKey(now - 3 * 86_400)).run();
  }
  return Boolean(row);
}

/** How many were counted against `key` today. */
export async function countToday(db: D1Database, key: string, now: number): Promise<number> {
  const row = await db.prepare("SELECT n FROM limit_counts WHERE key = ? AND day = ?").bind(key, dayKey(now))
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** The network a client address belongs to, for per-network limits: an IPv4 address as it is, an
 * IPv6 address as its /64 (one subscriber's whole block counts once), an IPv4-mapped IPv6 address
 * as its IPv4 address. */
export function networkKey(ip: string): string {
  const raw = ip.trim().toLowerCase().split("%")[0]!;
  if (!raw.includes(":")) return raw;
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(raw);
  if (v4 && /^(::ffff:|::)/.test(raw)) return v4[1]!;
  const [head, tail] = raw.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail ? tail.split(":") : [];
  if (v4) t.splice(t.length - 1, 1, "0", "0");         // an embedded IPv4 tail fills two groups
  const groups = raw.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return raw;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

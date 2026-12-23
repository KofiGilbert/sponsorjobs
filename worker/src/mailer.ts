// Sending e-mail (the sign-in code, trial and billing mail), behind one small
// interface so the provider can change without touching the logic that sends.
//
// Chosen (2026-10): Resend's HTTPS API (secret RESEND_API_KEY). Its free plan sends 3,000 e-mails
// a month (at most 100 a day) to any recipient for $0, and verifying sponsorjobs.ai there is a
// one-click "Sign in to Cloudflare". Cloudflare's own Email Service can also send to any recipient
// from a Worker (the `send_email` binding), but outbound sending is in beta and needs the Workers
// Paid plan ($5/month); this broker runs on the free plan. The binding is supported here too
// (EMAIL), so switching later is a wrangler.jsonc change, not a code change.

import type { Env } from "./env";
import { mailDailyLimit } from "./mail_budget";

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;       // an HTML alternative (forwarded mail keeps the original's)
  reply_to?: string;   // where a reply goes (forwarded mail: the original sender); Resend only
  // The From line, when not the configured one. Forwarded mail uses a display name on our own
  // address: "<sender> via SponsorJobs" <no-reply@sponsorjobs.ai>. Never another address.
  from?: string;
}

/** What the provider reports about the team's usage after a send (Resend only; others say nothing).
 * Resend's free plan counts every e-mail the team sends, by API or by SMTP (support replies from
 * Gmail), so these can be higher than the broker's own count. */
export interface SendUsage {
  dailyUsed?: number;     // x-resend-daily-quota: used today (UTC day); "only sent to free plan users"
  monthlyUsed?: number;   // x-resend-monthly-quota: used this month
}

export interface Mailer {
  readonly name: string;
  /** Deliver one e-mail; throws on any failure (the route turns that into a clean 502). */
  send(mail: Mail): Promise<SendUsage | void>;
}

export const RESEND_API = "https://api.resend.com/emails";
export const DEFAULT_FROM = "SponsorJobs <no-reply@sponsorjobs.ai>";

class ResendMailer implements Mailer {
  readonly name = "resend";
  constructor(private key: string, private from: string) {}
  async send(m: Mail): Promise<SendUsage> {
    const res = await fetch(RESEND_API, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: m.from ?? this.from, to: [m.to], subject: m.subject, text: m.text,
        ...(m.html ? { html: m.html } : {}), ...(m.reply_to ? { reply_to: m.reply_to } : {}),
      }),
    });
    if (!res.ok) throw new Error(`resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return { dailyUsed: headerCount(res.headers.get("x-resend-daily-quota")),
             monthlyUsed: headerCount(res.headers.get("x-resend-monthly-quota")) };
  }
}

function headerCount(v: string | null): number | undefined {
  const n = v === null ? NaN : Number(v.trim());
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

class CloudflareMailer implements Mailer {
  readonly name = "cloudflare";
  constructor(private binding: SendEmailBinding, private from: string) {}
  async send(m: Mail): Promise<void> {
    // The binding's simple form has no reply-to; a forwarded message's reply goes to us then.
    await this.binding.send({ to: m.to, from: m.from ?? this.from, subject: m.subject, text: m.text,
                              ...(m.html ? { html: m.html } : {}) });
  }
}

/** Cloudflare Email Service's Workers binding (only the call used here). */
export interface SendEmailBinding {
  send(msg: { to: string; from: string; subject: string; text: string; html?: string }): Promise<unknown>;
}

/** The configured sender, or null (then e-mail sign-in answers "not configured"). Resend wins when
 * both are present. */
export function mailerFrom(env: Env): Mailer | null {
  const from = (env.EMAIL_FROM || DEFAULT_FROM).trim();
  if (env.RESEND_API_KEY) return new ResendMailer(env.RESEND_API_KEY, from);
  if (env.EMAIL && typeof env.EMAIL.send === "function") return new CloudflareMailer(env.EMAIL, from);
  return null;
}

/** The bare address inside the configured From ("SponsorJobs <no-reply@sponsorjobs.ai>" ->
 * "no-reply@sponsorjobs.ai"), for a From line with another display name. */
export function senderAddress(env: Env): string {
  const from = (env.EMAIL_FROM || DEFAULT_FROM).trim();
  const m = /<([^>]+)>/.exec(from);
  return m ? m[1]!.trim() : from;
}

/** At 80% of the day's limit (src/mail_budget.ts mailDailyLimit: 100 on Resend's free plan, or what
 * an admin set on the Health page), one alert e-mail goes to QUOTA_ALERT_TO (once a day). */
export const QUOTA_ALERT_SHARE = 80;
export const quotaAlertAt = (limit: number) => Math.max(1, Math.floor((limit * QUOTA_ALERT_SHARE) / 100));
export const QUOTA_ALERT_TO = "support@sponsorjobs.ai";

/** One more e-mail sent today, for the admin dashboard's Resend quota line and the 80% alert.
 * `usage` is what Resend reported on that send (the whole team's count, Gmail support replies
 * included); the day keeps the highest it has seen. A counting or alert hiccup must never fail a
 * send that has already gone out, so this only logs. */
export async function countSend(env: Env, now: number, usage?: SendUsage | void): Promise<void> {
  const day = new Date(now * 1000).toISOString().slice(0, 10);
  let row: { n: number; team_n: number; alerted: number } | null;
  try {
    row = await env.DB.prepare(
      "INSERT INTO email_sends(day, n, team_n, team_month) VALUES(?, 1, ?, ?) ON CONFLICT(day) DO UPDATE SET " +
      "n = n + 1, team_n = MAX(team_n, excluded.team_n), team_month = MAX(team_month, excluded.team_month) " +
      "RETURNING n, team_n, alerted")
      .bind(day, usage?.dailyUsed ?? 0, usage?.monthlyUsed ?? 0).first();
  } catch (err) {
    console.error("email_sends count failed:", err instanceof Error ? err.message : err);
    return;
  }
  const used = Math.max(Number(row?.n ?? 0), Number(row?.team_n ?? 0));
  if (!row || Number(row.alerted)) return;
  const limit = await mailDailyLimit(env);
  if (used < quotaAlertAt(limit)) return;
  await sendQuotaAlert(env, now, day, used, limit);
}

/** The once-a-day "Resend is nearly full" e-mail. The day's row is claimed first, so two sends
 * crossing 80% together still alert once. */
async function sendQuotaAlert(env: Env, now: number, day: string, used: number, limit: number): Promise<void> {
  try {
    const claim = await env.DB.prepare("UPDATE email_sends SET alerted = 1 WHERE day = ? AND alerted = 0").bind(day).run();
    if ((claim.meta.changes ?? 0) === 0) return;
    const mailer = mailerFrom(env);
    if (!mailer) return;
    const left = Math.max(0, limit - used);
    await mailer.send({
      to: (env.QUOTA_ALERT_TO || QUOTA_ALERT_TO).trim(),
      subject: `Resend: ${used} of ${limit} e-mails used today`,
      text: `SponsorJobs has sent ${used} of the ${limit} e-mails the plan allows today, ` +
            `so ${left} are left. Sign-in codes, trial and billing mail and support replies all share this limit. ` +
            "At the limit, Resend stops sending until midnight UTC (6 PM Chicago time in winter, 7 PM in summer), " +
            "and people cannot get sign-in codes.\n\n" +
            "To raise the limit: a bigger Resend plan (Pro is $20 a month; resend.com, Settings, Billing), " +
            "then set the new daily limit on the admin Health page.\n",
    });
    await env.DB.prepare("UPDATE email_sends SET n = n + 1 WHERE day = ?").bind(day).run();   // the alert itself
  } catch (err) {
    console.error("Resend quota alert failed:", err instanceof Error ? err.message : err);
  }
}

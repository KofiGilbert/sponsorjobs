// Maud in the admin dashboard, phase A (2026-12-17): the Annalisa bubble from the owner's Supercash
// admin (FloatingRobotWidget.jsx), rebuilt for this server-rendered dashboard. No AI in phase A
// beyond the Support page's own "Tell Maud" draft.
//
// Every admin page carries Maud's face, fixed bottom-right (the admin may drag it; the place is kept
// in the browser's localStorage and it never moves by itself). A click opens a panel with two views:
//   Cases  the open support cases (src/support.ts queue: waiting first, oldest first). A case opens in
//          the panel: the request, the messages, the person (whole e-mail, plan), Reply, Tell Maud
//          (the draft fills the box, never sent by itself) and Close, the same functions and the same
//          admin_actions rows as the Support page (src/admin_support.ts). "Open full page" links there.
//   Team   1:1 messages between admins (migration 0034 admin_messages), each known by their Access
//          e-mail; only e-mails in ADMIN_EMAILS can send or receive.
//
// Routes (behind the same Access check as every admin page; POSTs need this host's own origin):
//   GET  /maud/avatar.webp           Maud's face (src/admin_maud_avatar.ts)
//   GET  /maud/poll?view=...         counts, and what the open view needs (see poll() below). Reads only:
//                                    the one write is admin_seen, at most once every 5 minutes an admin.
//   POST /maud/case/<ref>/reply      {text}
//   POST /maud/case/<ref>/coach      {note} -> {draft}
//   POST /maud/case/<ref>/close      {reason, note?}
//   POST /maud/team/send             {to, body}
//   POST /maud/team/read             {with}: marks that admin's messages to me read
//
// The bubble polls every 10 s while the panel is open, every 60 s while it is closed, and not at all
// while the tab is hidden.

import { STATUS_LABEL, userDetail } from "./admin_data";
import { trialLine } from "./admin_pages";
import { CLOSE_LABEL, REASON_LABEL, replyFlash, showsTrial } from "./admin_support";
import { esc } from "./admin_ui";
import { MAUD_AVATAR_WEBP_B64 } from "./admin_maud_avatar";
import type { Env } from "./env";
import {
  CLOSE_REASONS, caseByRef, cleanText, closeCase, coachDraft, COACH_MAX_INSTRUCTION, MAX_TEAM_MESSAGE, messagesOf, queue,
  isSiteCase, SupportError, teamReply,
} from "./support";

export const MAUD_PATH = /^\/maud\/(?:avatar\.webp|poll|case\/(SJ-\d{4,6})\/(reply|coach|close)|team\/(send|read))$/;
export const DM_MAX = 2000;
export const SEEN_EVERY = 300;                       // admin_seen is written at most this often (seconds)
/** A dot beside an admin seen this recently. admin_seen moves only every SEEN_EVERY seconds, so a
 * window of SEEN_EVERY + 2 minutes keeps the dot steady for an admin who is still here. */
export const ONLINE_SECONDS = SEEN_EVERY + 120;
export const CASES_IN_PANEL = 50;
export const DM_PAGE = 200;

const SECURITY = {
  "cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY",
  "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow",
};
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...SECURITY } });

/** The e-mails ADMIN_EMAILS lets in (lower case), the same list src/access.ts checks. */
export const adminEmails = (env: Env): string[] =>
  (env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);

// ---- admin_seen: at most one write every 5 minutes an admin ----------------------------------- //

const seenMemo = new Map<string, number>();
/** Tests only. */
export function resetSeenMemo(): void { seenMemo.clear(); }

/** Note that this admin has the dashboard open. An isolate skips the database entirely within 5
 * minutes of its last write, and the statement itself only changes a row older than that. */
export async function touchSeen(db: D1Database, email: string, now: number): Promise<void> {
  const last = seenMemo.get(email);
  if (last !== undefined && now - last < SEEN_EVERY) return;
  seenMemo.set(email, now);
  try {
    await db.prepare("INSERT INTO admin_seen(email, last_seen) VALUES(?, ?) ON CONFLICT(email) DO UPDATE SET last_seen = excluded.last_seen " +
                     "WHERE admin_seen.last_seen <= ?").bind(email, now, now - SEEN_EVERY).run();
  } catch (err) {
    console.error("admin_seen:", err instanceof Error ? err.message : err);
  }
}

// ---- reads ----------------------------------------------------------------------------------- //

interface Counts { waiting: number; waiting_at: number; unread: number }

async function counts(db: D1Database, me: string): Promise<Counts> {
  const [w, u] = await db.batch([
    db.prepare("SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM support_cases WHERE status = 'waiting'"),
    db.prepare("SELECT COUNT(*) AS n FROM admin_messages WHERE to_email = ? AND read_at IS NULL").bind(me),
  ]);
  const wr = w!.results[0] as { n: number; last: number | null } | undefined;
  return { waiting: Number(wr?.n ?? 0), waiting_at: Number(wr?.last ?? 0), unread: Number((u!.results[0] as { n: number } | undefined)?.n ?? 0) };
}

const clip = (t: string | null | undefined, n: number) => {
  const s = String(t ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

async function casesView(db: D1Database) {
  const rows = await queue(db, { closed: false, limit: CASES_IN_PANEL });
  return rows.map((r) => ({
    ref: r.ref, status: r.status, person: r.email || r.account_id, reason: REASON_LABEL[r.reason] ?? r.reason,
    created_at: r.created_at, updated_at: r.updated_at,
    last: clip(r.last_text ?? r.summary, 90), last_team: r.last_sender === "team",
  }));
}

async function caseView(env: Env, ref: string, since: number, now: number) {
  const c = await caseByRef(env.DB, ref);
  if (!c) return null;
  const msgs = await messagesOf(env.DB, c.id, { since, context: true });
  const out: Record<string, unknown> = {
    ref: c.ref, status: c.status, summary: c.summary, created_at: c.created_at, href: `/support/${encodeURIComponent(c.ref)}`,
    close_reason: c.close_reason ? CLOSE_LABEL[c.close_reason] ?? c.close_reason : null,
  };
  if (!since) {
    // The person, once, when the case first opens in the panel (as on the case page).
    const u = await userDetail(env.DB, c.account_id, now);
    const status = u?.status ?? "no_trial";
    Object.assign(out, {
      person: c.email || c.account_id, user_href: isSiteCase(c) ? `/support/${encodeURIComponent(c.ref)}` : `/users/${encodeURIComponent(c.account_id)}`,
      plan: STATUS_LABEL[status] ?? status, trial: showsTrial(status) && u ? trialLine(u, now) : null,
      app: isSiteCase(c) ? "Website chat, replies go by email" : [c.app_version, c.os].filter(Boolean).join(", ") || "unknown", reason: REASON_LABEL[c.reason] ?? c.reason,
    });
  }
  // `by`: a team message's chat name (src/team_profiles.ts), else the panel says "SponsorJobs team"
  return { case: out, messages: msgs.map((m) => ({ id: m.id, sender: m.sender, text: m.text, at: m.created_at, context: m.context ? 1 : 0,
                                                   ...(m.sender === "team" ? { by: m.author_name || null } : {}) })) };
}

async function teamView(env: Env, me: string, now: number) {
  const allowed = adminEmails(env).filter((e) => e !== me);
  if (!allowed.length) return [];
  const marks = allowed.map(() => "?").join(", ");
  const [seen, unread] = await env.DB.batch([
    env.DB.prepare(`SELECT email, last_seen FROM admin_seen WHERE email IN (${marks})`).bind(...allowed),
    env.DB.prepare("SELECT from_email, COUNT(*) AS n FROM admin_messages WHERE to_email = ? AND read_at IS NULL GROUP BY from_email").bind(me),
  ]);
  const un = new Map((unread!.results as Array<{ from_email: string; n: number }>).map((r) => [r.from_email, Number(r.n) || 0]));
  return (seen!.results as Array<{ email: string; last_seen: number }>)
    .map((r) => ({ email: r.email, last_seen: r.last_seen, online: now - r.last_seen <= ONLINE_SECONDS, unread: un.get(r.email) ?? 0 }))
    .sort((a, b) => b.unread - a.unread || b.last_seen - a.last_seen);
}

async function dmView(db: D1Database, me: string, other: string, since: number) {
  const rows = (await db.prepare("SELECT id, at, from_email, body, read_at FROM admin_messages " +
    "WHERE ((from_email = ? AND to_email = ?) OR (from_email = ? AND to_email = ?)) AND id > ? ORDER BY id DESC LIMIT ?")
    .bind(me, other, other, me, since, DM_PAGE).all<{ id: number; at: number; from_email: string; body: string; read_at: number | null }>()).results;
  return rows.reverse().map((r) => ({ id: r.id, at: r.at, mine: r.from_email === me, body: r.body, read: r.read_at !== null }));
}

const intParam = (v: string | null) => Math.max(0, Number.parseInt(v ?? "0", 10) || 0);

/** GET /maud/poll?view=closed|cases|case|team|dm[&ref=SJ-1234|&with=<e-mail>][&since=<id>]: the counts
 * (waiting cases, my unread messages), plus the open view's rows. Never writes. */
async function poll(env: Env, url: URL, me: string, now: number): Promise<Response> {
  const q = url.searchParams;
  const view = q.get("view") ?? "closed";
  const since = intParam(q.get("since"));
  const c = await counts(env.DB, me);
  const base = { me, waiting: c.waiting, waiting_at: c.waiting_at, unread: c.unread, now };
  if (view === "cases") return json({ ...base, cases: await casesView(env.DB) });
  if (view === "case") {
    const ref = q.get("ref") ?? "";
    const v = /^SJ-\d{4,6}$/.test(ref) ? await caseView(env, ref, since, now) : null;
    return v ? json({ ...base, ...v }) : json({ ...base, error: "No case with that number." }, 404);
  }
  if (view === "team") return json({ ...base, admins: await teamView(env, me, now) });
  if (view === "dm") {
    const other = (q.get("with") ?? "").trim().toLowerCase();
    if (other === me || !adminEmails(env).includes(other)) return json({ ...base, error: "Not an admin." }, 404);
    return json({ ...base, with: other, messages: await dmView(env.DB, me, other, since) });
  }
  return json(base);
}

// ---- writes ---------------------------------------------------------------------------------- //

/** The bubble's forms: url-encoded, the Support page's cap (a reply may be 4,000 characters). */
async function formOf(req: Request): Promise<URLSearchParams> {
  const text = await req.text();
  return new URLSearchParams(text.length > 40_000 ? "" : text);
}

export async function sendDm(env: Env, me: string, toRaw: string, raw: string, now: number) {
  const to = toRaw.trim().toLowerCase();
  if (to === me || !adminEmails(env).includes(to)) throw new SupportError("You can only write to another admin.");
  const body = cleanText(raw, DM_MAX);
  if (!body) throw new SupportError("Type a message first.");
  if (String(raw).trim().length > DM_MAX) throw new SupportError(`A message is at most ${DM_MAX} characters.`);
  const row = await env.DB.prepare("INSERT INTO admin_messages(at, from_email, to_email, body) VALUES(?, ?, ?, ?) RETURNING id, at")
    .bind(now, me, to, body).first<{ id: number; at: number }>();
  return { id: row!.id, at: row!.at, mine: true, body, read: false };
}

export async function markRead(env: Env, me: string, otherRaw: string, now: number): Promise<number> {
  const other = otherRaw.trim().toLowerCase();
  if (!adminEmails(env).includes(other)) return 0;
  const r = await env.DB.prepare("UPDATE admin_messages SET read_at = ? WHERE to_email = ? AND from_email = ? AND read_at IS NULL")
    .bind(now, me, other).run();
  return r.meta.changes ?? 0;
}

let avatarBytes: Uint8Array | null = null;
function avatar(): Response {
  if (!avatarBytes) avatarBytes = Uint8Array.from(atob(MAUD_AVATAR_WEBP_B64), (ch) => ch.charCodeAt(0));
  return new Response(avatarBytes, { headers: { ...SECURITY, "content-type": "image/webp", "cache-control": "private, max-age=86400" } });
}

/** admin.ts calls this for /maud/* after the Access check. `sameOrigin` is the dashboard's POST check. */
export async function handleMaud(req: Request, env: Env, url: URL, path: string, me: string, now: number, sameOrigin: boolean): Promise<Response | null> {
  const m = MAUD_PATH.exec(path);
  if (!m) return null;
  if (req.method === "GET" || req.method === "HEAD") {
    if (path === "/maud/avatar.webp") return avatar();
    if (path === "/maud/poll") return poll(env, url, me, now);
    return json({ error: "Method not allowed" }, 405);
  }
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!sameOrigin) return json({ error: "Forbidden" }, 403);
  const f = await formOf(req);
  try {
    const [, ref, verb, team] = m;
    if (ref && verb === "reply") {
      const { emailed } = await teamReply(env, me, ref, f.get("text") ?? "", now);
      const flash = replyFlash(emailed);
      return json({ ok: true, text: flash.text });
    }
    if (ref && verb === "close") {
      await closeCase(env, me, ref, f.get("reason") ?? "", f.get("note") ?? "", now);
      return json({ ok: true, text: "Case closed. They can rate it in Maud." });
    }
    if (ref && verb === "coach") {
      // As on the Support page: the draft comes back to fill the reply box; nothing is sent or stored.
      const c = await caseByRef(env.DB, ref);
      if (!c) throw new SupportError("No case with that number.");
      if (c.status === "closed") throw new SupportError("This case is closed.");
      const draft = await coachDraft(env, c, await messagesOf(env.DB, c.id, { context: true }), f.get("note") ?? "");
      return json({ ok: true, draft, text: "Maud drafted a reply. Edit it, then send." });
    }
    if (team === "send") return json({ ok: true, message: await sendDm(env, me, f.get("to") ?? "", f.get("body") ?? "", now) });
    if (team === "read") return json({ ok: true, marked: await markRead(env, me, f.get("with") ?? "", now) });
  } catch (e) {
    if (e instanceof SupportError) return json({ error: e.message }, 400);
    throw e;
  }
  return null;
}

// ---- the bubble's markup, styles and script ---------------------------------------------------- //

// Phosphor icons, the kit's set: Duotone at the kit's 8% for the header's two views, Regular for the
// small controls (as src/admin_icons.ts does).
const SVG = (d: string, size = 16) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true">${d}</svg>`;
const I = {
  headset: '<path d="M80,144v40a16,16,0,0,1-16,16H48a16,16,0,0,1-16-16V128H64A16,16,0,0,1,80,144Zm112-16a16,16,0,0,0-16,16v40a16,16,0,0,0,16,16h32V128Z" opacity="0.08"/><path d="M201.89,54.66A104.08,104.08,0,0,0,24,128v56a24,24,0,0,0,24,24H64a24,24,0,0,0,24-24V144a24,24,0,0,0-24-24H40.36A88.12,88.12,0,0,1,190.54,65.93,87.39,87.39,0,0,1,215.65,120H192a24,24,0,0,0-24,24v40a24,24,0,0,0,24,24h24a24,24,0,0,1-24,24H136a8,8,0,0,0,0,16h56a40,40,0,0,0,40-40V128A103.41,103.41,0,0,0,201.89,54.66ZM64,136a8,8,0,0,1,8,8v40a8,8,0,0,1-8,8H48a8,8,0,0,1-8-8V136Zm128,56a8,8,0,0,1-8-8V144a8,8,0,0,1,8-8h24v56Z"/>',
  chats: '<path d="M231.66,213.73a8,8,0,0,1-9.93,9.93L194,215.5A72.05,72.05,0,0,1,92.06,175.89h0c1.31.07,2.62.11,3.94.11a72,72,0,0,0,67.93-95.88h0A72,72,0,0,1,223.5,186Z" opacity="0.08"/><path d="M232.07,186.76a80,80,0,0,0-62.5-114.17A80,80,0,1,0,23.93,138.76l-7.27,24.71a16,16,0,0,0,19.87,19.87l24.71-7.27a80.39,80.39,0,0,0,25.18,7.35,80,80,0,0,0,108.34,40.65l24.71,7.27a16,16,0,0,0,19.87-19.86ZM62,159.5a8.28,8.28,0,0,0-2.26.32L32,168l8.17-27.76a8,8,0,0,0-.63-6,64,64,0,1,1,26.26,26.26A8,8,0,0,0,62,159.5Zm153.79,28.73L224,216l-27.76-8.17a8,8,0,0,0-6,.63,64.05,64.05,0,0,1-85.87-24.88A79.93,79.93,0,0,0,174.7,89.71a64,64,0,0,1,41.75,92.48A8,8,0,0,0,215.82,188.23Z"/>',
  soundOn: '<path d="M155.51,24.81a8,8,0,0,0-8.42.88L77.25,80H32A16,16,0,0,0,16,96v64a16,16,0,0,0,16,16H77.25l69.84,54.31A8,8,0,0,0,160,224V32A8,8,0,0,0,155.51,24.81ZM32,96H72v64H32ZM144,207.64,88,164.09V91.91l56-43.55Zm54-106.08a40,40,0,0,1,0,52.88,8,8,0,0,1-12-10.58,24,24,0,0,0,0-31.72,8,8,0,0,1,12-10.58ZM248,128a79.9,79.9,0,0,1-20.37,53.34,8,8,0,0,1-11.92-10.67,64,64,0,0,0,0-85.33,8,8,0,1,1,11.92-10.67A79.83,79.83,0,0,1,248,128Z"/>',
  soundOff: '<path d="M53.92,34.62A8,8,0,1,0,42.08,45.38L73.55,80H32A16,16,0,0,0,16,96v64a16,16,0,0,0,16,16H77.25l69.84,54.31A8,8,0,0,0,160,224V175.09l42.08,46.29a8,8,0,1,0,11.84-10.76ZM32,96H72v64H32ZM144,207.64,88,164.09V95.89l56,61.6Zm42-63.77a24,24,0,0,0,0-31.72,8,8,0,1,1,12-10.57,40,40,0,0,1,0,52.88,8,8,0,0,1-12-10.59Zm-80.16-76a8,8,0,0,1,1.4-11.23l39.85-31A8,8,0,0,1,160,32v74.83a8,8,0,0,1-16,0V48.36l-26.94,21A8,8,0,0,1,105.84,67.91ZM248,128a79.9,79.9,0,0,1-20.37,53.34,8,8,0,0,1-11.92-10.67,64,64,0,0,0,0-85.33,8,8,0,1,1,11.92-10.67A79.83,79.83,0,0,1,248,128Z"/>',
  x: '<path d="M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z"/>',
  back: '<path d="M224,128a8,8,0,0,1-8,8H59.31l58.35,58.34a8,8,0,0,1-11.32,11.32l-72-72a8,8,0,0,1,0-11.32l72-72a8,8,0,0,1,11.32,11.32L59.31,120H216A8,8,0,0,1,224,128Z"/>',
};

/** The bubble for every admin page. Only `me` (the admin's own Access e-mail) and the waiting count
 * come from outside, both escaped; everything the polls bring is put in with textContent. */
export function maudBubble(o: { me: string; waiting: number }): string {
  const w = Math.max(0, Math.floor(o.waiting) || 0);
  const reasons = CLOSE_REASONS.map((r) => `<option value="${r}">${esc(CLOSE_LABEL[r])}</option>`).join("");
  return `<style>${MAUD_CSS}</style>
<div id="maud" class="maud-root" data-me="${esc(o.me)}" data-waiting="${w}">
<button type="button" class="maud-av" aria-label="Maud" aria-expanded="false" aria-controls="maudPanel" title="Maud"><span class="maud-face"><img src="/maud/avatar.webp" alt="" draggable="false"></span><span class="maud-n"${w ? "" : " hidden"}>${w}</span></button>
<section id="maudPanel" class="maud-panel" role="dialog" aria-label="Maud" hidden>
<header class="maud-head"><span class="maud-hface" aria-hidden="true"><img src="/maud/avatar.webp" alt="" draggable="false"></span><span class="maud-name">Maud</span>
<button type="button" class="hbtn maud-tab" data-view="cases" title="Cases" aria-label="Cases">${SVG(I.headset)}<span class="maud-c" hidden></span></button>
<button type="button" class="hbtn maud-tab" data-view="team" title="Team" aria-label="Team">${SVG(I.chats)}<span class="maud-c" hidden></span></button>
<button type="button" class="hbtn maud-sound" title="Sound for new cases: off" aria-label="Sound for new cases" aria-pressed="false"><span class="maud-off">${SVG(I.soundOff)}</span><span class="maud-on" hidden>${SVG(I.soundOn)}</span></button>
<button type="button" class="hbtn maud-x" title="Close" aria-label="Close">${SVG(I.x)}</button></header>
<div class="maud-bar"><button type="button" class="hbtn maud-back" title="Back" aria-label="Back" hidden>${SVG(I.back)}</button><span class="maud-title">Open cases</span><span class="maud-aside muted small"></span></div>
<div class="maud-body" aria-live="polite"></div>
<div class="maud-foot" hidden>
<div class="maud-case" hidden><div class="ltabs"><button type="button" class="ltab on" data-act="reply">Reply</button><button type="button" class="ltab" data-act="coach">Tell Maud</button><button type="button" class="ltab" data-act="close">Close</button></div>
<form class="act" data-act="reply"><textarea name="text" required maxlength="${MAX_TEAM_MESSAGE}" placeholder="Write to them. It shows in their Maud as SponsorJobs team." aria-label="Reply"></textarea><div class="row"><button class="btn primary" type="submit">Send</button><span class="muted small maud-note"></span></div></form>
<form class="act" data-act="coach" hidden><textarea name="note" required maxlength="${COACH_MAX_INSTRUCTION}" placeholder="What should Maud tell them? For example: refunds take 5 to 10 days." aria-label="What Maud should tell them"></textarea><div class="row"><button class="btn primary" type="submit">Draft reply</button><span class="muted small maud-note">Maud drafts it. You edit and send it.</span></div></form>
<form class="act" data-act="close" hidden><div class="row"><select name="reason" aria-label="Reason">${reasons}</select><input type="text" name="note" maxlength="300" placeholder="Note (optional)" aria-label="Note"><button class="btn primary" type="submit">Close case</button></div><span class="muted small maud-note"></span></form></div>
<form class="act maud-dm" hidden><textarea name="body" required maxlength="${DM_MAX}" placeholder="Write a message" aria-label="Message"></textarea><div class="row"><button class="btn primary" type="submit">Send</button><span class="muted small maud-note"></span></div></form>
</div>
</section></div>
<script>${MAUD_SCRIPT}</script>`;
}

// The panel: about 400x580, the dashboard's tokens (light and dark follow the page). The face is
// fitted like the app's Maud chat header (2026-12-17): the whole head (ears, pencil, arms) with room
// around it, on a light blue tint. The still is 778x740 and the head's opaque box is x 174..590,
// y 192..564; the app draws it 52 px wide at -7.5, -7.3 in a 36 px circle (head about 78% of the
// circle, centred). Both faces here use the same fit scaled to their circle: the bubble's 54 px
// (56 less its border) and the header's 24 px.
const MAUD_CSS = `
.maud-root{position:fixed;right:24px;bottom:24px;z-index:40;font-size:14px;line-height:20px}
.maud-av{display:block;position:relative;width:56px;height:56px;padding:0;border:1px solid var(--ln);border-radius:50%;background:var(--bg);cursor:pointer;touch-action:none;box-shadow:0 8px 24px rgba(0,0,0,.08)}
.maud-av:hover{background:var(--fill)}.maud-root.dragging .maud-av{cursor:grabbing}
.maud-root{--maud-tint:#DCE5FF}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .maud-root{--maud-tint:#324066}}
:root[data-theme="dark"] .maud-root{--maud-tint:#324066}
.maud-face,.maud-hface{position:absolute;inset:0;border-radius:50%;overflow:hidden;pointer-events:none;background:var(--maud-tint)}
.maud-face img{position:absolute;left:-11.25px;top:-10.95px;width:78px;height:auto;pointer-events:none;user-select:none}
.maud-n{position:absolute;top:-2px;right:-2px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--bad);color:#fff;font-size:12px;line-height:18px;font-weight:600;text-align:center}
.maud-panel{position:fixed;width:400px;height:580px;max-height:calc(100vh - 32px);display:flex;flex-direction:column;background:var(--menu);color:var(--t1);border:1px solid var(--ln);border-radius:20px;box-shadow:0 8px 24px rgba(0,0,0,.08);overflow:hidden;z-index:41}
.maud-panel[hidden],.maud-root [hidden]{display:none !important}
.maud-head{display:flex;align-items:center;gap:8px;padding:12px 12px 12px 16px;border-bottom:1px solid var(--ln)}
.maud-hface{position:relative;display:block;width:24px;height:24px;flex:none}
.maud-hface img{position:absolute;left:-5px;top:-4.87px;width:34.67px;height:auto}
.maud-name{flex:1;font-weight:600}
.maud-head .hbtn{border:0;background:none;color:var(--t1);cursor:pointer;font:inherit}
.maud-head .maud-tab.on{background:var(--fill)}
.maud-c{position:absolute;top:-6px;right:-8px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:var(--bad);color:#fff;font-size:11px;line-height:16px;font-weight:600;text-align:center}
.maud-bar{display:flex;align-items:center;gap:8px;padding:8px 16px;min-height:40px}
.maud-bar .hbtn{border:0;background:none;color:var(--t1);cursor:pointer}
.maud-title{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.maud-aside{margin-left:auto;white-space:nowrap}
.maud-body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:0 16px 16px;display:flex;flex-direction:column;gap:4px}
.maud-row{display:flex;flex-direction:column;gap:2px;width:100%;text-align:left;border:0;background:none;color:var(--t1);font:inherit;padding:8px;border-radius:12px;cursor:pointer}
.maud-row:hover{background:var(--fill)}.maud-row .r{display:flex;align-items:center;gap:8px;min-width:0}
.maud-row .grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.maud-row .who{white-space:normal}
.maud-row .last{color:var(--t2);font-size:12px;line-height:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.maud-un{min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:var(--bad);color:#fff;font-size:11px;line-height:16px;font-weight:600;text-align:center}
.maud-empty{color:var(--t2);padding:8px}
.maud-facts{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 12px;margin:0 0 8px;font-size:12px;line-height:16px}.maud-facts dt{color:var(--t2)}.maud-facts dd{margin:0;overflow-wrap:anywhere}
.maud-facts a,.maud-open{text-decoration:underline;text-decoration-color:var(--t3);text-underline-offset:3px}
.maud-root .thread{gap:8px}.maud-root .tm{max-width:88%}.maud-root .tm .tb{background:var(--block)}.maud-root .tm.team .tb{background:var(--ka);color:#000}
.maud-root .tm.ctx .tb{background:transparent}.maud-root .tm.mine{align-self:flex-end;align-items:flex-end}.maud-root .tm.mine .tb{background:var(--ka);color:#000}
.maud-foot{border-top:1px solid var(--ln);padding:12px 16px;display:flex;flex-direction:column;gap:8px}
.maud-case{display:flex;flex-direction:column;gap:8px}
.maud-foot .ltab{border:0;background:none;font:inherit;padding:0;cursor:pointer}
.maud-foot textarea{min-height:64px;max-height:160px}
@media (max-width:520px){.maud-panel{left:0 !important;top:0 !important;width:100vw;height:100vh;max-height:none;border-radius:0}}
`;

/** The bubble's script (the CSP allows it by hash, like the ⌘K one). Text from the server goes in
 * with textContent only. Polls: 10 s open, 60 s closed, none while the tab is hidden. */
export const MAUD_SCRIPT = String.raw`(function(){
var root=document.getElementById('maud');if(!root)return;
var av=root.querySelector('.maud-av'),panel=root.querySelector('.maud-panel'),body=root.querySelector('.maud-body'),
 title=root.querySelector('.maud-title'),aside=root.querySelector('.maud-aside'),back=root.querySelector('.maud-back'),
 foot=root.querySelector('.maud-foot'),caseBox=root.querySelector('.maud-case'),dmForm=root.querySelector('.maud-dm'),
 badge=root.querySelector('.maud-n'),tabs=root.querySelectorAll('.maud-tab'),sound=root.querySelector('.maud-sound'),
 me=root.getAttribute('data-me')||'';
var POS='sj-admin-maud-pos',SND='sj-admin-maud-sound',baseTitle=document.title;
var st={open:false,view:'cases',ref:'',other:'',since:0,waiting:+root.getAttribute('data-waiting')||0,waitingAt:-1,unread:0,timer:0,busy:false,again:false};
function el(t,c,txt){var e=document.createElement(t);if(c)e.className=c;if(txt!=null)e.textContent=txt;return e;}
// the dashboard's own wording (src/admin_ui.ts ago)
function ago(s,now){if(!s)return 'never';var d=Math.max(0,now-s);if(d<60)return 'Just now';
 function u(n,w){return n+' '+w+(n===1?'':'s')+' ago';}
 if(d<3600)return u(Math.floor(d/60),'minute');if(d<86400)return u(Math.floor(d/3600),'hour');return u(Math.floor(d/86400),'day');}
function agoL(s,now){var t=ago(s,now);return t==='Just now'?'just now':t;}
// ---- place: kept in localStorage, moved only by the admin's drag; kept on screen ----
function clamp(p){var w=56,m=8;return{right:Math.max(m,Math.min(window.innerWidth-w-m,p.right)),bottom:Math.max(m,Math.min(window.innerHeight-w-m,p.bottom))};}
function saved(){try{var p=JSON.parse(localStorage.getItem(POS)||'null');if(p&&isFinite(p.right)&&isFinite(p.bottom))return p;}catch(e){}return{right:24,bottom:24};}
function place(){var p=clamp(saved());root.style.right=p.right+'px';root.style.bottom=p.bottom+'px';if(st.open)placePanel();}
function placePanel(){if(window.innerWidth<=520){panel.style.left='0';panel.style.top='0';return;}
 var r=av.getBoundingClientRect(),pw=panel.offsetWidth||400,ph=panel.offsetHeight||580,m=16;
 var left=r.left+r.width/2>window.innerWidth/2?r.right-pw:r.left;
 var top=r.top-ph-12;if(top<m)top=Math.min(window.innerHeight-ph-m,r.bottom+12);
 panel.style.left=Math.max(m,Math.min(window.innerWidth-pw-m,left))+'px';panel.style.top=Math.max(m,top)+'px';}
var drag=null,moved=false;
av.addEventListener('pointerdown',function(e){if(e.button!==0)return;var p=clamp(saved());drag={x:e.clientX,y:e.clientY,r:p.right,b:p.bottom};moved=false;av.setPointerCapture(e.pointerId);});
av.addEventListener('pointermove',function(e){if(!drag)return;var dx=drag.x-e.clientX,dy=drag.y-e.clientY;
 if(!moved&&Math.abs(dx)+Math.abs(dy)<5)return;moved=true;root.classList.add('dragging');
 var p=clamp({right:drag.r+dx,bottom:drag.b+dy});root.style.right=p.right+'px';root.style.bottom=p.bottom+'px';if(st.open)placePanel();});
av.addEventListener('pointerup',function(){if(!drag)return;drag=null;root.classList.remove('dragging');
 if(moved){try{localStorage.setItem(POS,JSON.stringify({right:parseInt(root.style.right,10),bottom:parseInt(root.style.bottom,10)}));}catch(e){}}});
av.addEventListener('click',function(e){if(moved){moved=false;e.preventDefault();return;}toggle(!st.open);});
window.addEventListener('resize',place);
// ---- sound: off until the admin turns it on here ----
var ac=null;function soundOn(){try{return localStorage.getItem(SND)==='1';}catch(e){return false;}}
function showSound(){var on=soundOn();sound.setAttribute('aria-pressed',on?'true':'false');sound.title=on?'Sound for new cases: on':'Sound for new cases: off';
 sound.querySelector('.maud-on').hidden=!on;sound.querySelector('.maud-off').hidden=on;}
function setSound(on){try{localStorage.setItem(SND,on?'1':'0');}catch(e){}if(on&&!ac){try{ac=new(window.AudioContext||window.webkitAudioContext)();}catch(e){}}showSound();}
sound.addEventListener('click',function(){setSound(!soundOn());});
function chime(){if(!soundOn())return;try{if(!ac)ac=new(window.AudioContext||window.webkitAudioContext)();if(ac.state==='suspended')ac.resume();
 var t=ac.currentTime,o=ac.createOscillator(),g=ac.createGain();o.type='sine';o.frequency.setValueAtTime(880,t);o.frequency.exponentialRampToValueAtTime(660,t+.25);
 g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.06,t+.02);g.gain.exponentialRampToValueAtTime(.0001,t+.45);o.connect(g);g.connect(ac.destination);o.start(t);o.stop(t+.5);}catch(e){}}
// ---- counts: the bubble's badge, the two header badges, the tab title ----
function counts(d){var w=d.waiting|0,u=d.unread|0;
 if(st.waitingAt>=0&&(d.waiting_at|0)>st.waitingAt&&w>0)chime();st.waitingAt=d.waiting_at|0;st.waiting=w;st.unread=u;
 var n=w+u;badge.textContent=String(n);badge.hidden=!n;
 var b0=tabs[0].querySelector('.maud-c'),b1=tabs[1].querySelector('.maud-c');b0.textContent=String(w);b0.hidden=!w;b1.textContent=String(u);b1.hidden=!u;
 document.title=n?'('+n+') '+baseTitle:baseTitle;}
// ---- requests (same origin; the browser sends Origin, which the server checks on a POST) ----
function get(q){return fetch('/maud/poll?'+q,{credentials:'same-origin',headers:{accept:'application/json'}}).then(function(r){return r.json();});}
function post(path,data){var b=new URLSearchParams();for(var k in data)b.append(k,data[k]);
 return fetch(path,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/x-www-form-urlencoded'},body:b.toString()})
  .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j&&j.error||'Something went wrong. Try again.');return j;});});}
function query(){var v=st.open?st.view:'closed',q='view='+v;
 if(v==='case')q+='&ref='+encodeURIComponent(st.ref)+'&since='+st.since;if(v==='dm')q+='&with='+encodeURIComponent(st.other)+'&since='+st.since;return q;}
function schedule(){clearTimeout(st.timer);if(document.hidden)return;st.timer=setTimeout(tick,st.open?10000:60000);}
function done(){st.busy=false;if(st.again)tick();else schedule();}
function tick(){if(st.busy){st.again=true;return;}st.busy=true;st.again=false;var want=query();
 get(want).then(function(d){counts(d);if(want===query())render(d);done();}).catch(done);}
document.addEventListener('visibilitychange',function(){if(document.hidden)clearTimeout(st.timer);else tick();});
// ---- views ----
function show(view,o){st.view=view;st.since=0;st.ref=o&&o.ref||'';st.other=o&&o.other||'';body.textContent='';aside.textContent='';
 for(var i=0;i<tabs.length;i++)tabs[i].classList.toggle('on',tabs[i].getAttribute('data-view')===(view==='case'?'cases':view==='dm'?'team':view));
 back.hidden=!(view==='case'||view==='dm');
 title.textContent=view==='cases'?'Open cases':view==='team'?'Team':view==='case'?st.ref:st.other;
 foot.hidden=!(view==='case'||view==='dm');caseBox.hidden=view!=='case';dmForm.hidden=view!=='dm';
 if(view==='case'){act('reply');caseBox.querySelectorAll('textarea,input[type=text]').forEach(function(t){t.value='';});notes('');}
 if(view==='dm'){dmForm.querySelector('textarea').value='';dmForm.querySelector('.maud-note').textContent='';}
 body.appendChild(el('div','maud-empty','Loading'));tick();}
function toggle(open){st.open=open;panel.hidden=!open;av.setAttribute('aria-expanded',open?'true':'false');
 if(open){placePanel();show(st.view,{ref:st.ref,other:st.other});}else schedule();}
root.querySelector('.maud-x').addEventListener('click',function(){toggle(false);});
back.addEventListener('click',function(){show(st.view==='dm'?'team':'cases');});
for(var i=0;i<tabs.length;i++)tabs[i].addEventListener('click',function(e){show(e.currentTarget.getAttribute('data-view'));});
document.addEventListener('keydown',function(e){if(e.key==='Escape'&&st.open)toggle(false);});
var STATUS={waiting:['Waiting','warn'],answered:['Answered','ok'],closed:['Closed','plain']};
function status(s){var x=STATUS[s]||[s,'plain'],w=el('span','status');w.appendChild(el('span','dot '+x[1]));w.appendChild(document.createTextNode(x[0]));return w;}
// The whole e-mail shows: it may wrap, and only at its "@".
function who(t){var w=el('span','grow who muted small'),i=t.indexOf('@');if(i<1){w.textContent=t;return w;}w.appendChild(document.createTextNode(t.slice(0,i)));w.appendChild(document.createElement('wbr'));w.appendChild(document.createTextNode(t.slice(i)));return w;}
function render(d){
 if(st.view==='cases'){body.textContent='';var cs=d.cases||[];aside.textContent=cs.length?'Waiting first, oldest first':'';
  if(!cs.length)body.appendChild(el('div','maud-empty','No open cases'));
  cs.forEach(function(c){var b=el('button','maud-row');b.type='button';var r=el('span','r');r.appendChild(el('span','mono',c.ref));r.appendChild(status(c.status));
   r.appendChild(who(c.person));r.appendChild(el('span','muted small',ago(c.created_at,d.now)));b.appendChild(r);
   b.appendChild(el('span','last',(c.last_team?'Team: ':'')+c.last));b.title=c.reason;
   b.addEventListener('click',function(){show('case',{ref:c.ref});});body.appendChild(b);});return;}
 if(st.view==='team'){body.textContent='';var a=d.admins||[];
  if(!a.length)body.appendChild(el('div','maud-empty','Other admins show here once they sign in.'));
  a.forEach(function(p){var b=el('button','maud-row');b.type='button';var r=el('span','r');r.appendChild(el('span','dot '+(p.online?'ok':'')));
   r.appendChild(el('span','grow',p.email));if(p.unread)r.appendChild(el('span','maud-un',String(p.unread)));b.appendChild(r);
   b.appendChild(el('span','last',p.online?'Here now':'Seen '+agoL(p.last_seen,d.now)));
   b.addEventListener('click',function(){show('dm',{other:p.email});});body.appendChild(b);});return;}
 if(st.view==='case'){if(d.error){body.textContent='';body.appendChild(el('div','maud-empty',d.error));return;}
  var c=d.case;if(!st.since){body.textContent='';
   var f=el('dl','maud-facts');function fact(k,v){f.appendChild(el('dt',null,k));var dd=el('dd');if(v.nodeType)dd.appendChild(v);else dd.textContent=v;f.appendChild(dd);}
   var pa=el('a',null,c.person);pa.href=c.user_href;fact('Person',pa);fact('Plan',c.plan);if(c.trial)fact('Trial',c.trial);fact('App',c.app);fact('Reason',c.reason);
   var op=el('a','maud-open','Open full page');op.href=c.href;fact('Case',op);body.appendChild(f);
   var th=el('div','thread');th.id='maudThread';body.appendChild(th);st.summaryShown=false;}
  aside.textContent='';aside.appendChild(status(c.status));
  var t=document.getElementById('maudThread'),ms=d.messages||[];
  var ctx=ms.filter(function(m){return m.context;}),live=ms.filter(function(m){return !m.context;});
  ctx.forEach(function(m){t.appendChild(msg(m.sender==='team'?(m.by||'SponsorJobs team'):m.sender==='maud'?'Maud':'Person',m.sender+' ctx',m.text,m.at,d.now));});
  if(!st.since){if(ctx.length)t.appendChild(el('div','tsep','Sent to the team '+agoL(c.created_at,d.now)));
   t.appendChild(msg("Request",'maud',c.summary,0,d.now));}
  live.forEach(function(m){t.appendChild(msg(m.sender==='team'?(m.by||'SponsorJobs team'):m.sender==='maud'?'Maud':'Person',m.sender,m.text,m.at,d.now));});
  if(ms.length){st.since=ms[ms.length-1].id;body.scrollTop=body.scrollHeight;}
  caseBox.hidden=c.status==='closed';foot.hidden=c.status==='closed';return;}
 if(st.view==='dm'){if(d.error){body.textContent='';body.appendChild(el('div','maud-empty',d.error));return;}
  var t2=document.getElementById('maudDm');if(!st.since){body.textContent='';t2=el('div','thread');t2.id='maudDm';body.appendChild(t2);}
  var ms2=d.messages||[],gotNew=false;if(!st.since&&!ms2.length)t2.appendChild(el('div','maud-empty','No messages yet.'));
  ms2.forEach(function(m){var e0=t2.querySelector('.maud-empty');if(e0)e0.remove();t2.appendChild(msg(m.mine?'You':st.other,m.mine?'mine':'',m.body,m.at,d.now));if(!m.mine&&!m.read)gotNew=true;});
  if(ms2.length){st.since=ms2[ms2.length-1].id;body.scrollTop=body.scrollHeight;}
  if(gotNew&&!document.hidden)post('/maud/team/read',{'with':st.other}).then(function(){tick();}).catch(function(){});}}
function msg(who,cls,text,at,now){var m=el('div','tm '+cls);m.appendChild(el('span','tw',at?who+' · '+ago(at,now):who));m.appendChild(el('div','tb',text));return m;}
// ---- the case's Reply / Tell Maud / Close, and the team message box ----
function act(k){caseBox.querySelectorAll('.ltab').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-act')===k);});
 caseBox.querySelectorAll('form').forEach(function(f){f.hidden=f.getAttribute('data-act')!==k;});}
function notes(t){caseBox.querySelectorAll('.maud-note').forEach(function(n,i){if(i!==1)n.textContent=t;});}
caseBox.querySelectorAll('.ltab').forEach(function(b){b.addEventListener('click',function(){act(b.getAttribute('data-act'));});});
function busy(f,on){var b=f.querySelector('button[type=submit]');if(b)b.disabled=on;}
caseBox.querySelectorAll('form').forEach(function(f){f.addEventListener('submit',function(e){e.preventDefault();var k=f.getAttribute('data-act'),ref=st.ref,data={};
 new FormData(f).forEach(function(v,n){data[n]=v;});busy(f,true);
 post('/maud/case/'+encodeURIComponent(ref)+'/'+k,data).then(function(j){busy(f,false);if(ref!==st.ref)return;
  if(k==='coach'){act('reply');caseBox.querySelector('form[data-act=reply] textarea').value=j.draft||'';caseBox.querySelector('form[data-act=reply] .maud-note').textContent="Maud's draft. Edit it, then send.";return;}
  f.reset();notes('');if(k==='reply'){f.querySelector('.maud-note').textContent=j.text;tick();}
  if(k==='close'){show('cases');}}).catch(function(err){busy(f,false);f.querySelector('.maud-note').textContent=err.message;});});});
dmForm.addEventListener('submit',function(e){e.preventDefault();var ta=dmForm.querySelector('textarea'),to=st.other;busy(dmForm,true);
 post('/maud/team/send',{to:to,body:ta.value}).then(function(){busy(dmForm,false);if(to!==st.other)return;ta.value='';dmForm.querySelector('.maud-note').textContent='';tick();})
 .catch(function(err){busy(dmForm,false);dmForm.querySelector('.maud-note').textContent=err.message;});});
[caseBox.querySelector('form[data-act=reply] textarea'),dmForm.querySelector('textarea')].forEach(function(ta){ta.addEventListener('keydown',function(e){
 if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();ta.form.requestSubmit();}});});
showSound();place();counts({waiting:st.waiting,unread:0,waiting_at:0});st.waitingAt=-1;tick();
})();`;

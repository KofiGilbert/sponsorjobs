// The dashboard's Support page (2026-12-16, talk to a person through Maud; the data is src/support.ts).
//
//   GET  /support                  the queue: Waiting first (oldest first), then Answered; Closed behind
//                                  the filter (?filter=closed)
//   GET  /support/<ref>            one case: Maud's earlier chat (muted), then the case's messages; the
//                                  person's plan and app version; Reply, Tell Maud and Close
//   POST /support/<ref>/reply      {text}: the team's reply, shown in the person's Maud
//   POST /support/<ref>/coach      {note}: "Tell Maud". The help model drafts a reply in Maud's voice from
//                                  the note and the conversation (no help articles). The draft fills the
//                                  reply box to edit and send; it is never sent by itself.
//   POST /support/<ref>/close      {reason, note?}: solved, no reply, duplicate, other
//
// Replies and closes are written to admin_actions like every other admin action. The page shows the
// person's e-mail masked, as the user lists do; their own page (a link) can reveal it.

import { userDetail } from "./admin_data";
import { trialLine } from "./admin_pages";
import { ago, badge, card, esc, facts, kpi, maskEmail, menu, num, PASS_LABEL, pageTitle, table, when } from "./admin_ui";
import type { Env } from "./env";
import {
  CLOSE_REASONS, type CaseStatus, caseByRef, closeCase, coachDraft, COACH_MAX_INSTRUCTION, expireAnswered, MAX_TEAM_MESSAGE, messagesOf,
  queue, type QueueRow, statusCounts, type SupportCase, SupportError, type SupportMessage, teamReply,
} from "./support";

export const SUPPORT_PATH = /^\/support(?:\/(SJ-\d{4,6}))?(?:\/(reply|coach|close))?$/;

export const REASON_LABEL: Record<string, string> = {
  human_requested: "Asked for a person", no_answer: "Maud had no answer", billing: "Billing", account: "Account",
  privacy: "Privacy", bug: "Something broke", frustrated: "Upset",
};
export const CLOSE_LABEL: Record<string, string> = { solved: "Solved", no_reply: "No reply", duplicate: "Duplicate", other: "Other" };
const STATUS: Record<CaseStatus, [string, "warn" | "ok" | "plain"]> = {
  waiting: ["Waiting", "warn"], answered: ["Answered", "ok"], closed: ["Closed", "plain"],
};
export const statusBadge = (s: CaseStatus) => badge(STATUS[s]?.[0] ?? s, STATUS[s]?.[1] ?? "plain");
const caseHref = (ref: string) => `/support/${encodeURIComponent(ref)}`;
const userHref = (id: string) => `/users/${encodeURIComponent(id)}`;
const clip = (t: string | null, n: number) => { const s = String(t ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

/** A larger form cap than the dashboard's other forms: a reply may be up to 4,000 characters. */
export async function supportForm(req: Request): Promise<URLSearchParams> {
  const text = await req.text();
  return new URLSearchParams(text.length > 40_000 ? "" : text);
}

// ---- the queue --------------------------------------------------------------------------------- //

export function supportQueuePage(o: { rows: QueueRow[]; counts: Record<CaseStatus, number>; closed: boolean; rated: { n: number; avg: number | null }; now: number }): string {
  const filter = menu(o.closed ? "Closed" : "Open", [{ label: "Open", href: "/support" }, { label: "Closed", href: "/support?filter=closed" }]);
  const rows = o.rows.map((r) => [
    `<a class="mono" href="${caseHref(r.ref)}">${esc(r.ref)}</a>`,
    r.email ? esc(maskEmail(r.email)) : `<span class="muted">Anonymous</span>`,
    esc(REASON_LABEL[r.reason] ?? r.reason),
    statusBadge(r.status),
    esc(o.closed ? when(r.closed_at, o.now) : ago(r.created_at, o.now)),
    r.last_text ? `<span class="wrapc">${r.last_sender === "team" ? `<span class="muted">Team: </span>` : ""}${esc(clip(r.last_text, 80))}</span>`
      : `<span class="wrapc muted">${esc(clip(r.summary, 80))}</span>`,
  ]);
  return pageTitle("Support", filter) +
    kpi("Waiting", num(o.counts.waiting), { tone: "a" }) +
    kpi("Answered", num(o.counts.answered), { tone: "b" }) +
    kpi("Closed", num(o.counts.closed), { tone: "a" }) +
    kpi("Rating", o.rated.avg === null ? "None yet" : `${o.rated.avg.toFixed(1)} / 5`, { tone: "b" }) +
    card(o.closed ? "Closed cases" : "Open cases",
      table(["Case", "Person", "Reason", "Status", o.closed ? "Closed" : "Age", "Last message"], rows, o.closed ? "None yet" : "No open cases"),
      { aside: o.closed ? `<a class="muted small" href="/support">Open cases</a>` : `<span class="muted small">Waiting first, oldest first</span>` });
}

// ---- one case ---------------------------------------------------------------------------------- //

export type SupportAct = "reply" | "coach" | "close";

function bubble(m: SupportMessage, now: number): string {
  const who = m.sender === "team" ? "SponsorJobs team" : m.sender === "maud" ? "Maud" : "Person";
  const cls = `tm ${m.sender}${m.context ? " ctx" : ""}`;
  return `<div class="${cls}"><span class="tw">${esc(who)} · ${esc(when(m.created_at, now))}</span><div class="tb">${esc(m.text)}</div></div>`;
}

export function supportCasePage(o: { c: SupportCase; msgs: SupportMessage[]; plan: string; trial: string; act: SupportAct;
                                     draft?: string; note?: string; now: number }): string {
  const { c, now } = o;
  const href = caseHref(c.ref);
  const ctx = o.msgs.filter((m) => m.context);
  const live = o.msgs.filter((m) => !m.context);
  const thread = `<div class="thread">` +
    (ctx.length ? ctx.map((m) => bubble(m, now)).join("") + `<div class="tsep">Sent to the team ${esc(when(c.created_at, now))}</div>` : "") +
    `<div class="tm maud"><span class="tw">Maud's summary</span><div class="tb">${esc(c.summary)}</div></div>` +
    live.map((m) => bubble(m, now)).join("") + `</div>`;
  const person = c.email ? `<a href="${userHref(c.account_id)}">${esc(maskEmail(c.email))}</a>`
    : `<a href="${userHref(c.account_id)}">Anonymous</a>`;
  const details = facts([
    ["Person", person],
    ["Plan", esc(PASS_LABEL[o.plan] ?? o.plan)],
    ...(o.plan === "free" ? [["Trial", esc(o.trial)] as [string, string]] : []),
    ["App", esc([c.app_version, c.os].filter(Boolean).join(", ") || "unknown")],
    ["Reason", esc(REASON_LABEL[c.reason] ?? c.reason)],
    ["Opened", esc(when(c.created_at, now))],
    ...(c.status === "closed" ? [["Closed", esc(`${CLOSE_LABEL[c.close_reason ?? ""] ?? c.close_reason ?? ""}, ${when(c.closed_at, now)}`)] as [string, string]] : []),
    ...(c.rating ? [["Rating", esc(`${c.rating} / 5${c.rating_note ? `: ${c.rating_note}` : ""}`)] as [string, string]] : []),
  ]);
  const head = pageTitle(c.ref, `<span class="filters">${statusBadge(c.status)}</span>`);
  if (c.status === "closed") {
    return head + card("Conversation", thread, { span: 3 }) + card("Details", details, { span: 1 });
  }
  const forms: Record<SupportAct, string> = {
    reply: `<form class="act" method="post" action="${href}/reply">` +
      `<textarea name="text" required maxlength="${MAX_TEAM_MESSAGE}" placeholder="Write to them. It shows in their Maud as SponsorJobs team." aria-label="Reply">${esc(o.draft ?? "")}</textarea>` +
      `<div class="row"><button class="btn primary" type="submit">Send</button>` +
      (o.draft ? `<span class="muted small">Maud's draft. Edit it, then send.</span>` : "") + `</div></form>`,
    coach: `<form class="act" method="post" action="${href}/coach">` +
      `<textarea name="note" required maxlength="${COACH_MAX_INSTRUCTION}" placeholder="What should Maud tell them? For example: refunds take 5 to 10 days." aria-label="What Maud should tell them">${esc(o.note ?? "")}</textarea>` +
      `<div class="row"><button class="btn primary" type="submit">Draft reply</button><span class="muted small">Maud drafts it. You edit and send it.</span></div></form>`,
    close: `<form class="act" method="post" action="${href}/close"><div class="row">` +
      `<select name="reason" aria-label="Reason">${CLOSE_REASONS.map((r) => `<option value="${r}">${esc(CLOSE_LABEL[r])}</option>`).join("")}</select>` +
      `<input type="text" name="note" maxlength="300" placeholder="Note (optional)" aria-label="Note">` +
      `<button class="btn primary" type="submit">Close case</button></div></form>`,
  };
  const tabs = ([["reply", "Reply"], ["coach", "Tell Maud"], ["close", "Close"]] as const)
    .map(([k, l]) => `<a class="ltab${o.act === k ? " on" : ""}" href="${href}?act=${k}">${l}</a>`).join("");
  return head + card("Conversation", thread, { span: 3 }) + card("Details", details, { span: 1 }) +
    `<section class="block s3"><div class="ltabs">${tabs}</div>${forms[o.act]}</section>`;
}

// ---- the handler (admin.ts calls it for /support paths, after the Access check) ---------------- //

export type Flash = { kind: "ok" | "bad"; text: string } | null;
export interface SupportView { title: string; body: string; crumbs?: Array<{ label: string; href?: string }>; status?: number; flash?: Flash; sub?: string }
export type SupportResult = { redirect: string; flash: Flash } | SupportView;

async function caseView(env: Env, ref: string, now: number, o: { act: SupportAct; draft?: string; note?: string; flash?: Flash }): Promise<SupportView> {
  const c = await caseByRef(env.DB, ref);
  if (!c) return { title: "Not found", body: pageTitle("Not found") + `<p><a href="/support">Support</a></p>`, status: 404, crumbs: [{ label: "Support", href: "/support" }] };
  const [msgs, u] = await Promise.all([messagesOf(env.DB, c.id, { context: true }), userDetail(env.DB, c.account_id, now)]);
  return { title: c.ref, crumbs: [{ label: "Support", href: "/support" }], flash: o.flash ?? null,
           body: supportCasePage({ c, msgs, plan: u?.plan ?? "free", trial: u ? trialLine(u, now) : "None", act: o.act, draft: o.draft, note: o.note, now }) };
}

export async function handleSupport(req: Request, env: Env, url: URL, path: string, admin: string, now: number): Promise<SupportResult | null> {
  const m = SUPPORT_PATH.exec(path);
  if (!m) return null;
  const ref = m[1] ?? "";
  const verb = m[2] ?? "";
  if (req.method === "POST") {
    if (!ref || !verb) return null;
    const f = await supportForm(req);
    const home = caseHref(ref);
    try {
      if (verb === "reply") {
        await teamReply(env, admin, ref, f.get("text") ?? "", now);
        return { redirect: home, flash: { kind: "ok", text: "Sent. It shows in their Maud." } };
      }
      if (verb === "close") {
        await closeCase(env, admin, ref, f.get("reason") ?? "", f.get("note") ?? "", now);
        return { redirect: home, flash: { kind: "ok", text: "Case closed. They can rate it in Maud." } };
      }
      // coach: the draft fills the reply box on the same page; nothing is sent or stored
      const c = await caseByRef(env.DB, ref);
      if (!c) throw new SupportError("No case with that number.");
      if (c.status === "closed") throw new SupportError("This case is closed.");
      const note = f.get("note") ?? "";
      try {
        const draft = await coachDraft(env, c, await messagesOf(env.DB, c.id, { context: true }), note);
        return caseView(env, ref, now, { act: "reply", draft, flash: { kind: "ok", text: "Maud drafted a reply. Edit it, then send." } });
      } catch (e) {
        if (e instanceof SupportError) return caseView(env, ref, now, { act: "coach", note, flash: { kind: "bad", text: e.message } });
        throw e;
      }
    } catch (e) {
      if (e instanceof SupportError) return { redirect: home, flash: { kind: "bad", text: e.message } };
      throw e;
    }
  }
  if (verb) return null;
  if (!ref) {
    await expireAnswered(env.DB, now);
    const closed = url.searchParams.get("filter") === "closed";
    const [rows, counts, rated] = await Promise.all([queue(env.DB, { closed }), statusCounts(env.DB),
      env.DB.prepare("SELECT COUNT(*) AS n, AVG(rating) AS avg FROM support_cases WHERE rating IS NOT NULL").first<{ n: number; avg: number | null }>()]);
    return { title: "Support", sub: closed ? "closed" : undefined,
             body: supportQueuePage({ rows, counts, closed, rated: { n: Number(rated?.n ?? 0), avg: rated?.avg == null ? null : Number(rated.avg) }, now }) };
  }
  await expireAnswered(env.DB, now);
  const act = (["reply", "coach", "close"] as const).find((k) => k === url.searchParams.get("act")) ?? "reply";
  return caseView(env, ref, now, { act });
}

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
//   GET  /support/help             the "Help answers" tab (2026-12-17, Part 3): the last 7 days' help
//                                  answers and how they were rated, then the questions Maud could not
//                                  answer (src/help_feedback.ts), grouped by question, newest first
//   POST /support/help/fixed       {key}: "Mark fixed", every open report of that question is handled
//   POST /support/profile          {name, photo | photo_file} or {remove_photo}: the admin's chat name and
//                                  photo for the website chat (src/team_profiles.ts, 2026-12-21)
//   GET  /support/profile/photo    the admin's own photo, for the card's preview
//
// Replies and closes are written to admin_actions like every other admin action. The page shows the
// person's whole e-mail, as every admin page does.

import { STATUS_LABEL, userDetail, type UserStatus } from "./admin_data";
import { personHtml, trialLine } from "./admin_pages";
import { actionTabs, ago, badge, card, esc, facts, kpi, menu, num, pageTitle, table, when } from "./admin_ui";
import type { Env } from "./env";
import { gapGroups, type GapGroup, helpStats, type HelpStats, markFixed } from "./help_feedback";
import {
  CLOSE_REASONS, type CaseStatus, caseByRef, closeCase, coachDraft, COACH_MAX_INSTRUCTION, expireAnswered, isSiteCase, MAX_TEAM_MESSAGE, messagesOf,
  queue, type QueueRow, statusCounts, type SupportCase, SupportError, type SupportMessage, teamReply,
} from "./support";
import { MAX_SITE_CEILING, siteChatStats, type SiteChatStats } from "./site_chat";
import { ownPhoto, ProfileError, profileCard, profileForm, profileOf, saveProfile, TEAM_FALLBACK, type TeamProfile } from "./team_profiles";

export const SUPPORT_PATH = /^\/support(?:\/(SJ-\d{4,6}|help|profile))?(?:\/(reply|coach|close|fixed|photo))?$/;

export const REASON_LABEL: Record<string, string> = {
  human_requested: "Asked for a person", no_answer: "Maud had no answer", billing: "Billing", account: "Account",
  privacy: "Privacy", bug: "Something broke", frustrated: "Upset", tester_feedback: "Tester feedback",
  // website cases (src/site_chat.ts): why the visitor's messages went to the team instead of Maud
  site_limit: "Past 15 AI questions", site_busy: "Website chat ceiling", site_ai_down: "AI unavailable",
};
/** A website case: the "Website" badge and the e-mail the visitor typed (no account to link to). */
export const websiteBadge = () => badge("Website", "plain");
const personCell = (c: Pick<SupportCase, "email" | "account_id">) =>
  isSiteCase(c) ? `${websiteBadge()} ${c.email ? esc(c.email) : `<span class="muted">no email</span>`}` : personHtml(c.email, c.account_id);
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

// ---- the two tabs: Cases | Help answers (the kit's line tabs, as on Usage) ---------------------- //

const supportTabs = (on: "cases" | "help") => `<div class="ltabs">` +
  ([["cases", "Cases", "/support"], ["help", "Help answers", "/support/help"]] as const)
    .map(([k, l, h]) => `<a class="ltab${on === k ? " on" : ""}" href="${h}">${l}</a>`).join("") + `</div>`;

// ---- the queue --------------------------------------------------------------------------------- //

// ---- the Website chat card (Maud on the website, src/site_chat.ts) ------------------------------ //

export function siteChatCard(st: SiteChatStats): string {
  const rows: Array<[string, keyof SiteChatStats["today"]]> = [["Chats opened", "opens"], ["Questions to Maud", "questions"],
    ["Messages to the team", "human"], ["Hand-offs (cases)", "handoffs"], ["Trial clicks", "trial_clicks"]];
  const state = st.atCeiling ? badge("At ceiling", "bad") : badge(`${num(st.today.questions)} of ${num(st.ceiling)} today`, "ok");
  const form = `<form class="act" method="post" action="/settings/site-chat-ceiling"><div class="row">` +
    `<label class="muted small" style="display:grid;gap:4px;flex:0 1 220px">Daily ceiling, questions to Maud` +
    `<input type="number" name="ceiling" min="0" max="${MAX_SITE_CEILING}" step="1" required value="${esc(String(st.ceiling))}"></label>` +
    `<button class="btn primary" type="submit" style="align-self:end">Save</button></div>` +
    `<p class="muted small">For the whole website, each Chicago day. Past it, or past 15 questions from one visitor, ` +
    `new questions come here as cases instead of going to the AI. 0 sends every question to the team.</p></form>`;
  return card("Website chat", table(["", "Today", "Last 7 days"], rows.map(([l, k]) => [esc(l), num(st.today[k]), num(st.week[k])]), "") + form,
    { span: 2, id: "site-chat", aside: state });
}

export function supportQueuePage(o: { rows: QueueRow[]; counts: Record<CaseStatus, number>; closed: boolean; rated: { n: number; avg: number | null }; now: number;
                                      site?: SiteChatStats; profile?: { me: TeamProfile | null } }): string {
  const filter = menu(o.closed ? "Closed" : "Open", [{ label: "Open", href: "/support" }, { label: "Closed", href: "/support?filter=closed" }]);
  const rows = o.rows.map((r) => [
    `<a class="mono" href="${caseHref(r.ref)}">${esc(r.ref)}</a>`,
    personCell(r),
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
      { head: supportTabs("cases"),
        aside: o.closed ? `<a class="muted small" href="/support">Open cases</a>` : `<span class="muted small">Waiting first, oldest first</span>` }) +
    (o.site ? siteChatCard(o.site) : "") +
    (o.profile ? profileCard(o.profile.me, esc, card) : "");
}

// ---- Help answers (2026-12-17): was Maud's help answer helpful, and what she could not answer --- //

export const GAP_LABEL: Record<string, string> = { down: "Not helpful", no_answer: "No article" };

/** Helpful as a share of the rated answers (up and down), or null with none rated. */
export const helpfulPercent = (s: HelpStats): number | null => (s.up + s.down ? Math.round((100 * s.up) / (s.up + s.down)) : null);

export function helpAnswersPage(o: { stats: HelpStats; groups: GapGroup[]; now: number }): string {
  const s = o.stats;
  const pc = helpfulPercent(s);
  const rows = o.groups.map((g) => [
    `<span class="wrapc">${esc(g.question || "(no question)")}</span>` +
      (g.answer ? `<details class="ans"><summary class="muted small">Show answer</summary><div class="wrapc muted small">${esc(g.answer)}</div></details>` : ""),
    esc(num(g.count)),
    esc(g.kinds.map((k) => GAP_LABEL[k] ?? k).join(", ")),
    g.sources.length ? `<span class="mono wrapc">${esc(g.sources.join(", "))}</span>` : `<span class="muted">None</span>`,
    esc(when(g.last, o.now)),
    `<form method="post" action="/support/help/fixed"><input type="hidden" name="key" value="${esc(g.key)}">` +
      `<button class="btn" type="submit">Mark fixed</button></form>`,
  ]);
  const body = rows.length ? table(["Question", "Times", "Reason", "Articles", "Last", ""], rows, "")
    : `<p class="muted">Nothing to look at. Maud answered every rated question.</p>`;
  return pageTitle("Help answers") +
    kpi("Answers, 7 Days", num(s.answers), { tone: "a" }) +
    kpi("Helpful", pc === null ? num(s.up) : `${num(s.up)} (${pc}%)`, { tone: "b" }) +
    kpi("Not Helpful", num(s.down), { tone: "a" }) +
    kpi("No Article", num(s.no_answer), { tone: "b" }) +
    card("Questions Maud couldn't answer", body,
      { head: supportTabs("help"), aside: `<span class="muted small">Questions Maud couldn't answer, newest first</span>` });
}

// ---- one case ---------------------------------------------------------------------------------- //

export type SupportAct = "reply" | "coach" | "close";

function bubble(m: SupportMessage, now: number): string {
  const who = m.sender === "team" ? m.author_name || TEAM_FALLBACK : m.sender === "maud" ? "Maud" : "Person";
  const cls = `tm ${m.sender}${m.context ? " ctx" : ""}`;
  return `<div class="${cls}"><span class="tw">${esc(who)} · ${esc(when(m.created_at, now))}</span><div class="tb">${esc(m.text)}</div></div>`;
}

/** Where the free trial is worth a line beside the plan: no paid plan and no credit. */
export const showsTrial = (s: UserStatus) => s === "trial" || s === "trial_ended" || s === "no_trial";

export function supportCasePage(o: { c: SupportCase; msgs: SupportMessage[]; status: UserStatus; trial: string; act: SupportAct;
                                     draft?: string; note?: string; now: number }): string {
  const { c, now } = o;
  const href = caseHref(c.ref);
  const ctx = o.msgs.filter((m) => m.context);
  const live = o.msgs.filter((m) => !m.context);
  const thread = `<div class="thread">` +
    (ctx.length ? ctx.map((m) => bubble(m, now)).join("") + `<div class="tsep">Sent to the team ${esc(when(c.created_at, now))}</div>` : "") +
    `<div class="tm maud"><span class="tw">Request</span><div class="tb">${esc(c.summary)}</div></div>` +
    live.map((m) => bubble(m, now)).join("") + `</div>`;
  const site = isSiteCase(c);
  const person = site ? personCell(c) : `<a href="${userHref(c.account_id)}">${personHtml(c.email, c.account_id)}</a>`;
  const details = facts([
    ["Person", person],
    ...(site ? [["From", "Website chat, replies go by email"] as [string, string]] : [
      ["Plan", esc(STATUS_LABEL[o.status] ?? o.status)] as [string, string],
      ...(showsTrial(o.status) ? [["Trial", esc(o.trial)] as [string, string]] : []),
      ["App", esc([c.app_version, c.os].filter(Boolean).join(", ") || "unknown")] as [string, string]]),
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
      `<textarea name="text" required maxlength="${MAX_TEAM_MESSAGE}" placeholder="${site ? "Write to them. It goes to their email from support@sponsorjobs.ai." : "Write to them. It shows in their Maud as SponsorJobs team."}" aria-label="Reply">${esc(o.draft ?? "")}</textarea>` +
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
  const tabs = [["reply", "Reply"], ["coach", "Tell Maud"], ["close", "Close"]] as const;
  return head + card("Conversation", thread, { span: 3 }) + card("Details", details, { span: 1 }) +
    actionTabs({ tabs, on: o.act, href: (k) => `${href}?act=${k}`, panes: forms, span: 3 });
}

/** What the team sees after Send: an app case shows in Maud; a website case goes by e-mail. */
export const replyFlash = (emailed: boolean | null): { kind: "ok" | "bad"; text: string } =>
  emailed === null ? { kind: "ok", text: "Sent. It shows in their Maud." }
  : emailed ? { kind: "ok", text: "Sent to them by email." }
  : { kind: "bad", text: "Saved, but the email did not go out. Write to them from the support inbox." };

// ---- the handler (admin.ts calls it for /support paths, after the Access check) ---------------- //

export type Flash = { kind: "ok" | "bad"; text: string } | null;
export interface SupportView { title: string; body: string; crumbs?: Array<{ label: string; href?: string }>; status?: number; flash?: Flash; sub?: string }
export type SupportResult = { redirect: string; flash: Flash; hash?: string } | { response: Response } | SupportView;

async function caseView(env: Env, ref: string, now: number, o: { act: SupportAct; draft?: string; note?: string; flash?: Flash }): Promise<SupportView> {
  const c = await caseByRef(env.DB, ref);
  if (!c) return { title: "Not found", body: pageTitle("Not found") + `<p><a href="/support">Support</a></p>`, status: 404, crumbs: [{ label: "Support", href: "/support" }] };
  const [msgs, u] = await Promise.all([messagesOf(env.DB, c.id, { context: true }), userDetail(env.DB, c.account_id, now)]);
  return { title: c.ref, crumbs: [{ label: "Support", href: "/support" }], flash: o.flash ?? null,
           body: supportCasePage({ c, msgs, status: u?.status ?? "no_trial", trial: u ? trialLine(u, now) : "None", act: o.act, draft: o.draft, note: o.note, now }) };
}

export async function handleSupport(req: Request, env: Env, url: URL, path: string, admin: string, now: number): Promise<SupportResult | null> {
  const m = SUPPORT_PATH.exec(path);
  if (!m) return null;
  const ref = m[1] ?? "";
  const verb = m[2] ?? "";
  if (ref === "profile") {
    if (verb === "photo" && (req.method === "GET" || req.method === "HEAD")) return { response: await ownPhoto(env.DB, admin) };
    if (verb || req.method !== "POST") return null;
    try {
      return { redirect: "/support", flash: { kind: "ok", text: await saveProfile(env, admin, await profileForm(req), now) }, hash: "#team-profile" };
    } catch (e) {
      if (e instanceof ProfileError) return { redirect: "/support", flash: { kind: "bad", text: e.message }, hash: "#team-profile" };
      throw e;
    }
  }
  if (verb === "photo") return null;
  if (ref === "help" || verb === "fixed") {
    if (ref !== "help") return null;
    if (req.method === "POST") {
      if (verb !== "fixed") return null;
      const f = await supportForm(req);
      const n = await markFixed(env.DB, admin, f.get("key") ?? "", now);
      return { redirect: "/support/help", flash: n ? { kind: "ok", text: `Marked fixed (${n} ${n === 1 ? "report" : "reports"}).` }
                                                   : { kind: "bad", text: "That question is already handled." } };
    }
    if (verb) return null;
    const [stats, groups] = await Promise.all([helpStats(env.DB, now * 1000), gapGroups(env.DB)]);
    return { title: "Help answers", crumbs: [{ label: "Support", href: "/support" }], body: helpAnswersPage({ stats, groups, now }) };
  }
  if (req.method === "POST") {
    if (!ref || !verb) return null;
    const f = await supportForm(req);
    const home = caseHref(ref);
    try {
      if (verb === "reply") {
        const { emailed } = await teamReply(env, admin, ref, f.get("text") ?? "", now);
        return { redirect: home, flash: replyFlash(emailed) };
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
    const [rows, counts, rated, site, me] = await Promise.all([queue(env.DB, { closed }), statusCounts(env.DB),
      env.DB.prepare("SELECT COUNT(*) AS n, AVG(rating) AS avg FROM support_cases WHERE rating IS NOT NULL").first<{ n: number; avg: number | null }>(),
      siteChatStats(env.DB, now * 1000), profileOf(env.DB, admin)]);
    return { title: "Support", sub: closed ? "closed" : undefined,
             body: supportQueuePage({ rows, counts, closed, rated: { n: Number(rated?.n ?? 0), avg: rated?.avg == null ? null : Number(rated.avg) }, now, site,
                                      profile: { me } }) };
  }
  await expireAnswered(env.DB, now);
  const act = (["reply", "coach", "close"] as const).find((k) => k === url.searchParams.get("act")) ?? "reply";
  return caseView(env, ref, now, { act });
}

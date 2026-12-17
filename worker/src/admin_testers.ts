// The admin dashboard's Testers page (/testers) and the "Live interview minutes" card it shares with
// the overview. The data and the writes are in src/testers.ts; this file only draws them, with the
// kit's components (src/admin_ui.ts), like every other page.

import type { TesterSettings } from "./metering";
import { badge, card, esc, kpi, meter, mini, num, pageTitle, table, when } from "./admin_ui";
import {
  INTERVIEW_BUDGET_MAX, INTERVIEW_WARN_MINUTES, type InterviewMinutes, MAX_INVITES_AT_ONCE, NOTE_MAX, SETTING_LABEL,
  type TesterConfig, type TesterRow, type TesterStatus,
} from "./testers";
import { TESTER_LIMITS } from "./metering";

const STATUS: Record<TesterStatus, [string, "ok" | "warn" | "plain"]> = {
  invited: ["Invited", "plain"], signed_up: ["Signed up", "warn"], active: ["Active", "ok"], ended: ["Ended", "plain"],
  not_tester: ["Had an account already", "plain"],
};
const userHref = (id: string) => `/users/${encodeURIComponent(id)}`;

/** "Live interview minutes this month: used X of BUDGET, Y left", with the kit's thin meter. Warn
 * style under INTERVIEW_WARN_MINUTES left, bad at none. */
export function minutesCard(m: InterviewMinutes, o: { span?: 1 | 2 | 3 | 4; link?: boolean } = {}): string {
  const pct = m.budget > 0 ? (100 * m.used_minutes) / m.budget : m.used_minutes > 0 ? 100 : 0;
  const aside = m.level === "bad" ? badge("None left", "bad") : m.level === "warn" ? badge(`Under ${INTERVIEW_WARN_MINUTES} left`, "warn")
    : badge("OK", "ok");
  const body = `<p class="mline"><span class="mbig">${num(m.used_minutes)}</span> <span class="muted">of ${num(m.budget)} min used</span></p>` +
    meter(pct, m.level) +
    mini([["Left this month", `<strong>${num(m.left_minutes)} min</strong>`], ["Month", esc(m.label)],
          ["Interviews", num(m.rooms)]]) +
    (o.link ? `<p class="muted small"><a href="/testers#settings">Change the budget</a></p>` : "");
  return card("Live Interview Minutes", body, { span: o.span ?? 2, aside, id: "minutes" });
}

function usageCells(r: TesterRow, s: TesterSettings): string[] {
  if (r.status === "invited" || r.status === "not_tester") {
    const dash = `<span class="muted">-</span>`;
    return [dash, dash, dash, dash];
  }
  const mins = r.live_seconds > 0 ? `, ${num(Math.ceil(r.live_seconds / 60))} min` : "";
  return [
    `${num(r.resumes_used)} of ${num(s.resumes)}`,
    `${num(r.interviews_used)} of ${num(s.interviews)}${mins}`,
    `${num(r.recorded_used)} of ${num(s.recorded)}`,
    r.days_left === null ? `<span class="muted">-</span>` : num(r.days_left),
  ];
}

export function testersPage(o: { rows: TesterRow[]; config: TesterConfig; minutes: InterviewMinutes; inviteOnly: boolean; now: number }): string {
  const { rows, now } = o;
  const s = o.config.settings;
  const count = (st: TesterStatus[]) => rows.filter((r) => st.includes(r.status)).length;
  const head = pageTitle("Testers", `<span class="filters">${o.inviteOnly ? badge("Invite-only is on", "ok")
    : badge("Invite-only is off: anyone can sign up", "warn")}</span>`);

  const add = `<form class="act" method="post" action="/testers/add">` +
    `<textarea name="emails" required maxlength="20000" placeholder="E-mails, one per line or separated by commas" aria-label="E-mails"></textarea>` +
    `<div class="row"><input type="text" name="note" maxlength="${NOTE_MAX}" placeholder="Note (optional), e.g. who they are" aria-label="Note">` +
    `<button class="btn primary" type="submit">Invite</button></div></form>` +
    `<p class="muted small">Up to ${MAX_INVITES_AT_ONCE} at once. Each gets the Tester allowance when they sign up with that e-mail.</p>`;

  const tableRows = rows.map((r) => {
    const [label, tone] = STATUS[r.status];
    const email = r.account_id ? `<a href="${userHref(r.account_id)}">${esc(r.email)}</a>` : esc(r.email);
    const note = r.note ? `<div class="muted small">${esc(r.note)}</div>` : "";
    const remove = r.invited
      ? `<form method="post" action="/testers/remove"><input type="hidden" name="email" value="${esc(r.email)}">` +
        `<button class="btn danger" type="submit">Remove</button></form>`
      : `<span class="muted small">Invite removed</span>`;
    return [email + note, badge(label, tone), ...usageCells(r, s), r.added_at ? esc(when(r.added_at, now)) : `<span class="muted">-</span>`, remove];
  });

  const field = (k: keyof TesterSettings) => {
    const [lo, hi] = TESTER_LIMITS[k];
    return `<label class="fld"><span>${esc(SETTING_LABEL[k])}</span><input type="text" inputmode="numeric" name="${k}" value="${s[k]}" ` +
      `required pattern="\\d+" aria-label="${esc(SETTING_LABEL[k])}, ${lo} to ${hi}"></label>`;
  };
  const set = o.config.updated_at ? `<span class="muted small">Changed ${esc(when(o.config.updated_at, now))}</span>` : "";
  const settings = `<form class="act" method="post" action="/testers/settings"><h3>Each tester gets</h3><div class="row fl">` +
    (Object.keys(SETTING_LABEL) as Array<keyof TesterSettings>).map(field).join("") + `</div>` +
    `<h3>Live interview minutes a month, everyone together</h3><div class="row fl">` +
    `<label class="fld"><span>Budget</span><input type="text" inputmode="numeric" name="budget" value="${o.config.budget}" required ` +
    `pattern="\\d+" aria-label="Live interview minutes a month, 0 to ${INTERVIEW_BUDGET_MAX}"></label>` +
    `<button class="btn primary" type="submit">Save</button></div></form>` +
    `<p class="muted small">Changes apply to every tester at once, including those already testing. Recorded interviews are counted ` +
    `per calendar month. Maud's chat and Autofill work as in the free trial; help questions stay free.</p>`;

  return head +
    kpi("Invited", num(rows.filter((r) => r.invited).length), { tone: "a" }) +
    kpi("Signed Up", num(count(["signed_up", "active", "ended"])), { tone: "b" }) +
    kpi("Active", num(count(["active"])), { tone: "a" }) +
    kpi("Interview Min Left", num(o.minutes.left_minutes), { tone: "b" }) +
    card("Invite Testers", add, { span: 2 }) +
    minutesCard(o.minutes, { span: 2 }) +
    card("Testers", table(["E-mail", "Status", "Resumes", "Live interviews", "Recorded", "Days left", "Invited", ""], tableRows,
      "No testers yet"), { span: 4, id: "list" }) +
    card("Tester Allowance", settings, { span: 4, aside: set, id: "settings" });
}

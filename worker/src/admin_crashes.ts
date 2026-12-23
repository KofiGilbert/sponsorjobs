// The dashboard's Crashes page (2026-12-23; the data is src/crashes.ts, migration 0044).
//
//   GET /crashes                 the counts (24 hours, 7 days, 30 days, people), reports per app version
//                                over 30 days, and the newest reports (100), new ones marked; ?version=
//                                shows one version. Opening it marks every report as seen for this admin,
//                                so the sidebar's number is the reports that came in since.
//   GET /crashes/<id>            one report: when, what crashed and why, the version and the system, the
//                                person (or "No account"), and the log lines the app sent
//   GET /crashes/<id>/dump       the minidump, as a download, when one was kept (.dmp.gz as the app sends it)
//
// Read-only: no actions, so nothing is written to admin_actions. The log lines were cleaned by the app
// before they were written (shell-electron/crash_log.js) and are shown escaped.

import { personHtml } from "./admin_pages";
import { badge, card, esc, facts, kpi, menu, num, pageTitle, table, when } from "./admin_ui";
import { countsByVersion, type CrashDetail, crashById, type CrashRow, crashTotals, lastSeen, listCrashes, markSeen,
         type VersionCount } from "./crashes";
import type { Env } from "./env";

export const CRASH_PATH = /^\/crashes(?:\/(\d{1,12}))?(?:\/(dump))?$/;

export const KIND_LABEL: Record<string, string> = { main: "App closed", renderer: "Page", engine: "Engine", other: "Other" };
const OS_LABEL: Record<string, string> = { windows: "Windows", macos: "macOS", linux: "Linux", other: "Other" };
const crashHref = (id: number) => `/crashes/${id}`;
const kindBadge = (k: string) => badge(KIND_LABEL[k] ?? k, k === "main" || k === "engine" ? "bad" : "warn");
const system = (r: Pick<CrashRow, "os" | "os_version" | "arch">) =>
  [OS_LABEL[r.os] ?? r.os, r.os_version, r.arch].filter(Boolean).join(" ");
const person = (r: Pick<CrashRow, "account_id" | "email">) =>
  r.account_id ? `<a href="/users/${encodeURIComponent(r.account_id)}">${personHtml(r.email, r.account_id)}</a>` : `<span class="muted">No account</span>`;
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function crashesPage(o: { rows: CrashRow[]; versions: VersionCount[]; totals: { day: number; week: number; month: number; people: number };
                                  seenBefore: number; version: string | null; now: number }): string {
  const vmenu = menu(o.version === null ? "All versions" : o.version || "Unknown version", [
    { label: "All versions", href: "/crashes" },
    ...o.versions.map((v) => ({ label: v.app_version || "Unknown version", href: `/crashes?version=${encodeURIComponent(v.app_version)}` })),
  ]);
  const rows = o.rows.map((r) => [
    `<a class="mono" href="${crashHref(r.id)}">#${r.id}</a>${r.id > o.seenBefore ? ` ${badge("New", "ok")}` : ""}`,
    esc(when(r.created_at, o.now)),
    kindBadge(r.kind),
    esc(r.reason || ""),
    `<span class="mono">${esc(r.app_version || "unknown")}</span>`,
    esc(system(r)),
    person(r),
  ]);
  const byVersion = o.versions.map((v) => [
    `<a class="mono" href="/crashes?version=${encodeURIComponent(v.app_version)}">${esc(v.app_version || "unknown")}</a>`,
    esc(num(v.n)), esc(when(v.last, o.now)),
  ]);
  return pageTitle("Crashes", vmenu) +
    kpi("Last 24 Hours", num(o.totals.day), { tone: "a" }) +
    kpi("Last 7 Days", num(o.totals.week), { tone: "b" }) +
    kpi("Last 30 Days", num(o.totals.month), { tone: "a" }) +
    kpi("People, 30 Days", num(o.totals.people), { tone: "b" }) +
    card(o.version === null ? "Reports" : `Reports, version ${o.version || "unknown"}`,
      table(["Report", "Received", "What crashed", "Why", "Version", "System", "Person"], rows, "No crash reports yet"),
      { span: 4, aside: `<span class="muted small">Newest first, sent from the app's "Send report"</span>` }) +
    card("By version, 30 days", table(["Version", "Reports", "Last"], byVersion, "None yet"), { span: 2 });
}

export function crashDetailPage(c: CrashDetail, now: number): string {
  const log = c.log ? `<pre class="crashlog">${esc(c.log)}</pre>` : `<p class="muted">The app sent no log lines.</p>`;
  const dump = c.dump_key ? `<a href="${crashHref(c.id)}/dump">Download (${esc(kb(c.dump_bytes))})</a>` : `<span class="muted">Not kept</span>`;
  return pageTitle(`Crash #${c.id}`) +
    card("Report", facts([
      ["What crashed", kindBadge(c.kind)],
      ["Why", esc(c.reason || "unknown")],
      ["Crashed", esc(new Date(c.crashed_at * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC")],
      ["Received", esc(when(c.created_at, now))],
      ["App version", `<span class="mono">${esc(c.app_version || "unknown")}</span>`],
      ["System", esc(system(c) || "unknown")],
      ["Person", person(c)],
      ["Minidump", dump],
    ]), { span: 4 }) +
    card("Log", log, { span: 4, aside: `<span class="muted small">The last lines of the app's logs, cleaned on the person's computer</span>` });
}

export type CrashResult =
  | { response: Response }
  | { title: string; body: string; crumbs?: Array<{ label: string; href?: string }>; status?: number; sub?: string };

/** GET /crashes, /crashes/<id>, /crashes/<id>/dump. null: not a crash path. */
export async function handleCrashes(env: Env, url: URL, path: string, admin: string, now: number): Promise<CrashResult | null> {
  const m = CRASH_PATH.exec(path);
  if (!m) return null;
  if (!m[1]) {
    const v = url.searchParams.get("version");
    const version = v === null ? null : v.slice(0, 40);
    const [seenBefore, rows, versions, totals] = await Promise.all([lastSeen(env.DB, admin),
      listCrashes(env.DB, { limit: 100, ...(version !== null ? { version } : {}) }), countsByVersion(env.DB, now), crashTotals(env.DB, now)]);
    await markSeen(env.DB, admin, now);
    return { title: "Crashes", body: crashesPage({ rows, versions, totals, seenBefore, version, now }), ...(version !== null ? { sub: "version" } : {}) };
  }
  const c = await crashById(env.DB, Number(m[1]));
  if (!c) return { title: "Not found", body: `<p class="muted">No crash report with that number.</p>`, crumbs: [{ label: "Crashes", href: "/crashes" }], status: 404 };
  if (m[2] === "dump") {
    const obj = c.dump_key && env.CRASH_BUCKET ? await env.CRASH_BUCKET.get(c.dump_key) : null;
    if (!obj) return { response: new Response("Not kept", { status: 404, headers: { "content-type": "text/plain" } }) };
    return { response: new Response(obj.body, { headers: {
      "content-type": "application/octet-stream", "content-disposition": `attachment; filename="sponsorjobs-crash-${c.id}.dmp${c.dump_key!.endsWith(".gz") ? ".gz" : ""}"`,
      "cache-control": "private, no-store", "x-content-type-options": "nosniff" } }) };
  }
  return { title: `Crash #${c.id}`, body: crashDetailPage(c, now), crumbs: [{ label: "Crashes", href: "/crashes" }] };
}

// The look of every e-mail the broker sends (sign-in code, trial reminder, plan renewal): a plain
// letter with the SponsorJobs mark, one heading, a few short lines and at most one button.
//
// Why so plain (2026-12-08): HubSpot's tests on its customers' sends found heavily designed HTML
// e-mails got fewer clicks than plain ones (a templated, image-led version: 21% lower click rate),
// and Zapier's and Airtable's "trial ends tomorrow" e-mails are a heading, two lines and one button.
// So: our name and mark so it reads as us, no images beyond the 28px mark, no colour but the
// near-black button the website uses (site/styles.css --pill-bg).
//
// E-mail HTML is not web HTML: tables for layout, every style inline, no web fonts (most clients
// drop them), no SVG (Gmail drops it), so the mark is a PNG on the website. Every e-mail also
// carries the same words as plain text (Mail.text), which some people read instead.

export const LOGO_URL = "https://sponsorjobs.ai/email-logo.png?v=2"; // ?v=2: the new logo (2026-12-16); mail clients cache images by address
export const SITE_URL = "https://sponsorjobs.ai";

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const INK = "#19191C";       // site --text
const BODY = "#4A4D55";      // site --text-2
const MUTED = "#62666F";     // site --text-3
const LINE = "#E7E8EC";      // site --line
const SOFT = "#F5F6F8";      // site --bg-soft

/** Escape text for HTML. Everything passed to emailHtml is text, never markup. */
export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export interface EmailParts {
  /** The inbox preview line (hidden in the body). */
  preheader: string;
  heading: string;
  /** Short paragraphs, in order. */
  lines: string[];
  /** A sign-in code shown large, in its own box, under the heading. */
  code?: string;
  button?: { label: string; url: string };
  /** Short paragraphs under the button ("Questions? Just reply to this email."). */
  after?: string[];
  /** A person's sign-off, one line each ("Kofi", "Founder, SponsorJobs"). */
  signoff?: string[];
  /** One small grey line under a rule (why they got it, or "ignore this if..."). */
  footnote?: string;
}

export function emailHtml(p: EmailParts): string {
  const para = (t: string) =>
    `<p style="margin:0 0 14px;font:400 15px/1.55 ${FONT};color:${BODY}">${esc(t)}</p>`;
  const code = p.code
    ? `<p style="margin:4px 0 20px;padding:16px 0;background:${SOFT};border-radius:10px;text-align:center;` +
      `font:600 30px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:8px;color:${INK}">` +
      `${esc(p.code)}</p>`
    : "";
  const button = p.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:10px 0 4px">` +
      `<tr><td style="border-radius:999px;background:${INK}">` +
      `<a href="${esc(p.button.url)}" style="display:inline-block;padding:13px 26px;border-radius:999px;` +
      `font:500 15px/1 ${FONT};color:#FFFFFF;text-decoration:none">${esc(p.button.label)}</a>` +
      `</td></tr></table>`
    : "";
  const after = (p.after ?? []).map((t) =>
    `<p style="margin:18px 0 0;font:400 15px/1.55 ${FONT};color:${BODY}">${esc(t)}</p>`).join("");
  const sign = p.signoff?.length
    ? `<p style="margin:18px 0 0;font:400 15px/1.5 ${FONT};color:${BODY}">` +
      p.signoff.map((l, i) => i === 0 ? `<span style="color:${INK};font-weight:600">${esc(l)}</span>` : esc(l))
        .join("<br>") + `</p>`
    : "";
  const foot = p.footnote
    ? `<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid ${LINE};font:400 13px/1.5 ${FONT};` +
      `color:${MUTED}">${esc(p.footnote)}</p>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">` +
    `<title>${esc(p.heading)}</title></head>` +
    `<body style="margin:0;padding:0;background:${SOFT}">` +
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(p.preheader)}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${SOFT}">` +
    `<tr><td align="center" style="padding:32px 16px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px">` +
    // the mark and name, like the website's header
    `<tr><td style="padding:0 4px 16px"><a href="${SITE_URL}" style="text-decoration:none;color:${INK}">` +
    `<img src="${LOGO_URL}" width="28" height="28" alt="" style="vertical-align:middle;border:0;border-radius:6px">` +
    `<span style="vertical-align:middle;margin-left:8px;font:600 16px/28px ${FONT};color:${INK}">SponsorJobs</span>` +
    `</a></td></tr>` +
    // the letter
    `<tr><td style="background:#FFFFFF;border:1px solid ${LINE};border-radius:14px;padding:32px 32px 28px">` +
    `<h1 style="margin:0 0 16px;font:650 22px/1.3 ${FONT};color:${INK}">${esc(p.heading)}</h1>` +
    code + p.lines.map(para).join("") + button + after + sign + foot +
    `</td></tr>` +
    // who sent it
    `<tr><td style="padding:16px 4px 0;font:400 12px/1.5 ${FONT};color:${MUTED}">` +
    `SponsorJobs, a BlackOrigin product &middot; <a href="${SITE_URL}" style="color:${MUTED}">sponsorjobs.ai</a>` +
    `</td></tr></table></td></tr></table></body></html>`;
}

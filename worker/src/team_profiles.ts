// Team names and photos in the website chat (2026-12-21, migration 0038). The industry pattern
// (Intercom, Google Business Messages REPRESENTATIVE_JOINED): when a person takes over from the bot,
// the visitor sees who they are talking to, "<Name> joined the chat", and each reply carries that
// person's name and photo.
//
//   * Each admin sets a chat name (1 to 40 characters, plain text) and an optional photo on the
//     Support page ("Your chat name and photo"). The page's script makes the photo 128x128 before it
//     is sent; the server checks the type by its first bytes and the size (60 KB at most).
//   * A team reply stores its author (team_profiles.id) on the support_messages row (teamReply).
//   * GET /site/case gives each team message `by: {id, name, photo}` (or null: no name set, or an
//     older reply). `id` is a random opaque id, never the admin's e-mail.
//   * GET /site/team-photo/<id> serves the photo; its URL carries ?v=<updated_at>, so it is cached
//     for a year and a new photo gets a new URL.

import type { Env } from "./env";

export const NAME_MAX = 40;
export const PHOTO_MAX = 60 * 1024;
/** A multipart body bigger than this is refused before it is parsed (a 60 KB photo as a data URL is ~80 KB). */
export const FORM_MAX = 200 * 1024;
export const PHOTO_PATH = /^\/site\/team-photo\/([a-f0-9]{24})$/;
export const TEAM_FALLBACK = "SponsorJobs team";

export interface TeamProfile {
  id: string; email: string; display_name: string | null; photo: string | null; photo_type: string | null; updated_at: number;
}
/** What a visitor (or the app) is told about a team message's author. */
export interface TeamBy { id: string; name: string; photo: string | null }

export class ProfileError extends Error {}

const newId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** The statement that makes the admin's (empty) profile row if there is none yet. */
export const ensureProfile = (db: D1Database, email: string, now: number) =>
  db.prepare("INSERT INTO team_profiles(id, email, updated_at) VALUES(?, ?, ?) ON CONFLICT(email) DO NOTHING").bind(newId(), email, now);

export async function profileOf(db: D1Database, email: string): Promise<TeamProfile | null> {
  return (await db.prepare("SELECT * FROM team_profiles WHERE email = ?").bind(email).first<TeamProfile>()) ?? null;
}

/** A chat name: control characters and line breaks out, spaces folded, trimmed. "" when nothing is left. */
export function cleanName(raw: unknown): string {
  return String(raw ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ")
    .replace(/\s+/g, " ").trim();
}

/** The image type by its first bytes (never by the name or the declared type), or null. */
export function sniffImage(b: Uint8Array): "image/webp" | "image/jpeg" | "image/png" | null {
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
      b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  return null;
}

const toB64 = (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The photo's bytes from the form: the page script's data URL ("photo"), else the file itself. Null: none sent. */
async function photoBytes(f: FormData): Promise<Uint8Array | null> {
  const data = f.get("photo");
  if (typeof data === "string" && data.trim()) {
    const m = /^data:image\/(?:webp|jpeg|png);base64,([A-Za-z0-9+/=\s]+)$/.exec(data.trim());
    if (!m) throw new ProfileError("Pick a JPEG, PNG or WebP photo.");
    try { return fromB64(m[1]!.replace(/\s+/g, "")); } catch { throw new ProfileError("Pick a JPEG, PNG or WebP photo."); }
  }
  const file = f.get("photo_file");
  if (file && typeof file === "object" && "arrayBuffer" in file && (file as File).size > 0) {
    if ((file as File).size > PHOTO_MAX) throw new ProfileError("That photo is too big. Pick one under 60 KB.");
    return new Uint8Array(await (file as File).arrayBuffer());
  }
  return null;
}

/** The form body, refused when it is too big to be a chat name and a small photo. */
export async function profileForm(req: Request): Promise<FormData> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > FORM_MAX) throw new ProfileError("That photo is too big. Pick one under 60 KB.");
  const buf = await req.arrayBuffer();
  if (buf.byteLength > FORM_MAX) throw new ProfileError("That photo is too big. Pick one under 60 KB.");
  try {
    return await new Response(buf, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch {
    throw new ProfileError("That did not save. Try again.");
  }
}

/** The "Your chat name and photo" form: the name, and a new photo or "remove_photo". Audited. */
export async function saveProfile(env: Env, admin: string, f: FormData, now: number): Promise<string> {
  const db = env.DB;
  if (f.get("remove_photo") === "1") {
    await db.batch([
      ensureProfile(db, admin, now),
      db.prepare("UPDATE team_profiles SET photo = NULL, photo_type = NULL, updated_at = ? WHERE email = ?").bind(now, admin),
      db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) VALUES(?, ?, 'team_profile', '', 'photo removed', '')").bind(now, admin),
    ]);
    return "Photo removed.";
  }
  const name = cleanName(f.get("name"));
  if (!name) throw new ProfileError("Type a chat name.");
  if ([...name].length > NAME_MAX) throw new ProfileError(`A chat name is at most ${NAME_MAX} characters.`);
  const bytes = await photoBytes(f);
  let photo: { b64: string; type: string } | null = null;
  if (bytes) {
    if (bytes.length > PHOTO_MAX) throw new ProfileError("That photo is too big. Pick one under 60 KB.");
    const type = sniffImage(bytes);
    if (!type) throw new ProfileError("Pick a JPEG, PNG or WebP photo.");
    photo = { b64: toB64(bytes), type };
  }
  await db.batch([
    ensureProfile(db, admin, now),
    photo
      ? db.prepare("UPDATE team_profiles SET display_name = ?, photo = ?, photo_type = ?, updated_at = ? WHERE email = ?")
          .bind(name, photo.b64, photo.type, now, admin)
      : db.prepare("UPDATE team_profiles SET display_name = ?, updated_at = ? WHERE email = ?").bind(name, now, admin),
    db.prepare("INSERT INTO admin_actions(at, admin, action, target, detail, reason) VALUES(?, ?, 'team_profile', '', ?, '')")
      .bind(now, admin, photo ? `chat name ${name}, new photo` : `chat name ${name}`),
  ]);
  return "Saved. Website visitors see this name on your replies.";
}

/** The photo's public URL on this host, or null without a photo. */
export function photoUrl(origin: string, id: string, updatedAt: number, hasPhoto: boolean): string | null {
  return hasPhoto ? `${origin}/site/team-photo/${id}?v=${updatedAt}` : null;
}

/** The columns messagesOf adds to a team message (LEFT JOIN team_profiles ON id = author). */
export interface AuthorCols { author_id?: string | null; author_name?: string | null; author_v?: number | null; author_photo?: number | null }

/** `by` for a team message: its author's name and photo, or null (no name set, or an older reply). */
export function byOf(origin: string, m: AuthorCols): TeamBy | null {
  if (!m.author_id || !m.author_name) return null;
  return { id: m.author_id, name: m.author_name, photo: photoUrl(origin, m.author_id, Number(m.author_v ?? 0), !!m.author_photo) };
}

/** GET /site/team-photo/<id>: the bytes, cached for a year (the URL changes with the photo). */
export async function teamPhoto(db: D1Database, id: string): Promise<Response> {
  const row = await db.prepare("SELECT photo, photo_type FROM team_profiles WHERE id = ?").bind(id)
    .first<{ photo: string | null; photo_type: string | null }>();
  if (!row?.photo || !row.photo_type) {
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  }
  return new Response(fromB64(row.photo), { headers: {
    "content-type": row.photo_type, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "cross-origin", "content-security-policy": "default-src 'none'; sandbox",
  } });
}

/** The admin's own photo for the Support page's preview (the dashboard only shows images from itself). */
export async function ownPhoto(db: D1Database, email: string): Promise<Response> {
  const p = await profileOf(db, email);
  if (!p?.photo || !p.photo_type) return new Response("Not found", { status: 404, headers: { "content-type": "text/plain", "cache-control": "no-store" } });
  return new Response(fromB64(p.photo), { headers: { "content-type": p.photo_type, "cache-control": "private, no-store",
    "x-content-type-options": "nosniff" } });
}

// ---- the Support page's card ------------------------------------------------------------------- //

/** The page script: a picked photo is cut to a 128x128 square (WebP, or JPEG where the browser cannot
 * write WebP) and sent in the hidden "photo" field instead of the file. Allowed by its hash (admin.ts). */
export const PROFILE_SCRIPT = "(function(){var f=document.getElementById('teamProfile');if(!f)return;" +
  "var file=f.querySelector('input[type=file]'),hid=f.querySelector('input[name=photo]'),note=f.querySelector('.tp-note');" +
  "file.addEventListener('change',function(){hid.value='';var x=file.files&&file.files[0];if(!x||!window.createImageBitmap)return;" +
  "createImageBitmap(x).then(function(b){var s=Math.min(b.width,b.height),c=document.createElement('canvas');c.width=128;c.height=128;" +
  "c.getContext('2d').drawImage(b,(b.width-s)/2,(b.height-s)/2,s,s,0,0,128,128);var u=c.toDataURL('image/webp',0.85);" +
  "if(u.indexOf('data:image/webp')!==0)u=c.toDataURL('image/jpeg',0.85);hid.value=u;note.textContent='Photo ready. Press Save.';})" +
  ".catch(function(){note.textContent='That file could not be read. Pick a JPEG, PNG or WebP photo.';});});" +
  "f.addEventListener('submit',function(){if(hid.value)file.disabled=true;});})();";

const PERSON_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" style="color:var(--t2)"><circle cx="12" cy="8.5" r="4" fill="currentColor"/><path d="M4 20.5c0-3.9 3.6-6.5 8-6.5s8 2.6 8 6.5z" fill="currentColor"/></svg>';

/** "Your chat name and photo": the Website chat card's form style (src/admin_support.ts siteChatCard). */
export function profileCard(p: TeamProfile | null, esc: (v: unknown) => string, card: (t: string, b: string, o: { span?: 1 | 2 | 3 | 4; id?: string; aside?: string }) => string): string {
  const named = !!p?.display_name;
  const face = p?.photo
    ? `<img src="/support/profile/photo?v=${p.updated_at}" alt="Your photo" width="40" height="40" style="width:40px;height:40px;border-radius:50%;object-fit:cover;display:block">`
    : PERSON_SVG;
  const lab = "display:grid;gap:4px";
  const form = `<form class="act" id="teamProfile" method="post" action="/support/profile" enctype="multipart/form-data"><div class="row" style="align-items:end">` +
    `<span style="flex:none;width:40px;height:40px;border-radius:50%;background:var(--fill);display:grid;place-items:center;overflow:hidden">${face}</span>` +
    `<label class="muted small" style="${lab};flex:0 1 220px">Chat name, your first name or an alias` +
    `<input type="text" name="name" required maxlength="${NAME_MAX}" autocomplete="off" value="${esc(p?.display_name ?? "")}"></label>` +
    `<label class="muted small" style="${lab};flex:0 1 230px">Photo, JPEG, PNG or WebP` +
    `<input type="file" name="photo_file" accept="image/jpeg,image/png,image/webp"></label>` +
    `<input type="hidden" name="photo" value=""></div>` +
    `<div class="row"><button class="btn primary" type="submit">Save</button>` +
    (p?.photo ? `<button class="btn" type="submit" name="remove_photo" value="1" formnovalidate>Remove photo</button>` : "") + `</div>` +
    `<p class="muted small tp-note">${named ? "Website visitors see this name and photo on your replies."
      : `Set a chat name. Until then your replies show as ${TEAM_FALLBACK}.`}</p></form>` +
    `<script>${PROFILE_SCRIPT}</script>`;
  return card("Your chat name and photo", form, { span: 2, id: "team-profile" });
}

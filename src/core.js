// Rules shared by the web pages, the Claude connector and the scheduler.
import { now, randomId } from './util.js';
import { TIKTOK_MAX_BYTES } from './platforms/tiktok.js';

export const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
export const MEDIA_TYPES = ['image/jpeg', 'image/png', 'video/mp4', 'video/quicktime'];
const PKT_OFFSET = 5 * 3600; // Pakistan has no daylight saving time

export function nextDefaultSlot(env, from = now()) {
  const hour = Number(env.DEFAULT_POST_HOUR_PKT || 11);
  const day = Math.floor((from + PKT_OFFSET) / 86400) * 86400;
  let slot = day + hour * 3600 - PKT_OFFSET;
  if (slot <= from) slot += 86400;
  return slot;
}
export const showTime = (t) => new Date((t + PKT_OFFSET) * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' PKT';

export class UserError extends Error {}

async function person(env, nameOrId) {
  const p = await env.DB.prepare('SELECT id, name FROM people WHERE id = ?1 OR lower(name) = lower(?1)').bind(String(nameOrId || '')).first();
  if (!p) throw new UserError(`No person called "${nameOrId}"`);
  return p;
}
export const getPerson = person;

/** Checks a post is publishable on its platform before it is saved or approved. */
export function checkPost(platform, text, media) {
  if (!text.trim() && !media) throw new UserError('A post needs text or media');
  if (platform === 'instagram' && !media) throw new UserError('Instagram needs an image or video');
  if (platform === 'instagram' && media?.content_type === 'image/png') throw new UserError('Instagram accepts JPEG images, not PNG');
  if (platform === 'instagram' && text.length > 2200) throw new UserError('Instagram captions are limited to 2200 characters');
  if (platform === 'threads' && text.length > 500) throw new UserError('Threads is limited to 500 characters');
  if (platform === 'linkedin' && text.length > 3000) throw new UserError('LinkedIn is limited to 3000 characters');
  if (platform === 'tiktok' && !media?.content_type.startsWith('video/')) throw new UserError('TikTok needs a video');
  if (platform === 'tiktok' && media.size > TIKTOK_MAX_BYTES) throw new UserError('TikTok videos must be 64 MB or smaller');
}

async function mediaFor(env, personId, mediaId) {
  if (!mediaId) return null;
  const m = await env.DB.prepare('SELECT * FROM media WHERE id = ? AND person_id = ?').bind(mediaId, personId).first();
  if (!m) throw new UserError('That media does not belong to this person');
  return m;
}

function parseTime(env, value) {
  if (!value) return nextDefaultSlot(env);
  if (!/(Z|[+-]\d\d:\d\d)$/.test(value)) throw new UserError('scheduled_at needs a time zone, for example 2026-12-28T11:00:00+05:00');
  const t = Math.floor(Date.parse(value) / 1000);
  if (!Number.isFinite(t)) throw new UserError('scheduled_at is not a valid date');
  return t;
}

export async function createDraft(env, { person: who, account_id, text = '', media_id, scheduled_at }) {
  const p = await person(env, who);
  const a = await env.DB.prepare('SELECT * FROM accounts WHERE id = ? AND person_id = ? AND connected = 1').bind(account_id || '', p.id).first();
  if (!a) throw new UserError('That account is not connected for this person');
  const media = await mediaFor(env, p.id, media_id);
  checkPost(a.platform, text, media);
  const id = randomId(12);
  const at = parseTime(env, scheduled_at);
  await env.DB.prepare('INSERT INTO posts (id, person_id, account_id, text, media_id, scheduled_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(id, p.id, a.id, text, media?.id ?? null, at, now(), now()).run();
  return { id, status: 'draft', platform: a.platform, account: a.name, scheduled_for: showTime(at), next_step: `${p.name} must approve it on the web page before it can post` };
}

/** Any edit sends an approved post back to draft, so nobody's approval covers text they never saw. */
export async function updateDraft(env, { post_id, text, media_id, scheduled_at }) {
  const post = await env.DB.prepare('SELECT p.*, a.platform FROM posts p JOIN accounts a ON a.id = p.account_id WHERE p.id = ?').bind(post_id || '').first();
  if (!post || !['draft', 'approved', 'failed', 'dry_run'].includes(post.status)) throw new UserError('That post cannot be edited');
  const newText = text ?? post.text;
  const media = await mediaFor(env, post.person_id, media_id === undefined ? post.media_id : media_id);
  checkPost(post.platform, newText, media);
  const at = scheduled_at ? parseTime(env, scheduled_at) : post.scheduled_at;
  const r = await env.DB.prepare(`UPDATE posts SET text = ?, media_id = ?, scheduled_at = ?, status = 'draft', approved_at = NULL, container_id = NULL, error = NULL,
      version = version + 1, updated_at = ? WHERE id = ? AND version = ?`)
    .bind(newText, media?.id ?? null, at, now(), post.id, post.version).run();
  if (!r.meta.changes) throw new UserError('The post changed at the same moment. Try again.');
  return { id: post.id, status: 'draft', scheduled_for: showTime(at) };
}

export async function deleteDraft(env, postId, personId = null) {
  const r = await env.DB.prepare(`DELETE FROM posts WHERE id = ?1 AND (?2 IS NULL OR person_id = ?2) AND status IN ('draft','approved','failed','dry_run','needs_check')`)
    .bind(postId || '', personId).run();
  if (!r.meta.changes) throw new UserError('That post cannot be deleted');
  return { deleted: postId };
}

export async function saveMedia(env, personId, body, contentType, size, label = '') {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!MEDIA_TYPES.includes(type)) throw new UserError(`Unsupported file type "${type}". Use JPEG, PNG, MP4 or MOV.`);
  if (!size || size > MAX_MEDIA_BYTES) throw new UserError('Files must be between 1 byte and 64 MB');
  const id = randomId(18);
  await env.MEDIA.put(id, body, { httpMetadata: { contentType: type } });
  await env.DB.prepare('INSERT INTO media (id, person_id, content_type, size, label, created_at) VALUES (?,?,?,?,?,?)')
    .bind(id, personId, type, size, String(label).slice(0, 120), now()).run();
  return { media_id: id, content_type: type, size };
}

export async function mediaFromUrl(env, { person: who, url, label }) {
  const p = await person(env, who);
  let u;
  try { u = new URL(url); } catch { throw new UserError('url is not a valid link'); }
  // Google Drive "share" links show a web page; turn them into the file itself.
  const drive = u.hostname === 'drive.google.com' && (u.pathname.match(/\/file\/d\/([\w-]+)/)?.[1] || u.searchParams.get('id'));
  if (drive) u = new URL(`https://drive.google.com/uc?export=download&id=${drive}`);
  if (u.protocol !== 'https:') throw new UserError('Only https links are accepted');
  const res = await fetch(u.toString());
  if (!res.ok) throw new UserError(`Could not download the file (${res.status}). Is it shared with "anyone with the link"?`);
  const size = Number(res.headers.get('content-length'));
  if (!size) throw new UserError('The server did not say how big the file is. Upload it on the web page instead.');
  return saveMedia(env, p.id, res.body, res.headers.get('content-type'), size, label);
}

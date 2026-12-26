// The scheduler. It only ever touches posts that a person approved on the web page.
import { platforms } from './platforms/index.js';
import { now, open, seal } from './util.js';

const PER_RUN = 5;               // stays inside the Workers subrequest limit
const PROCESSING_LIMIT = 7200;   // give up on a platform that never finishes processing
const STUCK_AFTER = 900;

export async function runScheduler(env) {
  // A run that died half-way may or may not have posted. Never retry blindly: ask a person to look.
  await env.DB.prepare(`UPDATE posts SET status = 'needs_check', error = 'The publish run stopped half-way. Check the platform before retrying.', updated_at = ?1
      WHERE status = 'publishing' AND claimed_at < ?2`).bind(now(), now() - STUCK_AFTER).run();

  const { results } = await env.DB.prepare(`SELECT id, status FROM posts
      WHERE (status = 'approved' AND scheduled_at <= ?1) OR status = 'processing'
      ORDER BY scheduled_at LIMIT ?2`).bind(now(), PER_RUN).all();
  for (const row of results) await publishOne(env, row);
  await refreshExpiring(env);
}

async function publishOne(env, { id, status }) {
  // Atomic claim: two overlapping runs cannot both publish the same post.
  const claim = await env.DB.prepare(`UPDATE posts SET status = 'publishing', claimed_at = ?1 WHERE id = ?2 AND status = ?3`).bind(now(), id, status).run();
  if (!claim.meta.changes) return;
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(id).first();
  const finish = (s, extra = {}) => env.DB.prepare(`UPDATE posts SET status = ?, container_id = COALESCE(?, container_id), external_id = ?, error = ?, updated_at = ? WHERE id = ?`)
    .bind(s, extra.containerId ?? null, extra.externalId ?? null, extra.error ?? null, now(), id).run();
  try {
    if (env.DRY_RUN !== 'false') return await finish('dry_run');
    const account = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(post.account_id).first();
    if (!account?.connected) throw new Error('The account was disconnected');
    const media = post.media_id ? await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(post.media_id).first() : null;
    const platform = platforms[account.platform];
    const token = await freshToken(env, account);
    const args = { token, account, post, media, mediaUrl: media ? `${env.PUBLIC_URL}/media/${media.id}` : null };
    if (status === 'processing' && now() - post.approved_at > PROCESSING_LIMIT && now() - post.scheduled_at > PROCESSING_LIMIT)
      throw new Error('The platform did not finish processing within two hours');
    const out = status === 'processing' ? await platform.resume(env, args) : await platform.start(env, args);
    await finish(out.status, out);
  } catch (e) {
    console.error(JSON.stringify({ event: 'publish_failed', post: id, message: e.message }));
    await finish('failed', { error: String(e.message).slice(0, 500) }); // no automatic retry: it could double-post
  }
}

async function freshToken(env, account) {
  const platform = platforms[account.platform];
  const token = await open(env, account.token_enc);
  if (!account.expires_at || account.expires_at > now() + 600) return token;
  if (!platform.refresh || (account.platform === 'threads' && account.expires_at <= now())) throw new Error(`The ${platform.label} sign-in expired. Connect the account again.`);
  return saveRefreshed(env, account, await platform.refresh(env, { token, refresh: await open(env, account.refresh_enc) }));
}

async function saveRefreshed(env, account, t) {
  await env.DB.prepare('UPDATE accounts SET token_enc = ?, refresh_enc = COALESCE(?, refresh_enc), expires_at = ?, updated_at = ? WHERE id = ?')
    .bind(await seal(env, t.token), await seal(env, t.refresh), t.expiresAt, now(), account.id).run();
  return t.token;
}

async function refreshExpiring(env) {
  if (env.DRY_RUN !== 'false') return;
  const { results } = await env.DB.prepare(`SELECT * FROM accounts WHERE connected = 1 AND platform = 'threads' AND expires_at BETWEEN ?1 AND ?2 LIMIT 5`)
    .bind(now(), now() + 7 * 86400).all();
  for (const a of results) {
    try { await saveRefreshed(env, a, await platforms.threads.refresh(env, { token: await open(env, a.token_enc) })); }
    catch (e) { console.error(JSON.stringify({ event: 'refresh_failed', account: a.id, message: e.message })); }
  }
}

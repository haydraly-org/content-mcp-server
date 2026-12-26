// Web pages: admin (add people), each person's own page (connect, upload, approve) and the Claude sign-in.
import { platforms, signIns } from './platforms/index.js';
import { saveMedia, deleteDraft, showTime, checkPost, UserError } from './core.js';
import { esc, redirect, cookie, setCookie, sign, verify, sha256, safeEqual, randomId, now, seal } from './util.js';

function page(env, title, body, status = 200, extra = {}) {
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; frame-ancestors 'none'", ...extra,
  });
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} | ${esc(env.BRAND)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:720px;margin:24px auto;padding:0 16px;color:#1c1c1c}h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:28px}
.card{border:1px solid #ddd;border-radius:8px;padding:12px;margin:10px 0}button,.btn{font:inherit;padding:8px 14px;border-radius:6px;border:1px solid #333;background:#fff;color:#111;text-decoration:none;cursor:pointer;display:inline-block;margin:3px 0}
.primary{background:#111;color:#fff}input{font:inherit;padding:8px;max-width:100%}pre{white-space:pre-wrap;font:inherit;margin:8px 0}img,video{max-width:100%;max-height:320px}small{color:#666}.warn{background:#fff6d6;padding:8px 12px;border-radius:6px}form{display:inline}</style>
<h1>${esc(env.BRAND)}</h1>${body}
<p><small><a href="${esc(env.PRIVACY_URL)}">Privacy</a> · <a href="${esc(env.TERMS_URL)}">Terms</a></small></p></html>`, { status, headers });
}

const session = async (env, request, name, role) => {
  const s = await verify(env, cookie(request, name));
  return s?.role === role ? s : null;
};

async function currentPerson(env, request) {
  const s = await session(env, request, 'person', 'person');
  if (!s) return null;
  const p = await env.DB.prepare('SELECT id, name, link_version FROM people WHERE id = ?').bind(s.id).first();
  return p && p.link_version === s.v ? p : null; // issuing a new link signs out the old one
}

async function adminPasswordOk(env, request, password) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const { n } = await env.DB.prepare('SELECT COUNT(*) n FROM login_failures WHERE ip = ? AND at > ?').bind(ip, now() - 900).first();
  if (n >= 8) throw new UserError('Too many wrong passwords. Wait 15 minutes.');
  if (env.ADMIN_PASSWORD?.length >= 12 && (await safeEqual(password, env.ADMIN_PASSWORD))) return true;
  await env.DB.prepare('INSERT INTO login_failures (ip, at) VALUES (?, ?)').bind(ip, now()).run();
  return false;
}

const passwordForm = (action, hidden = '', label = 'Sign in') =>
  `<form method="post" action="${action}">${hidden}<p><input type="password" name="password" placeholder="Admin password" autocomplete="current-password" required> <button class="primary">${label}</button></p></form>`;

// ---------- admin ----------
async function adminPage(env, notice = '') {
  const { results } = await env.DB.prepare(`SELECT p.id, p.name, (SELECT COUNT(*) FROM accounts a WHERE a.person_id = p.id AND a.connected = 1) n FROM people p ORDER BY name`).all();
  return page(env, 'Admin', `${notice}${env.DRY_RUN !== 'false' ? '<p class="warn">Test mode is on. Nothing is sent to any platform.</p>' : ''}
<h2>People</h2>${results.map((p) => `<div class="card"><b>${esc(p.name)}</b> <small>${p.n} connected</small>
<form method="post" action="/admin/new-link"><input type="hidden" name="id" value="${esc(p.id)}"><button>New private link</button></form></div>`).join('') || '<p>No one yet.</p>'}
<h2>Add a person</h2><form method="post" action="/admin/people"><input name="name" maxlength="60" required placeholder="Name"> <button class="primary">Add</button></form>`);
}
const linkNotice = (env, name, token) => `<p class="warn">Private link for <b>${esc(name)}</b>. It is shown only now. Send it to that person only:<br><code>${esc(env.PUBLIC_URL)}/join/${esc(token)}</code></p>`;

// ---------- person ----------
async function personPage(env, p, notice = '') {
  const [{ results: accounts }, { results: posts }, { results: media }] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM accounts WHERE person_id = ? AND connected = 1 ORDER BY platform, name').bind(p.id),
    env.DB.prepare(`SELECT p.*, a.platform, a.name AS account, m.content_type FROM posts p JOIN accounts a ON a.id = p.account_id LEFT JOIN media m ON m.id = p.media_id
        WHERE p.person_id = ? ORDER BY (p.status = 'draft') DESC, p.scheduled_at DESC LIMIT 50`).bind(p.id),
    env.DB.prepare('SELECT * FROM media WHERE person_id = ? ORDER BY created_at DESC LIMIT 12').bind(p.id),
  ]);
  const button = (action, post, label, cls = '') => `<form method="post" action="/me/${action}"><input type="hidden" name="id" value="${esc(post.id)}"><input type="hidden" name="version" value="${post.version}"><button class="${cls}">${label}</button></form>`;
  const preview = (post) => !post.media_id ? '' : post.content_type.startsWith('video/') ? `<video controls src="/media/${esc(post.media_id)}"></video>` : `<img src="/media/${esc(post.media_id)}" alt="">`;
  const actions = (post) => [
    post.status === 'draft' ? button('approve', post, 'Approve', 'primary') : '',
    post.status === 'approved' ? button('unapprove', post, 'Take back approval') : '',
    ['draft', 'approved', 'failed', 'dry_run', 'needs_check'].includes(post.status) ? button('delete', post, 'Delete') : '',
  ].join(' ');
  return page(env, p.name, `${notice}<p>Signed in as <b>${esc(p.name)}</b>.</p>${env.DRY_RUN !== 'false' ? '<p class="warn">Test mode is on. Approved posts are marked "dry_run" and not sent.</p>' : ''}
<h2>Connect your accounts</h2><p>${signIns.map((k) => platforms[k].configured(env) ? `<a class="btn" href="/connect/${k}">${esc(platforms[k].label)}</a>` : `<small>${esc(platforms[k].label)}: not set up yet. </small>`).join(' ')}</p>
${accounts.map((a) => `<div class="card">${esc(platforms[a.platform].label.split(' + ')[0])}: <b>${esc(a.name)}</b> ${a.expires_at ? `<small>sign-in until ${showTime(a.expires_at)}</small>` : ''}
<form method="post" action="/me/disconnect"><input type="hidden" name="id" value="${esc(a.id)}"><button>Disconnect</button></form></div>`).join('')}
<h2>Posts</h2>${posts.map((post) => `<div class="card"><b>${esc(post.platform)}</b> · ${esc(post.account)} · ${esc(post.status)}<br><small>${showTime(post.scheduled_at)}</small><pre>${esc(post.text)}</pre>${preview(post)}
${post.error ? `<p class="warn">${esc(post.error)}</p>` : ''}<div>${actions(post)}</div></div>`).join('') || '<p>No posts yet.</p>'}
<h2>Upload an image or video</h2><form method="post" action="/me/upload" enctype="multipart/form-data"><input type="file" name="file" accept="image/jpeg,image/png,video/mp4,video/quicktime" required> <input name="label" placeholder="Short description" maxlength="120"> <button>Upload</button></form>
${media.map((m) => `<div class="card"><small>${esc(m.label || m.content_type)} · ${esc(m.id)}</small></div>`).join('')}`);
}

async function personAction(env, request, p, action) {
  const form = await request.formData();
  const id = String(form.get('id') || '');
  if (action === 'upload') {
    const f = form.get('file');
    if (!f || typeof f === 'string') throw new UserError('Choose a file first');
    await saveMedia(env, p.id, f.stream(), f.type, f.size, form.get('label') || f.name);
  } else if (action === 'approve') {
    const post = await env.DB.prepare(`SELECT p.*, a.platform FROM posts p JOIN accounts a ON a.id = p.account_id WHERE p.id = ? AND p.person_id = ?`).bind(id, p.id).first();
    if (!post) throw new UserError('Post not found');
    checkPost(post.platform, post.text, post.media_id ? await env.DB.prepare('SELECT * FROM media WHERE id = ?').bind(post.media_id).first() : null);
    // The version must match what was on screen, so an edit made meanwhile is never approved unseen.
    const r = await env.DB.prepare(`UPDATE posts SET status = 'approved', approved_at = ?1, updated_at = ?1 WHERE id = ?2 AND person_id = ?3 AND status = 'draft' AND version = ?4`)
      .bind(now(), id, p.id, Number(form.get('version'))).run();
    if (!r.meta.changes) throw new UserError('This post changed since you opened the page. Read it again, then approve.');
  } else if (action === 'unapprove') {
    await env.DB.prepare(`UPDATE posts SET status = 'draft', approved_at = NULL, version = version + 1, updated_at = ? WHERE id = ? AND person_id = ? AND status = 'approved'`).bind(now(), id, p.id).run();
  } else if (action === 'delete') {
    await deleteDraft(env, id, p.id);
  } else if (action === 'disconnect') {
    await env.DB.batch([
      env.DB.prepare('UPDATE accounts SET connected = 0, token_enc = NULL, refresh_enc = NULL, updated_at = ? WHERE id = ? AND person_id = ?').bind(now(), id, p.id),
      env.DB.prepare(`UPDATE posts SET status = 'draft', approved_at = NULL WHERE account_id = ? AND person_id = ? AND status = 'approved'`).bind(id, p.id),
    ]);
  } else return new Response('Not found', { status: 404 });
  return redirect('/me');
}

// ---------- platform sign-ins ----------
async function connectStart(env, p, key) {
  if (!signIns.includes(key) || !platforms[key].configured(env)) return page(env, 'Not set up', '<p>This sign-in is not set up yet.</p>', 404);
  const nonce = randomId();
  const state = await sign(env, { role: 'state', person: p.id, key, nonce }, 900);
  return redirect(platforms[key].authUrl(env, `${env.PUBLIC_URL}/callback/${key}`, state), [setCookie('oauth_nonce', nonce, 900)]);
}

async function connectFinish(env, request, key) {
  const url = new URL(request.url);
  const p = await currentPerson(env, request);
  const state = await verify(env, url.searchParams.get('state'));
  if (!p || !state || state.role !== 'state' || state.key !== key || state.person !== p.id || state.nonce !== cookie(request, 'oauth_nonce'))
    return page(env, 'Sign-in failed', '<p>This sign-in expired or was opened in another browser. Open your private link and try again.</p>', 400);
  if (url.searchParams.get('error')) return personPage(env, p, '<p class="warn">Sign-in was cancelled.</p>');
  const found = await platforms[key].connect(env, url.searchParams.get('code'), `${env.PUBLIC_URL}/callback/${key}`);
  for (const a of found) {
    await env.DB.prepare(`INSERT INTO accounts (id, person_id, platform, external_id, name, token_enc, refresh_enc, expires_at, connected, updated_at) VALUES (?,?,?,?,?,?,?,?,1,?)
        ON CONFLICT (person_id, platform, external_id) DO UPDATE SET name = excluded.name, token_enc = excluded.token_enc, refresh_enc = excluded.refresh_enc, expires_at = excluded.expires_at, connected = 1, updated_at = excluded.updated_at`)
      .bind(randomId(12), p.id, a.platform, String(a.externalId), a.name, await seal(env, a.token), await seal(env, a.refresh), a.expiresAt ?? null, now()).run();
  }
  return redirect('/me', [setCookie('oauth_nonce', '', 0)]);
}

// ---------- Claude connector sign-in (OAuth consent) ----------
async function authorize(env, request) {
  const oauth = env.OAUTH_PROVIDER;
  if (request.method === 'GET') {
    const auth = await oauth.parseAuthRequest(request);
    const d = await oauth.describeConsent(auth);
    const consent = await oauth.beginConsent(auth);
    const res = page(env, 'Connect', `<h2>Connect ${esc(d.clientName)}?</h2><p>Access will be sent to <b>${esc(d.redirectHost)}</b>. It can read posts and create drafts. It cannot approve them.</p>
${d.redirectIsLoopback ? '<p class="warn">This sends access to an app on your computer. Continue only if you just started this yourself.</p>' : ''}
${passwordForm('/authorize', `<input type="hidden" name="handle" value="${esc(consent.handle)}">`, 'Allow')}`);
    for (const [k, v] of consent.headers) if (k.toLowerCase() === 'set-cookie') res.headers.append(k, v);
    return res;
  }
  const form = await request.formData();
  if (!(await adminPasswordOk(env, request, form.get('password')))) return page(env, 'Wrong password', '<p>Wrong password. Start the connection again from Claude.</p>', 401);
  const approved = await oauth.approveConsent(request, String(form.get('handle')), { scope: ['mcp'] });
  const { redirectTo } = await oauth.completeAuthorization({ request: approved.request, userId: 'admin', metadata: {}, scope: ['mcp'], props: { role: 'admin' } });
  approved.headers.set('Location', redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}

// ---------- router ----------
async function route(env, request) {
  const url = new URL(request.url);
  const path = url.pathname;
  const post = request.method === 'POST';

  // Cross-site form posts are refused. The OAuth helper protects /authorize with its own handle too.
  if (post && request.headers.get('Origin') !== new URL(env.PUBLIC_URL).origin) return new Response('Bad origin', { status: 403 });

  if (path === '/') return page(env, 'Home', '<p>This service drafts, schedules and publishes social posts for accounts their owners connect. Nothing is published without the owner’s approval.</p><p>If you were invited, open your private link.</p>');
  if (path === '/authorize') return authorize(env, request);
  if (env.TIKTOK_VERIFY_CODE && path === `/tiktok${env.TIKTOK_VERIFY_CODE}.txt`)
    return new Response(`tiktok-developers-site-verification=${env.TIKTOK_VERIFY_CODE}`, { headers: { 'Content-Type': 'text/plain' } });

  if (path.startsWith('/media/')) {
    const obj = await env.MEDIA.get(path.slice(7)); // unguessable id; platforms must be able to fetch it
    if (!obj) return new Response('Not found', { status: 404 });
    return new Response(obj.body, { headers: { 'Content-Type': obj.httpMetadata.contentType, 'Content-Length': String(obj.size), 'X-Content-Type-Options': 'nosniff' } });
  }

  if (path.startsWith('/join/')) {
    const p = await env.DB.prepare('SELECT id, link_version FROM people WHERE link_hash = ?').bind(await sha256(path.slice(6))).first();
    if (!p) return page(env, 'Link not valid', '<p>This link is not valid. Ask for a new one.</p>', 404);
    return redirect('/me', [setCookie('person', await sign(env, { role: 'person', id: p.id, v: p.link_version }, 30 * 86400), 30 * 86400)]);
  }

  if (path === '/admin/login' && post) {
    const form = await request.formData();
    if (!(await adminPasswordOk(env, request, form.get('password')))) return page(env, 'Admin', `<p class="warn">Wrong password.</p>${passwordForm('/admin/login')}`, 401);
    return redirect('/admin', [setCookie('admin', await sign(env, { role: 'admin' }, 8 * 3600), 8 * 3600)]);
  }
  if (path.startsWith('/admin')) {
    if (!(await session(env, request, 'admin', 'admin'))) return page(env, 'Admin', passwordForm('/admin/login'), 401);
    if (path === '/admin/people' && post) {
      const name = String((await request.formData()).get('name') || '').trim().slice(0, 60);
      if (!name) throw new UserError('Enter a name');
      if (await env.DB.prepare('SELECT 1 FROM people WHERE lower(name) = lower(?)').bind(name).first()) throw new UserError('That name already exists');
      const token = randomId(32);
      await env.DB.prepare('INSERT INTO people (id, name, link_hash, created_at) VALUES (?,?,?,?)').bind(randomId(12), name, await sha256(token), now()).run();
      return adminPage(env, linkNotice(env, name, token));
    }
    if (path === '/admin/new-link' && post) {
      const id = String((await request.formData()).get('id'));
      const token = randomId(32);
      const p = await env.DB.prepare('UPDATE people SET link_hash = ?, link_version = link_version + 1 WHERE id = ? RETURNING name').bind(await sha256(token), id).first();
      if (!p) throw new UserError('Person not found');
      return adminPage(env, linkNotice(env, p.name, token));
    }
    return adminPage(env);
  }

  const callback = path.match(/^\/callback\/(\w+)$/);
  if (callback && signIns.includes(callback[1])) return connectFinish(env, request, callback[1]);

  if (path === '/me' || path.startsWith('/me/') || path.startsWith('/connect/')) {
    const p = await currentPerson(env, request);
    if (!p) return page(env, 'Sign in', '<p>Open your private link to sign in.</p>', 401);
    if (path.startsWith('/connect/')) return connectStart(env, p, path.slice(9));
    if (post) return personAction(env, request, p, path.slice(4));
    return personPage(env, p);
  }
  return new Response('Not found', { status: 404 });
}

export const webHandler = {
  async fetch(request, env) {
    try {
      return await route(env, request);
    } catch (e) {
      console.error(JSON.stringify({ event: 'web_error', path: new URL(request.url).pathname.split('/')[1], message: e.message }));
      const known = e instanceof UserError || e.name === 'AuthorizationError' || / failed |^No Facebook/.test(e.message);
      return page(env, 'Problem', `<p class="warn">${esc(known ? e.description || e.message : 'Something went wrong. Please try again.')}</p><p><a href="/me">Back</a></p>`, known ? 400 : 500);
    }
  },
};

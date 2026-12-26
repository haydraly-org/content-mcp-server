// End-to-end test. Runs the real bundle in Miniflare; every outside call is answered by the fake below.
import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

execSync('npx wrangler deploy --dry-run --outdir .wrangler/test-build', { stdio: 'ignore' });
const BASE = 'https://localhost';
const calls = [];
const json = (o, init) => Response.json(o, init);
async function fake(req) {
  const u = new URL(req.url); const k = `${req.method} ${u.host}${u.pathname}`; calls.push(k);
  if (k.endsWith('/oauth/v2/accessToken')) return json({ access_token: 'li-token', expires_in: 5000000 });
  if (k.endsWith('/v2/userinfo')) return json({ sub: 'abc', name: 'Test LinkedIn' });
  if (k === 'POST api.linkedin.com/rest/posts') return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:1' } });
  if (k.endsWith('/rest/images')) return json({ value: { uploadUrl: 'https://upload.example/li', image: 'urn:li:image:1' } });
  if (u.host === 'upload.example') return new Response(null, { status: 201 });
  if (k.endsWith('/oauth/access_token') && u.host === 'graph.facebook.com') return json({ access_token: 'fb-token' });
  if (k.endsWith('/me/accounts')) return json({ data: [{ id: 'p1', name: 'My Page', access_token: 'page-token', instagram_business_account: { id: 'ig1', username: 'my_ig' } }] });
  if (k.endsWith('/ig1/media')) return json({ id: 'igc' });
  if (k.endsWith('/igc')) return json({ status_code: 'FINISHED' });
  if (k.endsWith('/ig1/media_publish')) return json({ id: 'igpost' });
  if (k.endsWith('/p1/photos')) return json({ id: 'ph', post_id: 'p1_1' });
  if (u.host === 'graph.threads.net') {
    if (u.pathname === '/oauth/access_token') return json({ access_token: 'short' });
    if (u.pathname === '/access_token') return json({ access_token: 'long', expires_in: 5184000 });
    if (u.pathname.endsWith('/me')) return json({ id: 't1', username: 'me_threads' });
    if (u.pathname.endsWith('/threads')) return json({ id: 'thc' });
    if (u.pathname.endsWith('/thc')) return json({ status: 'FINISHED' });
    if (u.pathname.endsWith('/threads_publish')) return json({ id: 'thpost' });
  }
  if (k.endsWith('/v2/oauth/token/')) return json({ access_token: 'tt', refresh_token: 'ttr', expires_in: 86400, open_id: 'o1' });
  if (k.endsWith('/v2/user/info/')) return json({ data: { user: { display_name: 'Tik' } }, error: { code: 'ok' } });
  if (k.endsWith('/inbox/video/init/')) return json({ data: { publish_id: 'pub1', upload_url: 'https://upload.example/tt' }, error: { code: 'ok' } });
  if (k.endsWith('/status/fetch/')) return json({ data: { status: 'SEND_TO_USER_INBOX' }, error: { code: 'ok' } });
  if (u.host === 'files.example') return new Response(Buffer.alloc(2048, 1), { headers: { 'content-type': u.pathname.endsWith('mp4') ? 'video/mp4' : 'image/jpeg', 'content-length': '2048' } });
  return json({ message: `unexpected ${k}` }, { status: 500 });
}

const start = (DRY_RUN) => new Miniflare(convertV4MiniflareOptions({
  modules: true, scriptPath: '.wrangler/test-build/index.js', compatibilityDate: '2026-12-01', compatibilityFlags: ['global_fetch_strictly_public'],
  d1Databases: ['DB'], kvNamespaces: ['OAUTH_KV'], r2Buckets: ['MEDIA'], outboundService: fake,
  bindings: { PUBLIC_URL: BASE, BRAND: 'Test', DRY_RUN, DEFAULT_POST_HOUR_PKT: '11', LINKEDIN_VERSION: '202611', GRAPH_VERSION: 'v27.0',
    LINKEDIN_CLIENT_ID: 'x', LINKEDIN_CLIENT_SECRET: 'x', META_APP_ID: 'x', META_APP_SECRET: 'x', THREADS_APP_ID: 'x', THREADS_APP_SECRET: 'x',
    TIKTOK_CLIENT_KEY: 'x', TIKTOK_CLIENT_SECRET: 'x', ADMIN_PASSWORD: 'a-long-test-password', TOKEN_KEY: 'k'.repeat(32), SESSION_KEY: 's'.repeat(32) },
}));

async function run(dry) {
  const mf = start(dry);
  const db = await mf.getD1Database('DB');
  for (const stmt of readFileSync('schema.sql', 'utf8').split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(stmt).run();
  const jar = {};
  const call = async (path, { method = 'GET', form, body, headers = {}, origin = BASE } = {}) => {
    const h = { ...headers, cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') };
    if (method === 'POST' && origin) h.origin = origin;
    if (form) { body = new URLSearchParams(form).toString(); h['content-type'] = 'application/x-www-form-urlencoded'; }
    const res = await mf.dispatchFetch(path.startsWith('http') ? path : BASE + path, { method, body, headers: h, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return res;
  };

  // admin
  assert.equal((await call('/admin')).status, 401);
  assert.equal((await call('/admin/login', { method: 'POST', form: { password: 'wrong' } })).status, 401);
  assert.equal((await call('/admin/login', { method: 'POST', form: { password: 'a-long-test-password' } })).status, 303);
  assert.equal((await call('/admin/people', { method: 'POST', form: { name: 'Haider' }, origin: 'https://evil.example' })).status, 403);
  const added = await (await call('/admin/people', { method: 'POST', form: { name: 'Haider' } })).text();
  const link = added.match(/\/join\/[\w-]+/)[0];
  assert.equal((await call(link)).status, 303);

  // connect every platform
  for (const key of ['linkedin', 'facebook', 'threads', 'tiktok']) {
    const go = await call(`/connect/${key}`);
    const state = new URL(go.headers.get('location')).searchParams.get('state');
    assert.equal((await call(`/callback/${key}?code=c&state=${state}x`)).status, 400, 'tampered state is refused');
    const back = await call(`/callback/${key}?code=c&state=${state}`);
    assert.equal(back.status, 303, `${key}: ${back.status === 303 ? '' : await back.text()}`);
  }
  const stored = (await db.prepare('SELECT platform, token_enc FROM accounts').all()).results;
  assert.equal(stored.length, 5);
  assert.ok(stored.every((a) => !/token|long|^tt$/.test(a.token_enc.split('.')[1])), 'tokens are encrypted');

  // Claude connector sign-in
  assert.equal((await call('/mcp', { method: 'POST', body: '{}', origin: null })).status, 401);
  const reg = await (await call('/oauth/register', { method: 'POST', origin: null, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'none' }) })).json();
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', state: 'z', scope: 'mcp',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${BASE}/mcp` });
  const consent = await (await call(`/authorize?${q}`)).text();
  const handle = consent.match(/name="handle" value="([^"]+)"/)[1].replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n));
  const allowed = await call('/authorize', { method: 'POST', form: { handle, password: 'a-long-test-password' } });
  assert.equal(allowed.status, 302, await allowed.clone().text());
  const code = new URL(allowed.headers.get('location')).searchParams.get('code');
  const tok = await (await call('/oauth/token', { method: 'POST', origin: null, form: { grant_type: 'authorization_code', code, client_id: reg.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: verifier, resource: `${BASE}/mcp` } })).json();
  assert.ok(tok.access_token, JSON.stringify(tok));
  let n = 0;
  const rpc = async (method, params) => (await call('/mcp', { method: 'POST', origin: null, headers: { authorization: `Bearer ${tok.access_token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }) })).json();
  const tool = async (name, args = {}) => { const r = (await rpc('tools/call', { name, arguments: args })).result; return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };
  const tools = (await rpc('tools/list')).result.tools.map((t) => t.name);
  assert.ok(!tools.some((t) => /approve|publish/.test(t)), 'the connector cannot approve or publish');

  // drafts
  const accounts = await tool('list_accounts', { person: 'Haider' });
  const id = (p) => accounts.find((a) => a.platform === p).account_id;
  const img = await tool('add_media_from_url', { person: 'Haider', url: 'https://files.example/a.jpg' });
  const vid = await tool('add_media_from_url', { person: 'Haider', url: 'https://files.example/a.mp4' });
  assert.match((await tool('create_draft', { person: 'Haider', account_id: id('instagram'), text: 'no picture' })).error, /needs an image/);
  const past = '2026-01-01T11:00:00+05:00';
  const drafts = {};
  for (const [p, media] of [['linkedin', img], ['facebook', img], ['instagram', img], ['threads', null], ['tiktok', vid]])
    drafts[p] = (await tool('create_draft', { person: 'Haider', account_id: id(p), text: `Hello (${p}) #test`, media_id: media?.media_id, scheduled_at: past })).id;
  const cron = async () => (await (await mf.getWorker()).scheduled({ cron: '*/10 * * * *' }));
  const statuses = async () => Object.fromEntries((await tool('list_posts')).map((p) => [p.platform, p.status]));
  calls.length = 0; await cron();
  assert.deepEqual(new Set(Object.values(await statuses())), new Set(['draft']), 'unapproved posts never move');
  assert.equal(calls.length, 0);

  // a stale page cannot approve edited text
  await tool('update_draft', { post_id: drafts.linkedin, text: 'Edited (linkedin) #test' });
  assert.equal((await call('/me/approve', { method: 'POST', form: { id: drafts.linkedin, version: '1' } })).status, 400);
  for (const [p, post] of Object.entries(drafts)) {
    const r = await call('/me/approve', { method: 'POST', form: { id: post, version: p === 'linkedin' ? '2' : '1' } });
    assert.equal(r.status, 303);
  }
  assert.equal((await call('/me')).status, 200);

  await cron(); await cron(); await cron();
  const end = await statuses();
  if (dry === 'true') {
    assert.deepEqual(new Set(Object.values(end)), new Set(['dry_run']));
    assert.equal(calls.length, 0, 'test mode sends nothing');
  } else {
    assert.deepEqual(end, { linkedin: 'published', facebook: 'published', instagram: 'published', threads: 'published', tiktok: 'sent_to_inbox' }, JSON.stringify(await tool('list_posts')));
    const posted = calls.filter((c) => /rest\/posts|photos|media_publish|threads_publish|video\/init/.test(c));
    assert.equal(posted.length, 5, 'each post went out exactly once');
  }
  await mf.dispose();
  console.log(`PASS (test mode ${dry === 'true' ? 'on' : 'off'})`);
}
await run('true');
await run('false');

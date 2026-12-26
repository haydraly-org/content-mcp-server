// The Claude connector (MCP over streamable HTTP). There is deliberately NO approve tool.
import { createDraft, updateDraft, deleteDraft, mediaFromUrl, getPerson, showTime, UserError } from './core.js';

const s = (description) => ({ type: 'string', description });
const tool = (name, description, properties, required, readOnly = false) =>
  ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: { readOnlyHint: readOnly } });

const TOOLS = [
  tool('server_status', 'Whether test mode is on, and counts of posts by status.', {}, [], true),
  tool('list_people', 'People set up on this server.', {}, [], true),
  tool('list_accounts', 'Connected social accounts of one person, with the account_id to draft for.', { person: s('Name or id') }, ['person'], true),
  tool('list_media', 'Images and videos saved for one person.', { person: s('Name or id') }, ['person'], true),
  tool('add_media_from_url', 'Save an image or video from an https link (a Google Drive link must be shared with anyone with the link).',
    { person: s('Name or id'), url: s('https link to the file'), label: s('Short description') }, ['person', 'url']),
  tool('create_draft', 'Create a draft post. It is NOT published until that person approves it on the web page.',
    { person: s('Name or id'), account_id: s('From list_accounts'), text: s('Post text or caption'), media_id: s('From list_media'), scheduled_at: s('ISO time with zone; default is the next 11:00 PKT') }, ['person', 'account_id', 'text']),
  tool('update_draft', 'Change a post. An approved post goes back to draft and needs approval again.',
    { post_id: s('Post id'), text: s('New text'), media_id: s('New media id'), scheduled_at: s('New ISO time with zone') }, ['post_id']),
  tool('delete_draft', 'Delete a post that has not been published.', { post_id: s('Post id') }, ['post_id']),
  tool('list_posts', 'Recent posts with status, time and any error.', { person: s('Name or id'), status: s('Filter by status') }, [], true),
];

const run = {
  async server_status(env) {
    const { results } = await env.DB.prepare('SELECT status, COUNT(*) n FROM posts GROUP BY status').all();
    return { test_mode: env.DRY_RUN !== 'false', posts: Object.fromEntries(results.map((r) => [r.status, r.n])) };
  },
  async list_people(env) {
    return (await env.DB.prepare('SELECT id, name FROM people ORDER BY name').all()).results;
  },
  async list_accounts(env, a) {
    const p = await getPerson(env, a.person);
    const { results } = await env.DB.prepare('SELECT id AS account_id, platform, name, expires_at FROM accounts WHERE person_id = ? AND connected = 1').bind(p.id).all();
    return results.map(({ expires_at, ...r }) => ({ ...r, sign_in_expires: expires_at ? showTime(expires_at) : null }));
  },
  async list_media(env, a) {
    const p = await getPerson(env, a.person);
    return (await env.DB.prepare('SELECT id AS media_id, content_type, size, label FROM media WHERE person_id = ? ORDER BY created_at DESC LIMIT 50').bind(p.id).all()).results;
  },
  add_media_from_url: mediaFromUrl,
  create_draft: createDraft,
  update_draft: updateDraft,
  delete_draft: (env, a) => deleteDraft(env, a.post_id),
  async list_posts(env, a) {
    const personId = a.person ? (await getPerson(env, a.person)).id : null;
    const { results } = await env.DB.prepare(`SELECT p.id, pe.name AS person, a.platform, a.name AS account, p.text, p.media_id, p.status, p.scheduled_at, p.external_id, p.error
        FROM posts p JOIN people pe ON pe.id = p.person_id JOIN accounts a ON a.id = p.account_id
        WHERE (?1 IS NULL OR p.person_id = ?1) AND (?2 IS NULL OR p.status = ?2) ORDER BY p.created_at DESC LIMIT 50`)
      .bind(personId, a.status || null).all();
    return results.map(({ scheduled_at, ...r }) => ({ ...r, scheduled_for: showTime(scheduled_at) }));
  },
};

export const mcpHandler = {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    let msg;
    try { msg = await request.json(); } catch { return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 }); }
    const { id, method, params } = msg;
    if (id === undefined) return new Response(null, { status: 202 }); // notification
    const reply = (result) => Response.json({ jsonrpc: '2.0', id, result });
    if (method === 'initialize') return reply({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'haider-dms', version: '1.0.0' } });
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools: TOOLS });
    if (method === 'tools/call') {
      const t = TOOLS.find((x) => x.name === params?.name);
      if (!t) return Response.json({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool' } });
      try {
        return reply({ content: [{ type: 'text', text: JSON.stringify(await run[t.name](env, params.arguments || {}), null, 1) }] });
      } catch (e) {
        if (!(e instanceof UserError)) console.error(JSON.stringify({ event: 'tool_error', tool: t.name, message: e.message }));
        return reply({ isError: true, content: [{ type: 'text', text: e instanceof UserError ? e.message : 'The server hit an error. See the worker logs.' }] });
      }
    }
    return Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  },
};

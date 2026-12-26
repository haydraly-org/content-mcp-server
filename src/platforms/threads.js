import { api, now } from '../util.js';

const base = 'https://graph.threads.net';
const form = (o) => ({ method: 'POST', body: new URLSearchParams(o) });

export const threads = {
  label: 'Threads',
  configured: (env) => Boolean(env.THREADS_APP_ID && env.THREADS_APP_SECRET),

  authUrl(env, redirectUri, state) {
    const q = new URLSearchParams({ client_id: env.THREADS_APP_ID, redirect_uri: redirectUri, state, response_type: 'code', scope: 'threads_basic,threads_content_publish' });
    return `https://threads.net/oauth/authorize?${q}`;
  },

  async connect(env, code, redirectUri) {
    const { data: short } = await api(env, 'Threads sign-in', `${base}/oauth/access_token`, form({ client_id: env.THREADS_APP_ID, client_secret: env.THREADS_APP_SECRET, grant_type: 'authorization_code', redirect_uri: redirectUri, code }));
    const q = new URLSearchParams({ grant_type: 'th_exchange_token', client_secret: env.THREADS_APP_SECRET, access_token: short.access_token });
    const { data: long } = await api(env, 'Threads token', `${base}/access_token?${q}`);
    const { data: me } = await api(env, 'Threads profile', `${base}/v1.0/me?fields=id,username&access_token=${encodeURIComponent(long.access_token)}`);
    return [{ platform: 'threads', externalId: me.id, name: me.username, token: long.access_token, expiresAt: now() + long.expires_in }];
  },

  async refresh(env, { token }) {
    const q = new URLSearchParams({ grant_type: 'th_refresh_token', access_token: token });
    const { data } = await api(env, 'Threads refresh', `${base}/refresh_access_token?${q}`);
    return { token: data.access_token, expiresAt: now() + data.expires_in };
  },

  async start(env, { token, account, post, media, mediaUrl }) {
    if (post.text.length > 500) throw new Error('Threads posts are limited to 500 characters');
    let kind = { media_type: 'TEXT' };
    if (media) kind = media.content_type.startsWith('video/') ? { media_type: 'VIDEO', video_url: mediaUrl } : { media_type: 'IMAGE', image_url: mediaUrl };
    const { data } = await api(env, 'Threads upload', `${base}/v1.0/${account.external_id}/threads`, form({ ...kind, text: post.text, access_token: token }));
    return { status: 'processing', containerId: data.id };
  },

  async resume(env, { token, account, post }) {
    const { data: s } = await api(env, 'Threads status', `${base}/v1.0/${post.container_id}?fields=status,error_message&access_token=${encodeURIComponent(token)}`);
    if (s.status === 'ERROR' || s.status === 'EXPIRED') throw new Error(`Threads could not process the post: ${s.error_message || s.status}`);
    if (s.status !== 'FINISHED') return { status: 'processing', containerId: post.container_id };
    const { data } = await api(env, 'Threads publish', `${base}/v1.0/${account.external_id}/threads_publish`, form({ creation_id: post.container_id, access_token: token }));
    return { status: 'published', externalId: data.id };
  },
};

import { api, now } from '../util.js';

const base = 'https://open.tiktokapis.com/v2';
const json = (token, body) => ({ method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body) });
export const TIKTOK_MAX_BYTES = 64 * 1024 * 1024; // single-chunk upload limit

async function tokenCall(env, params) {
  const { data } = await api(env, 'TikTok sign-in', `${base}/oauth/token/`, {
    method: 'POST',
    body: new URLSearchParams({ client_key: env.TIKTOK_CLIENT_KEY, client_secret: env.TIKTOK_CLIENT_SECRET, ...params }),
  });
  if (!data.access_token) throw new Error(`TikTok sign-in failed: ${data.error_description || data.error || 'no token'}`);
  return { token: data.access_token, refresh: data.refresh_token, expiresAt: now() + data.expires_in, openId: data.open_id };
}

/** Upload scope only: the video lands in the creator's TikTok inbox and they publish it in the app. */
export const tiktok = {
  label: 'TikTok',
  configured: (env) => Boolean(env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET),

  authUrl(env, redirectUri, state) {
    const q = new URLSearchParams({ client_key: env.TIKTOK_CLIENT_KEY, scope: 'user.info.basic,video.upload', response_type: 'code', redirect_uri: redirectUri, state });
    return `https://www.tiktok.com/v2/auth/authorize/?${q}`;
  },

  async connect(env, code, redirectUri) {
    const t = await tokenCall(env, { grant_type: 'authorization_code', code, redirect_uri: redirectUri });
    const { data } = await api(env, 'TikTok profile', `${base}/user/info/?fields=open_id,display_name`, { headers: { Authorization: `Bearer ${t.token}` } });
    return [{ platform: 'tiktok', externalId: t.openId, name: data.data?.user?.display_name || 'TikTok account', token: t.token, refresh: t.refresh, expiresAt: t.expiresAt }];
  },

  refresh: (env, { refresh }) => tokenCall(env, { grant_type: 'refresh_token', refresh_token: refresh }),

  async start(env, { token, media }) {
    if (!media?.content_type.startsWith('video/')) throw new Error('TikTok needs a video');
    if (media.size > TIKTOK_MAX_BYTES) throw new Error('TikTok videos must be 64 MB or smaller');
    const { data } = await api(env, 'TikTok upload start', `${base}/post/publish/inbox/video/init/`, json(token, {
      source_info: { source: 'FILE_UPLOAD', video_size: media.size, chunk_size: media.size, total_chunk_count: 1 },
    }));
    const obj = await env.MEDIA.get(media.id);
    const res = await fetch(data.data.upload_url, {
      method: 'PUT',
      headers: { 'Content-Type': media.content_type, 'Content-Length': String(media.size), 'Content-Range': `bytes 0-${media.size - 1}/${media.size}` },
      body: obj.body,
    });
    if (!res.ok) throw new Error(`TikTok video upload failed (${res.status})`);
    return { status: 'processing', containerId: data.data.publish_id };
  },

  async resume(env, { token, post }) {
    const { data } = await api(env, 'TikTok status', `${base}/post/publish/status/fetch/`, json(token, { publish_id: post.container_id }));
    const s = data.data?.status;
    if (s === 'FAILED') throw new Error(`TikTok rejected the video: ${data.data.fail_reason}`);
    if (s === 'SEND_TO_USER_INBOX') return { status: 'sent_to_inbox', externalId: post.container_id };
    if (s === 'PUBLISH_COMPLETE') return { status: 'published', externalId: post.container_id };
    return { status: 'processing', containerId: post.container_id };
  },
};

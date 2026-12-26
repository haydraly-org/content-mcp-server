import { api, now } from '../util.js';

const headers = (env, token) => ({
  Authorization: `Bearer ${token}`,
  'LinkedIn-Version': env.LINKEDIN_VERSION,
  'X-Restli-Protocol-Version': '2.0.0',
  'Content-Type': 'application/json',
});

export const linkedin = {
  label: 'LinkedIn',
  configured: (env) => Boolean(env.LINKEDIN_CLIENT_ID && env.LINKEDIN_CLIENT_SECRET),

  authUrl(env, redirectUri, state) {
    const q = new URLSearchParams({ response_type: 'code', client_id: env.LINKEDIN_CLIENT_ID, redirect_uri: redirectUri, state, scope: 'openid profile w_member_social' });
    return `https://www.linkedin.com/oauth/v2/authorization?${q}`;
  },

  async connect(env, code, redirectUri) {
    const { data: t } = await api(env, 'LinkedIn sign-in', 'https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: env.LINKEDIN_CLIENT_ID, client_secret: env.LINKEDIN_CLIENT_SECRET }),
    });
    const { data: me } = await api(env, 'LinkedIn profile', 'https://api.linkedin.com/v2/userinfo', { headers: { Authorization: `Bearer ${t.access_token}` } });
    return [{ platform: 'linkedin', externalId: me.sub, name: me.name, token: t.access_token, expiresAt: now() + t.expires_in }];
  },

  async start(env, { token, account, post, media }) {
    const owner = `urn:li:person:${account.external_id}`;
    if (!media) return this.create(env, token, owner, post.text, null);
    const kind = media.content_type.startsWith('video/') ? 'videos' : 'images';
    const init = kind === 'videos' ? { owner, fileSizeBytes: media.size, uploadCaptions: false, uploadThumbnail: false } : { owner };
    const { data } = await api(env, 'LinkedIn upload start', `https://api.linkedin.com/rest/${kind}?action=initializeUpload`, {
      method: 'POST', headers: headers(env, token), body: JSON.stringify({ initializeUploadRequest: init }),
    });
    const v = data.value;
    if (kind === 'images') {
      const obj = await env.MEDIA.get(media.id);
      const res = await fetch(v.uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: obj.body });
      if (!res.ok) throw new Error(`LinkedIn image upload failed (${res.status})`);
      return this.create(env, token, owner, post.text, v.image);
    }
    const etags = [];
    for (const part of v.uploadInstructions) {
      const obj = await env.MEDIA.get(media.id, { range: { offset: part.firstByte, length: part.lastByte - part.firstByte + 1 } });
      const res = await fetch(part.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: await obj.arrayBuffer() });
      if (!res.ok) throw new Error(`LinkedIn video upload failed (${res.status})`);
      etags.push(res.headers.get('etag'));
    }
    await api(env, 'LinkedIn upload finish', 'https://api.linkedin.com/rest/videos?action=finalizeUpload', {
      method: 'POST', headers: headers(env, token),
      body: JSON.stringify({ finalizeUploadRequest: { video: v.video, uploadToken: v.uploadToken || '', uploadedPartIds: etags } }),
    });
    return { status: 'processing', containerId: v.video };
  },

  async resume(env, { token, account, post }) {
    const { data } = await api(env, 'LinkedIn video status', `https://api.linkedin.com/rest/videos/${encodeURIComponent(post.container_id)}`, { headers: headers(env, token) });
    if (data.status === 'PROCESSING_FAILED') throw new Error('LinkedIn could not process the video');
    if (data.status !== 'AVAILABLE') return { status: 'processing', containerId: post.container_id };
    return this.create(env, token, `urn:li:person:${account.external_id}`, post.text, post.container_id);
  },

  async create(env, token, author, text, mediaUrn) {
    // "Little text" format: these characters must be escaped or LinkedIn cuts the post. '#' stays so hashtags work.
    const commentary = text.replace(/[\\|{}@\[\]()<>*_~]/g, '\\$&');
    const body = {
      author, commentary, visibility: 'PUBLIC', lifecycleState: 'PUBLISHED', isReshareDisabledByAuthor: false,
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      ...(mediaUrn ? { content: { media: { id: mediaUrn } } } : {}),
    };
    const { res } = await api(env, 'LinkedIn post', 'https://api.linkedin.com/rest/posts', { method: 'POST', headers: headers(env, token), body: JSON.stringify(body) });
    return { status: 'published', externalId: res.headers.get('x-restli-id') };
  },
};

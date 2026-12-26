import { api, now } from '../util.js';

const graph = (env, path) => `https://graph.facebook.com/${env.GRAPH_VERSION}/${path}`;
const form = (o) => ({ method: 'POST', body: new URLSearchParams(o) });

/** One Facebook sign-in connects the person's Pages and the Instagram accounts linked to them. */
export const facebook = {
  label: 'Facebook + Instagram',
  configured: (env) => Boolean(env.META_APP_ID && env.META_APP_SECRET),

  authUrl(env, redirectUri, state) {
    const q = new URLSearchParams({ client_id: env.META_APP_ID, redirect_uri: redirectUri, state, response_type: 'code' });
    // Facebook Login for Business uses a saved configuration; plain scopes are the fallback.
    if (env.META_CONFIG_ID) q.set('config_id', env.META_CONFIG_ID);
    else q.set('scope', 'pages_show_list,pages_read_engagement,pages_manage_posts,business_management,instagram_basic,instagram_content_publish');
    return `https://www.facebook.com/${env.GRAPH_VERSION}/dialog/oauth?${q}`;
  },

  async connect(env, code, redirectUri) {
    const app = { client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET };
    const { data: short } = await api(env, 'Facebook sign-in', graph(env, 'oauth/access_token'), form({ ...app, redirect_uri: redirectUri, code }));
    const { data: long } = await api(env, 'Facebook token', graph(env, 'oauth/access_token'), form({ ...app, grant_type: 'fb_exchange_token', fb_exchange_token: short.access_token }));
    const out = [];
    let url = graph(env, `me/accounts?limit=100&fields=id,name,access_token,instagram_business_account{id,username}&access_token=${encodeURIComponent(long.access_token)}`);
    while (url && out.length < 200) {
      const { data } = await api(env, 'Facebook Pages', url);
      for (const p of data.data || []) {
        out.push({ platform: 'facebook', externalId: p.id, name: p.name, token: p.access_token });
        const ig = p.instagram_business_account;
        if (ig) out.push({ platform: 'instagram', externalId: ig.id, name: ig.username || p.name, token: p.access_token });
      }
      url = data.paging?.next;
    }
    if (!out.length) throw new Error('No Facebook Page was shared with the app. Sign in again and tick your Page.');
    return out;
  },

  async start(env, { token, account, post, media, mediaUrl }) {
    const id = account.external_id;
    let path = `${id}/feed`;
    let body = { message: post.text };
    if (media?.content_type.startsWith('image/')) [path, body] = [`${id}/photos`, { caption: post.text, url: mediaUrl }];
    if (media?.content_type.startsWith('video/')) [path, body] = [`${id}/videos`, { description: post.text, file_url: mediaUrl }];
    const { data } = await api(env, 'Facebook post', graph(env, path), form({ ...body, access_token: token }));
    return { status: 'published', externalId: data.post_id || data.id };
  },
};

export const instagram = {
  label: 'Instagram',
  async start(env, { token, account, post, media, mediaUrl }) {
    if (!media) throw new Error('Instagram needs an image or a video');
    const kind = media.content_type.startsWith('video/') ? { media_type: 'REELS', video_url: mediaUrl } : { image_url: mediaUrl };
    const { data } = await api(env, 'Instagram upload', graph(env, `${account.external_id}/media`), form({ ...kind, caption: post.text, access_token: token }));
    return { status: 'processing', containerId: data.id };
  },
  async resume(env, { token, account, post }) {
    const { data: s } = await api(env, 'Instagram status', graph(env, `${post.container_id}?fields=status_code&access_token=${encodeURIComponent(token)}`));
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error('Instagram could not process the media');
    if (s.status_code !== 'FINISHED') return { status: 'processing', containerId: post.container_id };
    const { data } = await api(env, 'Instagram publish', graph(env, `${account.external_id}/media_publish`), form({ creation_id: post.container_id, access_token: token }));
    return { status: 'published', externalId: data.id };
  },
};

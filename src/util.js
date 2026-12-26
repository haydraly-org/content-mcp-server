const enc = new TextEncoder();
const dec = new TextDecoder();

export const now = () => Math.floor(Date.now() / 1000);

export function randomId(bytes = 16) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}
export function b64url(buf) {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
export async function sha256(text) {
  return b64url(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}
/** Compares two strings through their hashes so timing does not leak content. */
export async function safeEqual(a, b) {
  const [x, y] = await Promise.all([sha256(String(a)), sha256(String(b))]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function need(env, name) {
  if (!env[name] || String(env[name]).length < 16) throw new Error(`Secret ${name} is missing or shorter than 16 characters`);
  return env[name];
}

// Tokens at rest: AES-GCM with a key derived from the TOKEN_KEY secret.
async function aesKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(need(env, 'TOKEN_KEY')));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function seal(env, text) {
  if (!text) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const out = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), enc.encode(text));
  return `${b64url(iv)}.${b64url(out)}`;
}
export async function open(env, sealed) {
  if (!sealed) return null;
  const [iv, data] = sealed.split('.');
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64url(iv) }, await aesKey(env), unb64url(data)));
}

// Signed, expiring values for session cookies and OAuth "state".
async function hmac(env, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(need(env, 'SESSION_KEY')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
export async function sign(env, payload, ttlSeconds) {
  const body = b64url(enc.encode(JSON.stringify({ ...payload, exp: now() + ttlSeconds })));
  return `${body}.${await hmac(env, body)}`;
}
export async function verify(env, token) {
  const [body, mac] = String(token || '').split('.');
  if (!body || !mac || !(await safeEqual(mac, await hmac(env, body)))) return null;
  const data = JSON.parse(dec.decode(unb64url(body)));
  return data.exp > now() ? data : null;
}

export function cookie(request, name) {
  const m = (request.headers.get('Cookie') || '').match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? m[1] : null;
}
export const setCookie = (name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function redirect(location, cookies = []) {
  const headers = new Headers({ Location: location });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(null, { status: 303, headers });
}

/** Calls an API and throws a short, token-free error when it fails. */
export async function api(env, label, url, init) {
  const res = await fetch(url, init);
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  const tiktokError = data.error?.code && data.error.code !== 'ok';
  if (!res.ok || tiktokError) {
    const msg = data.error?.message || data.message || data.error_description || data.error_message || text.slice(0, 200);
    throw new Error(`${label} failed (${res.status}): ${msg}`);
  }
  return { data, res };
}

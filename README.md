# HAIDER Digital Marketing Solutions

One Cloudflare Worker: Claude drafts posts through it, each person approves their own posts on a web page, and a cron publishes approved posts to LinkedIn, Facebook Pages, Instagram, Threads and TikTok (TikTok: into the creator's inbox).

## Set up (once)
1. `npm install`
2. `npx wrangler d1 create haider-dms`, `npx wrangler kv namespace create OAUTH_KV`, `npx wrangler r2 bucket create haider-dms-media`
3. Paste the D1 and KV ids into `wrangler.jsonc`.
4. `npm run db:remote` then `npm run deploy`.
5. Add the secrets in Cloudflare: Workers & Pages > this worker > Settings > Variables and Secrets > type **Secret**. Never put them in a file or a chat.

| Secret | Where the value comes from |
|---|---|
| ADMIN_PASSWORD | You choose it (12+ characters) |
| TOKEN_KEY | Random, 32+ characters from a password manager. Changing it disconnects every account |
| SESSION_KEY | A second random value, 32+ characters |
| LINKEDIN_CLIENT_SECRET | LinkedIn app > Auth |
| META_APP_SECRET | Meta app > App settings > Basic |
| THREADS_APP_SECRET | Meta app > Threads use case > Settings |
| TIKTOK_CLIENT_SECRET | TikTok app > Credentials |

## Login return addresses
Add `<PUBLIC_URL>/callback/linkedin`, `/callback/facebook`, `/callback/threads` and `/callback/tiktok` to the matching apps.
If Facebook Login for Business gives you a configuration ID, put it in `META_CONFIG_ID`.

## Use
- `<PUBLIC_URL>/admin`: add a person and send them their private link.
- Claude: add a custom connector with `<PUBLIC_URL>/mcp` and allow it with the admin password.
- Set `DRY_RUN` to `"false"` in `wrangler.jsonc` and redeploy to publish for real. Posts already marked `dry_run` must be edited and approved again.

## Safety rules built in
- Only the person's own web page can approve. The Claude connector has no approve or publish tool.
- Editing an approved post sends it back to draft.
- A failed or interrupted publish is never retried automatically, to avoid double posts.
- Platform tokens are encrypted in the database. Media links are long random addresses that anyone holding them can open.

## Test
`npm test` runs the whole flow locally against stand-in platform APIs. It does not prove the real platforms accept the calls.

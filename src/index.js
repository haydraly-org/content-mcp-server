import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { mcpHandler } from './mcp.js';
import { webHandler } from './web.js';
import { runScheduler } from './publish.js';

let provider;
function oauth(env) {
  provider ??= new OAuthProvider({
    apiRoute: '/mcp',
    apiHandler: mcpHandler,
    defaultHandler: webHandler,
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    scopesSupported: ['mcp'],
    resourceMetadata: { resource: `${env.PUBLIC_URL}/mcp`, authorization_servers: [env.PUBLIC_URL] },
  });
  return provider;
}

export default {
  fetch: (request, env, ctx) => oauth(env).fetch(request, env, ctx),
  scheduled: (event, env, ctx) => ctx.waitUntil(runScheduler(env)),
};

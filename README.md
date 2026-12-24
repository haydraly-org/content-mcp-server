# haider-mcp-server

A Cloudflare Worker for Haider's social media MCP server. Current state: health check only.

- `GET /health` returns `{ "ok": true }`.
- No platform tokens are stored in this repo. Secrets are added later in Cloudflare, by the account owner.
- Runs on the Cloudflare Workers free plan.
- Not deployed yet. Deploy waits for the account owner's approval.

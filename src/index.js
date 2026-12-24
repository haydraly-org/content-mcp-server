// Haider MCP server (Cloudflare Worker). Health check only for now.
// No platform tokens are read or stored here. Secrets are added later, by the account owner, in Cloudflare.

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "haider-mcp-server" });
    }
    return new Response("Not found", { status: 404 });
  },
};

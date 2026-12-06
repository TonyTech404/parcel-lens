// Cloudflare Workers entry: /api/* goes to the Hono app, everything else to the static web app.
// Map tiles are cached at the edge: they only change when a new model is published, and the
// model version is part of every tile URL.
import { app } from './app.js';
import type { Env } from './env.js';

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/tiles/') && req.method === 'GET') {
      const cache = (caches as unknown as { default: Cache }).default;
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await app.fetch(req, env, ctx);
      if (res.ok) ctx.waitUntil(cache.put(req, res.clone()));
      return res;
    }
    if (url.pathname.startsWith('/api/')) return app.fetch(req, env, ctx);
    return env.ASSETS!.fetch(req);
  },
} satisfies ExportedHandler<Env>;

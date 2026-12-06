// Cloudflare Workers entry: /api/* goes to the Hono app, everything else to the static web app.
// Cached at the edge: map tiles, which only change when a new model is published (the model
// version is part of every tile URL), and the county overview and model statistics, which are
// whole-table aggregates (about 1.5 s) that also change only on publish. Those two have no version
// in the URL, so they follow their own Cache-Control (5 minutes).
import { app } from './app.js';
import type { Env } from './env.js';

const EDGE_CACHED = new Set(['/api/overview', '/api/model']);

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(req.url);
    if (req.method === 'GET' && (url.pathname.startsWith('/api/tiles/') || EDGE_CACHED.has(url.pathname))) {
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

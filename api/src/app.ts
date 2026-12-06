import { Hono } from 'hono';
import { z } from 'zod';
import { summarise } from './ai/summary.js';
import { openDb, type Sql } from './db.js';
import { databaseUrl, DEFAULT_MODEL, type Env } from './env.js';
import { HttpError } from './lib/http.js';
import { getComps, getProperty, search } from './services/properties.js';
import { currentModel, outliers, overview } from './services/stats.js';
import { tile, validTile } from './services/tiles.js';

type Ctx = { Bindings: Env; Variables: { sql: Sql } };

export const app = new Hono<Ctx>().basePath('/api');

app.use('*', async (c, next) => {
  const db = openDb(databaseUrl(c.env));
  c.set('sql', db.sql);
  try {
    await next();
  } finally {
    const close = db.close();
    try {
      c.executionCtx.waitUntil(close);
    } catch {
      await close; // Node: no execution context
    }
  }
});

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  if (err instanceof z.ZodError) return c.json({ error: 'Invalid request', issues: err.issues }, 400);
  console.error(err);
  return c.json({ error: 'Something went wrong on our side.' }, 500);
});

const id = (raw: string) => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > 2 ** 31) throw new HttpError(400, 'Property ids are positive integers.');
  return n;
};

app.get('/health', async (c) => {
  const started = performance.now();
  const [row] = await c.var.sql`select (select version from model_run where is_current) as model`;
  return c.json({
    ok: true,
    version: c.env.GIT_SHA ?? 'dev',
    db_ms: Math.round(performance.now() - started),
    model_version: row.model,
    ai: c.env.ANTHROPIC_API_KEY ? c.env.AI_MODEL || DEFAULT_MODEL : 'template',
  });
});

app.get('/overview', async (c) => {
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(await overview(c.var.sql));
});

app.get('/model', async (c) => {
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(await currentModel(c.var.sql));
});

app.get('/search', async (c) => c.json(await search(c.var.sql, c.req.query('q') ?? '')));

app.get('/properties/:id', async (c) => c.json(await getProperty(c.var.sql, id(c.req.param('id')))));

app.get('/properties/:id/comps', async (c) => c.json(await getComps(c.var.sql, id(c.req.param('id')))));

app.post('/properties/:id/summary', async (c) => {
  const sql = c.var.sql;
  const p = await getProperty(sql, id(c.req.param('id')));
  if (!p.valuation) throw new HttpError(422, 'This parcel has no model estimate, so there is nothing to summarise.');
  const comps = await getComps(sql, p.prop_id);
  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0].trim() ?? 'local';
  return c.json(await summarise({ env: c.env, sql, ip }, p, comps));
});

const OutlierQuery = z.object({
  direction: z.enum(['above', 'below']).default('above'),
  city: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

app.get('/outliers', async (c) => {
  const q = OutlierQuery.parse(c.req.query());
  return c.json(await outliers(c.var.sql, q.direction, q.city ?? null, q.limit));
});

app.get('/tiles/:z/:x/:y', async (c) => {
  const [z, x] = [Number(c.req.param('z')), Number(c.req.param('x'))];
  const y = Number(c.req.param('y').replace(/\.mvt$/, ''));
  if (!validTile(z, x, y)) throw new HttpError(400, 'Not a valid tile address.');
  const body = await tile(c.var.sql, z, x, y);
  return new Response(body as Uint8Array<ArrayBuffer>, {
    headers: {
      'Content-Type': 'application/vnd.mapbox-vector-tile',
      // Tile URLs carry the model version (?v=), so a new model means new URLs.
      'Cache-Control': 'public, max-age=86400',
    },
  });
});

app.notFound((c) => c.json({ error: 'No such endpoint.' }, 404));

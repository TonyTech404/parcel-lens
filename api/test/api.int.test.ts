// Integration tests: the real API against a Neon branch of the production database
// (copy-on-write, so it holds the full county). Writes only to ai_summary, on that branch.
// Run with TEST_DATABASE_URL set; skipped otherwise.
import { afterAll, describe, expect, it } from 'vitest';
import type { AiSummary, CompsResult, ModelInfo, Outlier, Overview, Property, SearchHit } from '../../shared/types.js';
import { app } from '../src/app.js';
import { closeShared, openDb } from '../src/db.js';
import type { Env } from '../src/env.js';
import { unmatched } from '../src/lib/numbers.js';

const url = process.env.TEST_DATABASE_URL;
const env: Env = { DATABASE_URL: url ?? '' }; // no ANTHROPIC_API_KEY: summaries use the template
const get = async <T>(path: string, init?: RequestInit) => {
  const res = await app.request(`/api${path}`, init, env);
  return { status: res.status, body: (await res.json()) as T, res };
};

// The CI database is a Neon branch that scales to zero; the first query can wait for it to wake.
describe.skipIf(!url)('API against the database', { timeout: 20_000 }, () => {
  afterAll(closeShared);

  let sample: Property;

  it('reports health and the current model', async () => {
    const { status, body } = await get<{ ok: boolean; model_version: string }>('/health');
    expect(status).toBe(200);
    expect(body.model_version).toMatch(/^lgbm-/);
  });

  it('summarises the county', async () => {
    const { body } = await get<Overview>('/overview');
    expect(body.homes).toBeGreaterThan(300_000);
    expect(body.by_city.map((c) => c.city)).toContain('Plano');
  });

  it('finds an address by substring, best match first', async () => {
    const { body } = await get<SearchHit[]>('/search?q=akenside');
    expect(body.length).toBeGreaterThan(0);
    expect(body.every((h) => h.address.includes('AKENSIDE'))).toBe(true);
    const short = await get<SearchHit[]>('/search?q=ak');
    expect(short.body).toEqual([]);
  });

  it('treats search input as text, not a pattern', async () => {
    const { status, body } = await get<SearchHit[]>(`/search?q=${encodeURIComponent("%_' or 1=1 --")}`);
    expect(status).toBe(200);
    expect(body).toEqual([]);
  });

  it('returns a property with its valuation and outline', async () => {
    const hit = (await get<SearchHit[]>('/search?q=akenside')).body[0];
    const { body } = await get<Property>(`/properties/${hit.prop_id}`);
    sample = body;
    expect(body.outline.type).toBe('MultiPolygon');
    expect(body.valuation).not.toBeNull();
    const v = body.valuation!;
    expect(v.low).toBeLessThanOrEqual(v.estimate);
    expect(v.high).toBeGreaterThanOrEqual(v.estimate);
    expect(v.factors.length).toBeGreaterThan(0);
    expect(Object.keys(body).some((k) => k.startsWith('owner'))).toBe(false);
  });

  it('finds comparable homes that meet the criteria, nearest first', async () => {
    const { body } = await get<CompsResult>(`/properties/${sample.prop_id}/comps`);
    expect(body.comps.length).toBeGreaterThan(0);
    const area = sample.living_area_sqft!;
    for (const c of body.comps) {
      expect(c.prop_id).not.toBe(sample.prop_id);
      expect(c.distance_m).toBeLessThanOrEqual(body.criteria.radius_m);
      expect(Math.abs(c.living_area_sqft - area) / area).toBeLessThanOrEqual(0.2001);
      expect(Math.abs(c.year_built - sample.year_built!)).toBeLessThanOrEqual(10);
    }
    const d = body.comps.map((c) => c.distance_m);
    expect(d).toEqual([...d].sort((a, b) => a - b));
    expect(body.query_ms).toBeGreaterThan(0);
  });

  it('writes a template note when no AI key is set, and every number checks out', async () => {
    // The branch may carry a saved Claude note for this home from production; drop it.
    await openDb(url!).sql`delete from ai_summary where prop_id = ${sample.prop_id}`;
    const { body } = await get<AiSummary>(`/properties/${sample.prop_id}/summary`, { method: 'POST' });
    expect(body.provider).toBe('template');
    expect(body.checked.length).toBeGreaterThan(3);
    expect(unmatched(body.checked)).toEqual([]);
  });

  it('lists outliers outside the range, largest gap first', async () => {
    const { body } = await get<Outlier[]>('/outliers?direction=above&limit=20');
    expect(body.length).toBe(20);
    for (const o of body) expect(o.market_value).toBeGreaterThan(o.high);
    const gaps = body.map((o) => Math.abs(o.gap_pct));
    expect(gaps).toEqual([...gaps].sort((a, b) => b - a));
    const bad = await get<{ error: string }>('/outliers?direction=sideways');
    expect(bad.status).toBe(400);
  });

  it('serves vector tiles at both zoom ranges and rejects bad addresses', async () => {
    for (const t of ['10/236/411', '15/7581/13182']) {
      const res = await app.request(`/api/tiles/${t}`, undefined, env);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/vnd.mapbox-vector-tile');
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    }
    expect((await app.request('/api/tiles/10/99999/1', undefined, env)).status).toBe(400);
  });

  it('publishes the model report with both evaluations', async () => {
    const { body } = await get<ModelInfo>('/model');
    expect(body.fill_in.model.mdape).toBeLessThan(body.fill_in.baseline.mdape);
    expect(body.new_area.model.mdape).toBeLessThan(body.new_area.baseline_city_ppsf.mdape);
    expect(body.fill_in.interval_80_coverage_pct).toBeGreaterThan(78);
  });

  it('answers 404 and 400 in JSON', async () => {
    expect((await get('/properties/1')).status).toBe(404);
    expect((await get('/properties/abc')).status).toBe(400);
    expect((await get('/nope')).status).toBe(404);
  });
});

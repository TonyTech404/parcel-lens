import { describe, expect, it } from 'vitest';
import type { CompsResult, Property } from '../../shared/types.js';
import { buildFacts, templateSummary } from '../src/ai/summary.js';
import { checkNumbers, extractNumbers, fact, unmatched } from '../src/lib/numbers.js';
import { median, pct, position } from '../src/services/properties.js';
import { hexSize, validTile } from '../src/services/tiles.js';

describe('extractNumbers', () => {
  it('reads money, percentages and plain numbers', () => {
    const found = extractNumbers('Valued at $512,300, down 3.2% since 2025, on 2,450 sq ft.');
    expect(found.map((f) => [f.value, f.unit])).toEqual([
      [512300, 'money'],
      [3.2, 'pct'],
      [2025, 'plain'],
      [2450, 'plain'],
    ]);
  });

  it('expands K and million suffixes', () => {
    expect(extractNumbers('about $512K, or $1.2 million').map((f) => f.value)).toEqual([512000, 1200000]);
  });

  it('ignores codes and identifiers glued to letters', () => {
    expect(extractNumbers('Quality class R04+ in ZIP-free text, unit B2')).toEqual([]);
  });

  it('reads numbers written as words, but not "one"', () => {
    expect(extractNumbers('Six comparable homes, one of the factors, twelve percent').map((f) => [f.value, f.unit])).toEqual([
      [6, 'plain'],
      [12, 'pct'],
    ]);
  });

  it('does not split thousands separators into several numbers', () => {
    expect(extractNumbers('$1,234,567').map((f) => f.value)).toEqual([1234567]);
  });
});

const facts = [
  fact('county_value', 'County value 2026', 'money', 512_300),
  fact('change', 'Change since 2025', 'pct', -3.2),
  fact('year', 'Previous tax year', 'year', 2025),
  fact('area', 'Living area', 'area', 2_450),
];

describe('checkNumbers', () => {
  it('matches every number to a fact, ignoring sign', () => {
    const checked = checkNumbers('Now $512,300, down 3.2% from 2025. 2,450 sq ft.', facts);
    expect(unmatched(checked)).toEqual([]);
    expect(checked.map((c) => c.source)).toEqual(['County value 2026', 'Change since 2025', 'Previous tax year', 'Living area']);
  });

  it('flags a made-up or rounded number', () => {
    const bad = unmatched(checkNumbers('Worth about $510,000, a 3% drop.', facts));
    expect(bad.map((b) => b.text)).toEqual(['$510,000', '3%']);
  });

  it('catches a made-up count written as a word', () => {
    const withCount = [...facts, fact('comps', 'Comparable homes found', 'count', 6)];
    expect(unmatched(checkNumbers('Six comparable homes', withCount))).toEqual([]);
    expect(unmatched(checkNumbers('Seven comparable homes', withCount)).map((b) => b.text)).toEqual(['Seven']);
  });

  it('does not let a money fact satisfy a percentage, or the other way round', () => {
    expect(unmatched(checkNumbers('up 2025%', facts))).toHaveLength(1);
    expect(unmatched(checkNumbers('$2,450', facts))).toHaveLength(1);
  });
});

const property: Property = {
  prop_id: 1, geo_id: 'R-1', address: '1 MAIN ST', city: 'Plano', zip: '75024', school_district: 'SPL',
  neighborhood: 'N1', subdivision: 'SUB', year_built: 2004, quality_class: 'R04+', quality_grade: 4.5,
  class_family: 'standard', living_area_sqft: 2450, lot_sqft: 7405, has_pool: true, last_deed_date: '2019-06-01',
  land_value: 150000, improvement_value: 362300, market_value: 512300, market_value_prev: 529200, change_pct: pct(512300, 529200),
  model_eligible: true, exclusion_reason: null, lon: -96.7, lat: 33.0,
  outline: { type: 'MultiPolygon', coordinates: [] },
  valuation: {
    model_version: 'v1', estimate: 468900, low: 440100, high: 497700, baseline: 455000,
    factors: [{ factor: 'Living area', effect_pct: 12.4 }, { factor: 'Pool', effect_pct: 3.1 }],
    gap_pct: pct(512300, 468900), position: position(512300, 440100, 497700),
  },
};
const comps: CompsResult = {
  criteria: { radius_m: 1600, living_area_pct: 20, year_built_years: 10 },
  comps: [], median_value: 471000, median_value_per_sqft: 191, query_ms: 1.2,
};

describe('facts', () => {
  it('include the house number and ZIP, so a note can name the home', () => {
    const f = buildFacts(property, comps);
    expect(unmatched(checkNumbers('1 Main St, Plano 75024', f))).toEqual([]);
    expect(unmatched(checkNumbers('12309 Murray Ln', f))).toHaveLength(1);
  });
});

describe('template summary', () => {
  it('always passes the number checker', () => {
    const withComps = { ...comps, comps: Array.from({ length: 6 }, () => ({}) as never) };
    for (const c of [comps, withComps]) {
      const f = buildFacts(property, c);
      const t = templateSummary(property, f);
      expect(unmatched(checkNumbers(`${t.headline} ${t.body}`, f))).toEqual([]);
    }
  });

  it('describes where the county value sits', () => {
    expect(property.valuation!.position).toBe('above_range');
    expect(templateSummary(property, buildFacts(property, comps)).headline).toContain('above');
  });
});

describe('helpers', () => {
  it('validates tile addresses', () => {
    expect(validTile(14, 3800, 6600)).toBe(true);
    expect(validTile(14, 16384, 0)).toBe(false);
    expect(validTile(19, 0, 0)).toBe(false);
    expect(validTile(1.5, 0, 0)).toBe(false);
  });

  it('picks the hexagon size by zoom', () => {
    expect(hexSize(10)).toBe(1800);
    expect(hexSize(13)).toBe(600);
  });

  it('takes medians and percentages', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(3);
    expect(median([])).toBeNull();
    expect(pct(110, 100)).toBe(10);
  });
});

describe('parseDraft', () => {
  it('accepts a complete answer and rejects truncated or empty ones', async () => {
    const { parseDraft } = await import('../src/ai/summary.js');
    expect(parseDraft('{"headline":"H","body":"B"}')).toEqual({ headline: 'H', body: 'B' });
    expect(parseDraft('{"headline":"County value of $454,0')).toBeNull();
    expect(parseDraft('{"headline":" ","body":"B"}')).toBeNull();
    expect(parseDraft('{"headline":"H"}')).toBeNull();
  });
});

// Shapes shared by the API and the web app.

export interface Factor {
  factor: string;
  /** Multiplicative effect on the estimate versus a typical county home, in percent. */
  effect_pct: number;
}

export interface Valuation {
  model_version: string;
  estimate: number;
  low: number;
  high: number;
  baseline: number | null;
  factors: Factor[];
  /** (county value - estimate) / estimate, in percent. Positive: the county value is higher. */
  gap_pct: number;
  /** Where the county value sits against the model's 80% range. */
  position: 'above_range' | 'in_range' | 'below_range';
}

export interface Property {
  prop_id: number;
  geo_id: string;
  address: string | null;
  city: string | null;
  zip: string | null;
  school_district: string | null;
  neighborhood: string | null;
  subdivision: string | null;
  year_built: number | null;
  quality_class: string | null;
  quality_grade: number | null;
  class_family: string | null;
  living_area_sqft: number | null;
  lot_sqft: number | null;
  has_pool: boolean;
  last_deed_date: string | null;
  land_value: number | null;
  improvement_value: number | null;
  market_value: number;
  market_value_prev: number | null;
  change_pct: number | null;
  model_eligible: boolean;
  exclusion_reason: string | null;
  lon: number;
  lat: number;
  /** The parcel outline, GeoJSON. */
  outline: { type: 'MultiPolygon'; coordinates: number[][][][] };
  valuation: Valuation | null;
}

export interface Comp {
  prop_id: number;
  address: string | null;
  living_area_sqft: number;
  year_built: number;
  quality_class: string | null;
  has_pool: boolean;
  market_value: number;
  value_per_sqft: number;
  distance_m: number;
  lon: number;
  lat: number;
}

export interface CompsResult {
  criteria: { radius_m: number; living_area_pct: number; year_built_years: number };
  comps: Comp[];
  median_value: number | null;
  median_value_per_sqft: number | null;
  /** The query plan's execution time, measured in the database. */
  query_ms: number;
}

export interface SearchHit {
  prop_id: number;
  address: string;
  city: string | null;
  market_value: number;
  lon: number;
  lat: number;
}

export interface CheckedNumber {
  text: string;
  value: number;
  /** Which fact the number matched, or null when it matched nothing (the summary is rejected). */
  source: string | null;
}

export interface AiSummary {
  headline: string;
  body: string;
  checked: CheckedNumber[];
  provider: 'anthropic' | 'template';
  model: string;
  cached: boolean;
  /** Why the template was used, or how many drafts the checker rejected first. */
  note?: string;
}

export interface Outlier {
  prop_id: number;
  address: string | null;
  city: string | null;
  living_area_sqft: number;
  year_built: number;
  market_value: number;
  /** Land value as a share of the county value: high shares often explain big gaps. */
  land_share_pct: number | null;
  estimate: number;
  low: number;
  high: number;
  gap_pct: number;
  lon: number;
  lat: number;
}

export interface RatioMetrics {
  n: number;
  median_ratio: number;
  cod: number;
  prd: number;
  mdape: number;
  within_10pct: number;
}

export interface ModelInfo {
  version: string;
  trained_at: string;
  rows: number;
  target: string;
  fill_in: {
    model: RatioMetrics;
    baseline: RatioMetrics;
    interval_80_raw_coverage_pct: number;
    interval_80_coverage_pct: number;
    interval_80_median_width_pct: number;
    by_city: Record<string, { n: number; model_mdape: number; baseline_mdape: number }>;
    importance_pct: Record<string, number>;
  };
  new_area: { model: RatioMetrics; baseline_city_ppsf: RatioMetrics };
  params: Record<string, unknown>;
}

export interface Overview {
  homes: number;
  model_homes: number;
  median_value: number;
  median_value_prev: number;
  median_change_pct: number;
  share_down_pct: number;
  by_city: { city: string; homes: number; median_value: number; median_change_pct: number }[];
  county_above_range: number;
  county_below_range: number;
  load: { finished_at: string; counts: Record<string, unknown> } | null;
  model_version: string | null;
}

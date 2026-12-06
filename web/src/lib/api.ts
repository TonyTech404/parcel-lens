import type { AiSummary, CompsResult, ModelInfo, Outlier, Overview, Property, SearchHit } from '../../../shared/types';

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status}).`);
  return body as T;
}

export const api = {
  overview: () => call<Overview>('/overview'),
  model: () => call<ModelInfo>('/model'),
  search: (q: string) => call<SearchHit[]>(`/search?q=${encodeURIComponent(q)}`),
  property: (id: number) => call<Property>(`/properties/${id}`),
  comps: (id: number) => call<CompsResult>(`/properties/${id}/comps`),
  summary: (id: number) => call<AiSummary>(`/properties/${id}/summary`, { method: 'POST' }),
  outliers: (direction: 'above' | 'below', city?: string) =>
    call<Outlier[]>(`/outliers?direction=${direction}${city ? `&city=${encodeURIComponent(city)}` : ''}`),
};

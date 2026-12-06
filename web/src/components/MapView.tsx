import maplibregl, { type ExpressionSpecification, type GeoJSONSource } from 'maplibre-gl';
import { useEffect, useRef } from 'react';
import type { Comp, Property } from '../../../shared/types';

export type ColorMode = 'change' | 'gap' | 'value';

const UP = '#8a5a12', UP2 = '#c59a4e', MID = '#e8e8e3', DOWN2 = '#6baea6', DOWN = '#1b6e6a';

export const MODES: Record<ColorMode, { label: string; short: string; legend: string; stops: [number, string][]; prop: string; fmt: (n: number) => string }> = {
  change: {
    label: 'Change since 2025',
    short: 'Since 2025',
    legend: 'Change in the county value, 2025 to 2026',
    prop: 'change',
    stops: [[-12, DOWN], [-5, DOWN2], [0, MID], [5, UP2], [12, UP]],
    fmt: (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}%`,
  },
  gap: {
    label: 'County vs model',
    short: 'Vs model',
    legend: 'County value against the model estimate',
    prop: 'gap',
    stops: [[-15, DOWN], [-6, DOWN2], [0, MID], [6, UP2], [15, UP]],
    fmt: (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}%`,
  },
  value: {
    label: '2026 value',
    short: '2026 value',
    legend: 'County value, 2026',
    prop: 'value',
    stops: [[250_000, '#e4ecf1'], [400_000, '#a9c2d3'], [600_000, '#6d93ae'], [900_000, '#3d6684'], [1_500_000, '#1e3f5a']],
    fmt: (n) => (n >= 1_000_000 ? `$${n / 1_000_000}M` : `$${n / 1000}K`),
  },
};

function colorExpr(mode: ColorMode): ExpressionSpecification {
  const m = MODES[mode];
  return [
    'case',
    ['==', ['get', m.prop], null], '#d5d8d2',
    ['interpolate', ['linear'], ['to-number', ['get', m.prop]], ...m.stops.flat()],
  ] as unknown as ExpressionSpecification;
}

const COUNTY_VIEW = { center: [-96.66, 33.17] as [number, number], zoom: 10.2 };

interface Props {
  mode: ColorMode;
  modelVersion: string | null;
  selected: Property | null;
  comps: Comp[];
  onSelect: (propId: number) => void;
}

export function MapView({ mode, modelVersion, selected, comps, onSelect }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const ready = useRef(false);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    if (!el.current || !modelVersion) return;
    const m = new maplibregl.Map({
      container: el.current,
      style: 'https://tiles.openfreemap.org/styles/positron',
      ...COUNTY_VIEW,
      minZoom: 8.5,
      maxZoom: 18.5,
      attributionControl: { compact: true, customAttribution: 'Parcels: TxGIO StratMap · Values: Collin CAD' },
    });
    map.current = m;
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');
    m.on('load', () => {
      const firstSymbol = m.getStyle().layers.find((l) => l.type === 'symbol')?.id;
      m.addSource('pl', {
        type: 'vector',
        tiles: [`${location.origin}/api/tiles/{z}/{x}/{y}?v=${modelVersion}`],
        minzoom: 8,
        maxzoom: 16,
        attribution: '',
      });
      m.addLayer({
        id: 'hex', type: 'fill', source: 'pl', 'source-layer': 'hex', maxzoom: 14,
        paint: { 'fill-color': colorExpr(mode), 'fill-opacity': 0.82, 'fill-outline-color': '#ffffff' },
      }, firstSymbol);
      m.addLayer({
        id: 'parcels', type: 'fill', source: 'pl', 'source-layer': 'parcels', minzoom: 14,
        paint: { 'fill-color': colorExpr(mode), 'fill-opacity': 0.88 },
      }, firstSymbol);
      m.addLayer({
        id: 'parcel-lines', type: 'line', source: 'pl', 'source-layer': 'parcels', minzoom: 15,
        paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 0.4, 18, 1.5] },
      }, firstSymbol);
      m.addSource('selected', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({ id: 'selected-halo', type: 'line', source: 'selected', paint: { 'line-color': '#ffffff', 'line-width': 6 } });
      m.addLayer({ id: 'selected-line', type: 'line', source: 'selected', paint: { 'line-color': '#1d2b36', 'line-width': 2.5 } });
      m.addSource('comps', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addLayer({
        id: 'comps', type: 'circle', source: 'comps',
        paint: { 'circle-radius': 9, 'circle-color': '#1d2b36', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 },
      });
      m.addLayer({
        id: 'comps-label', type: 'symbol', source: 'comps',
        layout: { 'text-field': ['get', 'n'], 'text-size': 11, 'text-font': ['Noto Sans Bold'], 'text-allow-overlap': true },
        paint: { 'text-color': '#ffffff' },
      });
      m.on('click', 'parcels', (e) => {
        const id = e.features?.[0]?.properties?.id;
        if (id) onSelectRef.current(Number(id));
      });
      m.on('click', 'hex', (e) => m.easeTo({ center: e.lngLat, zoom: Math.min(m.getZoom() + 2.5, 15) }));
      for (const layer of ['parcels', 'hex']) {
        m.on('mouseenter', layer, () => (m.getCanvas().style.cursor = 'pointer'));
        m.on('mouseleave', layer, () => (m.getCanvas().style.cursor = ''));
      }
      ready.current = true;
      m.fire('pl:ready');
    });
    return () => {
      ready.current = false;
      m.remove();
      map.current = null;
    };
    // The map is created once per model version; mode and selection update it in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelVersion]);

  // Colour mode.
  useEffect(() => {
    const apply = () => {
      const m = map.current!;
      m.setPaintProperty('hex', 'fill-color', colorExpr(mode));
      m.setPaintProperty('parcels', 'fill-color', colorExpr(mode));
    };
    if (ready.current) apply();
    else map.current?.once('pl:ready', apply);
    // modelVersion: re-run once the map exists, in case the mode changed before it did.
  }, [mode, modelVersion]);

  // Selected parcel and its comps.
  useEffect(() => {
    const apply = () => {
      const m = map.current!;
      (m.getSource('selected') as GeoJSONSource).setData({
        type: 'FeatureCollection',
        features: selected ? [{ type: 'Feature', properties: {}, geometry: selected.outline }] : [],
      });
      (m.getSource('comps') as GeoJSONSource).setData({
        type: 'FeatureCollection',
        features: comps.map((c, i) => ({ type: 'Feature', properties: { n: String(i + 1) }, geometry: { type: 'Point', coordinates: [c.lon, c.lat] } })),
      });
      if (selected) {
        const pts: [number, number][] = [[selected.lon, selected.lat], ...comps.map((c) => [c.lon, c.lat] as [number, number])];
        const b = pts.reduce((acc, p) => acc.extend(p), new maplibregl.LngLatBounds(pts[0], pts[0]));
        const narrow = window.innerWidth < 768;
        m.fitBounds(b, {
          padding: narrow ? { top: 60, bottom: window.innerHeight * 0.55, left: 40, right: 40 } : { top: 80, bottom: 80, left: 80, right: 480 },
          maxZoom: 17,
          minZoom: 15,
          duration: 900,
        });
      }
    };
    if (ready.current) apply();
    else map.current?.once('pl:ready', apply);
    // modelVersion: on a deep link the record can arrive before the map is created, so the
    // selection is applied again once it is (effects run in order, after the map effect).
  }, [selected, comps, modelVersion]);

  // MapLibre's stylesheet sets position: relative on the map element (and beats layered utilities),
  // so the positioning lives on a wrapper.
  return (
    <div className="absolute inset-0">
      <div ref={el} className="h-full w-full" aria-label="Map of Collin County residential parcels" role="region" />
    </div>
  );
}

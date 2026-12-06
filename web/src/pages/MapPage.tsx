import { useEffect, useState } from 'react';
import { useMatch, useNavigate } from 'react-router';
import type { CompsResult, Overview, Property } from '../../../shared/types';
import { MapView, MODES, type ColorMode } from '../components/MapView';
import { PropertyPanel } from '../components/PropertyPanel';
import { api } from '../lib/api';
import { int, money, signedPct } from '../lib/format';

export function MapPage() {
  const id = useMatch('/p/:id')?.params.id;
  const navigate = useNavigate();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [mode, setMode] = useState<ColorMode>('change');
  const [property, setProperty] = useState<Property | null>(null);
  const [comps, setComps] = useState<CompsResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.overview().then(setOverview).catch((e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    setComps(null);
    if (!id) return setProperty(null);
    let live = true;
    api.property(Number(id)).then((p) => live && setProperty(p)).catch((e: Error) => live && setError(e.message));
    api.comps(Number(id)).then((c) => live && setComps(c)).catch(() => live && setComps({ criteria: { radius_m: 1600, living_area_pct: 20, year_built_years: 10 }, comps: [], median_value: null, median_value_per_sqft: null, query_ms: 0 }));
    return () => { live = false; };
  }, [id]);

  return (
    <div className="absolute inset-0">
      <MapView
        mode={mode}
        modelVersion={overview ? (overview.model_version ?? 'none') : null}
        selected={property}
        comps={comps?.comps ?? []}
        onSelect={(pid) => navigate(`/p/${pid}`)}
      />

      {!property && overview && <CountyCard overview={overview} />}

      <Legend mode={mode} setMode={setMode} shifted={!!property} />

      {property && <PropertyPanel property={property} comps={comps} onClose={() => navigate('/')} />}

      {error && (
        <div role="alert" className="absolute top-3 left-1/2 z-20 -translate-x-1/2 rounded border border-rule bg-sheet px-4 py-2 text-sm shadow">
          {error} <button type="button" className="ml-2 font-semibold underline" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}
    </div>
  );
}

function CountyCard({ overview: o }: { overview: Overview }) {
  return (
    <section className="absolute top-3 right-3 z-10 hidden w-[340px] rounded border border-rule bg-sheet/95 px-5 py-4 shadow-sm backdrop-blur md:block" aria-label="County summary">
      <p className="text-sm text-ink-2">Typical single-family home, county value</p>
      <p className="mt-1 text-[30px] leading-none font-bold tracking-[-0.02em]">{money(o.median_value)}</p>
      <p className="mt-2 text-sm">
        <span className="font-semibold text-down">{signedPct(o.median_change_pct)}</span>{' '}
        <span className="text-ink-2">since 2025. {Math.round(o.share_down_pct)}% of homes were valued lower this year.</span>
      </p>
      <table className="mt-4 w-full text-sm">
        <caption className="sr-only">Median county value and change by city</caption>
        <thead>
          <tr className="border-b border-rule text-left text-ink-3">
            <th className="py-1 font-medium" scope="col">City</th>
            <th className="py-1 text-right font-medium" scope="col">Median</th>
            <th className="py-1 text-right font-medium" scope="col">Change</th>
          </tr>
        </thead>
        <tbody>
          {o.by_city.slice(0, 8).map((c) => (
            <tr key={c.city} className="border-b border-rule/60">
              <td className="py-1">{c.city}</td>
              <td className="py-1 text-right">{money(c.median_value)}</td>
              <td className="py-1 text-right text-down">{signedPct(c.median_change_pct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-ink-3">
        {int(o.model_homes)} homes valued by the model. Zoom in or search an address to open a record.
      </p>
    </section>
  );
}

function Legend({ mode, setMode, shifted }: { mode: ColorMode; setMode: (m: ColorMode) => void; shifted: boolean }) {
  const m = MODES[mode];
  return (
    <section
      className={`absolute left-3 z-10 w-[min(330px,calc(100%-24px))] rounded border border-rule bg-sheet/95 px-4 py-3 shadow-sm backdrop-blur ${shifted ? 'hidden md:block md:bottom-8' : 'bottom-8'}`}
      aria-label="Map colours"
    >
      <div role="radiogroup" aria-label="Colour the map by" className="flex rounded bg-wash p-0.5 text-sm">
        {(Object.keys(MODES) as ColorMode[]).map((k) => (
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={mode === k}
            onClick={() => setMode(k)}
            className={`flex-1 rounded px-2 py-1 font-medium ${mode === k ? 'bg-sheet text-ink shadow-sm' : 'text-ink-2'}`}
          >
            {MODES[k].short}
          </button>
        ))}
      </div>
      <p className="mt-2 text-sm font-semibold">{m.legend}</p>
      <div className="mt-1.5 h-2.5 rounded-sm" style={{ background: `linear-gradient(to right, ${m.stops.map((s) => s[1]).join(', ')})` }} />
      <div className="mt-1 flex justify-between text-xs text-ink-3">
        {m.stops.map((s) => <span key={s[0]}>{m.fmt(s[0])}</span>)}
      </div>
      {mode === 'gap' && <p className="mt-1.5 text-xs text-ink-3">Brown: county value higher than the model. Teal: lower.</p>}
      {mode === 'change' && <p className="mt-1.5 text-xs text-ink-3">Teal: valued lower than in 2025. Brown: higher.</p>}
    </section>
  );
}

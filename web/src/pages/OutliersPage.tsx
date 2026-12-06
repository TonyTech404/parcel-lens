import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { Outlier, Overview } from '../../../shared/types';
import { api } from '../lib/api';
import { int, money, signedPct, title } from '../lib/format';

export function OutliersPage() {
  const [direction, setDirection] = useState<'above' | 'below'>('above');
  const [city, setCity] = useState('');
  const [rows, setRows] = useState<Outlier[] | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { api.overview().then(setOverview).catch(() => {}); }, []);
  useEffect(() => {
    setRows(null);
    api.outliers(direction, city || undefined).then(setRows).catch((e: Error) => setError(e.message));
  }, [direction, city]);

  const count = overview ? (direction === 'above' ? overview.county_above_range : overview.county_below_range) : null;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-5 py-8">
        <h1 className="text-[28px] font-bold tracking-[-0.02em]">Outliers</h1>
        <p className="mt-2 max-w-[68ch] text-ink-2">
          Homes whose 2026 county value falls outside the model’s calibrated 80% range. A county value above the range is higher
          than similar nearby homes suggest, which is where a tax protest is worth a look. Below the range often means the county
          has not yet picked up an addition or remodel, or a data error.
        </p>

        <div className="mt-6 flex flex-wrap items-end gap-4">
          <div role="radiogroup" aria-label="Which side of the range" className="flex rounded bg-wash p-0.5 text-sm">
            {(['above', 'below'] as const).map((d) => (
              <button key={d} type="button" role="radio" aria-checked={direction === d} onClick={() => setDirection(d)}
                className={`rounded px-3 py-1.5 font-medium ${direction === d ? 'bg-sheet shadow-sm' : 'text-ink-2'}`}>
                County value {d} range
              </button>
            ))}
          </div>
          <label className="text-sm">
            <span className="mr-2 text-ink-2">City</span>
            <select value={city} onChange={(e) => setCity(e.target.value)} className="h-9 rounded border border-rule bg-sheet px-2">
              <option value="">All cities</option>
              {overview?.by_city.map((c) => <option key={c.city} value={c.city}>{c.city}</option>)}
            </select>
          </label>
          {count != null && (
            <p className="text-sm text-ink-3">
              {int(count)} homes county-wide ({((count / overview!.model_homes) * 100).toFixed(1)}%); an 80% range should leave about 10% on each side.
            </p>
          )}
        </div>

        {error && <p role="alert" className="mt-6 text-sm">{error}</p>}
        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[800px] text-sm">
            <thead>
              <tr className="border-b border-ink/20 text-left text-ink-3">
                <th className="py-2 pr-3 font-medium" scope="col">Home</th>
                <th className="py-2 pr-3 text-right font-medium" scope="col">Living area</th>
                <th className="py-2 pr-3 text-right font-medium" scope="col">Built</th>
                <th className="py-2 pr-3 text-right font-medium" scope="col">County value</th>
                <th className="py-2 pr-3 text-right font-medium" scope="col" title="Land value as a share of the county value">Land share</th>
                <th className="py-2 pr-3 text-right font-medium" scope="col">Model range</th>
                <th className="py-2 text-right font-medium" scope="col">Against estimate</th>
              </tr>
            </thead>
            <tbody>
              {rows?.map((r) => (
                <tr key={r.prop_id} className="border-b border-rule">
                  <td className="py-2 pr-3">
                    <Link to={`/p/${r.prop_id}`} className="font-medium hover:underline">{title(r.address)}</Link>
                    <span className="ml-2 text-ink-3">{r.city}</span>
                  </td>
                  <td className="py-2 pr-3 text-right">{int(r.living_area_sqft)} sq ft</td>
                  <td className="py-2 pr-3 text-right">{r.year_built}</td>
                  <td className="py-2 pr-3 text-right font-semibold">{money(r.market_value)}</td>
                  <td className="py-2 pr-3 text-right text-ink-2">{r.land_share_pct == null ? '–' : `${r.land_share_pct}%`}</td>
                  <td className="py-2 pr-3 text-right text-ink-2">{money(r.low)} – {money(r.high)}</td>
                  <td className={`py-2 text-right font-semibold ${r.gap_pct > 0 ? 'text-up' : 'text-down'}`}>{signedPct(r.gap_pct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows && !error && <p className="py-6 text-sm text-ink-3">Loading…</p>}
          {rows?.length === 0 && <p className="py-6 text-sm text-ink-2">No homes in this city fall outside the range on this side.</p>}
        </div>
        <p className="mt-4 text-xs text-ink-3">
          The 50 largest gaps, by percentage. The biggest are usually small older homes on large or well-placed lots, valued mostly
          for the land (see Land share), or record problems such as a living area that does not match the building. The model values
          the home, not redevelopment potential. Open a record to check.
        </p>
      </div>
    </div>
  );
}

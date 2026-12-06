import { useEffect, useState } from 'react';
import type { ModelInfo, RatioMetrics } from '../../../shared/types';
import { api } from '../lib/api';
import { int } from '../lib/format';

export function ModelPage() {
  const [m, setM] = useState<ModelInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.model().then(setM).catch((e: Error) => setError(e.message)); }, []);

  if (error) return <p role="alert" className="p-8">{error}</p>;
  if (!m) return <p className="p-8 text-ink-3">Loading…</p>;
  const f = m.fill_in, a = m.new_area;
  // JSONB does not keep key order, so sort here.
  const imp = Object.entries(f.importance_pct).sort((x, y) => y[1] - x[1]);
  const maxImp = Math.max(...imp.map(([, v]) => v));

  return (
    <div className="h-full overflow-y-auto">
      <article className="mx-auto max-w-4xl px-5 py-8">
        <h1 className="text-[28px] font-bold tracking-[-0.02em]">How good is the model?</h1>
        <p className="mt-2 max-w-[68ch] text-ink-2">
          A LightGBM model trained on {int(m.rows)} Collin County homes to estimate the 2026 county value from the home itself,
          its location and nearby homes’ values. Every figure here is measured on homes the model did not see during training.
          Version <span className="font-semibold text-ink">{m.version}</span>.
        </p>

        <section className="mt-8" aria-labelledby="t1">
          <h2 id="t1" className="text-[19px] font-bold">Valuing a home among known neighbours</h2>
          <p className="mt-1 max-w-[68ch] text-sm text-ink-2">
            Random 5-fold cross-validation. This is the everyday case, and the estimates shown on the map come from it: each home is
            valued by the fold model that never saw it.
          </p>
          <MetricsTable rows={[['Model', f.model], ['Baseline: neighbourhood median $/sq ft × living area', f.baseline]]} />
        </section>

        <section className="mt-8" aria-labelledby="t2">
          <h2 id="t2" className="text-[19px] font-bold">Valuing a neighbourhood it has never seen</h2>
          <p className="mt-1 max-w-[68ch] text-sm text-ink-2">
            Whole appraisal neighbourhoods held out at a time, so nothing about the neighbourhood is known. Harder, and a check that
            the model has learned more than memorising areas.
          </p>
          <MetricsTable rows={[['Model', a.model], ['Baseline: city median $/sq ft × living area', a.baseline_city_ppsf]]} />
        </section>

        <section className="mt-8" aria-labelledby="t3">
          <h2 id="t3" className="text-[19px] font-bold">The 80% range</h2>
          <p className="mt-1 max-w-[68ch] text-[15px]">
            Quantile models give a 10th-to-90th percentile range. Out of the box it held the county value only{' '}
            <strong>{f.interval_80_raw_coverage_pct}%</strong> of the time, too narrow for something labelled 80%. A cross-fitted
            conformal adjustment widens it using the other folds’ errors; it now holds{' '}
            <strong>{f.interval_80_coverage_pct}%</strong> of the time on held-out homes, with a median width of{' '}
            {f.interval_80_median_width_pct}% of the estimate.
          </p>
        </section>

        <section className="mt-8" aria-labelledby="t4">
          <h2 id="t4" className="text-[19px] font-bold">What the model relies on</h2>
          <p className="mt-1 text-sm text-ink-2">Average share of each factor in the estimates (absolute contribution).</p>
          <ul className="mt-3 max-w-xl space-y-1.5">
            {imp.map(([k, v]) => (
              <li key={k} className="grid grid-cols-[130px_1fr_48px] items-center gap-3 text-sm">
                <span>{k}</span>
                <span className="h-3 rounded-[2px] bg-[#6d93ae]" style={{ width: `${(v / maxImp) * 100}%` }} />
                <span className="text-right text-ink-2">{v}%</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mt-8" aria-labelledby="t5">
          <h2 id="t5" className="text-[19px] font-bold">By city</h2>
          <table className="mt-3 w-full max-w-xl text-sm">
            <thead>
              <tr className="border-b border-ink/20 text-left text-ink-3">
                <th className="py-1.5 font-medium" scope="col">City</th>
                <th className="py-1.5 text-right font-medium" scope="col">Homes</th>
                <th className="py-1.5 text-right font-medium" scope="col">Model typical error</th>
                <th className="py-1.5 text-right font-medium" scope="col">Baseline</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(f.by_city).sort((x, y) => y[1].n - x[1].n).map(([city, r]) => (
                <tr key={city} className="border-b border-rule">
                  <td className="py-1.5">{city}</td>
                  <td className="py-1.5 text-right">{int(r.n)}</td>
                  <td className="py-1.5 text-right font-semibold">{r.model_mdape}%</td>
                  <td className="py-1.5 text-right text-ink-2">{r.baseline_mdape}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="mt-8 max-w-[68ch] text-[15px] leading-relaxed" aria-labelledby="t6">
          <h2 id="t6" className="text-[19px] font-bold">Read this before trusting the numbers</h2>
          <p className="mt-2">
            Texas is a non-disclosure state: sale prices are not public. So the target here is the appraisal district’s certified
            market value, which the district itself produces with a mass-appraisal model from much the same features. A low error
            means the model reproduces the county’s valuation closely, not that it predicts sale prices. With sales data from a
            brokerage’s MLS feed, the same pipeline would be retrained on sale prices, and the gap between county value and market
            value would become the interesting number.
          </p>
          <p className="mt-3">
            Townhomes, condos, manufactured homes and parcels without a building are left out of training. Homes without a mapped
            parcel (mostly condos and new subdivisions newer than the parcel snapshot) are not on the map.
          </p>
        </section>
      </article>
    </div>
  );
}

function MetricsTable({ rows }: { rows: [string, RatioMetrics][] }) {
  return (
    <div className="mt-3 overflow-x-auto">
      <table className="w-full min-w-[600px] text-sm">
        <thead>
          <tr className="border-b border-ink/20 text-left text-ink-3">
            <th className="py-1.5 pr-3 font-medium" scope="col"></th>
            <th className="py-1.5 pr-3 text-right font-medium" scope="col" title="Median absolute percentage error">Typical error</th>
            <th className="py-1.5 pr-3 text-right font-medium" scope="col">Within 10%</th>
            <th className="py-1.5 pr-3 text-right font-medium" scope="col" title="IAAO coefficient of dispersion; 5 to 15 is the standard for homes">COD</th>
            <th className="py-1.5 text-right font-medium" scope="col" title="IAAO price-related differential; 0.98 to 1.03 is the standard">PRD</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, r], i) => (
            <tr key={label} className="border-b border-rule">
              <td className={`py-2 pr-3 ${i === 0 ? 'font-semibold' : 'text-ink-2'}`}>{label}</td>
              <td className={`py-2 pr-3 text-right ${i === 0 ? 'font-semibold' : ''}`}>{r.mdape}%</td>
              <td className="py-2 pr-3 text-right">{r.within_10pct}%</td>
              <td className="py-2 pr-3 text-right">{r.cod.toFixed(1)}</td>
              <td className="py-2 text-right">{r.prd.toFixed(3)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-ink-3">
        COD and PRD are the International Association of Assessing Officers’ ratio-study measures. For single-family homes the
        standard is a COD between 5 and 15 and a PRD between 0.98 and 1.03.
      </p>
    </div>
  );
}

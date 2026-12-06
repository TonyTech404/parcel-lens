import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { AiSummary, CompsResult, Property } from '../../../shared/types';
import { api } from '../lib/api';
import { feet, int, money, moneyShort, signedPct, title } from '../lib/format';

const POSITION_TEXT = {
  above_range: 'County value is above the model’s 80% range',
  in_range: 'County value is inside the model’s 80% range',
  below_range: 'County value is below the model’s 80% range',
};

const EXCLUSION_TEXT: Record<string, string> = {
  no_building: 'There is no building on record for this parcel, so the model does not value it.',
  not_standard_class: 'Townhomes, condos and manufactured homes are left out of this model, so it has no estimate.',
  living_area_out_of_range: 'The recorded living area is outside the range the model was trained on.',
  year_built_invalid: 'The year built is missing or invalid, so the model does not value it.',
  value_out_of_range: 'The county value is outside the range the model was trained on.',
  improvement_value_zero: 'The county records no building value for this parcel.',
  lot_size_missing: 'The lot size is missing, so the model does not value it.',
};

export function PropertyPanel({ property: p, comps, onClose }: { property: Property; comps: CompsResult | null; onClose: () => void }) {
  const v = p.valuation;
  return (
    <aside
      className="absolute inset-x-0 bottom-0 z-10 max-h-[58%] overflow-y-auto border-t border-rule bg-sheet md:inset-y-0 md:right-0 md:left-auto md:max-h-none md:w-[440px] md:border-t-0 md:border-l"
      aria-label="Property record"
    >
      <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-rule bg-sheet px-5 pt-4 pb-3">
        <div>
          <h1 className="text-[22px] leading-tight font-bold tracking-[-0.01em]">{title(p.address) || 'Address not recorded'}</h1>
          <p className="mt-0.5 text-sm text-ink-2">
            {p.city}, TX {p.zip} <span className="text-ink-3">· CCAD {p.prop_id}</span>
          </p>
        </div>
        <button type="button" onClick={onClose} className="-mr-1 rounded px-2 py-1 text-sm text-ink-2 hover:bg-wash" aria-label="Close property record">
          Close
        </button>
      </div>

      <div className="space-y-6 px-5 py-5">
        <section aria-label="Values">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
            <Stat label="County value, 2026" value={money(p.market_value)} strong />
            <Stat label="Model estimate" value={v ? money(v.estimate) : '–'} strong />
            <Stat label="County value, 2025" value={money(p.market_value_prev)} />
            <Stat label="Change since 2025" value={signedPct(p.change_pct)} tone={p.change_pct} />
          </dl>
          {v ? (
            <div className="mt-5">
              <RangeBar low={v.low} high={v.high} estimate={v.estimate} county={p.market_value} />
              <p className="mt-2 text-sm">
                <span className="font-semibold">{POSITION_TEXT[v.position]}.</span>{' '}
                <span className="text-ink-2">
                  It is {signedPct(v.gap_pct)} against the estimate; the range runs {moneyShort(v.low)} to {moneyShort(v.high)}.
                </span>
              </p>
            </div>
          ) : (
            <p className="mt-4 rounded bg-wash px-3 py-2 text-sm text-ink-2">{EXCLUSION_TEXT[p.exclusion_reason ?? ''] ?? 'No model estimate for this parcel.'}</p>
          )}
        </section>

        {v && <Summary propId={p.prop_id} />}

        {v && (
          <section aria-labelledby="factors-h">
            <h2 id="factors-h" className="text-[15px] font-bold">What moves the estimate</h2>
            <p className="mt-0.5 text-sm text-ink-3">Effect of each factor against a typical Collin County home.</p>
            <ul className="mt-3 space-y-2">
              {v.factors.map((f) => (
                <FactorRow key={f.factor} name={f.factor} pct={f.effect_pct} max={Math.max(...v.factors.map((x) => Math.abs(x.effect_pct)))} />
              ))}
            </ul>
          </section>
        )}

        <section aria-labelledby="comps-h">
          <h2 id="comps-h" className="text-[15px] font-bold">Comparable homes</h2>
          {comps ? (
            <>
              <p className="mt-0.5 text-sm text-ink-3">
                Nearest homes within a mile, living area within {comps.criteria.living_area_pct}%, built within {comps.criteria.year_built_years} years.
                Found in {comps.query_ms} ms with a PostGIS nearest-neighbour index scan.
              </p>
              {comps.comps.length ? (
                <table className="mt-3 w-full text-sm">
                  <thead>
                    <tr className="border-b border-rule text-left text-ink-3">
                      <th className="py-1.5 pr-2 font-medium" scope="col"><span className="sr-only">Map marker</span></th>
                      <th className="py-1.5 pr-2 font-medium" scope="col">Home</th>
                      <th className="py-1.5 pr-2 text-right font-medium" scope="col">Value</th>
                      <th className="py-1.5 text-right font-medium" scope="col">$/sq ft</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comps.comps.map((c, i) => (
                      <tr key={c.prop_id} className="border-b border-rule/70 align-top">
                        <td className="py-2 pr-2">
                          <span className="inline-flex size-5 items-center justify-center rounded-full bg-ink text-[11px] font-bold text-white">{i + 1}</span>
                        </td>
                        <td className="py-2 pr-2">
                          <Link to={`/p/${c.prop_id}`} className="font-medium hover:underline">{title(c.address)}</Link>
                          <div className="text-ink-3">
                            {int(c.living_area_sqft)} sq ft · {c.year_built}{c.has_pool ? ' · pool' : ''} · {feet(c.distance_m)}
                          </div>
                        </td>
                        <td className="py-2 pr-2 text-right">{moneyShort(c.market_value)}</td>
                        <td className="py-2 text-right">${c.value_per_sqft}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="text-ink-2">
                      <td />
                      <td className="py-2 font-medium">Median</td>
                      <td className="py-2 pr-2 text-right font-medium">{comps.median_value ? moneyShort(comps.median_value) : '–'}</td>
                      <td className="py-2 text-right font-medium">${comps.median_value_per_sqft ?? '–'}</td>
                    </tr>
                  </tfoot>
                </table>
              ) : (
                <p className="mt-2 text-sm text-ink-2">No similar homes within a mile. Common for rural lots and one-off builds.</p>
              )}
            </>
          ) : (
            <p className="mt-2 text-sm text-ink-3">Finding comparable homes…</p>
          )}
        </section>

        <section aria-labelledby="record-h">
          <h2 id="record-h" className="text-[15px] font-bold">County record</h2>
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <Row k="Living area" v={p.living_area_sqft ? `${int(p.living_area_sqft)} sq ft` : '–'} />
            <Row k="Lot" v={p.lot_sqft ? `${int(p.lot_sqft)} sq ft` : '–'} />
            <Row k="Year built" v={p.year_built ?? '–'} />
            <Row k="Quality class" v={p.quality_class ?? '–'} />
            <Row k="Pool" v={p.has_pool ? 'Yes' : 'No'} />
            <Row k="Last transfer" v={p.last_deed_date ? p.last_deed_date.slice(0, 4) : '–'} />
            <Row k="Land value" v={money(p.land_value)} />
            <Row k="Building value" v={money(p.improvement_value)} />
            <Row k="Neighbourhood" v={p.neighborhood ?? '–'} />
            <Row k="School district" v={p.school_district ?? '–'} />
          </dl>
          <p className="mt-3 text-xs text-ink-3">
            County values are the appraisal district’s certified market values for tax purposes, not sale prices. Texas does not publish sale prices.
          </p>
        </section>
      </div>
    </aside>
  );
}

function Stat({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: number | null }) {
  const color = tone == null || tone === 0 ? '' : tone < 0 ? 'text-down' : 'text-up';
  return (
    <div>
      <dt className="text-sm text-ink-3">{label}</dt>
      <dd className={`${strong ? 'text-[22px] font-bold' : 'text-[17px] font-semibold'} tracking-[-0.01em] ${color}`}>{value}</dd>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string | number }) {
  return (
    <div className="flex justify-between gap-2 border-b border-rule/70 py-1">
      <dt className="text-ink-3">{k}</dt>
      <dd className="text-right font-medium">{v}</dd>
    </div>
  );
}

/**
 * The record card's centrepiece: the model's calibrated 80% range as a band, the estimate as a
 * tick, and the county value as a marker, on one shared scale.
 */
export function RangeBar({ low, high, estimate, county }: { low: number; high: number; estimate: number; county: number }) {
  const lo = Math.min(low, county), hi = Math.max(high, county);
  const pad = (hi - lo) * 0.18 || hi * 0.05;
  const min = lo - pad, max = hi + pad;
  const x = (n: number) => `${((n - min) / (max - min)) * 100}%`;
  const outside = county > high || county < low;
  return (
    <figure className="m-0">
      <div className="relative h-14" role="img" aria-label={`Model 80% range ${money(low)} to ${money(high)}, estimate ${money(estimate)}, county value ${money(county)}`}>
        <div className="absolute top-[26px] right-0 left-0 h-px bg-rule" />
        <div className="absolute top-[18px] h-4 rounded-[3px] bg-down-2/45" style={{ left: x(low), width: `calc(${x(high)} - ${x(low)})` }} />
        <div className="absolute top-[14px] h-6 w-[2px] bg-down" style={{ left: x(estimate) }} />
        <div className="absolute top-0 -translate-x-1/2 text-[11px] font-semibold whitespace-nowrap text-down" style={{ left: x(estimate) }}>
          Model
        </div>
        <div
          className={`absolute top-[19px] size-[14px] -translate-x-1/2 rotate-45 border-2 border-white ${outside ? 'bg-up' : 'bg-ink'}`}
          style={{ left: x(county) }}
        />
        <div className={`absolute top-[38px] -translate-x-1/2 text-[11px] font-semibold whitespace-nowrap ${outside ? 'text-up' : 'text-ink'}`} style={{ left: x(county) }}>
          County
        </div>
      </div>
      <figcaption className="mt-1 flex justify-between text-xs text-ink-3">
        <span>{moneyShort(low)} low</span>
        <span>80% range</span>
        <span>{moneyShort(high)} high</span>
      </figcaption>
    </figure>
  );
}

function FactorRow({ name, pct, max }: { name: string; pct: number; max: number }) {
  const w = `${(Math.abs(pct) / (max || 1)) * 50}%`;
  return (
    <li className="grid grid-cols-[120px_1fr_56px] items-center gap-2 text-sm">
      <span className="text-ink-2">{name}</span>
      <span className="relative h-3">
        <span className="absolute top-0 bottom-0 left-1/2 w-px bg-rule" />
        <span className={`absolute top-0 h-3 rounded-[2px] ${pct >= 0 ? 'left-1/2 bg-up-2' : 'right-1/2 bg-down-2'}`} style={{ width: w }} />
      </span>
      <span className={`text-right font-semibold ${pct >= 0 ? 'text-up' : 'text-down'}`}>{signedPct(pct)}</span>
    </li>
  );
}

function Summary({ propId }: { propId: number }) {
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'done' | 'error'; data?: AiSummary; error?: string }>({ status: 'idle' });
  const [showChecks, setShowChecks] = useState(false);
  useEffect(() => setState({ status: 'idle' }), [propId]);

  const run = () => {
    setState({ status: 'loading' });
    api.summary(propId).then((data) => setState({ status: 'done', data })).catch((e: Error) => setState({ status: 'error', error: e.message }));
  };

  if (state.status === 'idle' || state.status === 'loading') {
    return (
      <section className="rounded border border-rule bg-paper px-4 py-3">
        <h2 className="text-[15px] font-bold">Analyst note</h2>
        <p className="mt-0.5 text-sm text-ink-2">Claude writes a short note from this record. Every number in it is checked against the data before you see it.</p>
        <button
          type="button"
          onClick={run}
          disabled={state.status === 'loading'}
          className="mt-3 rounded bg-ink px-3 py-1.5 text-sm font-semibold text-white hover:bg-ink-2 disabled:opacity-60"
        >
          {state.status === 'loading' ? 'Writing and checking…' : 'Write note'}
        </button>
      </section>
    );
  }
  if (state.status === 'error') {
    return (
      <section className="rounded border border-rule bg-paper px-4 py-3 text-sm">
        <p>The note could not be written: {state.error}</p>
        <button type="button" onClick={run} className="mt-2 font-semibold underline">Try again</button>
      </section>
    );
  }
  const s = state.data!;
  const ok = s.checked.every((c) => c.source);
  return (
    <section className="rounded border border-rule bg-paper px-4 py-3" aria-live="polite">
      <h2 className="text-[15px] font-bold">{s.headline}</h2>
      <p className="mt-1.5 text-[15px] leading-relaxed">{s.body}</p>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
        <span>{s.provider === 'anthropic' ? `Written by ${s.model}` : 'Template note'}{s.cached ? ', saved earlier' : ''}</span>
        <button type="button" onClick={() => setShowChecks((x) => !x)} className="font-semibold text-ink-2 underline" aria-expanded={showChecks}>
          {ok ? `${s.checked.length} numbers checked against the data` : 'Some numbers did not check out'}
        </button>
      </div>
      {s.note && <p className="mt-1 text-xs text-ink-3">{s.note}</p>}
      {showChecks && (
        <ul className="mt-2 space-y-1 border-t border-rule pt-2 text-xs">
          {s.checked.map((c, i) => (
            <li key={i} className="flex justify-between gap-3">
              <span className="font-semibold">{c.text}</span>
              <span className={c.source ? 'text-ink-2' : 'text-up'}>{c.source ?? 'not in the data'}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

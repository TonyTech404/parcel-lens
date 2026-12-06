import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import type { SearchHit } from '../../../shared/types';
import { api } from '../lib/api';
import { moneyShort, title } from '../lib/format';

const NAV = [
  { to: '/', label: 'Map', end: true },
  { to: '/outliers', label: 'Outliers' },
  { to: '/model', label: 'Model' },
  { to: '/data', label: 'Data' },
];

export function Shell() {
  const { pathname } = useLocation();
  return (
    <div className="flex h-full flex-col">
      <header className="z-20 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-rule bg-sheet px-4 py-2.5 md:h-14 md:flex-nowrap md:py-0">
        <NavLink to="/" className="text-[19px] font-extrabold tracking-[-0.02em] whitespace-nowrap text-ink">
          Parcel Lens
        </NavLink>
        <span className="hidden text-sm text-ink-3 lg:inline">Collin County, Texas</span>
        <Search />
        <nav className="ml-auto flex gap-1 md:order-last" aria-label="Main">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) => {
                // An open record (/p/:id) is still the map.
                const active = isActive || (n.to === '/' && pathname.startsWith('/p/'));
                return `rounded px-2 py-1.5 text-sm font-medium md:px-2.5 ${active ? 'bg-wash text-ink' : 'text-ink-2 hover:text-ink'}`;
              }}
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="relative min-h-0 flex-1">
        <Outlet />
      </main>
    </div>
  );
}

function Search() {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (q.trim().length < 3) return setHits([]);
    const t = setTimeout(() => api.search(q).then((h) => { setHits(h); setActive(0); }).catch(() => setHits([])), 180);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const pick = (h: SearchHit) => {
    navigate(`/p/${h.prop_id}`);
    setOpen(false);
    setQ('');
  };

  return (
    <div ref={box} className="relative order-last w-full md:order-none md:max-w-sm">
      <input
        type="search"
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          if (e.key === 'Enter' && hits[active]) pick(hits[active]);
          if (e.key === 'Escape') setOpen(false);
        }}
        placeholder="Search an address, e.g. 5044 Van Danna"
        aria-label="Search an address"
        role="combobox"
        aria-expanded={open && hits.length > 0}
        aria-controls="search-results"
        className="h-9 w-full rounded border border-rule bg-paper px-3 text-sm placeholder:text-ink-3 focus:bg-sheet"
      />
      {open && hits.length > 0 && (
        <ul id="search-results" role="listbox" className="absolute top-10 right-0 left-0 z-30 overflow-hidden rounded border border-rule bg-sheet shadow-lg">
          {hits.map((h, i) => (
            <li key={h.prop_id} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(h)}
                className={`flex w-full items-baseline justify-between gap-3 px-3 py-2 text-left text-sm ${i === active ? 'bg-wash' : ''}`}
              >
                <span>
                  {title(h.address)} <span className="text-ink-3">{h.city}</span>
                </span>
                <span className="text-ink-2">{moneyShort(h.market_value)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

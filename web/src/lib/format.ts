export const money = (n: number | null | undefined) => (n == null ? '–' : `$${Math.round(n).toLocaleString('en-US')}`);
export const moneyShort = (n: number) =>
  n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 2)}M` : `$${Math.round(n / 1000)}K`;
export const int = (n: number | null | undefined) => (n == null ? '–' : Math.round(n).toLocaleString('en-US'));
export const signedPct = (n: number | null | undefined, digits = 1) =>
  n == null ? '–' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(digits)}%`;
export const feet = (m: number) => `${Math.round(m * 3.28084).toLocaleString('en-US')} ft`;
export const title = (s: string | null | undefined) =>
  (s ?? '').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

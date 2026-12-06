// The number checker behind the AI summaries. Every number in a generated text must match one
// of the facts it was given; anything else is treated as made up and the text is rejected.
import type { CheckedNumber } from '../../../shared/types.js';

export type FactKind = 'money' | 'pct' | 'count' | 'year' | 'area' | 'label';

export interface Fact {
  key: string;
  label: string;
  kind: FactKind;
  value: number;
  /** How the fact is written in the prompt, and how the model is told to write it. */
  text: string;
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const int = (n: number) => Math.round(n).toLocaleString('en-US');
const pct = (n: number) => `${Math.abs(n).toFixed(1)}%`;

export function fact(key: string, label: string, kind: FactKind, value: number): Fact {
  const text = kind === 'money' ? money(value) : kind === 'pct' ? pct(value) : kind === 'year' || kind === 'label' ? String(value) : int(value);
  return { key, label, kind, value, text };
}

// A number: optional sign or currency, digits with optional thousands separators and decimals,
// optional unit. It must not be glued to letters or digits on either side, so codes such as
// "R04" or "75024-1234" do not count, and neither do ordinals like "3rd".
const NUMBER =
  /(?<![\p{L}\p{N}.,])([-+−]?)(\$?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:\s?(%|percent\b|[kK]\b|[mM]\b|million\b|thousand\b))?(?![\p{L}\p{N}]|,\d)/gu;

export interface FoundNumber {
  text: string;
  value: number;
  unit: 'pct' | 'money' | 'plain';
}

// Numbers written as words. "one" is left out: it is far more often a pronoun ("one of the
// largest factors") than a quantity, and a false alarm would throw away a good note.
const WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, dozen: 12,
};
const NUMBER_WORD = new RegExp(`\\b(${Object.keys(WORDS).join('|')})\\b(\\s?(?:%|percent\\b))?`, 'gi');

export function extractNumbers(text: string): FoundNumber[] {
  const out: FoundNumber[] = [];
  for (const m of text.matchAll(NUMBER_WORD)) {
    out.push({ text: m[0].trim(), value: WORDS[m[1].toLowerCase()], unit: m[2] ? 'pct' : 'plain' });
  }
  for (const m of text.matchAll(NUMBER)) {
    const [whole, , dollar, intPart, frac, unitRaw] = m;
    let value = Number(intPart.replace(/,/g, '') + (frac ? `.${frac}` : ''));
    const unit = (unitRaw ?? '').toLowerCase();
    if (unit === 'k' || unit === 'thousand') value *= 1_000;
    if (unit === 'm' || unit === 'million') value *= 1_000_000;
    const kind: FoundNumber['unit'] = unit === '%' || unit === 'percent' ? 'pct' : dollar || unit ? 'money' : 'plain';
    out.push({ text: whole.trim(), value, unit: kind });
  }
  return out;
}

/** Match each number in the text to a fact. Signs are ignored: "down 3.2%" and "-3.2%" both match 3.2. */
export function checkNumbers(text: string, facts: Fact[]): CheckedNumber[] {
  return extractNumbers(text).map((n) => {
    const candidates = facts.filter((f) =>
      n.unit === 'pct' ? f.kind === 'pct' : n.unit === 'money' ? f.kind === 'money' : f.kind !== 'pct' && f.kind !== 'money',
    );
    const hit = candidates.find((f) =>
      n.unit === 'pct' ? Math.abs(Math.abs(f.value) - n.value) < 0.05 : Math.round(Math.abs(f.value)) === Math.round(n.value),
    );
    return { text: n.text, value: n.value, source: hit ? hit.label : null };
  });
}

export const unmatched = (checked: CheckedNumber[]) => checked.filter((c) => c.source === null);

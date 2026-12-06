// Valuation notes written by Claude, checked against the data before anyone sees them.
//
// Claude gets a list of facts, each with the exact text it must use. The answer comes back as
// structured output (validated by Zod), then every number in it is matched to a fact. A draft
// with a number that matches nothing is sent back once with the offending numbers listed; if
// the second draft fails too, the app shows the template note instead and says why.
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { AiSummary, CompsResult, Property } from '../../../shared/types.js';
import type { Sql } from '../db.js';
import { DEFAULT_MODEL, type Env } from '../env.js';
import { checkNumbers, fact, type Fact, unmatched } from '../lib/numbers.js';
import { allow } from '../lib/ratelimit.js';

const Draft = z.object({
  headline: z.string().describe('At most 90 characters.'),
  body: z.string().describe('3 to 5 sentences, plain prose.'),
});
type Draft = z.infer<typeof Draft>;

const SYSTEM = `You write short, neutral valuation notes for a real estate analyst reviewing Collin County, Texas homes.

Rules:
- Use only the facts provided. Do not add knowledge about the area, the market or the owners.
- Every number you write must be copied exactly from a fact's text, written with digits (write "6 comparable homes", not "six"). Do not round, convert or compute new numbers (no sums, differences, averages or per-square-foot figures unless given).
- "County value" is the appraisal district's certified market value for tax purposes. It is not a sale price; never call it one.
- "Model estimate" is a statistical estimate from comparable homes' county values. Describe the gap between the two neutrally; do not give advice or tell anyone to protest.
- Mention the most important factors and what the comparable homes suggest.`;

export const IP_HOURLY_LIMIT = 20;

export function buildFacts(p: Property, comps: CompsResult): Fact[] {
  const v = p.valuation!;
  const facts: Fact[] = [
    fact('tax_year', 'Tax year', 'year', 2026),
    fact('prev_year', 'Previous tax year', 'year', 2025),
    fact('county_value', 'County value 2026', 'money', p.market_value),
    fact('estimate', 'Model estimate', 'money', v.estimate),
    fact('range_low', 'Model 80% range, low end', 'money', v.low),
    fact('range_high', 'Model 80% range, high end', 'money', v.high),
    fact('range_level', 'Range confidence level', 'pct', 80),
    fact('gap', 'County value versus model estimate', 'pct', v.gap_pct),
  ];
  // Numbers that are part of the address are facts too, or a correct note naming the home is rejected.
  const houseNumber = Number(p.address?.match(/^(\d+)\s/)?.[1]);
  if (houseNumber) facts.push(fact('house_number', 'Street address', 'label', houseNumber));
  if (p.zip && /^\d{5}$/.test(p.zip)) facts.push(fact('zip', 'ZIP code', 'label', Number(p.zip)));
  if (p.market_value_prev) facts.push(fact('county_value_prev', 'County value 2025', 'money', p.market_value_prev));
  if (p.change_pct != null) facts.push(fact('change', 'Change in county value since 2025', 'pct', p.change_pct));
  if (p.living_area_sqft) facts.push(fact('living_area', 'Living area (sq ft)', 'area', p.living_area_sqft));
  if (p.lot_sqft) facts.push(fact('lot', 'Lot size (sq ft)', 'area', p.lot_sqft));
  if (p.year_built) facts.push(fact('year_built', 'Year built', 'year', p.year_built));
  v.factors.forEach((f, i) => facts.push(fact(`factor_${i + 1}`, `Factor: ${f.factor}`, 'pct', f.effect_pct)));
  if (comps.comps.length) {
    facts.push(fact('comps_count', 'Comparable homes found', 'count', comps.comps.length));
    if (comps.median_value) facts.push(fact('comps_median', 'Comparable homes, median county value', 'money', comps.median_value));
    if (comps.median_value_per_sqft) facts.push(fact('comps_ppsf', 'Comparable homes, median county value per sq ft', 'money', comps.median_value_per_sqft));
  }
  return facts;
}

function prompt(p: Property, facts: Fact[]): string {
  const v = p.valuation!;
  const factorLines = v.factors
    .map((f, i) => `- ${f.factor}: ${f.effect_pct >= 0 ? 'raises' : 'lowers'} the estimate by ${facts.find((x) => x.key === `factor_${i + 1}`)!.text} versus a typical county home`)
    .join('\n');
  const describe = (f: Fact) => `- ${f.label}: ${f.text}`;
  return `Home: ${p.address ?? 'address not recorded'}, ${p.city ?? ''} (${p.has_pool ? 'has a pool' : 'no pool'}, quality class ${p.quality_class ?? 'unknown'}).
County value is ${v.position === 'above_range' ? 'above' : v.position === 'below_range' ? 'below' : 'inside'} the model's 80% range.
${p.change_pct != null ? `The county value went ${p.change_pct < 0 ? 'down' : 'up'} since 2025.` : ''}
County value is ${v.gap_pct >= 0 ? 'higher' : 'lower'} than the model estimate.

Facts (copy numbers exactly as written here):
${facts.filter((f) => !f.key.startsWith('factor_')).map(describe).join('\n')}

Largest factors in the model estimate:
${factorLines}

Write the note.`;
}

/** The fallback note. Built only from fact texts, so it always passes the checker. */
export function templateSummary(p: Property, facts: Fact[]): Draft {
  const t = (k: string) => facts.find((f) => f.key === k)?.text;
  const v = p.valuation!;
  const where = v.position === 'above_range' ? 'above' : v.position === 'below_range' ? 'below' : 'within';
  const top = v.factors.slice(0, 2).map((f) => `${f.factor.toLowerCase()} (${f.effect_pct >= 0 ? 'up' : 'down'} ${fact('', '', 'pct', f.effect_pct).text})`);
  const sentences = [
    `The 2026 county value is ${t('county_value')}${t('change') ? `, ${p.change_pct! < 0 ? 'down' : 'up'} ${t('change')} from ${t('county_value_prev')} in 2025` : ''}.`,
    `The model estimates ${t('estimate')}, with an 80% range of ${t('range_low')} to ${t('range_high')}, so the county value sits ${where} that range (${v.gap_pct >= 0 ? 'higher' : 'lower'} by ${t('gap')}).`,
    top.length ? `The biggest influences on the estimate are ${top.join(' and ')}.` : '',
    t('comps_count') ? `${t('comps_count')} comparable homes nearby have a median county value of ${t('comps_median')}.` : '',
  ].filter(Boolean);
  return { headline: `County value ${where} the model's range`, body: sentences.join(' ') };
}

function finish(draft: Draft, facts: Fact[], provider: AiSummary['provider'], model: string, note?: string): AiSummary {
  // Each distinct number once: the headline often repeats the body's key figure.
  const seen = new Set<string>();
  const checked = checkNumbers(`${draft.headline} ${draft.body}`, facts).filter((c) => !seen.has(c.text) && seen.add(c.text));
  return { ...draft, checked, provider, model, cached: false, note };
}

export interface SummaryContext {
  env: Env;
  sql: Sql;
  ip: string;
}

export async function summarise(ctx: SummaryContext, p: Property, comps: CompsResult): Promise<AiSummary> {
  const v = p.valuation!;
  const facts = buildFacts(p, comps);

  const [cached] = await ctx.sql`
    select body, checked, provider, model from ai_summary where prop_id = ${p.prop_id} and model_version = ${v.model_version}`;
  if (cached) {
    const { headline, body } = JSON.parse(cached.body) as Draft;
    return { headline, body, checked: cached.checked, provider: cached.provider, model: cached.model, cached: true };
  }

  const template = (note: string) => finish(templateSummary(p, facts), facts, 'template', 'template-v1', note);
  if (!ctx.env.ANTHROPIC_API_KEY) return template('No AI provider is configured, so this is the template note.');
  if (!(await allow(ctx.sql, `ai:ip:${ctx.ip}`, 3600, IP_HOURLY_LIMIT))) {
    return template('You have used this hour\'s AI allowance, so this is the template note.');
  }
  if (!(await allow(ctx.sql, 'ai:daily', 86400, Number(ctx.env.DAILY_AI_LIMIT ?? 500)))) {
    return template("The demo has used today's AI allowance, so this is the template note.");
  }

  const model = ctx.env.AI_MODEL || DEFAULT_MODEL;
  const client = new Anthropic({ apiKey: ctx.env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 25_000 });
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: prompt(p, facts) }];
  let rejected = 0;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const started = Date.now();
      const res = await client.messages.create({
        model,
        // Room to spare: a cut-off answer is wasted. Notes are about 250 tokens.
        max_tokens: 2000,
        system: SYSTEM,
        messages,
        // Haiku 5.5 thinks by default, and on longer prompts it could spend the whole budget
        // thinking and return no text. Copying given facts into prose needs no reasoning;
        // thinking may be disabled at low effort on this model.
        thinking: { type: 'disabled' },
        output_config: { effort: 'low', format: zodOutputFormat(Draft) },
      });
      // Parsed here rather than with messages.parse, so a malformed answer is a rejected draft
      // (logged with its stop reason, then retried) instead of an exception.
      const raw = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      const draft = res.stop_reason === 'refusal' ? null : parseDraft(raw);
      const bad = draft ? unmatched(checkNumbers(`${draft.headline} ${draft.body}`, facts)) : [];
      const reason = !draft
        ? `invalid output (stop_reason ${res.stop_reason}, ${raw.length} chars, blocks: ${res.content.map((b) => b.type).join('+') || 'none'})`
        : bad.length ? `unmatched: ${bad.map((b) => b.text).join(', ')}` : null;
      await logUsage(ctx.sql, model, res.usage.input_tokens, res.usage.output_tokens, Date.now() - started, !reason, reason);
      if (draft && !bad.length) {
        const note = rejected ? `The checker rejected ${rejected} earlier draft before this one.` : undefined;
        const out = finish(draft, facts, 'anthropic', model, note);
        await ctx.sql`
          insert into ai_summary (prop_id, model_version, body, checked, provider, model)
          values (${p.prop_id}, ${v.model_version}, ${JSON.stringify(draft)}, ${ctx.sql.json(out.checked as never)}, 'anthropic', ${model})
          on conflict do nothing`;
        return out;
      }
      rejected++;
      if (draft) {
        messages.push(
          { role: 'assistant', content: JSON.stringify(draft) },
          { role: 'user', content: `These numbers are not in the facts: ${bad.map((b) => b.text).join(', ')}. Rewrite the note using only numbers copied from the facts.` },
        );
      }
    }
  } catch (err) {
    console.error('[ai] summary failed:', err);
    return template('The AI call failed, so this is the template note. Try again in a moment.');
  }
  return template(
    rejected
      ? `Claude's drafts did not pass the checks (${rejected} rejected), so this is the template note.`
      : 'The AI answer could not be used, so this is the template note.',
  );
}

export function parseDraft(raw: string): Draft | null {
  try {
    const parsed = Draft.safeParse(JSON.parse(raw));
    return parsed.success && parsed.data.headline.trim() && parsed.data.body.trim() ? parsed.data : null;
  } catch {
    return null;
  }
}

async function logUsage(sql: Sql, model: string, input: number, output: number, ms: number, ok: boolean, reason: string | null) {
  try {
    await sql`insert into ai_usage (task, provider, model, input_tokens, output_tokens, ms, ok, rejected_reason)
              values ('summary', 'anthropic', ${model}, ${input}, ${output}, ${ms}, ${ok}, ${reason})`;
  } catch {
    // Usage logging must never break the feature.
  }
}

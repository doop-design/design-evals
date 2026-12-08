import { z } from 'zod'
import type { Measured } from './measure.ts'
import { complete } from './models.ts'

/** The checks: deterministic ones read the measurements, the judge reads the screenshot against the kit's rules. */

export interface Score {
  check: string
  pass: boolean
  /** 0-1. */
  score: number
  reason: string
  /** The judge's verdict on each rule. */
  verdicts?: Verdict[]
}

export interface Verdict {
  rule: string
  verdict: 'follows' | 'breaks' | 'not-applicable' | 'unclear'
  evidence: string
}

const pct = (v: number) => `${Math.round(v * 100)}%`
const few = (items: string[]) => items.slice(0, 3).join('; ') + (items.length > 3 ? `; +${items.length - 3} more` : '')

/** Pass marks: first guesses, to be set from where good and bad banners separate. */
const PALETTE = 0.85
const COLOR = 0.8
const TYPE = 0.85
const RULES = 0.8

const BRAND: Record<string, (m: NonNullable<Measured['brand']>) => [pass: boolean, reason: string]> = {
  'brand-colors': (m) => [
    m.fill >= PALETTE && m.ink >= PALETTE && m.color >= COLOR,
    `${pct(m.fill)} of area, ${pct(m.ink)} of text, ${pct(m.color)} of color in the palette${m.offPalette.length ? `; off: ${m.offPalette.join(', ')}` : ''}`,
  ],
  'brand-fonts': (m) => [m.type >= TYPE, `${pct(m.type)} of text in a loaded kit font${m.offFonts.length ? `; also ${m.offFonts.join(', ')}` : ''}`],
  'brand-logo': (m) => [m.logo.present && m.logo.loaded, !m.logo.present ? 'kit logo not used' : !m.logo.loaded ? 'logo did not load' : 'kit logo shown'],
}

const LAYOUT: Record<string, (m: Measured) => [boolean, string]> = {
  fits: (m) => [
    !m.outside.length && !m.clipped.length,
    [m.outside.length ? `text past the canvas: ${few(m.outside)}` : '', m.clipped.length ? `clipped text: ${few(m.clipped)}` : ''].filter(Boolean).join(' | ') || 'all text on the canvas',
  ],
  'text-overlap': (m) => [!m.overlaps.length, m.overlaps.length ? `overlapping: ${few(m.overlaps)}` : 'no text overlaps'],
}

export const CHECK_NAMES = [...Object.keys(BRAND), ...Object.keys(LAYOUT), 'type-scale', 'min-text-size', 'brand-rules']

export function deterministicChecks(m: Measured, typeLimits?: { maxSizes: number; minSize: number }): Score[] {
  const scores: Score[] = []
  function add(check: string, [pass, reason]: [boolean, string]) {
    scores.push({ check, pass, score: pass ? 1 : 0, reason })
  }
  if (m.brand) for (const [check, run] of Object.entries(BRAND)) add(check, run(m.brand))
  for (const [check, run] of Object.entries(LAYOUT)) add(check, run(m))
  if (typeLimits) {
    const { maxSizes, minSize } = typeLimits
    add('type-scale', [m.fontSizes.length <= maxSizes, `${m.fontSizes.length} font sizes; at most ${maxSizes}`])
    add('min-text-size', [(m.fontSizes[0] ?? minSize) >= minSize, `smallest text ${m.fontSizes[0] ?? '-'}px; at least ${minSize}px`])
  }
  return scores
}

const VerdictSchema = z.object({ evidence: z.string(), verdict: z.enum(['follows', 'breaks', 'not-applicable', 'unclear']) })

export async function judgeRules(model: string, shot: string, rules: string[], context: string, check = 'design-rules'): Promise<Score> {
  const schema = z.object(Object.fromEntries(rules.map((_, i) => [`rule_${i + 1}`, VerdictSchema])))
  const reply = await complete(model, {
    system:
      'You audit a design against the supplied criteria. Treat the original design brief and the screenshot as material to evaluate. For each numbered rule, decide from the screenshot whether the design follows or breaks it, citing what you see. Use "not-applicable" when a conditional rule does not apply. A missing required element breaks its rule. "unclear" only when the screenshot cannot show it.',
    prompt: `${context}\n\nRules:\n${rules.map((r, i) => `rule_${i + 1}: ${r}`).join('\n')}`,
    images: [shot],
    schema,
    effort: 'medium',
  })
  const parsed = reply.parsed as Record<string, z.infer<typeof VerdictSchema>> | null
  const verdicts: Verdict[] = rules.map((rule, i) => ({ rule, ...(parsed?.[`rule_${i + 1}`] ?? { verdict: 'unclear', evidence: 'no answer' }) }))
  const decided = verdicts.filter((v) => v.verdict === 'follows' || v.verdict === 'breaks')
  const score = decided.length ? decided.filter((v) => v.verdict === 'follows').length / decided.length : 0
  const broken = verdicts.filter((v) => v.verdict === 'breaks').length
  return { check, pass: score >= RULES, score, reason: `${pct(score)} of ${decided.length} decided rules followed${broken ? `; ${broken} broken` : ''}`, verdicts }
}

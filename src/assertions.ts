import type { AssertionValueFunctionContext, GradingResult } from 'promptfoo'
import { z } from 'zod'
import { kitRules, kitText } from './kit.ts'
import type { Measured } from './measure.ts'
import { complete } from './models.ts'
import { KIT, SIZE } from './provider.ts'

/** The checks, as promptfoo javascript assertions: `check` runs one deterministic check, `brandRules` the judge. */

const pct = (v: number) => `${Math.round(v * 100)}%`
const few = (items: string[]) => items.slice(0, 3).join('; ') + (items.length > 3 ? `; +${items.length - 3} more` : '')

/** Pass marks: first guesses, to be set from where good and bad banners separate. */
const PALETTE = 0.85
const COLOUR = 0.8
const TYPE = 0.85
const MAX_FONT_SIZES = 4
/** Readable in a phone feed: about 20px on a 1080px canvas. */
const MIN_TEXT = Math.round(Math.min(SIZE.width, SIZE.height) / 54)
const RULES = 0.8

const CHECKS: Record<string, (m: Measured) => [pass: boolean, reason: string]> = {
  'brand-colours': (m) => [
    m.fill >= PALETTE && m.ink >= PALETTE && m.colour >= COLOUR,
    `${pct(m.fill)} of area, ${pct(m.ink)} of text, ${pct(m.colour)} of colour in the palette${m.offPalette.length ? `; off: ${m.offPalette.join(', ')}` : ''}`,
  ],
  'brand-fonts': (m) => [m.type >= TYPE, `${pct(m.type)} of text in a loaded kit font${m.offFonts.length ? `; also ${m.offFonts.join(', ')}` : ''}`],
  'brand-logo': (m) => [m.logo.present && m.logo.loaded, !m.logo.present ? 'kit logo not used' : !m.logo.loaded ? 'logo did not load' : 'kit logo shown'],
  fits: (m) => [
    !m.outside.length && !m.clipped.length,
    [m.outside.length ? `text past the canvas: ${few(m.outside)}` : '', m.clipped.length ? `clipped text: ${few(m.clipped)}` : ''].filter(Boolean).join(' | ') || 'all text on the canvas',
  ],
  'text-overlap': (m) => [!m.overlaps.length, m.overlaps.length ? `overlapping: ${few(m.overlaps)}` : 'no text overlaps'],
  'type-scale': (m) => [m.fontSizes.length <= MAX_FONT_SIZES, `${m.fontSizes.length} font sizes (${m.fontSizes.join(', ')}px); at most ${MAX_FONT_SIZES}`],
  'min-text-size': (m) => [(m.fontSizes[0] ?? MIN_TEXT) >= MIN_TEXT, `smallest text ${m.fontSizes[0] ?? '-'}px; at least ${MIN_TEXT}px`],
}

/** One deterministic check, named by the assertion's `config.check`. */
export function check(_output: string, context: AssertionValueFunctionContext): GradingResult {
  const name = String(context.config?.check)
  const run = CHECKS[name]
  if (!run) throw new Error(`unknown check ${name}; known: ${Object.keys(CHECKS).join(', ')}`)
  const measured = context.metadata?.measured as Measured | undefined
  if (!measured) throw new Error('no measurements: the banner did not render')
  const [pass, reason] = run(measured)
  return { pass, score: pass ? 1 : 0, reason }
}

const Verdict = z.object({ evidence: z.string(), verdict: z.enum(['follows', 'breaks', 'not-applicable', 'unclear']) })

/**
 * The judge: every kit rule (visual rules, devices, layouts, imagery, voice) read off the screenshot as follows,
 * breaks or not applicable. The score is the share followed of the rules it could decide.
 */
export async function brandRules(_output: string, context: AssertionValueFunctionContext): Promise<GradingResult> {
  const shot = context.metadata?.shot as string | undefined
  if (!shot) throw new Error('no screenshot: the banner did not render')
  const rules = kitRules(KIT)
  const schema = z.object(Object.fromEntries(rules.map((_, i) => [`rule_${i + 1}`, Verdict])))
  const reply = await complete(process.env.JUDGE_MODEL ?? 'claude:claude-opus-5-5', {
    system:
      'You audit a design against a brand kit. For each numbered rule, decide from the screenshot whether the design follows or breaks it, citing what you see. A rule about a device or layout applies only if the design uses it; otherwise it is "not-applicable". "unclear" only when the screenshot cannot show it.',
    prompt: `Brand kit:\n${kitText(KIT, 'full')}\n\nRules:\n${rules.map((r, i) => `rule_${i + 1}: ${r}`).join('\n')}`,
    images: [shot],
    schema,
    effort: 'medium',
  })
  const verdicts = rules.map((rule, i) => ({ rule, ...((reply.parsed as Record<string, z.infer<typeof Verdict>> | null)?.[`rule_${i + 1}`] ?? { verdict: 'unclear', evidence: '' }) }))
  const decided = verdicts.filter((v) => v.verdict === 'follows' || v.verdict === 'breaks')
  const score = decided.length ? decided.filter((v) => v.verdict === 'follows').length / decided.length : 0
  return {
    pass: score >= RULES,
    score,
    reason: `${pct(score)} of ${decided.length} decided rules followed.${verdicts
      .filter((v) => v.verdict === 'breaks')
      .map((v) => `\nBREAKS ${v.rule}: ${v.evidence}`)
      .join('')}`,
  }
}

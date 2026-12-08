import { z } from 'zod'
import { SIZE } from './banner.ts'
import { type Kit, kitRules, kitText } from './kit.ts'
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

/** Every check's name, the judge's last. */
export const CHECK_NAMES = [...Object.keys(CHECKS), 'brand-rules']

export function deterministicChecks(measured: Measured): Score[] {
  return Object.entries(CHECKS).map(([check, run]) => {
    const [pass, reason] = run(measured)
    return { check, pass, score: pass ? 1 : 0, reason }
  })
}

const VerdictSchema = z.object({ evidence: z.string(), verdict: z.enum(['follows', 'breaks', 'not-applicable', 'unclear']) })

/**
 * The judge: every kit rule (visual rules, devices, layouts, imagery, voice) read off the screenshot as follows,
 * breaks or not applicable. The score is the share followed of the rules it could decide.
 */
export async function judge(model: string, kit: Kit, shot: string): Promise<Score> {
  const rules = kitRules(kit)
  const schema = z.object(Object.fromEntries(rules.map((_, i) => [`rule_${i + 1}`, VerdictSchema])))
  const reply = await complete(model, {
    system:
      'You audit a design against a brand kit. For each numbered rule, decide from the screenshot whether the design follows or breaks it, citing what you see. A rule about a device or layout applies only if the design uses it; otherwise it is "not-applicable". "unclear" only when the screenshot cannot show it.',
    prompt: `Brand kit:\n${kitText(kit, 'full')}\n\nRules:\n${rules.map((r, i) => `rule_${i + 1}: ${r}`).join('\n')}`,
    images: [shot],
    schema,
    effort: 'medium',
  })
  const parsed = reply.parsed as Record<string, z.infer<typeof VerdictSchema>> | null
  const verdicts: Verdict[] = rules.map((rule, i) => ({ rule, ...(parsed?.[`rule_${i + 1}`] ?? { verdict: 'unclear', evidence: 'no answer' }) }))
  const decided = verdicts.filter((v) => v.verdict === 'follows' || v.verdict === 'breaks')
  const score = decided.length ? decided.filter((v) => v.verdict === 'follows').length / decided.length : 0
  const broken = verdicts.filter((v) => v.verdict === 'breaks').length
  return { check: 'brand-rules', pass: score >= RULES, score, reason: `${pct(score)} of ${decided.length} decided rules followed${broken ? `; ${broken} broken` : ''}`, verdicts }
}

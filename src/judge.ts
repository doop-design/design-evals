import { join } from 'node:path'
import { z } from 'zod'
import { type LabelledImage, type ModelSpec, complete } from './backends.ts'
import { type BrandKit, kitRules, kitText, visualKitText } from './brand.ts'
import type { EvalCase } from './types.ts'

export const CRITERIA = ['brief_fidelity', 'brand_fidelity', 'hierarchy', 'alignment', 'spacing', 'typography', 'color', 'polish'] as const
export type Criterion = (typeof CRITERIA)[number]

const Pick = z.enum(['A', 'B', 'tie'])
const VerdictSchema = z.object({
  reasoning: z.string().describe('Compare the two designs criterion by criterion before deciding. Name concrete defects.'),
  criteria: z.object(Object.fromEntries(CRITERIA.map((c) => [c, Pick])) as Record<Criterion, typeof Pick>),
  winner: Pick,
})
type RawVerdict = z.infer<typeof VerdictSchema>

const SYSTEM = `You are a senior product and brand designer reviewing two candidate designs made for the same brief. Decide which is better as visual design.

Criteria:
- brief_fidelity: does what the brief asks for, for its audience and format.
- brand_fidelity: follows the brand kit when one is given (palette, type, logo, rules, voice) and feels like that brand, not a generic template. "tie" when there is no kit.
- hierarchy: the eye lands on the most important thing first; a clear order of reading.
- alignment: elements share edges and axes; nothing sits slightly off.
- spacing: consistent rhythm, related things grouped, enough room to breathe, nothing cramped.
- typography: a restrained type scale, readable sizes and measure, good pairing and weights.
- color: a coherent palette, sufficient contrast, colour used with purpose.
- polish: no broken, clipped, overlapping or unfinished parts; looks shippable.

Rules:
- Photos: when the brand kit has an image library, choosing photos that fit its art direction is part of the design. Otherwise photos are random placeholder stock images: judge how they are used (cropping, placement, treatment), never their subject.
- Do not reward more elements, more decoration or more length. A simpler design that is executed well beats a busier one.
- Order is arbitrary: the label A or B says nothing about quality.
- Use "tie" only when you genuinely cannot separate them.`

export type JudgeConfig = ModelSpec

export interface DesignShots {
  dir: string
  shots: string[]
}

function images(label: string, design: DesignShots): LabelledImage[] {
  return design.shots.map((shot) => ({
    label: `Design ${label}, ${shot.replace(/\.png$/, '').replace(/^.*-/, '')}`,
    path: join(design.dir, shot),
  }))
}

async function judgeOnce(c: EvalCase, a: DesignShots, b: DesignShots, config: JudgeConfig): Promise<RawVerdict> {
  const format = c.kind === 'web' ? 'a responsive web page, shown at desktop and mobile widths' : `a ${c.width}x${c.height} marketing graphic`
  const completion = await complete(config, {
    system: SYSTEM,
    prompt: `Brief (${format}): ${c.brief}${c.kit ? `\n\n${kitText(c.kit, 'full')}` : ''}\n\nWhich design is better? Judge each criterion, then the overall winner.`,
    images: [...images('A', a), ...images('B', b)],
    schema: VerdictSchema,
  })
  if (!completion.parsed) throw new Error(`Judge gave no verdict (stop_reason ${completion.stopReason})`)
  return completion.parsed
}

export type Outcome = 'x' | 'y' | 'tie'

export interface PairVerdict {
  /** Overall result for the pair (x, y), after both orders. */
  winner: Outcome
  criteria: Record<Criterion, Outcome>
  /** Both orders named the same winner. Disagreement is scored as a tie. */
  consistent: boolean
  reasoning: [string, string]
}

/** Asks twice, x first then y first, so position bias cancels; disagreements become ties. */
export async function judgePair(c: EvalCase, x: DesignShots, y: DesignShots, config: JudgeConfig): Promise<PairVerdict> {
  const [first, second] = await Promise.all([judgeOnce(c, x, y, config), judgeOnce(c, y, x, config)])
  const fromFirst = (pick: z.infer<typeof Pick>): Outcome => (pick === 'A' ? 'x' : pick === 'B' ? 'y' : 'tie')
  const fromSecond = (pick: z.infer<typeof Pick>): Outcome => (pick === 'A' ? 'y' : pick === 'B' ? 'x' : 'tie')
  const combine = (p: Outcome, q: Outcome): Outcome => (p === q ? p : 'tie')
  const winner = combine(fromFirst(first.winner), fromSecond(second.winner))
  const criteria = Object.fromEntries(
    CRITERIA.map((name) => [name, combine(fromFirst(first.criteria[name]), fromSecond(second.criteria[name]))]),
  ) as Record<Criterion, Outcome>
  return {
    winner,
    criteria,
    consistent: fromFirst(first.winner) === fromSecond(second.winner),
    reasoning: [first.reasoning, second.reasoning],
  }
}

// --- On-brand judges -----------------------------------------------------------------------------------------

const RuleVerdict = z.object({
  evidence: z.string().describe('What in the screenshots shows it, in one or two sentences.'),
  verdict: z.enum(['follows', 'breaks', 'not-applicable', 'unclear']),
})
export type RuleOutcome = z.infer<typeof RuleVerdict>['verdict']

const RULES_SYSTEM = `You audit designs against a brand kit. For each numbered rule, look at the screenshots and decide whether the design follows it or breaks it, citing what you see. A rule broken anywhere on the page is broken. A rule about a device or layout type applies only where the design uses that device or layout: if it does not, the rule is "not-applicable". Use "unclear" only when the screenshots cannot show it. When the kit has an image library, the designer chose the photos from it, so their subject counts; otherwise photos are random placeholders and their subject is not the designer's choice. A reference sheet of the kit may come first: it shows the kit, not the design.`

/** Each rule of the kit as a yes/no question about one design. */
export async function judgeRules(c: EvalCase & { kit: BrandKit }, design: DesignShots, config: JudgeConfig, sheet?: string): Promise<RuleOutcome[]> {
  const rules = kitRules(c.kit)
  const schema = z.object(Object.fromEntries(rules.map((_, i) => [`rule_${i + 1}`, RuleVerdict])) as Record<string, typeof RuleVerdict>)
  const completion = await complete(config, {
    system: RULES_SYSTEM,
    prompt: `Brand kit:\n${kitText(c.kit, 'full')}\n\nRules to check:\n${rules.map((r, i) => `rule_${i + 1}: ${r}`).join('\n')}\n\nCheck the design against every rule.`,
    images: [...(sheet ? [{ label: 'Brand kit reference sheet (the kit, not the design)', path: sheet }] : []), ...images('under review', design)],
    schema,
  })
  if (!completion.parsed) throw new Error(`Rule judge gave no verdict (stop_reason ${completion.stopReason})`)
  const parsed = completion.parsed
  return rules.map((_, i) => parsed[`rule_${i + 1}`]?.verdict ?? 'unclear')
}

const RECOGNISE_SYSTEM = `You match designs to brand kits. You see a page and several anonymous brand kits (palette, type and visual rules, with no names or products). Pick the kit the page was designed with, from its colours, type and visual style alone. The page's content and subject say nothing about the kit.`

export interface Recognition {
  /** Index into the kits given, in suite order. */
  picked: number
  reasoning: string
}

/**
 * Blind recognisability: can a judge tell which kit a design was made from, among all the suite's kits? The kits are
 * shown in an order shuffled per design, so a position bias cannot pass for recognition.
 */
export async function judgeRecognise(design: DesignShots, kits: BrandKit[], seed: string, config: JudgeConfig): Promise<Recognition> {
  let state = [...seed].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 2147483647, 7) || 7
  const rand = () => (state = (state * 16807) % 2147483647) / 2147483647
  const order = kits.map((_, i) => i).sort(() => rand() - 0.5)
  const labels = order.map((_, i) => `K${i + 1}`)
  const schema = z.object({ reasoning: z.string(), kit: z.enum(labels as [string, ...string[]]) })
  const completion = await complete(config, {
    system: RECOGNISE_SYSTEM,
    prompt: `${order.map((k, i) => `Kit ${labels[i]}:\n${visualKitText(kits[k] as BrandKit)}`).join('\n\n')}\n\nWhich kit was this page designed with?`,
    images: images('page', { dir: design.dir, shots: design.shots.slice(0, 1) }),
    schema,
  })
  if (!completion.parsed) throw new Error(`Recognition judge gave no answer (stop_reason ${completion.stopReason})`)
  return { picked: order[labels.indexOf(completion.parsed.kit)] as number, reasoning: completion.parsed.reasoning }
}

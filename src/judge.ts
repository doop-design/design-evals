import { join } from 'node:path'
import { z } from 'zod'
import { type LabelledImage, type ModelSpec, complete } from './backends.ts'
import type { EvalCase } from './types.ts'

export const CRITERIA = ['brief_fidelity', 'hierarchy', 'alignment', 'spacing', 'typography', 'color', 'polish'] as const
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
- hierarchy: the eye lands on the most important thing first; a clear order of reading.
- alignment: elements share edges and axes; nothing sits slightly off.
- spacing: consistent rhythm, related things grouped, enough room to breathe, nothing cramped.
- typography: a restrained type scale, readable sizes and measure, good pairing and weights.
- color: a coherent palette, sufficient contrast, colour used with purpose.
- polish: no broken, clipped, overlapping or unfinished parts; looks shippable.

Rules:
- Photos are random placeholder stock images. Judge how images are used (cropping, placement, treatment), never their subject.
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
    prompt: `Brief (${format}): ${c.brief}\n\nWhich design is better? Judge each criterion, then the overall winner.`,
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

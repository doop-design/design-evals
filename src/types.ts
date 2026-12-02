import type { BrandKit, BrandMetrics } from './brand.ts'
import type { SlopFeatures } from './slop.ts'

/** A web page is judged at two widths and scrolls; a marketing asset is one fixed canvas. */
export type CaseKind = 'web' | 'marketing'

export interface EvalCase {
  id: string
  kind: CaseKind
  brief: string
  /** Marketing assets: the exact canvas. Web pages ignore these and use WEB_VIEWPORTS. */
  width?: number
  height?: number
  /** The product or brand the brief names. */
  brand?: string
  /** On-brand suites: the kit the design must follow, and which of the suite's briefs this is. */
  kit?: BrandKit
  briefId?: string
  /** Brands of the other cases: a design naming one has picked it up from somewhere it should not have. */
  foreignBrands: string[]
  /** Copy that must appear verbatim (case and whitespace insensitive). */
  requiredText: string[]
  tags: string[]
}

export interface Viewport {
  name: string
  width: number
  height: number
  /** A fixed canvas: content past its edges is a defect, and the screenshot is the canvas itself. */
  fixed: boolean
}

export const WEB_VIEWPORTS: Viewport[] = [
  { name: 'desktop', width: 1440, height: 900, fixed: false },
  { name: 'mobile', width: 375, height: 812, fixed: false },
]

export function viewportsFor(c: EvalCase): Viewport[] {
  if (c.kind === 'web') return WEB_VIEWPORTS
  if (!c.width || !c.height) throw new Error(`Marketing case ${c.id} needs width and height`)
  return [{ name: 'asset', width: c.width, height: c.height, fixed: true }]
}

export interface CheckResult {
  /** `<viewport>:<check>`, e.g. `mobile:no-overflow`. */
  id: string
  pass: boolean
  detail: string
}

export interface RenderResult {
  /** Screenshot file names inside the design's directory, in viewport order. */
  shots: string[]
  checks: CheckResult[]
  /** For a defect-injected copy: `applied`, `skipped`, or null for an untouched design. */
  perturbed?: string | null
  /** Slop tells and style fingerprint, read at the first viewport (desktop, or the asset). */
  slop?: SlopFeatures
  /** On-brand cases: palette, type and logo adherence, read at the first viewport. */
  brand?: BrandMetrics
}

export interface GenerationMeta {
  caseId: string
  sample: number
  model: string
  effort: string
  prompt: string
  stopReason: string | null
  inputTokens: number
  outputTokens: number
  ms: number
}

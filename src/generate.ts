import { type ModelSpec, complete, specLabel } from './backends.ts'
import { type KitMode, kitText } from './brand.ts'
import type { EvalCase, GenerationMeta } from './types.ts'

export interface GeneratorConfig {
  spec: ModelSpec
  /** The system prompt under test; the output contract below is the harness's and stays fixed. */
  systemPrompt: string
  promptName: string
  /** On-brand cases: how much of the brand kit goes with the brief. */
  kitMode: KitMode
}

function formatLine(c: EvalCase): string {
  if (c.kind === 'web') {
    return 'A responsive web page. It is judged at 1440px (desktop) and 375px (mobile) wide, and scrolls vertically.'
  }
  return `A single static graphic exactly ${c.width}x${c.height}px. Make <html> and <body> exactly that size with no margin and nothing outside it: it is screenshotted at that size and never scrolls.`
}

/** The brief as the generator sees it. Asset rules keep every model on the same, loadable sources. */
export function briefFor(c: EvalCase, kitMode: KitMode = 'full'): string {
  const kit = c.kit ? `\n\n${kitText(c.kit, kitMode)}` : ''
  const copy = c.requiredText.length
    ? `\n\nInclude this copy verbatim:\n${c.requiredText.map((t) => `- "${t}"`).join('\n')}`
    : ''
  return `Brief: ${c.brief}${kit}

Format: ${formatLine(c)}${copy}

Output contract:
- Reply with one complete HTML document in a single \`\`\`html fenced block. CSS in the document; no frameworks, no build step, no JavaScript unless the design needs it.
- Photos: ${c.kit?.imagery?.library.length ? 'only from the brand image library above. No other photo sources.' : 'https://picsum.photos/seed/<any-word>/<width>/<height> (random stock photos; pick the size you display).'}
- Icons: https://api.iconify.design/<set>/<name>.svg, for example https://api.iconify.design/lucide/arrow-right.svg.
- Fonts: Google Fonts <link> tags are allowed.${c.kit ? `\n- Brand assets: the ${c.kit.id} URLs given above, exactly as written.` : ''}
- No other external URLs, no invented image URLs, no base64 data URIs.`
}

export function extractHtml(text: string): string | null {
  const fenced = /```html\s*\n([\s\S]*?)```/i.exec(text)
  if (fenced?.[1]) return fenced[1].trim()
  const start = text.search(/<!doctype html|<html[\s>]/i)
  const end = text.toLowerCase().lastIndexOf('</html>')
  return start >= 0 && end > start ? text.slice(start, end + '</html>'.length) : null
}

/**
 * One design from one model call. No refusal fallback on purpose: a sample made by a different model would
 * silently contaminate the comparison, so a refusal is recorded as a failed sample instead.
 */
export async function generateDesign(
  c: EvalCase,
  sample: number,
  config: GeneratorConfig,
): Promise<{ html: string | null; meta: GenerationMeta; raw: string }> {
  const started = Date.now()
  const completion = await complete(config.spec, { system: config.systemPrompt, prompt: briefFor(c, config.kitMode) })
  return {
    html: completion.stopReason === 'refusal' ? null : extractHtml(completion.text),
    raw: completion.text,
    meta: {
      caseId: c.id,
      sample,
      model: specLabel(config.spec),
      effort: config.spec.effort,
      prompt: config.promptName,
      stopReason: completion.stopReason,
      inputTokens: completion.inputTokens,
      outputTokens: completion.outputTokens,
      ms: Date.now() - started,
    },
  }
}

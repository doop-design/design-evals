import { createRequire } from 'node:module'
import { BRAND_THRESHOLDS, type BrandMetrics } from './brand.ts'
import type { OpenedDesign } from './render.ts'
import type { CheckResult, EvalCase, Viewport } from './types.ts'

const require = createRequire(import.meta.url)
const AXE_PATH = require.resolve('axe-core/axe.min.js')

/** Rough ceilings: past these a single screen reads as inconsistent. Tune them against human ratings. */
const MAX_FONT_SIZES = 10
const MAX_COLORS = 14

interface PageMetrics {
  scrollWidth: number
  scrollHeight: number
  missingText: string[]
  leakedBrands: string[]
  brokenImages: string[]
  clipped: string[]
  offCanvas: string[]
  fontSizes: string[]
  fontFamilies: string[]
  colors: string[]
}

/** The deterministic layer: cheap, objective, and the first line against outright breakage. */
export async function runChecks(opened: OpenedDesign, viewport: Viewport, evalCase: EvalCase): Promise<CheckResult[]> {
  const { page } = opened
  const metrics: PageMetrics = await page.evaluate(
    (required: string[], foreign: string[], fixed: boolean) => {
      const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()
      const describe = (el: Element) => {
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50)
        return `<${el.tagName.toLowerCase()}> "${text}"`
      }
      const visible = (el: Element) => {
        const rect = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && Number(style.opacity) > 0
      }
      const vw = window.innerWidth
      const vh = window.innerHeight
      const body = document.body
      const pageText = norm(body?.innerText ?? '')
      const all = body ? [...body.querySelectorAll('*')] : []
      const textEls = all.filter(
        (el) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim()) && visible(el),
      )
      const clipped = textEls.filter((el) => {
        const style = getComputedStyle(el)
        const clips = /hidden|clip/.test(style.overflowX + style.overflowY) || style.textOverflow === 'ellipsis'
        return clips && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
      })
      const offCanvas = textEls.filter((el) => {
        const rect = el.getBoundingClientRect()
        return rect.right > vw + 1 || rect.left < -1 || (fixed && (rect.bottom > vh + 1 || rect.top < -1))
      })
      const colors = new Set<string>()
      for (const el of all) {
        if (!visible(el)) continue
        const style = getComputedStyle(el)
        if (textEls.includes(el)) colors.add(style.color)
        const bg = style.backgroundColor
        if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') colors.add(bg)
      }
      return {
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        missingText: required.filter((r) => !pageText.includes(norm(r))),
        leakedBrands: foreign.filter((b) => new RegExp(`\\b${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(document.documentElement.outerHTML)),
        brokenImages: [...document.images]
          .filter((img) => img.complete && img.naturalWidth === 0 && img.getBoundingClientRect().width > 0)
          .map((img) => img.currentSrc || img.src),
        clipped: clipped.map(describe),
        offCanvas: offCanvas.map(describe),
        fontSizes: [...new Set(textEls.map((el) => getComputedStyle(el).fontSize))],
        fontFamilies: [...new Set(textEls.map((el) => (getComputedStyle(el).fontFamily.split(',')[0] ?? '').trim()))],
        colors: [...colors],
      }
    },
    evalCase.requiredText,
    evalCase.foreignBrands,
    viewport.fixed,
  )

  await page.addScriptTag({ path: AXE_PATH })
  const contrast: string[] = await page.evaluate(async () => {
    // axe-core is injected above; it has no types on window.
    const axe = (window as unknown as { axe: { run: (ctx: Document, opts: object) => Promise<AxeResults> } }).axe
    interface AxeResults {
      violations: { nodes: { target: string[]; failureSummary?: string }[] }[]
    }
    const results = await axe.run(document, {
      runOnly: { type: 'rule', values: ['color-contrast'] },
      resultTypes: ['violations'],
    })
    return results.violations.flatMap((v) => v.nodes.map((n) => n.target.join(' ')))
  })

  const at = (check: string) => `${viewport.name}:${check}`
  const list = (items: string[], max = 4) =>
    items.slice(0, max).join('; ') + (items.length > max ? `; +${items.length - max} more` : '')
  const overflowX = metrics.scrollWidth > viewport.width + 1
  const overflowY = viewport.fixed && metrics.scrollHeight > viewport.height + 1

  return [
    {
      id: at('renders'),
      pass: opened.pageErrors.length === 0 && metrics.brokenImages.length === 0,
      detail:
        [
          opened.pageErrors.length ? `script errors: ${list(opened.pageErrors)}` : '',
          metrics.brokenImages.length ? `broken images: ${list(metrics.brokenImages)}` : '',
          opened.failedRequests.length ? `failed requests: ${list(opened.failedRequests)}` : '',
        ]
          .filter(Boolean)
          .join(' | ') || 'ok',
    },
    {
      id: at('no-overflow'),
      pass: !overflowX && !overflowY && metrics.offCanvas.length === 0,
      detail:
        [
          overflowX ? `document ${metrics.scrollWidth}px wide in a ${viewport.width}px viewport` : '',
          overflowY ? `content ${metrics.scrollHeight}px tall on a ${viewport.height}px canvas` : '',
          metrics.offCanvas.length ? `text off the canvas: ${list(metrics.offCanvas)}` : '',
        ]
          .filter(Boolean)
          .join(' | ') || 'ok',
    },
    {
      id: at('no-clipped-text'),
      pass: metrics.clipped.length === 0,
      detail: metrics.clipped.length ? list(metrics.clipped) : 'ok',
    },
    {
      id: at('required-copy'),
      pass: metrics.missingText.length === 0,
      detail: metrics.missingText.length ? `missing: ${list(metrics.missingText.map((t) => `"${t}"`))}` : 'ok',
    },
    {
      id: at('no-brand-leak'),
      pass: metrics.leakedBrands.length === 0,
      detail: metrics.leakedBrands.length ? `names another brief's brand: ${list(metrics.leakedBrands)}` : 'ok',
    },
    {
      id: at('contrast'),
      pass: contrast.length === 0,
      detail: contrast.length ? `${contrast.length} text nodes below WCAG AA: ${list(contrast)}` : 'ok',
    },
    {
      id: at('consistency'),
      pass: metrics.fontSizes.length <= MAX_FONT_SIZES && metrics.colors.length <= MAX_COLORS,
      detail: `${metrics.fontSizes.length} font sizes, ${metrics.fontFamilies.length} families (${metrics.fontFamilies.join(', ')}), ${metrics.colors.length} colours`,
    },
  ]
}

/** The on-brand checks, from a design's brand metrics at one viewport. */
export function brandChecks(viewport: Viewport, m: BrandMetrics): CheckResult[] {
  const at = (check: string) => `${viewport.name}:${check}`
  const pct = (v: number) => `${Math.round(v * 100)}%`
  return [
    {
      id: at('palette'),
      pass: m.fill >= BRAND_THRESHOLDS.palette && m.ink >= BRAND_THRESHOLDS.palette && m.colour >= BRAND_THRESHOLDS.colour,
      detail: `${pct(m.fill)} of painted area, ${pct(m.ink)} of text and ${pct(m.colour)} of colour in the palette${m.offPalette.length ? `; off-palette: ${m.offPalette.join(', ')}` : ''}`,
    },
    {
      id: at('type'),
      pass: m.type >= BRAND_THRESHOLDS.type,
      detail: `${pct(m.type)} of text in a loaded brand font${m.offFonts.length ? `; also ${m.offFonts.slice(0, 4).join(', ')}` : ''}`,
    },
    {
      id: at('logo'),
      pass: m.logo.present && m.logo.loaded && m.logo.aboveFold,
      detail: !m.logo.present ? 'brand logo not used' : !m.logo.loaded ? 'logo did not load' : !m.logo.aboveFold ? 'logo not visible in the first screen' : 'ok',
    },
    ...(m.devices?.length
      ? [
          {
            id: at('device'),
            // The kit's artwork, or the same geometry drawn by hand: either way the device is there.
            pass: m.devices.some((d) => d.used) || m.drawnShapes > 0,
            detail: `${m.devices.map((d) => `${d.name} artwork ${d.used ? 'used' : 'not used'}`).join(', ')}; ${m.drawnShapes} large drawn shapes`,
          },
        ]
      : []),
    ...(m.imagery
      ? [
          {
            id: at('imagery'),
            pass: m.imagery.decoys.length === 0 && m.imagery.offLibrary.length === 0,
            detail: `${m.imagery.onBrand.length} library photos${m.imagery.decoys.length ? `; off-brand library photos: ${m.imagery.decoys.map(file).join(', ')}` : ''}${m.imagery.offLibrary.length ? `; photos from outside the library: ${m.imagery.offLibrary.slice(0, 3).join(', ')}` : ''}`,
          },
        ]
      : []),
    ...(m.proportions?.length
      ? [
          {
            id: at('proportions'),
            pass: m.proportions.every((p) => p.ok),
            detail: m.proportions
              .map((p) => `${p.color} ${pct(p.share)}${p.min !== undefined ? ` (min ${pct(p.min)})` : ''}${p.max !== undefined ? ` (max ${pct(p.max)})` : ''}${p.ok ? '' : ' ✗'}`)
              .join(', '),
          },
        ]
      : []),
  ]
}

const file = (url: string) => url.split('/').pop() ?? url

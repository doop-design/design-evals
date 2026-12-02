import type { Page } from 'puppeteer-core'

/**
 * AI slop, measured two ways:
 *
 * 1. Tells: design choices generated designs make by default, found in the rendered page. Each is a weak signal on
 *    its own (a purple gradient can be right), so the score is the share of tells present, reported beside the
 *    list, never a pass/fail.
 * 2. Sameness: how alike one model's designs are across *different* briefs, from a style fingerprint. A model that
 *    gives a coffee roaster and an analytics tool the same look is applying a template, whatever the template is.
 *
 * The tell list is a first guess and will go stale as models change. The plan is to derive it from data instead:
 * features far more common in model output than in designs people made.
 */

export const TELLS = {
  gradientText: 'Gradient-filled text (background-clip: text)',
  purpleGradient: 'Indigo/violet gradient backgrounds',
  emojiIcons: 'Emoji used as icons or decoration',
  glass: 'Frosted glass (backdrop-filter blur)',
  iconTiles: 'Icons in tinted rounded tiles, repeated',
  cardGrid: 'Rows of three or more identical cards',
  centeredEverything: 'Most text centred',
  softEverything: 'Most boxes both rounded and shadowed',
  genericFont: 'Default-choice primary font (Inter, Poppins, system UI)',
  stockPhrases: 'Stock marketing phrases',
  pillBadge: 'Pill badge above the headline',
} as const

export type Tell = keyof typeof TELLS

export interface SlopFeatures {
  tells: Tell[]
  phrases: string[]
  /** Style fingerprint tokens for sameness: font, palette hues, shape, layout habits. */
  fingerprint: string[]
}

const STOCK_PHRASES = [
  'unlock', 'seamless', 'supercharge', 'elevate your', 'effortless', 'all-in-one', 'game-changer', 'game changer',
  'revolutioniz', 'empower', 'streamline', 'next-level', 'cutting-edge', 'take your', 'to the next level',
  'trusted by', 'built for the modern', 'designed for the way you', 'in one place', 'like never before',
  'say goodbye to', 'level up', 'boost your', 'transform your', 'harness the power',
]

export async function slopFeatures(page: Page): Promise<SlopFeatures> {
  return page.evaluate((phrases: string[]) => {
    const all = [...document.body.querySelectorAll('*')] as HTMLElement[]
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      const s = getComputedStyle(el)
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0
    }
    const shown = all.filter(visible)
    const ownText = (el: Element) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 1)
    const textEls = shown.filter(ownText)
    const tells = new Set<string>()

    const rgb = (value: string) => [...value.matchAll(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])] as const)
    const hsl = ([r, g, b]: readonly [number, number, number]) => {
      const [R, G, B] = [r / 255, g / 255, b / 255]
      const max = Math.max(R, G, B)
      const min = Math.min(R, G, B)
      const l = (max + min) / 2
      const d = max - min
      if (d === 0) return { h: 0, s: 0, l }
      const s = d / (1 - Math.abs(2 * l - 1))
      const h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4
      return { h: (h * 60 + 360) % 360, s, l }
    }

    // Gradient text, purple gradients, glass, soft boxes, icon tiles
    let boxes = 0
    let soft = 0
    const tileSignatures = new Map<string, number>()
    const hues = new Map<number, number>()
    for (const el of shown) {
      const s = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      const gradient = s.backgroundImage.includes('gradient')
      if (gradient && (s.webkitBackgroundClip === 'text' || s.backgroundClip === 'text')) tells.add('gradientText')
      if (gradient && rgb(s.backgroundImage).some((c) => { const x = hsl(c); return x.h >= 235 && x.h <= 300 && x.s > 0.35 && x.l > 0.2 && x.l < 0.8 })) tells.add('purpleGradient')
      if (/blur\(/.test(s.backdropFilter || (s as unknown as Record<string, string>).webkitBackdropFilter || '')) tells.add('glass')
      const bg = rgb(s.backgroundColor)[0]
      const hasBg = bg && !/rgba\([^)]*,\s*0\)/.test(s.backgroundColor)
      if (r.width >= 120 && r.height >= 60 && (hasBg || s.boxShadow !== 'none' || s.borderStyle !== 'none')) {
        boxes++
        if (parseFloat(s.borderTopLeftRadius) >= 12 && s.boxShadow !== 'none') soft++
      }
      const square = r.width >= 28 && r.width <= 72 && Math.abs(r.width - r.height) <= 4
      if (square && hasBg && parseFloat(s.borderTopLeftRadius) >= r.width * 0.2 && el.querySelector('svg, img')) {
        const key = `${Math.round(r.width)}:${s.backgroundColor}`
        tileSignatures.set(key, (tileSignatures.get(key) ?? 0) + 1)
      }
      for (const c of [...rgb(s.backgroundColor), ...rgb(s.color), ...rgb(s.backgroundImage)]) {
        const x = hsl(c)
        if (x.s > 0.3 && x.l > 0.15 && x.l < 0.85) {
          const bucket = Math.round(x.h / 30) % 12
          hues.set(bucket, (hues.get(bucket) ?? 0) + r.width * r.height)
        }
      }
    }
    if ([...tileSignatures.values()].some((n) => n >= 3)) tells.add('iconTiles')
    if (boxes >= 4 && soft / boxes > 0.6) tells.add('softEverything')

    // Rows of identical cards: a parent with 3+ boxed children of equal width
    for (const el of shown) {
      const kids = [...el.children].filter(visible) as HTMLElement[]
      if (kids.length < 3) continue
      const widths = kids.map((k) => Math.round(k.getBoundingClientRect().width))
      const tops = kids.map((k) => Math.round(k.getBoundingClientRect().top))
      const sameRow = tops.every((t) => Math.abs(t - (tops[0] ?? 0)) < 4)
      const sameWidth = widths.every((w) => Math.abs(w - (widths[0] ?? 0)) < 4) && (widths[0] ?? 0) > 120
      const carded = kids.every((k) => { const s = getComputedStyle(k); return s.boxShadow !== 'none' || s.borderStyle !== 'none' || !/rgba\([^)]*,\s*0\)/.test(s.backgroundColor) })
      if (sameRow && sameWidth && carded) { tells.add('cardGrid'); break }
    }

    // Centred text, by area
    let area = 0
    let centred = 0
    for (const el of textEls) {
      const r = el.getBoundingClientRect()
      area += r.width * r.height
      if (getComputedStyle(el).textAlign === 'center') centred += r.width * r.height
    }
    if (area > 0 && centred / area > 0.6) tells.add('centeredEverything')

    // Fonts
    const families = new Map<string, number>()
    for (const el of textEls) {
      const f = (getComputedStyle(el).fontFamily.split(',')[0] ?? '').replace(/["']/g, '').trim().toLowerCase()
      families.set(f, (families.get(f) ?? 0) + (el.textContent ?? '').length)
    }
    const primary = [...families].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'none'
    if (/^(inter|poppins|system-ui|-apple-system|segoe ui|roboto|helvetica|arial|sans-serif)$/.test(primary)) tells.add('genericFont')

    // Emoji, phrases
    const text = document.body.innerText
    if (/\p{Emoji_Presentation}/u.test(text)) tells.add('emojiIcons')
    const lower = text.toLowerCase()
    const found = phrases.filter((p) => lower.includes(p))
    if (found.length >= 2) tells.add('stockPhrases')

    // Pill badge above the largest heading
    const heading = textEls.slice().sort((a, b) => parseFloat(getComputedStyle(b).fontSize) - parseFloat(getComputedStyle(a).fontSize))[0]
    if (heading) {
      const hr = heading.getBoundingClientRect()
      const pill = textEls.find((el) => {
        const r = el.getBoundingClientRect()
        const s = getComputedStyle(el)
        const rounded = parseFloat(s.borderTopLeftRadius) >= r.height / 2 - 1
        const tinted = !/rgba\([^)]*,\s*0\)/.test(s.backgroundColor) || s.borderStyle !== 'none'
        return el !== heading && rounded && tinted && r.height < 44 && r.bottom <= hr.top + 2 && hr.top - r.bottom < 80
      })
      if (pill) tells.add('pillBadge')
    }

    // Fingerprint: discrete style tokens, compared across briefs
    const radii = shown.map((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius)).filter((v) => v > 0)
    const medianRadius = radii.sort((a, b) => a - b)[Math.floor(radii.length / 2)] ?? 0
    const bodyBg = rgb(getComputedStyle(document.body).backgroundColor)[0] ?? ([255, 255, 255] as const)
    const topHues = [...hues].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([h]) => `hue:${h}`)
    const fingerprint = [
      `font:${primary}`,
      `fonts:${Math.min(families.size, 3)}`,
      `ground:${hsl(bodyBg).l > 0.6 ? 'light' : 'dark'}`,
      ...topHues,
      `radius:${medianRadius === 0 ? 0 : medianRadius < 6 ? 'small' : medianRadius < 14 ? 'medium' : 'large'}`,
      ...[...tells].map((t) => `tell:${t}`),
    ]
    return { tells: [...tells] as never[], phrases: found, fingerprint }
  }, STOCK_PHRASES)
}

export function slopScore(features: SlopFeatures): number {
  return features.tells.length / Object.keys(TELLS).length
}

/** Jaccard similarity of two fingerprints. */
export function similarity(a: string[], b: string[]): number {
  const A = new Set(a)
  const B = new Set(b)
  const shared = [...A].filter((x) => B.has(x)).length
  return shared / (A.size + B.size - shared || 1)
}

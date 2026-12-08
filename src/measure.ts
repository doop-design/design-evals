import type { Page } from 'puppeteer-core'
import type { Kit } from './kit.ts'

interface BrandMeasurement {
  /** Share of painted area, of text, and of chromatic color in the palette (or its tints and shades). */
  fill: number
  ink: number
  color: number
  /** The biggest off-palette colors. */
  offPalette: string[]
  /** Share of text in a kit font that loaded, and the other families seen. */
  type: number
  offFonts: string[]
  logo: { present: boolean; loaded: boolean }
}

export interface Measured {
  brand?: BrandMeasurement
  /** Text reaching past the canvas, text cut off by its box, and pairs of overlapping text. */
  outside: string[]
  clipped: string[]
  overlaps: string[]
  /** Distinct font sizes (px), smallest first. */
  fontSizes: number[]
}

interface Sample {
  fills: Record<string, number>
  inks: Record<string, number>
  families: Record<string, number>
  loaded: string[]
  logo: BrandMeasurement['logo']
  outside: string[]
  clipped: string[]
  overlaps: string[]
  fontSizes: number[]
}

export async function measure(page: Page, kit?: Kit, logoUrls: string[] = kit?.logoUrls ?? []): Promise<Measured> {
  const s = await page.evaluate((logoUrls: string[]): Sample => {
    const add = (map: Record<string, number>, key: string, weight: number) => (map[key] = (map[key] ?? 0) + weight)
    const transparent = (c: string) => c === 'transparent' || /rgba\([^)]*,\s*0\)/.test(c)
    const describe = (el: Element) => `<${el.tagName.toLowerCase()}> "${(el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)}"`
    const W = window.innerWidth
    const H = window.innerHeight

    // Painted color under a 24px grid, pictures skipped (they are not the palette's to judge).
    const fills: Record<string, number> = {}
    const ground = [document.body, document.documentElement].map((el) => getComputedStyle(el).backgroundColor).find((c) => !transparent(c)) ?? 'rgb(255, 255, 255)'
    for (let y = 12; y < H; y += 24) {
      for (let x = 12; x < W; x += 24) {
        let hit: string | null = null
        for (const el of document.elementsFromPoint(x, y)) {
          const st = getComputedStyle(el)
          if (el instanceof HTMLImageElement || el instanceof SVGElement || st.backgroundImage.includes('url(')) {
            hit = 'picture'
            break
          }
          const stops = st.backgroundImage.includes('gradient') ? (st.backgroundImage.match(/rgba?\([^)]*\)/g) ?? []) : []
          if (stops.length) {
            for (const stop of stops) add(fills, stop, 1 / stops.length)
            hit = 'gradient'
            break
          }
          if (!transparent(st.backgroundColor) && el !== document.body && el !== document.documentElement) {
            hit = st.backgroundColor
            break
          }
        }
        if (hit === null) add(fills, ground, 1)
        else if (hit !== 'picture' && hit !== 'gradient') add(fills, hit, 1)
      }
    }

    // Text: color and family by characters, size, and where it sits.
    const texts = [...document.body.querySelectorAll('*')].filter((el) => {
      const r = el.getBoundingClientRect()
      const st = getComputedStyle(el)
      const own = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim())
      return own && r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0
    })
    const inks: Record<string, number> = {}
    const families: Record<string, number> = {}
    for (const el of texts) {
      const st = getComputedStyle(el)
      const chars = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('').trim().length
      add(inks, st.color, chars)
      add(families, (st.fontFamily.split(',')[0] ?? '').replace(/["']/g, '').trim().toLowerCase(), chars)
    }
    const loaded = [...new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, '').toLowerCase()))]
    const fontSizes = [...new Set(texts.map((el) => Math.round(parseFloat(getComputedStyle(el).fontSize))))].sort((a, b) => a - b)

    // Decoration may bleed off the edge on purpose (the Reveal does); text may not.
    const outside = texts.filter((el) => {
      const r = el.getBoundingClientRect()
      return r.left < -1 || r.top < -1 || r.right > W + 1 || r.bottom > H + 1
    })
    const clipped = texts.filter((el) => {
      const st = getComputedStyle(el)
      return (/hidden|clip/.test(st.overflowX + st.overflowY) || st.textOverflow === 'ellipsis') && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
    })
    // Overlap is between the boxes of the text itself, so a wide heading box over empty space does not count. Each line
    // box is cut to its middle 60%, where the letters are: tight leading overlaps the boxes but not the letters.
    const lines = texts.map((el) => ({
      el,
      rects: [...el.childNodes].flatMap((n) => {
        if (n.nodeType !== Node.TEXT_NODE || !(n.textContent ?? '').trim()) return []
        const range = document.createRange()
        range.selectNodeContents(n)
        return [...range.getClientRects()].map((r) => ({ left: r.left, right: r.right, top: r.top + r.height * 0.2, bottom: r.bottom - r.height * 0.2 }))
      }),
    }))
    const overlaps: string[] = []
    for (const [i, a] of lines.entries()) {
      for (const b of lines.slice(i + 1)) {
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue
        const hit = a.rects.some((p) => b.rects.some((q) => Math.min(p.right, q.right) - Math.max(p.left, q.left) > 4 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 4))
        if (hit) overlaps.push(`${describe(a.el)} and ${describe(b.el)}`)
      }
    }

    const isLogo = (url: string) => logoUrls.includes(url.split(/[?#]/)[0] ?? '')
    const logos = [...document.body.querySelectorAll('*')].filter((el) =>
      el instanceof HTMLImageElement ? isLogo(el.currentSrc || el.src) : [...getComputedStyle(el).backgroundImage.matchAll(/url\(["']?([^"')]+)/g)].some((m) => isLogo(m[1] ?? '')),
    )
    return {
      fills,
      inks,
      families,
      loaded,
      logo: { present: logos.length > 0, loaded: logos.some((el) => !(el instanceof HTMLImageElement) || (el.complete && el.naturalWidth > 0)) },
      outside: outside.map(describe),
      clipped: clipped.map(describe),
      overlaps,
      fontSizes,
    }
  }, logoUrls)

  return {
    outside: s.outside,
    clipped: s.clipped,
    overlaps: s.overlaps,
    fontSizes: s.fontSizes,
    brand: kit && measureBrand(s, kit),
  }
}

function measureBrand(s: Sample, kit: Kit): BrandMeasurement {
  const palette = paletteLabs(kit)
  const fill = adherence(s.fills, palette)
  // Text counts at a fortieth of a grid point per character: enough to register a colored headline.
  const color = adherence({ ...s.fills, ...Object.fromEntries(Object.entries(s.inks).map(([c, w]) => [`${c} `, w / 40])) }, palette, true)
  const kitFonts = new Set(kit.fonts.map((f) => f.family.toLowerCase()))
  const chars = Object.values(s.families).reduce((a, b) => a + b, 0)
  const onBrand = Object.entries(s.families).filter(([f]) => kitFonts.has(f) && s.loaded.includes(f)).reduce((a, [, n]) => a + n, 0)
  const area = Object.values(s.fills).reduce((a, b) => a + b, 0) || 1
  return {
    fill: fill.share,
    ink: adherence(s.inks, palette).share,
    color: color.share,
    offPalette: fill.off.slice(0, 4).map(([c, w]) => `${c} ${Math.round((w / area) * 100)}%`),
    type: chars ? onBrand / chars : 1,
    offFonts: Object.keys(s.families).filter((f) => !kitFonts.has(f) || !s.loaded.includes(f)),
    logo: s.logo,
  }
}

// --- Color matching, in CIELAB --------------------------------------------------------------------------------

type Lab = [number, number, number]

/** Within this CIE76 distance of a palette color, tint or shade, a color counts as the palette. */
const MATCH_DELTA_E = 6
/** Tints and shades up to this far toward white or black; further, everything is "a tint of something". */
const MAX_MIX = 0.9
/** Below this chroma a color reads as neutral and carries no brand color. */
const CHROMA = 12

function lab([r, g, b]: number[]): Lab {
  const lin = (c = 0) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  const [R, G, B] = [lin(r), lin(g), lin(b)]
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116)
  const x = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047)
  const y = f(R * 0.2126 + G * 0.7152 + B * 0.0722)
  const z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}

/** Every palette color with its tints and shades (plain white and black only where the kit has them). */
function paletteLabs(kit: Kit): Lab[] {
  return kit.palette.flatMap(({ hex }) => {
    const base = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
    const baseL = lab(base)[0]
    const out: Lab[] = []
    for (let t = 0; t <= MAX_MIX + 1e-9; t += 0.05) {
      const tint = lab(base.map((c) => c + (255 - c) * t))
      const shade = lab(base.map((c) => c * (1 - t)))
      if (tint[0] <= 97.5 || baseL > 97.5) out.push(tint)
      if (shade[0] >= 5 || baseL < 5) out.push(shade)
    }
    return out
  })
}

/** Share of the weight in the palette, and the colors outside it, biggest first. */
function adherence(weights: Record<string, number>, palette: Lab[], chromaticOnly = false): { share: number; off: [string, number][] } {
  let total = 0
  let inside = 0
  const off: [string, number][] = []
  for (const [color, weight] of Object.entries(weights)) {
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(color)
    if (!m) continue
    // A translucent color is read as laid over white.
    const a = m[4] === undefined ? 1 : Number(m[4])
    const rgb = [m[1], m[2], m[3]].map((c) => Number(c) * a + 255 * (1 - a))
    const l = lab(rgb)
    if (chromaticOnly && Math.hypot(l[1], l[2]) < CHROMA) continue
    total += weight
    if (palette.some((p) => Math.hypot(p[0] - l[0], p[1] - l[1], p[2] - l[2]) <= MATCH_DELTA_E)) inside += weight
    else off.push([`rgb(${rgb.map(Math.round).join(', ')})`, weight])
  }
  return { share: total ? inside / total : 1, off: off.sort((a, b) => b[1] - a[1]) }
}

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'puppeteer-core'
import { parse } from 'yaml'
import { z } from 'zod'
import { TELLS, type Tell } from './slop.ts'

/**
 * Brand kits: what "on-brand" is measured against. A kit is a palette, fonts, a logo, visual rules and a voice,
 * written the way a brand team hands them to a designer. Brands are invented so a model cannot recall them.
 */

const KitSchema = z.object({
  name: z.string(),
  about: z.string(),
  launch: z.string(),
  campaign: z.string(),
  ctas: z.record(z.string(), z.string()),
  palette: z.array(z.object({ name: z.string(), hex: z.string().regex(/^#[0-9a-f]{6}$/i), use: z.string() })).min(2),
  fonts: z.array(z.object({ family: z.string(), weights: z.string(), use: z.string() })).min(1),
  logo: z.string(),
  rules: z.array(z.string()).min(1),
  voice: z.object({ tone: z.string(), rules: z.array(z.string()) }),
  /** Slop tells the kit itself asks for, so they are not counted as defaults leaking in. */
  allowTells: z.array(z.enum(Object.keys(TELLS) as [Tell, ...Tell[]])).default([]),
})

export type BrandKit = z.infer<typeof KitSchema> & { id: string; logoUrl: string; assetDir: string }

/** Brand assets are served from the suite under this host (see `assets.ts`), so every model uses the same logo. */
export const BRAND_ASSET_HOST = 'assets.design-evals.test'

export function loadKit(suiteDir: string, id: string): BrandKit {
  const kit = KitSchema.parse(parse(readFileSync(join(suiteDir, 'brands', `${id}.yaml`), 'utf8')))
  const assetDir = join(suiteDir, 'assets')
  if (!existsSync(join(assetDir, id, 'logo.svg'))) throw new Error(`Brand ${id} has no assets/${id}/logo.svg`)
  return { ...kit, id, assetDir, logoUrl: `https://${BRAND_ASSET_HOST}/${id}/logo.svg` }
}

/** How much of the kit the generator is given: the whole kit, or only the name, product and logo (the baseline). */
export type KitMode = 'full' | 'name-only'

export function kitText(kit: BrandKit, mode: KitMode): string {
  const logo = `Logo: ${kit.logoUrl} (use it as an <img>). ${mode === 'full' ? kit.logo : `The wordmark is "${kit.name}".`}`
  if (mode === 'name-only') return `Brand: ${kit.name}\nAbout: ${kit.about}\n${logo}`
  return `Brand kit: ${kit.name}
About: ${kit.about}

Palette (use only these, and tints or shades of them):
${kit.palette.map((c) => `- ${c.name} ${c.hex}: ${c.use}`).join('\n')}

Type (Google Fonts):
${kit.fonts.map((f) => `- ${f.family}, weights ${f.weights}: ${f.use}`).join('\n')}

${logo}

Rules:
${kit.rules.map((r) => `- ${r}`).join('\n')}

Voice: ${kit.voice.tone}
${kit.voice.rules.map((r) => `- ${r}`).join('\n')}`
}

/** The kit's look with nothing that names the brand or its product: what the blind recognisability test shows. */
export function visualKitText(kit: BrandKit): string {
  return `Palette:\n${kit.palette.map((c) => `- ${c.hex}: ${c.use}`).join('\n')}
Type:\n${kit.fonts.map((f) => `- ${f.family} ${f.weights}: ${f.use}`).join('\n')}
Rules:\n${kit.rules.map((r) => `- ${r}`).join('\n')}`
}

/** Every rule a design is held to: the visual rules, then the voice rules. */
export function kitRules(kit: BrandKit): string[] {
  return [...kit.rules, ...kit.voice.rules.map((r) => `Copy: ${r}`)]
}

// --- Measurement -------------------------------------------------------------------------------------------

export interface BrandSample {
  /** Painted colour of the page under a grid of points (pictures skipped), weighted by how often it was hit. */
  fills: Record<string, number>
  /** Text colours, weighted by characters. */
  inks: Record<string, number>
  /** Primary font family of each text element, weighted by characters. */
  families: Record<string, number>
  /** Families with a face the page actually loaded. */
  loaded: string[]
  logo: { present: boolean; loaded: boolean; aboveFold: boolean }
}

export interface BrandMetrics {
  /** Share of painted area in the brand palette (or its tints and shades). */
  fill: number
  /** Share of text (by characters) in a palette colour. */
  ink: number
  /** Of the chromatic colour on the page (fills and text, neutrals left out), the share in the palette: neutral
   * grounds dominate area, so this is the measure that sees a brand's colours swapped for others. */
  colour: number
  /** Share of text set in a brand font that loaded. */
  type: number
  logo: BrandSample['logo']
  /** The biggest off-palette colours and off-brand families, for the report. */
  offPalette: string[]
  offFonts: string[]
}

/** Samples the rendered page; the scoring against the kit happens outside the page. */
export function sampleBrand(page: Page, logoUrl: string): Promise<BrandSample> {
  return page.evaluate(async (logo: string) => {
    const transparent = (c: string) => /rgba\([^)]*,\s*0\)/.test(c) || c === 'transparent'
    const add = (map: Record<string, number>, key: string, weight: number) => (map[key] = (map[key] ?? 0) + weight)
    const pictures = new Set(['IMG', 'VIDEO', 'CANVAS', 'PICTURE', 'IFRAME', 'OBJECT', 'EMBED'])
    const fills: Record<string, number> = {}
    const ground = (() => {
      for (const el of [document.body, document.documentElement]) {
        const bg = getComputedStyle(el).backgroundColor
        if (!transparent(bg)) return bg
      }
      return 'rgb(255, 255, 255)'
    })()
    const step = 24
    const height = Math.min(document.documentElement.scrollHeight, 3600)
    for (let top = 0; top < height; top += window.innerHeight) {
      window.scrollTo(0, top)
      await new Promise((resolve) => requestAnimationFrame(resolve))
      for (let y = step / 2; y < Math.min(window.innerHeight, height - top); y += step) {
        for (let x = step / 2; x < window.innerWidth; x += step) {
          let hit: string | null = null
          for (const el of document.elementsFromPoint(x, y)) {
            if (pictures.has(el.tagName) || el instanceof SVGElement) {
              hit = 'picture'
              break
            }
            const s = getComputedStyle(el)
            if (s.backgroundImage.includes('url(')) {
              hit = 'picture'
              break
            }
            if (s.backgroundImage.includes('gradient')) {
              const stops = s.backgroundImage.match(/rgba?\([^)]*\)/g) ?? []
              if (stops.length) {
                for (const stop of stops) add(fills, stop, 1 / stops.length)
                hit = 'gradient'
                break
              }
            }
            if (!transparent(s.backgroundColor) && el !== document.documentElement && el !== document.body) {
              hit = s.backgroundColor
              break
            }
          }
          if (hit === null) add(fills, ground, 1)
          else if (hit !== 'picture' && hit !== 'gradient') add(fills, hit, 1)
        }
      }
    }
    window.scrollTo(0, 0)

    const inks: Record<string, number> = {}
    const families: Record<string, number> = {}
    for (const el of document.body.querySelectorAll('*')) {
      const own = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join('').trim()
      if (!own) continue
      const r = el.getBoundingClientRect()
      const s = getComputedStyle(el)
      if (r.width === 0 || r.height === 0 || s.visibility === 'hidden' || Number(s.opacity) === 0) continue
      add(inks, s.color, own.length)
      add(families, (s.fontFamily.split(',')[0] ?? '').replace(/["']/g, '').trim().toLowerCase(), own.length)
    }
    const loaded = [...new Set([...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, '').toLowerCase()))]

    const logos = [...document.body.querySelectorAll('*')].filter((el) => {
      if (el instanceof HTMLImageElement) return (el.currentSrc || el.src).startsWith(logo)
      return getComputedStyle(el).backgroundImage.includes(logo)
    })
    const shown = logos.find((el) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
    })
    return {
      fills,
      inks,
      families,
      loaded,
      logo: {
        present: logos.length > 0,
        loaded: logos.some((el) => !(el instanceof HTMLImageElement) || (el.complete && el.naturalWidth > 0)),
        aboveFold: !!shown && shown.getBoundingClientRect().top < window.innerHeight,
      },
    }
  }, logoUrl)
}

type Rgb = [number, number, number]

function parseColor(value: string): Rgb | null {
  const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(value)
  if (!m) return null
  const a = m[4] === undefined ? 1 : Number(m[4])
  // Translucent colours are read as laid over white: close enough for "is this the palette".
  return [Number(m[1]), Number(m[2]), Number(m[3])].map((c) => c * a + 255 * (1 - a)) as Rgb
}

function hexRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb
}

function lab([r, g, b]: Rgb): Rgb {
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  const [R, G, B] = [lin(r), lin(g), lin(b)]
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116)
  const x = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047)
  const y = f(R * 0.2126 + G * 0.7152 + B * 0.0722)
  const z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}

/** Within this CIE76 distance of a palette colour, tint or shade, a colour counts as the palette. Pure white is 8.5 from
 * a cream such as #F4EDE0, and a kit that asks for cream means it, so this stays below that. */
const MATCH_DELTA_E = 6
/** Tints and shades up to this far toward white or black; past it every colour would be "a tint of something". */
const MAX_MIX = 0.9
/** A tint this light is plain white and a shade this dark plain black: neither counts unless the kit has one. */
const WHITE_L = 97.5
const BLACK_L = 5

function paletteLabs(kit: BrandKit): Rgb[] {
  const out: Rgb[] = []
  for (const { hex } of kit.palette) {
    const base = hexRgb(hex)
    const baseL = lab(base)[0]
    for (let t = 0; t <= MAX_MIX + 1e-9; t += 0.05) {
      const tint = lab(base.map((c) => c + (255 - c) * t) as Rgb)
      const shade = lab(base.map((c) => c * (1 - t)) as Rgb)
      if (tint[0] <= WHITE_L || baseL > WHITE_L) out.push(tint)
      if (shade[0] >= BLACK_L || baseL < BLACK_L) out.push(shade)
    }
  }
  return out
}

/** Below this chroma a colour reads as a neutral; above it, it carries the brand's colour identity. */
const CHROMA = 12

function adherence(weights: Record<string, number>, palette: Rgb[], chromaticOnly = false): { share: number; off: [string, number][] } {
  let total = 0
  let inside = 0
  const off: [string, number][] = []
  for (const [color, weight] of Object.entries(weights)) {
    const rgb = parseColor(color)
    if (!rgb) continue
    const l = lab(rgb)
    if (chromaticOnly && Math.hypot(l[1], l[2]) < CHROMA) continue
    total += weight
    if (palette.some((p) => Math.hypot(p[0] - l[0], p[1] - l[1], p[2] - l[2]) <= MATCH_DELTA_E)) inside += weight
    else off.push([`rgb(${rgb.map(Math.round).join(', ')})`, weight])
  }
  return { share: total ? inside / total : 1, off: off.sort((a, b) => b[1] - a[1]) }
}

export function scoreBrand(sample: BrandSample, kit: BrandKit): BrandMetrics {
  const palette = paletteLabs(kit)
  const fill = adherence(sample.fills, palette)
  const ink = adherence(sample.inks, palette)
  // Text counts at a fortieth of a grid point per character: enough to register a coloured headline.
  const colour = adherence({ ...sample.fills, ...Object.fromEntries(Object.entries(sample.inks).map(([c, w]) => [`${c} `, w / 40])) }, palette, true)
  const brandFamilies = new Set(kit.fonts.map((f) => f.family.toLowerCase()))
  const loaded = new Set(sample.loaded)
  let total = 0
  let onBrand = 0
  const offFonts: string[] = []
  for (const [family, chars] of Object.entries(sample.families)) {
    total += chars
    if (brandFamilies.has(family) && loaded.has(family)) onBrand += chars
    else offFonts.push(family)
  }
  const totalFill = Object.values(sample.fills).reduce((a, b) => a + b, 0) || 1
  return {
    fill: fill.share,
    ink: ink.share,
    colour: colour.share,
    type: total ? onBrand / total : 1,
    logo: sample.logo,
    offPalette: fill.off.slice(0, 4).map(([c, w]) => `${c} ${Math.round((w / totalFill) * 100)}%`),
    offFonts,
  }
}

/** Pass marks for the brand checks: a first guess, to be set from where on-brand and off-brand designs separate. */
export const BRAND_THRESHOLDS = { palette: 0.85, colour: 0.8, type: 0.85 }

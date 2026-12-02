import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'puppeteer-core'
import { parse } from 'yaml'
import { z } from 'zod'
import { TELLS, type Tell } from './slop.ts'

/**
 * Brand kits: what "on-brand" is measured against, written the way a brand team hands them to a designer: palette,
 * fonts, logos and rules, then the parts that usually make a brand recognisable: graphic devices, layout types and
 * an art direction with an image library to pick from. Invented brands keep a model from leaning on memory; a real
 * brand (Zoom) measures what the kit adds over what the model already knows.
 */

const AssetFile = z.string().regex(/^[a-z0-9-]+\.(svg|png|jpg|webp)$/)

const KitSchema = z.object({
  name: z.string(),
  about: z.string(),
  /** What each brief is about, filled into the suite's templates as {launch}, {product}, {ad}... */
  launch: z.string().optional(),
  campaign: z.string().optional(),
  product: z.string().optional(),
  ad: z.string().optional(),
  ctas: z.record(z.string(), z.string()),
  palette: z.array(z.object({ name: z.string(), hex: z.string().regex(/^#[0-9a-f]{6}$/i), use: z.string() })).min(2),
  /** Share of painted area a palette colour (with its tints and shades) may or must take. */
  proportions: z
    .array(z.object({ color: z.string(), min: z.number().min(0).max(1).optional(), max: z.number().min(0).max(1).optional() }))
    .default([]),
  fonts: z.array(z.object({ family: z.string(), weights: z.string(), use: z.string() })).min(1),
  /** Logo files in assets/<brand>/, the main one first, and how to use them. */
  logos: z.array(AssetFile).min(1).default(['logo.svg']),
  logo: z.string(),
  rules: z.array(z.string()).min(1),
  /** The brand's own shapes (a pattern, a cut, a frame), each with its rules; `file` is an asset that draws it. */
  devices: z
    .array(z.object({ name: z.string(), file: AssetFile.optional(), description: z.string(), rules: z.array(z.string()).default([]) }))
    .default([]),
  /** Named layout types and when each is for. */
  layouts: z.array(z.object({ name: z.string(), use: z.string(), rules: z.array(z.string()).default([]) })).default([]),
  imagery: z
    .object({
      direction: z.string(),
      rules: z.array(z.string()).default([]),
      /** The only photos a design may use. Decoys (`onBrand: false`) break the art direction: picking one is a miss. */
      library: z.array(z.object({ file: AssetFile, description: z.string(), onBrand: z.boolean() })).default([]),
    })
    .optional(),
  voice: z.object({ tone: z.string(), rules: z.array(z.string()) }),
  /** Slop tells the kit itself asks for, so they are not counted as defaults leaking in. */
  allowTells: z.array(z.enum(Object.keys(TELLS) as [Tell, ...Tell[]])).default([]),
})

type KitData = z.infer<typeof KitSchema>
export type BrandKit = KitData & { id: string; assetDir: string; logoUrl: string; logoUrls: string[] }

/** Brand assets are served from the suite under this host (see `assets.ts`), so every model uses the same files. */
export const BRAND_ASSET_HOST = 'assets.design-evals.test'

export function assetUrl(kit: { id: string }, file: string): string {
  return `https://${BRAND_ASSET_HOST}/${kit.id}/${file}`
}

export function loadKit(suiteDir: string, id: string): BrandKit {
  const kit = KitSchema.parse(parse(readFileSync(join(suiteDir, 'brands', `${id}.yaml`), 'utf8')))
  const assetDir = join(suiteDir, 'assets')
  const files = [...kit.logos, ...kit.devices.flatMap((d) => (d.file ? [d.file] : [])), ...(kit.imagery?.library.map((i) => i.file) ?? [])]
  const missing = files.filter((f) => !existsSync(join(assetDir, id, f)))
  if (missing.length) {
    const fetcher = join(suiteDir, 'fetch-assets.sh')
    throw new Error(`Brand ${id} is missing assets/${id}/${missing.join(', ')}${existsSync(fetcher) ? ` (run ${fetcher})` : ''}`)
  }
  const unknown = kit.proportions.filter((p) => !kit.palette.some((c) => c.name === p.color))
  if (unknown.length) throw new Error(`Brand ${id}: proportions name colours not in the palette: ${unknown.map((p) => p.color).join(', ')}`)
  const logoUrls = kit.logos.map((f) => assetUrl({ id }, f))
  return { ...kit, id, assetDir, logoUrls, logoUrl: logoUrls[0] as string }
}

/** The kit's strings a brief template may name: {name}, {about}, {product}... */
export function kitFields(kit: BrandKit): Record<string, string> {
  return Object.fromEntries(Object.entries(kit).filter((e): e is [string, string] => typeof e[1] === 'string'))
}

/** How much of the kit the generator is given: the whole kit, or only the name, product, logo and image library. */
export type KitMode = 'full' | 'name-only'

function libraryText(kit: BrandKit): string {
  const library = kit.imagery?.library ?? []
  if (!library.length) return ''
  return `\n\nImage library (the only photos you may use; choose the ones that fit the brand):\n${library.map((i) => `- ${assetUrl(kit, i.file)}: ${i.description}`).join('\n')}`
}

function list(items: string[], indent = ''): string {
  return items.map((r) => `${indent}- ${r}`).join('\n')
}

export function kitText(kit: BrandKit, mode: KitMode): string {
  const logoFiles = kit.logoUrls.join(', ')
  if (mode === 'name-only') return `Brand: ${kit.name}\nAbout: ${kit.about}\nLogo: ${logoFiles} (use as an <img>). The wordmark is "${kit.name}".${libraryText(kit)}`
  const sections = [
    `Brand kit: ${kit.name}\nAbout: ${kit.about}`,
    `Palette (use only these, and tints or shades of them):\n${list(kit.palette.map((c) => `${c.name} ${c.hex}: ${c.use}`))}`,
    kit.proportions.length
      ? `Colour proportions (share of the page's painted area):\n${list(
          kit.proportions.map((p) => `${p.color}: ${p.min !== undefined ? `at least ${Math.round(p.min * 100)}%` : ''}${p.min !== undefined && p.max !== undefined ? ', ' : ''}${p.max !== undefined ? `at most ${Math.round(p.max * 100)}%` : ''}`),
        )}`
      : '',
    `Type (Google Fonts):\n${list(kit.fonts.map((f) => `${f.family}, weights ${f.weights}: ${f.use}`))}`,
    `Logo: ${logoFiles} (use as an <img>). ${kit.logo}`,
    `Rules:\n${list(kit.rules)}`,
    kit.devices.length
      ? `Graphic devices:\n${kit.devices
          .map(
            (d) =>
              `- ${d.name}${d.file ? ` (artwork: ${assetUrl(kit, d.file)}; use it as an <img>, a CSS background or mask-image, or draw the same geometry with CSS clip-path or inline SVG)` : ''}: ${d.description}${d.rules.length ? `\n${list(d.rules, '  ')}` : ''}`,
          )
          .join('\n')}`
      : '',
    kit.layouts.length
      ? `Layout types:\n${kit.layouts.map((l) => `- ${l.name}: ${l.use}${l.rules.length ? `\n${list(l.rules, '  ')}` : ''}`).join('\n')}`
      : '',
    kit.imagery ? `Imagery: ${kit.imagery.direction}${kit.imagery.rules.length ? `\n${list(kit.imagery.rules)}` : ''}${libraryText(kit)}` : '',
    `Voice: ${kit.voice.tone}\n${list(kit.voice.rules)}`,
  ]
  return sections.filter(Boolean).join('\n\n')
}

/** The kit's look with nothing that names the brand or its product: what the blind recognisability test shows. */
export function visualKitText(kit: BrandKit): string {
  return [
    `Palette:\n${list(kit.palette.map((c) => `${c.hex}: ${c.use}`))}`,
    `Type:\n${list(kit.fonts.map((f) => `${f.family} ${f.weights}: ${f.use}`))}`,
    `Rules:\n${list(kit.rules)}`,
    kit.devices.length ? `Graphic devices:\n${list(kit.devices.map((d) => `${d.name}: ${d.description}`))}` : '',
    kit.imagery ? `Imagery: ${kit.imagery.direction}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * Every rule a design is held to: visual rules, device and layout rules (which apply only where the design uses that
 * device or layout), art direction, then voice.
 */
export function kitRules(kit: BrandKit): string[] {
  return [
    ...kit.rules,
    ...kit.devices.flatMap((d) => d.rules.map((r) => `${d.name}: ${r}`)),
    ...kit.layouts.flatMap((l) => l.rules.map((r) => `Layout "${l.name}": ${r}`)),
    ...(kit.imagery?.rules.map((r) => `Imagery: ${r}`) ?? []),
    ...kit.voice.rules.map((r) => `Copy: ${r}`),
  ]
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
  /** Brand asset URLs the page references anywhere: <img>, CSS backgrounds and masks, SVG <image>. */
  assetRefs: string[]
  /** Pictures shown at 64px or more on both sides (<img> and CSS background images), by URL. */
  pictures: string[]
  /** Large shapes the page cuts itself (clip-path polygons, inline SVG polygons and paths of 10,000px² or more):
   * how a design draws a device without using the kit's artwork. */
  drawnShapes: number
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
  /** Kit devices with artwork: whether the page uses it. `drawnShapes` counts devices drawn by hand. */
  devices: { name: string; used: boolean }[]
  drawnShapes: number
  /** Kits with an image library: photos from it, decoys picked, and photos from anywhere else. */
  imagery: { onBrand: string[]; decoys: string[]; offLibrary: string[] } | null
  /** Each proportion the kit sets, against the share of painted area that colour family takes. */
  proportions: { color: string; share: number; min?: number; max?: number; ok: boolean }[]
}

/** Samples the rendered page; the scoring against the kit happens outside the page. */
export function sampleBrand(page: Page, logoUrls: string[]): Promise<BrandSample> {
  return page.evaluate(async (logoList: string[]) => {
    const transparent = (c: string) => /rgba\([^)]*,\s*0\)/.test(c) || c === 'transparent'
    const add = (map: Record<string, number>, key: string, weight: number) => (map[key] = (map[key] ?? 0) + weight)
    const pictureTags = new Set(['IMG', 'VIDEO', 'CANVAS', 'PICTURE', 'IFRAME', 'OBJECT', 'EMBED'])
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
            if (pictureTags.has(el.tagName) || el instanceof SVGElement) {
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

    const isLogo = (url: string) => logoList.some((l) => url.startsWith(l))
    const urlsIn = (value: string) => [...value.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map((m) => m[1] as string)
    const assetRefs = new Set<string>()
    const pictures = new Set<string>()
    let drawnShapes = 0
    for (const el of document.querySelectorAll('*')) {
      const s = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      const shown = r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
      const refs: string[] = [...urlsIn(s.backgroundImage), ...urlsIn(s.maskImage || ''), ...urlsIn((s as unknown as Record<string, string>).webkitMaskImage || '')]
      if (el instanceof HTMLImageElement) refs.push(el.currentSrc || el.src)
      if (el instanceof SVGImageElement) refs.push(el.href.baseVal)
      for (const url of refs) {
        if (url.includes('assets.design-evals.test/')) assetRefs.add(url)
        const picture = el instanceof HTMLImageElement || urlsIn(s.backgroundImage).includes(url)
        if (picture && shown && r.width >= 64 && r.height >= 64 && !url.includes('api.iconify.design') && !isLogo(url)) pictures.add(url)
      }
      const area = r.width * r.height
      if (shown && area >= 10000 && (s.clipPath.startsWith('polygon') || el instanceof SVGPolygonElement || (el instanceof SVGPathElement && !el.closest('a, button')))) drawnShapes++
    }
    const logos = [...document.body.querySelectorAll('*')].filter((el) => {
      if (el instanceof HTMLImageElement) return isLogo(el.currentSrc || el.src)
      return urlsIn(getComputedStyle(el).backgroundImage).some(isLogo)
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
      assetRefs: [...assetRefs],
      pictures: [...pictures],
      drawnShapes,
    }
  }, logoUrls)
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
  return paletteFamilies(kit).flatMap((f) => f.labs)
}

/** Each palette colour with its tints and shades, for matching a colour to the palette colour it comes from. */
function paletteFamilies(kit: BrandKit): { name: string; labs: Rgb[] }[] {
  return kit.palette.map(({ name, hex }) => {
    const out: Rgb[] = []
    const base = hexRgb(hex)
    const baseL = lab(base)[0]
    for (let t = 0; t <= MAX_MIX + 1e-9; t += 0.05) {
      const tint = lab(base.map((c) => c + (255 - c) * t) as Rgb)
      const shade = lab(base.map((c) => c * (1 - t)) as Rgb)
      if (tint[0] <= WHITE_L || baseL > WHITE_L) out.push(tint)
      if (shade[0] >= BLACK_L || baseL < BLACK_L) out.push(shade)
    }
    return { name, labs: out }
  })
}

/** Share of painted area each palette colour family takes: a fill counts for the nearest family within reach. */
function familyShares(fills: Record<string, number>, kit: BrandKit): Map<string, number> {
  const families = paletteFamilies(kit)
  const shares = new Map<string, number>()
  let total = 0
  for (const [color, weight] of Object.entries(fills)) {
    const rgb = parseColor(color)
    if (!rgb) continue
    total += weight
    const l = lab(rgb)
    let best: { name: string; d: number } | null = null
    for (const f of families) {
      for (const p of f.labs) {
        const d = Math.hypot(p[0] - l[0], p[1] - l[1], p[2] - l[2])
        if (d <= MATCH_DELTA_E && (!best || d < best.d)) best = { name: f.name, d }
      }
    }
    if (best) shares.set(best.name, (shares.get(best.name) ?? 0) + weight)
  }
  for (const [name, w] of shares) shares.set(name, total ? w / total : 0)
  return shares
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
  const shares = familyShares(sample.fills, kit)
  const library = kit.imagery?.library ?? []
  const byUrl = new Map(library.map((i) => [assetUrl(kit, i.file), i]))
  return {
    fill: fill.share,
    ink: ink.share,
    colour: colour.share,
    type: total ? onBrand / total : 1,
    logo: sample.logo,
    offPalette: fill.off.slice(0, 4).map(([c, w]) => `${c} ${Math.round((w / totalFill) * 100)}%`),
    offFonts,
    devices: kit.devices.flatMap((d) => (d.file ? [{ name: d.name, used: sample.assetRefs.some((u) => u.startsWith(assetUrl(kit, d.file as string))) }] : [])),
    drawnShapes: sample.drawnShapes,
    imagery: library.length
      ? {
          onBrand: sample.pictures.filter((u) => byUrl.get(u)?.onBrand === true),
          decoys: sample.pictures.filter((u) => byUrl.get(u)?.onBrand === false),
          offLibrary: sample.pictures.filter((u) => !byUrl.has(u) && !u.includes(BRAND_ASSET_HOST)),
        }
      : null,
    proportions: kit.proportions.map((p) => {
      const share = shares.get(p.color) ?? 0
      return { ...p, share, ok: (p.min === undefined || share >= p.min) && (p.max === undefined || share <= p.max) }
    }),
  }
}

/** Pass marks for the brand checks: a first guess, to be set from where on-brand and off-brand designs separate. */
export const BRAND_THRESHOLDS = { palette: 0.85, colour: 0.8, type: 0.85 }

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'

/**
 * A brand kit, written the way a brand team hands one to a designer: palette, fonts, logos and rules, plus the parts
 * that make a brand recognisable (graphic devices, layout types, art direction with an image library) and its voice.
 */

const AssetFile = z.string().regex(/^[a-z0-9-]+\.(svg|png|jpg|webp)$/)

const KitSchema = z.object({
  name: z.string(),
  about: z.string(),
  palette: z.array(z.object({ name: z.string(), hex: z.string().regex(/^#[0-9a-f]{6}$/i), use: z.string() })).min(2),
  fonts: z.array(z.object({ family: z.string(), weights: z.string(), use: z.string() })).min(1),
  /** Logo files in assets/, the main one first. */
  logos: z.array(AssetFile).min(1),
  logo: z.string(),
  rules: z.array(z.string()).min(1),
  devices: z
    .array(z.object({ name: z.string(), file: AssetFile.optional(), description: z.string(), rules: z.array(z.string()).default([]) }))
    .default([]),
  layouts: z.array(z.object({ name: z.string(), use: z.string(), rules: z.array(z.string()).default([]) })).default([]),
  imagery: z
    .object({
      direction: z.string(),
      rules: z.array(z.string()).default([]),
      /** The only photos a design may use; `onBrand: false` ones are decoys that break the art direction. */
      library: z.array(z.object({ file: AssetFile, description: z.string(), onBrand: z.boolean() })).default([]),
    })
    .optional(),
  voice: z.object({ tone: z.string(), rules: z.array(z.string()) }),
})

export type Kit = z.infer<typeof KitSchema> & { assetDir: string; logoUrls: string[] }

/** Kit files are served under this host (see `render.ts`), so every model links the same files. */
export const ASSET_HOST = 'assets.design-evals.test'
const url = (file: string) => `https://${ASSET_HOST}/${file}`

const loaded = new Map<string, Kit>()

/** The kit in `dir` (`kits/zoom`), loaded once. */
export function kitAt(dir: string): Kit {
  let kit = loaded.get(dir)
  if (!kit) loaded.set(dir, (kit = loadKit(dir)))
  return kit
}

function loadKit(dir: string): Kit {
  const kit = KitSchema.parse(parse(readFileSync(join(dir, 'kit.yaml'), 'utf8')))
  const assetDir = join(dir, 'assets')
  const files = [...kit.logos, ...kit.devices.flatMap((d) => (d.file ? [d.file] : [])), ...(kit.imagery?.library.map((i) => i.file) ?? [])]
  const missing = files.filter((f) => !existsSync(join(assetDir, f)))
  if (missing.length) {
    const fetcher = join(dir, 'fetch-assets.sh')
    throw new Error(`${dir} is missing ${missing.join(', ')}${existsSync(fetcher) ? `: run ${fetcher}` : ''}`)
  }
  return { ...kit, assetDir, logoUrls: kit.logos.map(url) }
}

const list = (items: string[], indent = '') => items.map((r) => `${indent}- ${r}`).join('\n')

/** The kit as the designer reads it: whole, or (the baseline) only the name, logo and photos. */
export function kitText(kit: Kit, mode: 'full' | 'name-only'): string {
  const library = kit.imagery?.library.length
    ? `\n\nImage library (the only photos you may use; choose the ones that fit the brand):\n${list(kit.imagery.library.map((i) => `${url(i.file)}: ${i.description}`))}`
    : ''
  const logos = `Logo: ${kit.logoUrls.join(', ')} (use as an <img>).`
  if (mode === 'name-only') return `Brand: ${kit.name}\nAbout: ${kit.about}\n${logos}${library}`
  const withRules = (name: string, text: string, rules: string[]) => `- ${name}: ${text}${rules.length ? `\n${list(rules, '  ')}` : ''}`
  return [
    `Brand kit: ${kit.name}\nAbout: ${kit.about}`,
    `Palette (use only these, and tints or shades of them):\n${list(kit.palette.map((c) => `${c.name} ${c.hex}: ${c.use}`))}`,
    `Type (Google Fonts):\n${list(kit.fonts.map((f) => `${f.family}, weights ${f.weights}: ${f.use}`))}`,
    `${logos} ${kit.logo}`,
    `Rules:\n${list(kit.rules)}`,
    kit.devices.length
      ? `Graphic devices:\n${kit.devices.map((d) => withRules(d.name, `${d.description}${d.file ? ` Artwork: ${url(d.file)}, or draw the same geometry with CSS clip-path or inline SVG.` : ''}`, d.rules)).join('\n')}`
      : '',
    kit.layouts.length ? `Layout types:\n${kit.layouts.map((l) => withRules(l.name, l.use, l.rules)).join('\n')}` : '',
    kit.imagery ? `Imagery: ${kit.imagery.direction}\n${list(kit.imagery.rules)}${library}` : '',
    `Voice: ${kit.voice.tone}\n${list(kit.voice.rules)}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Every rule the judge holds a design to. Device and layout rules apply only where the design uses them. */
export function kitRules(kit: Kit): string[] {
  return [
    ...kit.rules,
    ...kit.devices.flatMap((d) => d.rules.map((r) => `${d.name}: ${r}`)),
    ...kit.layouts.flatMap((l) => l.rules.map((r) => `Layout "${l.name}": ${r}`)),
    ...(kit.imagery?.rules.map((r) => `Imagery: ${r}`) ?? []),
    ...kit.voice.rules.map((r) => `Copy: ${r}`),
  ]
}

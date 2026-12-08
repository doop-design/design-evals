import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { stringify } from 'yaml'
import { type Kit, kitText } from '../../src/kit.ts'
import type { DesignCase } from '../../src/evaluate.ts'
import { complete } from '../../src/models.ts'

/** Generates one banner and writes the case file used to evaluate it. */

export const SIZE = { width: 1080, height: 1080 }
const SYSTEM = (await readFile(new URL('./designer.md', import.meta.url), 'utf8')).trim()

export interface Ad {
  /** The kit's folder, such as `brand-kits/doop`. */
  kit: string
  id: string
  message: string
  cta: string
}

/** What the designer is given: the whole kit, or (the baseline) only the brand's name, logo and photos. */
export type KitMode = 'full' | 'name-only'

export interface Banner {
  design: DesignCase
  caseFile: string
  /** Paths of the saved files. */
  htmlPath: string
  pngPath: string
}

function brief(kit: Kit, mode: KitMode, ad: Ad): string {
  return `Brief: a square ${SIZE.width}x${SIZE.height} social ad for ${kit.name}. Message: ${ad.message}. One message, the logo, and the call to action "${ad.cta}".

${kitText(kit, mode)}

Output:
- One complete HTML document in a single \`\`\`html block. CSS in the document; no JavaScript.
- <html> and <body> exactly ${SIZE.width}x${SIZE.height}px with no margin: the banner is screenshotted at that size.
- Images only from the image library above. Icons: https://api.iconify.design/<set>/<name>.svg. Fonts: Google Fonts <link> tags.
- No other external URLs and no base64 data URIs.`
}

function extractHtml(text: string): string | null {
  const fenced = /```html\s*\n([\s\S]*?)```/i.exec(text)
  if (fenced?.[1]) return fenced[1].trim()
  const start = text.search(/<!doctype html|<html[\s>]/i)
  const end = text.toLowerCase().lastIndexOf('</html>')
  return start >= 0 && end > start ? text.slice(start, end + '</html>'.length) : null
}

/** Makes the banner into `dir`. Throws when the model gives no HTML. */
export async function makeBanner(model: string, mode: KitMode, kit: Kit, ad: Ad, dir: string): Promise<Banner> {
  const prompt = brief(kit, mode, ad)
  const reply = await complete(model, { system: SYSTEM, prompt, effort: 'high' })
  const html = extractHtml(reply.text)
  if (!html) throw new Error('no HTML in the reply')
  await mkdir(dir, { recursive: true })
  const htmlPath = join(dir, 'banner.html')
  const pngPath = join(dir, 'banner.png')
  await writeFile(htmlPath, html)
  const caseFile = join(dir, 'case.yaml')
  const design: DesignCase = {
    html: 'banner.html',
    prompt: `${SYSTEM}\n\n${prompt}`,
    brandKit: relative(resolve(dir), resolve(ad.kit)),
    viewport: SIZE,
    typography: { maxSizes: 4, minSize: 20 },
  }
  await writeFile(caseFile, stringify(design))
  return { design, caseFile, htmlPath, pngPath }
}

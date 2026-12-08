import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Kit, kitText } from './kit.ts'
import { type Measured, measure } from './measure.ts'
import { complete } from './models.ts'
import { openPage } from './render.ts'

/** Makes one banner: asks the model for HTML, renders it in Chrome, screenshots and measures it. */

export const SIZE = { width: 1080, height: 1080 }
const SYSTEM = (await readFile('prompts/designer.md', 'utf8')).trim()

export interface Ad {
  /** The kit's folder, such as `kits/doop`. */
  kit: string
  id: string
  message: string
  cta: string
}

/** What the designer is given: the whole kit, or (the baseline) only the brand's name, logo and photos. */
export type KitMode = 'full' | 'name-only'

export interface Banner {
  html: string
  /** Paths of the saved files. */
  htmlPath: string
  pngPath: string
  measured: Measured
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
  const reply = await complete(model, { system: SYSTEM, prompt: brief(kit, mode, ad), effort: 'high' })
  const html = extractHtml(reply.text)
  if (!html) throw new Error('no HTML in the reply')
  await mkdir(dir, { recursive: true })
  const htmlPath = join(dir, 'banner.html')
  const pngPath = join(dir, 'banner.png')
  await writeFile(htmlPath, html)
  const page = await openPage(html, SIZE, kit.assetDir)
  try {
    await page.screenshot({ path: pngPath, clip: { x: 0, y: 0, ...SIZE } })
    return { html, htmlPath, pngPath, measured: await measure(page, kit) }
  } finally {
    await page.close()
  }
}

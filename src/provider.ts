import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ApiProvider, CallApiContextParams, ProviderOptions, ProviderResponse } from 'promptfoo'
import { kitText, loadKit } from './kit.ts'
import { measure } from './measure.ts'
import { complete } from './models.ts'
import { openPage } from './render.ts'

/**
 * Makes one banner: asks the model for HTML, renders it in Chrome and measures it. The screenshot is the output's
 * image in the viewer; the measurements ride in metadata for the checks.
 */

export const KIT = loadKit('kits/zoom')
export const SIZE = { width: 1080, height: 1080 }
const SYSTEM = (await readFile('prompts/designer.md', 'utf8')).trim()

function brief(message: string, cta: string, kit: 'full' | 'name-only'): string {
  return `Brief: a square ${SIZE.width}x${SIZE.height} social ad for ${KIT.name}. Message: ${message}. One message, the logo, and the call to action "${cta}".

${kitText(KIT, kit)}

Output:
- One complete HTML document in a single \`\`\`html block. CSS in the document; no JavaScript.
- <html> and <body> exactly ${SIZE.width}x${SIZE.height}px with no margin: the banner is screenshotted at that size.
- Photos only from the image library above. Icons: https://api.iconify.design/<set>/<name>.svg. Fonts: Google Fonts <link> tags.
- No other external URLs and no base64 data URIs.`
}

function extractHtml(text: string): string | null {
  const fenced = /```html\s*\n([\s\S]*?)```/i.exec(text)
  if (fenced?.[1]) return fenced[1].trim()
  const start = text.search(/<!doctype html|<html[\s>]/i)
  const end = text.toLowerCase().lastIndexOf('</html>')
  return start >= 0 && end > start ? text.slice(start, end + '</html>'.length) : null
}

export default class BannerProvider implements ApiProvider {
  readonly label: string
  private readonly model: string
  private readonly kit: 'full' | 'name-only'

  constructor(options: ProviderOptions) {
    this.model = String(options.config?.model)
    this.kit = options.config?.kit === 'name-only' ? 'name-only' : 'full'
    this.label = `${this.model.split(':').pop()}${this.kit === 'name-only' ? ' (name only)' : ''}`
  }

  id(): string {
    return this.label
  }

  async callApi(_prompt: string, context?: CallApiContextParams): Promise<ProviderResponse> {
    const prompt = brief(String(context?.vars.message), String(context?.vars.cta), this.kit)
    try {
      const reply = await complete(this.model, { system: SYSTEM, prompt, effort: 'high' })
      const html = extractHtml(reply.text)
      if (!html) return { error: 'no HTML in the reply' }
      const dir = join('runs', `${this.label.replace(/\W+/g, '-')}-${createHash('sha256').update(html).digest('hex').slice(0, 10)}`)
      const shot = join(dir, 'banner.png')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'banner.html'), html)
      const page = await openPage(html, SIZE, KIT.assetDir)
      try {
        await page.screenshot({ path: shot, clip: { x: 0, y: 0, ...SIZE } })
        const measured = await measure(page, KIT)
        return {
          output: html,
          images: [{ data: (await readFile(shot)).toString('base64'), mimeType: 'image/png' }],
          metadata: { shot, measured },
        }
      } finally {
        await page.close()
      }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
}

import { existsSync, readdirSync } from 'node:fs'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, sep } from 'node:path'
import puppeteer, { TimeoutError, type Browser, type HTTPRequest } from 'puppeteer-core'
import { ASSET_HOST, type Kit } from './kit.ts'
import { measure, type Measured } from './measure.ts'

const LOAD_TIMEOUT_MS = 30_000
const TYPES: Record<string, string> = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp',
  jpeg: 'image/jpeg', gif: 'image/gif', avif: 'image/avif', html: 'text/html', htm: 'text/html',
  css: 'text/css', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', ico: 'image/x-icon' }

let browser: Promise<Browser> | undefined

function chromePath(): string {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const candidates = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium']
  const doopChrome = join(homedir(), '.cache/doop-chrome/chrome')
  if (existsSync(doopChrome)) {
    for (const build of readdirSync(doopChrome).sort().reverse()) candidates.unshift(join(doopChrome, build, 'chrome-linux64/chrome'))
  }
  const found = candidates.find((path) => existsSync(path))
  if (!found) throw new Error('No Chrome found: set CHROME_PATH to a Chrome binary')
  return found
}

/** Render one static HTML file with its sibling assets and measure it at the chosen viewport. */
export async function inspectHtml(file: string, size: { width: number; height: number }, kit?: Kit, screenshot?: string): Promise<Measured> {
  const entry = await realpath(file)
  const root = dirname(entry)
  const origin = 'https://input.design-evals.test'
  const entryUrl = `${origin}/${encodeURIComponent(basename(entry))}`
  const logos = kit ? await Promise.all(kit.logos.map((name) => readFile(join(kit.assetDir, name)))) : []
  const logoUrls = new Set(kit?.logoUrls)
  async function serve(request: HTTPRequest) {
    const url = new URL(request.url())
    const isKit = url.hostname === ASSET_HOST
    if (url.origin !== origin && !isKit) return request.continue()
    const dir = isKit ? kit?.assetDir : root
    if (!dir) return request.respond({ status: 404 })
    try {
      const path = await realpath(join(dir, decodeURIComponent(url.pathname)))
      const type = TYPES[extname(path).slice(1).toLowerCase()]
      if (!type || !path.startsWith((isKit ? await realpath(dir) : root) + sep)) return request.respond({ status: 404 })
      const body = await readFile(path)
      if (!isKit && type.startsWith('image/') && logos.some((logo) => logo.equals(body))) {
        logoUrls.add(url.origin + url.pathname)
      }
      await request.respond({ status: 200, contentType: type, body, headers: {
        'access-control-allow-origin': '*',
        'content-security-policy': "script-src 'none'; object-src 'none'; frame-src 'none'",
      } })
    } catch {
      if (!request.isInterceptResolutionHandled()) await request.respond({ status: 404 })
    }
  }

  browser ??= puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--hide-scrollbars', '--font-render-hinting=none', '--force-color-profile=srgb'],
  })
  const page = await (await browser).newPage()
  try {
    await page.setRequestInterception(true)
    page.on('request', (request) => { void serve(request).catch(() => {}) })
    await page.setViewport({ ...size, deviceScaleFactor: 1 })
    const response = await page.goto(entryUrl, { waitUntil: 'domcontentloaded', timeout: LOAD_TIMEOUT_MS })
    if (!response?.ok()) throw new Error(`Could not render ${file}`)
    await page.waitForNetworkIdle({ timeout: LOAD_TIMEOUT_MS }).catch((error: unknown) => {
      if (!(error instanceof TimeoutError)) throw error
    })
    await page.evaluate(async () => {
      await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 5000))])
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    if (screenshot) await writeFile(screenshot, await page.screenshot({ type: 'png' }))
    return await measure(page, kit, [...logoUrls])
  } finally {
    await page.close()
  }
}

/** Closes the shared browser, so the process can exit. */
export async function closeBrowser(): Promise<void> {
  const open = browser
  browser = undefined
  await (await open)?.close()
}

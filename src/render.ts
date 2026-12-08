import { existsSync, readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { ASSET_HOST } from './kit.ts'

const LOAD_TIMEOUT_MS = 30_000
const TYPES: Record<string, string> = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }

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

/**
 * Opens the HTML at a fixed size, with the kit's files served from `assetDir`, and waits for fonts and two frames.
 * The caller closes the page.
 */
export async function openPage(html: string, size: { width: number; height: number }, assetDir: string): Promise<Page> {
  browser ??= puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--no-sandbox', '--hide-scrollbars', '--font-render-hinting=none', '--force-color-profile=srgb'],
  })
  const page = await (await browser).newPage()
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.hostname !== ASSET_HOST) return void request.continue().catch(() => {})
    const file = /^\/([a-z0-9-]+\.(svg|png|jpg|webp))$/.exec(url.pathname)
    const path = file?.[1] && join(assetDir, file[1])
    if (!path || !existsSync(path)) return void request.respond({ status: 404, body: 'not found' }).catch(() => {})
    void readFile(path)
      .then((body) => request.respond({ status: 200, contentType: TYPES[file?.[2] ?? ''], body, headers: { 'access-control-allow-origin': '*' } }))
      .catch(() => {})
  })
  await page.setViewport({ ...size, deviceScaleFactor: 1 })
  try {
    await page.setContent(html, { waitUntil: 'load', timeout: LOAD_TIMEOUT_MS })
    await page.waitForNetworkIdle({ idleTime: 500, timeout: LOAD_TIMEOUT_MS })
  } catch {
    // A request that never settles still leaves a page to check; the checks see what is missing.
  }
  await page.evaluate(async () => {
    await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 5000))])
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  return page
}

/** Closes the shared browser, so the process can exit. */
export async function closeBrowser(): Promise<void> {
  const open = browser
  browser = undefined
  await (await open)?.close()
}

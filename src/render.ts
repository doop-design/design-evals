import { existsSync, readdirSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { routeAssets } from './assets.ts'
import { sampleBrand, scoreBrand } from './brand.ts'
import { brandChecks, runChecks } from './checks.ts'
import { slopFeatures } from './slop.ts'
import type { EvalCase, RenderResult, Viewport } from './types.ts'
import { viewportsFor } from './types.ts'

/** Tall pages are cut here: past it the judge's image is downscaled into illegibility anyway. */
const MAX_SHOT_HEIGHT = { desktop: 3600, mobile: 2800 } as const
const LOAD_TIMEOUT_MS = 30_000

function chromePath(): string {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const candidates = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium']
  const doopChrome = join(homedir(), '.cache/doop-chrome/chrome')
  if (existsSync(doopChrome)) {
    for (const build of readdirSync(doopChrome).sort().reverse()) candidates.unshift(join(doopChrome, build, 'chrome-linux64/chrome'))
  }
  const found = candidates.find((path) => existsSync(path))
  if (!found) throw new Error('No Chrome found: set CHROME_PATH to a Chrome or Chrome for Testing binary')
  return found
}

export function launchBrowser(): Promise<Browser> {
  return puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--no-sandbox', '--hide-scrollbars', '--font-render-hinting=none', '--force-color-profile=srgb'],
  })
}

export interface OpenedDesign {
  page: Page
  pageErrors: string[]
  failedRequests: string[]
}

/** Loads the HTML at one viewport and waits for network, fonts and two frames. */
export async function openDesign(browser: Browser, html: string, viewport: Viewport, assetDir?: string): Promise<OpenedDesign> {
  const page = await browser.newPage()
  const pageErrors: string[] = []
  const failedRequests: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error instanceof Error ? error.message : String(error)))
  page.on('requestfailed', (request) => failedRequests.push(request.url()))
  page.on('response', (response) => {
    if (response.status() >= 400) failedRequests.push(`${response.status()} ${response.url()}`)
  })
  await routeAssets(page, assetDir)
  await page.setViewport({ width: viewport.width, height: viewport.height, deviceScaleFactor: 1 })
  try {
    await page.setContent(html, { waitUntil: 'load', timeout: LOAD_TIMEOUT_MS })
    await page.waitForNetworkIdle({ idleTime: 500, timeout: LOAD_TIMEOUT_MS })
  } catch {
    // A request that never settles still leaves a page worth judging; the checks report what failed.
  }
  await page.evaluate(async () => {
    await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 5000))])
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  return { page, pageErrors, failedRequests }
}

/**
 * A capture past the viewport draws a pinned `100vh` sidebar as stopping after the first screen, which the judge
 * then blamed on the design. Pinned (fixed or sticky) elements as tall as the viewport are stretched to the page's
 * height for the capture, as a person scrolling would see them, and put back afterwards.
 */
async function screenshot(page: Page, viewport: Viewport, path: string): Promise<void> {
  if (viewport.fixed) {
    await page.screenshot({ path, clip: { x: 0, y: 0, width: viewport.width, height: viewport.height } })
    return
  }
  const fullHeight = await page.evaluate(() => document.documentElement.scrollHeight)
  const cap = viewport.name === 'mobile' ? MAX_SHOT_HEIGHT.mobile : MAX_SHOT_HEIGHT.desktop
  const height = Math.max(viewport.height, Math.min(fullHeight, cap))
  await page.evaluate((pageHeight: number) => {
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      const style = getComputedStyle(el)
      if (style.position !== 'fixed' && style.position !== 'sticky') continue
      const rect = el.getBoundingClientRect()
      if (rect.height < window.innerHeight * 0.9 || rect.top > 1) continue
      el.dataset.evalStyle = el.getAttribute('style') ?? ''
      el.style.setProperty('height', `${pageHeight}px`, 'important')
      el.style.setProperty('max-height', 'none', 'important')
      if (style.position === 'fixed') el.style.setProperty('position', 'absolute', 'important')
      else el.style.setProperty('position', 'relative', 'important')
    }
  }, fullHeight)
  try {
    await page.screenshot({ path, clip: { x: 0, y: 0, width: viewport.width, height }, captureBeyondViewport: true })
  } finally {
    await page.evaluate(() => {
      for (const el of document.querySelectorAll<HTMLElement>('[data-eval-style]')) {
        el.setAttribute('style', el.dataset.evalStyle ?? '')
        delete el.dataset.evalStyle
      }
    })
  }
}

/** Renders `design.html` (or the given HTML) in `dir` at every viewport of its case: screenshots plus checks. */
export async function renderDesign(
  browser: Browser,
  dir: string,
  evalCase: EvalCase,
  options: { html?: string; prefix?: string } = {},
): Promise<RenderResult> {
  const html = options.html ?? (await readFile(join(dir, 'design.html'), 'utf8'))
  const prefix = options.prefix ?? ''
  const result: RenderResult = { shots: [], checks: [] }
  for (const viewport of viewportsFor(evalCase)) {
    const opened = await openDesign(browser, html, viewport, evalCase.kit?.assetDir)
    try {
      const shot = `${prefix}${viewport.name}.png`
      await screenshot(opened.page, viewport, join(dir, shot))
      result.shots.push(shot)
      result.checks.push(...(await runChecks(opened, viewport, evalCase)))
      result.slop ??= await slopFeatures(opened.page)
      if (evalCase.kit) {
        const metrics = scoreBrand(await sampleBrand(opened.page, evalCase.kit.logoUrls), evalCase.kit)
        result.checks.push(...brandChecks(viewport, metrics))
        result.brand ??= metrics
      }
      result.perturbed ??= await opened.page.evaluate(() => document.documentElement.getAttribute('data-eval-perturbed'))
    } finally {
      await opened.page.close()
    }
  }
  await writeFile(join(dir, `${prefix}checks.json`), JSON.stringify(result, null, 2))
  return result
}

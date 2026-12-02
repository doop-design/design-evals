import { getIconData, iconToHTML, iconToSVG, replaceIDs } from '@iconify/utils'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { HTTPRequest, Page } from 'puppeteer-core'
import { BRAND_ASSET_HOST } from './brand.ts'

/**
 * Every render's outside requests go through here, for two reasons. Iconify rate-limits a machine that loads
 * hundreds of icons (HTTP 429), which made designs look broken through no fault of the model; its icons are now
 * drawn from the icon sets installed locally. And everything else (photos, fonts) is cached on disk, so a design
 * renders the same way every time and a re-render costs no network.
 */

const CACHE_DIR = '.cache/assets'
const MAX_IN_FLIGHT = 6
const RETRIES = 5

type IconSet = Parameters<typeof getIconData>[0]
const require = createRequire(import.meta.url)
const iconSets = new Map<string, IconSet | null>()

function iconSet(prefix: string): IconSet | null {
  if (!iconSets.has(prefix)) {
    try {
      iconSets.set(prefix, JSON.parse(readFileSync(require.resolve(`@iconify-json/${prefix}/icons.json`), 'utf8')) as IconSet)
    } catch {
      iconSets.set(prefix, null)
    }
  }
  return iconSets.get(prefix) ?? null
}

/** An `api.iconify.design/<set>/<name>.svg` URL answered as the API would, from the installed set. */
export function localIcon(url: URL): string | null {
  const match = /^\/([a-z0-9-]+)(?:\/|:)([a-z0-9-]+)\.svg$/.exec(url.pathname)
  if (!match?.[1] || !match[2]) return null
  const set = iconSet(match[1])
  const data = set && getIconData(set, match[2])
  if (!data) return null
  const size: { width?: string; height?: string } = {}
  for (const side of ['width', 'height'] as const) {
    const value = url.searchParams.get(side)
    if (value) size[side] = value
  }
  const rendered = iconToSVG(data, size)
  const color = url.searchParams.get('color')
  const body = color ? rendered.body.replaceAll('currentColor', color) : rendered.body
  return iconToHTML(replaceIDs(body), rendered.attributes)
}

interface Cached {
  status: number
  contentType: string
  body: Buffer
}

let inFlight = 0
const waiting: (() => void)[] = []
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise<void>((resolve) => waiting.push(resolve))
  inFlight++
  try {
    return await work()
  } finally {
    inFlight--
    waiting.shift()?.()
  }
}

const pending = new Map<string, Promise<Cached>>()

/** A GET through the disk cache; rate limits and server errors are retried with backoff and never cached. */
function cachedFetch(url: string, headers: Record<string, string>): Promise<Cached> {
  const key = createHash('sha256').update(url).digest('hex')
  const existing = pending.get(key)
  if (existing) return existing
  const work = (async (): Promise<Cached> => {
    const bodyPath = join(CACHE_DIR, key)
    const metaPath = `${bodyPath}.json`
    if (existsSync(metaPath) && existsSync(bodyPath)) {
      const meta = JSON.parse(await readFile(metaPath, 'utf8')) as { status: number; contentType: string }
      return { ...meta, body: await readFile(bodyPath) }
    }
    for (let attempt = 0; ; attempt++) {
      const response = await slot(() => fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(20_000) }))
      const retryable = response.status === 429 || response.status >= 500
      if (retryable && attempt < RETRIES) {
        const after = Number(response.headers.get('retry-after'))
        await new Promise((resolve) => setTimeout(resolve, (after > 0 ? after : 2 ** attempt) * 1000))
        continue
      }
      const result: Cached = {
        status: response.status,
        contentType: response.headers.get('content-type') ?? 'application/octet-stream',
        body: Buffer.from(await response.arrayBuffer()),
      }
      if (!retryable) {
        await mkdir(CACHE_DIR, { recursive: true })
        await writeFile(bodyPath, result.body)
        await writeFile(metaPath, JSON.stringify({ status: result.status, contentType: result.contentType }))
      }
      return result
    }
  })()
  pending.set(key, work)
  void work.finally(() => pending.delete(key)).catch(() => {})
  return work
}

const TYPES: Record<string, string> = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }

async function answer(request: HTTPRequest, assetDir?: string): Promise<void> {
  const url = request.url()
  if (!/^https?:/.test(url) || request.method() !== 'GET') return request.continue()
  const parsed = new URL(url)
  if (parsed.hostname === BRAND_ASSET_HOST) {
    // The suite's brand assets. A path that is not a plain <brand>/<file> is a 404, as is a missing file.
    const path = /^\/([a-z0-9-]+\/[a-z0-9-]+\.(svg|png|jpg|webp))$/.exec(parsed.pathname)
    const file = path?.[1] && assetDir ? join(assetDir, path[1]) : null
    if (!file || !existsSync(file)) return request.respond({ status: 404, body: 'not found' })
    return request.respond({ status: 200, contentType: TYPES[path?.[2] ?? ''] ?? 'application/octet-stream', body: await readFile(file), headers: { 'access-control-allow-origin': '*' } })
  }
  if (parsed.hostname === 'api.iconify.design') {
    const svg = localIcon(parsed)
    if (svg) {
      return request.respond({ status: 200, contentType: 'image/svg+xml', body: svg, headers: { 'access-control-allow-origin': '*' } })
    }
  }
  try {
    const cached = await cachedFetch(url, { 'user-agent': request.headers()['user-agent'] ?? 'design-evals' })
    await request.respond({
      status: cached.status,
      contentType: cached.contentType,
      body: cached.body,
      headers: { 'access-control-allow-origin': '*' },
    })
  } catch {
    await request.abort('failed')
  }
}

export async function routeAssets(page: Page, assetDir?: string): Promise<void> {
  await page.setRequestInterception(true)
  page.on('request', (request) => {
    answer(request, assetDir).catch(() => {})
  })
}

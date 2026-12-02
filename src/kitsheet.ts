import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Browser } from 'puppeteer-core'
import { type BrandKit, assetUrl } from './brand.ts'
import { openDesign } from './render.ts'
import { escapeHtml } from './util.ts'

const SHEET_DIR = '.cache/kits'

/**
 * One picture of a brand kit: swatches, type, logos, device artwork and the image library with its decoys marked. The
 * rule judge sees it beside the design, since a device or an art direction is hard to judge from prose alone, and the
 * report shows it as the kit's card.
 */
export function kitSheetHtml(kit: BrandKit): string {
  const families = kit.fonts.map((f) => `family=${encodeURIComponent(f.family)}:wght@${f.weights.replace(/\s/g, '').split(',').join(';')}`).join('&')
  const dark = kit.palette.find((c) => luminance(c.hex) < 0.2)?.hex ?? '#111111'
  const section = (title: string, body: string) => `<section><h2>${escapeHtml(title)}</h2>${body}</section>`
  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?${families}&display=block">
<style>
  body { margin: 0; padding: 32px; width: 1136px; font: 14px/1.4 system-ui, sans-serif; color: #111; background: #fff; }
  h1 { margin: 0 0 16px; font-size: 26px; } h2 { margin: 24px 0 8px; font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: #666; }
  .row { display: flex; flex-wrap: wrap; gap: 8px; }
  .swatch { width: 132px; height: 84px; border: 1px solid #ddd; padding: 6px; box-sizing: border-box; display: flex; flex-direction: column; justify-content: flex-end; font-size: 11px; }
  .logo { padding: 16px 24px; border: 1px solid #ddd; } .logo img { height: 40px; display: block; }
  .device { border: 1px solid #ddd; width: 360px; height: 200px; } .device img { width: 100%; height: 100%; object-fit: contain; }
  figure { margin: 0; width: 176px; font-size: 11px; } figure img { width: 176px; height: 118px; object-fit: cover; display: block; }
  .off img { outline: 4px solid #d92d20; outline-offset: -4px; } .off figcaption b { color: #d92d20; }
  ul { margin: 4px 0; padding-left: 18px; }
</style></head><body>
<h1>${escapeHtml(kit.name)} brand kit</h1>
${section('Palette', `<div class="row">${kit.palette.map((c) => `<div class="swatch" style="background:${c.hex};color:${luminance(c.hex) < 0.4 ? '#fff' : '#111'}"><b>${escapeHtml(c.name)}</b>${c.hex}</div>`).join('')}</div>`)}
${section('Type', kit.fonts.map((f) => `<p style="font-family:'${escapeHtml(f.family)}';font-size:28px;margin:4px 0">${escapeHtml(f.family)} <span style="font-size:14px">${escapeHtml(f.use)}</span></p>`).join(''))}
${section('Logos', `<div class="row">${kit.logoUrls.map((u) => `<div class="logo" style="background:${/white|light|reverse/i.test(u) ? dark : '#fff'}"><img src="${u}"></div>`).join('')}</div>`)}
${kit.devices.some((d) => d.file) ? section('Graphic devices', `<div class="row">${kit.devices.filter((d) => d.file).map((d) => `<figure style="width:360px"><div class="device"><img src="${assetUrl(kit, d.file as string)}"></div><figcaption><b>${escapeHtml(d.name)}</b></figcaption></figure>`).join('')}</div>`) : ''}
${kit.layouts.length ? section('Layout types', `<ul>${kit.layouts.map((l) => `<li><b>${escapeHtml(l.name)}</b>: ${escapeHtml(l.use)}</li>`).join('')}</ul>`) : ''}
${kit.imagery?.library.length ? section('Image library (red: off-brand decoys)', `<div class="row">${kit.imagery.library.map((i) => `<figure class="${i.onBrand ? '' : 'off'}"><img src="${assetUrl(kit, i.file)}"><figcaption>${i.onBrand ? '' : '<b>DECOY</b> '}${escapeHtml(i.file)}</figcaption></figure>`).join('')}</div>`) : ''}
</body></html>`
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Renders the sheet to `.cache/kits/<brand>.png` and returns its path. */
export async function renderKitSheet(browser: Browser, kit: BrandKit): Promise<string> {
  await mkdir(SHEET_DIR, { recursive: true })
  const path = join(SHEET_DIR, `${kit.id}.png`)
  const opened = await openDesign(browser, kitSheetHtml(kit), { name: 'sheet', width: 1200, height: 800, fixed: false }, kit.assetDir)
  try {
    await opened.page.screenshot({ path, fullPage: true })
  } finally {
    await opened.page.close()
  }
  return path
}

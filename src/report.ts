import { relative } from 'node:path'
import type { CheckResult } from './types.ts'
import { escapeHtml } from './util.ts'

const STYLE = `
  body { font: 14px/1.5 system-ui, sans-serif; margin: 32px; color: #111; background: #fafafa; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 32px 0 8px; }
  .summary { background: #fff; border: 1px solid #e5e5e5; border-radius: 10px; padding: 16px 20px; }
  .summary b { font-variant-numeric: tabular-nums; }
  table { border-collapse: collapse; width: 100%; background: #fff; }
  th, td { border-bottom: 1px solid #eee; padding: 8px; text-align: left; vertical-align: top; }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; background: #fff; border: 1px solid #e5e5e5; border-radius: 10px; padding: 16px; margin: 12px 0; }
  .row h3 { grid-column: 1 / -1; margin: 0; font-size: 14px; }
  .shots { display: flex; gap: 8px; align-items: flex-start; }
  .shots img { max-width: 100%; max-height: 520px; border: 1px solid #ddd; border-radius: 4px; }
  .win { color: #0a7d32; font-weight: 600; } .loss { color: #b42318; } .tie { color: #777; }
  .fail { color: #b42318; } details { grid-column: 1 / -1; color: #444; } pre { white-space: pre-wrap; }
`

export function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`
}

export function shotsHtml(reportDir: string, dir: string, shots: string[]): string {
  return `<div class="shots">${shots
    .map((shot) => `<a href="${escapeHtml(relative(reportDir, `${dir}/${shot}`))}"><img loading="lazy" src="${escapeHtml(relative(reportDir, `${dir}/${shot}`))}"></a>`)
    .join('')}</div>`
}

export function failuresHtml(checks: CheckResult[]): string {
  const failed = checks.filter((c) => !c.pass)
  if (failed.length === 0) return '<p>All checks pass</p>'
  return `<ul>${failed.map((c) => `<li class="fail"><b>${escapeHtml(c.id)}</b>: ${escapeHtml(c.detail)}</li>`).join('')}</ul>`
}

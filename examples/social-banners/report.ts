import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Score } from '../../src/checks.ts'
import { checkPassRate, passRate, type Row, type Run } from './results.ts'

const css = await readFile(new URL('./report.css', import.meta.url), 'utf8')
async function svgImage(path: string) {
  const svg = await readFile(new URL(path, import.meta.url))
  return `data:image/svg+xml;base64,${svg.toString('base64')}`
}
const [doop, claude, openai] = await Promise.all([
  svgImage('../../brand-kits/doop/assets/mark-white.svg'),
  svgImage('./report-assets/claude.svg'),
  svgImage('./report-assets/openai.svg'),
])

const esc = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const pct = (passed: number, total: number) => total ? Math.round(100 * passed / total) : 0
const checkLabels: Record<string, string> = {
  'brand-colors': 'Colors', 'brand-fonts': 'Fonts', 'brand-logo': 'Logo', fits: 'Fits',
  'text-overlap': 'Overlap', 'type-scale': 'Type scale', 'min-text-size': 'Text size', 'brand-rules': 'Brand rules',
}
const displayCheck = (id: string) => esc(checkLabels[id] ?? id)
const knownModels: Record<string, string> = {
  'claude-opus-5-5': 'Claude Opus 5.5', 'claude-sonnet-5-5': 'Claude Sonnet 5.5', 'gpt-6.2-astra': 'GPT-6.2 Astra',
}

function identity(model: string, note?: string): string {
  const id = model.replace(/ \(name only\)$/, '')
  const name = (knownModels[id] ?? id) + model.slice(id.length)
  const provider = id.startsWith('claude-') ? 'Anthropic' : id.startsWith('gpt-') ? 'OpenAI' : ''
  const logo = provider === 'Anthropic' ? claude : provider === 'OpenAI' ? openai : undefined
  return `<span class="identity"><span class="provider">${logo ? `<img src="${logo}" alt="">` : esc(name.charAt(0).toUpperCase())}</span>
    <span><span class="name">${esc(name)}</span><small>${[provider, note].filter(Boolean).map((s) => esc(s!)).join(' · ')}</small></span></span>`
}

function mark(score?: Score): string {
  const state = score ? (score.pass ? 'pass' : 'fail') : 'neutral'
  const label = score ? `${score.pass ? 'Passed' : 'Failed'} · ${score.reason}` : 'No score'
  const path = score ? (score.pass ? 'M3.5 8l3 3L12.5 5' : 'M5 5l6 6m0-6-6 6') : 'M4 8h8'
  return `<span class="mark ${state}" role="img" aria-label="${esc(label)}" title="${esc(label)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`
}

function topbar(brand: string, date: string, action: string): string {
  return `<header class="topbar"><nav class="crumbs" aria-label="Breadcrumb"><span class="emblem"><img src="${doop}" alt=""></span>
    <a href="#overview"><b>Evals</b></a><i>/</i><a href="#overview">${esc(brand)}</a><i>/</i><a href="#overview">${esc(date)}</a>
    </nav>${action}</header>`
}

function rankings(run: Run): string {
  const line = run.gate && run.gate.minPassRate * 100
  const rows = run.models.map((model) => {
    const rate = checkPassRate(run, model) * 100
    const below = line !== undefined && rate < line
    const breakdown = ['all', ...run.checks].map((check) => {
      const { passed, total } = passRate(run, model, check)
      return `<span>${check === 'all' ? 'Every check' : displayCheck(check)} · ${passed}/${total}</span>`
    }).join('')
    return `<details><summary class="model-row">${identity(model)}<span class="track"><b class="${below ? '' : 'above'}" style="width:${rate}%"></b>${line === undefined ? '' : `<i style="left:${line}%"></i>`}</span>
      <span class="rate ${below ? 'below' : ''}">${Number(rate.toFixed(1))}%</span></summary><div class="breakdown">${breakdown}</div></details>`
  }).join('')
  return `<section class="rankings card" aria-label="Model pass rates"><div class="rank-head cap"><span>Model</span><span>Checks passed${line === undefined ? '' : ` · line at ${line}%`}</span></div>${rows}</section>`
}

const countPassed = (row: Row) => row.error ? 0 : row.scores.filter((s) => s.pass).length

function results(run: Run, ad: Run['ads'][number]): string {
  const rows = run.rows.map((row, index) => ({ row, index })).filter(({ row }) => row.ad === ad.key)
  rows.sort((a, b) => countPassed(b.row) - countPassed(a.row) || run.models.indexOf(a.row.model) - run.models.indexOf(b.row.model) || a.row.try - b.row.try)
  const repeated = new Set(rows.map(({row}) => row.model)).size < rows.length
  const body = rows.map(({ row, index }) => {
    const link = `#result-${index + 1}`
    const shot = row.png ? `<img class="thumb" src="./${esc(row.png)}" alt="View ${esc(row.model)} result">` : 'Details'
    const checks = run.checks.map((id) => `<td>${mark(row.scores.find((s) => s.check === id))}</td>`).join('')
    return `<tr><td><a class="model-link" href="${link}">${identity(row.model, repeated ? `Try ${row.try}` : undefined)}</a></td>
      <td><a class="thumb-link" href="${link}">${shot}</a></td>${checks}<td class="total">${row.error ? 'Error' : `${countPassed(row)}/${run.checks.length}`}</td></tr>`
  }).join('')
  const heading = run.ads.length === 1 ? 'Results' : `${esc(ad.brand)} · ${esc(ad.id)}`
  return `<section class="results"><h2>${heading}</h2><p class="brief">“${esc(ad.message)}”</p><div class="card">${rows.length
    ? `<table aria-label="${esc(ad.key)} results"><thead><tr><th>Model</th><th>Result</th>${run.checks.map((c) => `<th>${displayCheck(c)}</th>`).join('')}<th>Score</th></tr></thead><tbody>${body}</tbody></table>`
    : '<p class="empty">Waiting for results…</p>'}</div></section>`
}

function resultDetail(run: Run, row: Row, index: number, brand: string, date: string): string {
  const ad = run.ads.find((a) => a.key === row.ad)
  const download = row.png ? `<a class="button" href="./${esc(row.png)}" download>Download image</a>` : '<a class="button" href="#overview">Overview</a>'
  const issues = row.scores.filter((s) => !s.pass)
  const passes = row.scores.filter((s) => s.pass)
  const verdicts = row.scores.flatMap((s) => s.verdicts ?? [])
  const shot = row.png ? `<a href="./${esc(row.png)}"><img src="./${esc(row.png)}" alt="${esc(row.model)} design for ${esc(row.ad)}"></a>` : '<p>Preview unavailable</p>'
  const meetsThreshold = !row.error && run.gate && passes.length >= run.checks.length * run.gate.minPassRate
  const badgeTone = row.error ? 'fail' : run.gate ? (meetsThreshold ? 'pass' : 'fail') : 'neutral'
  return `<div id="result-${index + 1}" class="result-view">${topbar(brand, date, download)}
  <main><div class="heading"><h1>${identity(row.model)}</h1><span class="badge ${badgeTone}">${row.error ? 'Run error' : `${passes.length} of ${run.checks.length} checks passed`}</span></div>
  <section class="prompt card"><span class="cap">Prompt</span>
  <p>${ad ? `A square 1080×1080 social ad for ${esc(ad.brand)}. Message: ${esc(ad.message)}. Include the logo and the call to action “${esc(ad.cta)}”.` : esc(row.ad)}</p>
  <div class="prompt-links"><small>Try ${row.try} · ${row.seconds}s</small>${row.html ? `<a href="./${esc(row.html)}" download>HTML</a>` : ''}<a href="#overview">Run overview</a></div></section>
  <div class="detail-grid"><div class="preview card">${shot}</div><div class="evidence card">
  ${row.error || issues.length ? `<section><h3>What went wrong</h3>${row.error ? `<p>${esc(row.error)}</p>` : ''}${issues.map((s) => `<div class="issue">${mark(s)}<div><strong>${displayCheck(s.check)}</strong><p>${esc(s.reason)}</p></div></div>`).join('')}</section>` : ''}
  ${passes.length ? `<section><h3>What went right</h3><div class="pass-list">${passes.map((s) => `<span class="pass-item">${mark(s)}${displayCheck(s.check)}</span>`).join('')}</div></section>` : ''}
  ${verdicts.length ? `<section><details><summary>Judge evidence · ${verdicts.length} rules</summary><small>${esc(run.judge)}</small>${verdicts.map((v) => `<p class="rule-note"><strong>${esc(v.verdict)} · ${esc(v.rule)}</strong><br>${esc(v.evidence)}</p>`).join('')}</details></section>` : ''}
  </div></div></main></div>`
}

export function renderReport(run: Run): string {
  const brands = [...new Set(run.ads.map((ad) => ad.brand))]
  const brand = brands.join(' & ') || 'Design evals'
  const date = new Date(run.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const badge = run.gate ? `<span class="badge ${run.gate.pass ? 'pass' : 'fail'}" title="${esc(run.gate.failures.join('\n'))}">Gate ${run.gate.pass ? 'passed' : 'failed'}</span>` : '<span class="badge">Running</span>'
  const metadata = [`${brand} brand ${brands.length === 1 ? 'kit' : 'kits'}`, date, `${run.models.length} model${run.models.length === 1 ? '' : 's'}`, `${run.ads.length} brief${run.ads.length === 1 ? '' : 's'}`]
  if (run.gate) metadata.push(`pass at ${run.gate.minPassRate * 100}% of checks`)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(brand)} · Social banners · ${esc(run.id)}</title>${run.finishedAt ? '' : '<meta http-equiv="refresh" content="20">'}<style>${css}</style></head><body>
  <div id="overview" class="overview">${topbar(brand, date, '<a class="button" href="results.json" download>Run data</a>')}
  <main><div class="heading"><div><h1>${esc(brand)} - Social banners</h1><p class="meta">${esc(metadata.join(' · '))}</p></div>${badge}</div>
  ${rankings(run)}${run.ads.map((ad) => results(run, ad)).join('')}</main></div>
  ${run.rows.map((row, index) => resultDetail(run, row, index, brand, date)).join('')}</body></html>`
}

/** The summary as Markdown: the gate, then each model's pass rate per check. */
export function markdownSummary(run: Run): string {
  const checks = ['all', ...run.checks]
  const rate = (model: string, check: string) => {
    const { passed, total } = passRate(run, model, check)
    return `${passed}/${total}`
  }
  const gateLine = !run.gate ? '' : run.gate.pass ? '**Gate passed.**' : `**Gate failed:**\n${run.gate.failures.map((f) => `- ${f}`).join('\n')}`
  return `## Banner eval ${run.id}

${gateLine}

| model | checks passed | ${checks.map((c) => (c === 'all' ? 'every check' : c)).join(' | ')} |
|---|---|${checks.map(() => '---').join('|')}|
${run.models.map((m) => `| ${m} | ${Math.round(checkPassRate(run, m) * 100)}% | ${checks.map((c) => rate(m, c)).join(' | ')} |`).join('\n')}

The report with every banner is in the run's artifact: \`${run.id}/report.html\`.
`
}

export async function writeReport(dir: string, run: Run): Promise<void> {
  await writeFile(join(dir, 'report.html'), renderReport(run))
}

if (import.meta.main) {
  const dir = process.argv[2]
  if (!dir) throw new Error('usage: bun run report runs/<id>')
  await writeReport(dir, JSON.parse(await readFile(join(dir, 'results.json'), 'utf8')) as Run)
  console.log(join(dir, 'report.html'))
}

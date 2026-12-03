import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Score, Verdict } from './checks.ts'
import { checkPassRate, passRate, type Row, type Run } from './results.ts'

/**
 * The report: one static HTML page beside `results.json`, drawn from it alone. A summary of every model's pass rate
 * per check, then every ad with its banners side by side, each with its checks and the judge's verdicts.
 *
 *   node src/report.ts runs/<id>    redraws a run's report
 */

const esc = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const pct = (passed: number, total: number) => (total ? Math.round((passed / total) * 100) : 0)

/** Red to green through amber, as a soft tint. */
function tint(share: number): string {
  const hue = Math.round(share * 130)
  return `hsl(${hue} 70% 94%)`
}

function summary(run: Run): string {
  const checks = ['all', ...run.checks]
  const head = checks.map((c) => `<th>${c === 'all' ? 'every check' : esc(c)}</th>`).join('')
  const rows = run.models
    .map((model) => {
      const cells = checks
        .map((check) => {
          const { passed, total } = passRate(run, model, check)
          const share = total ? passed / total : 0
          return `<td style="background:${tint(share)}"${check === 'all' ? ' class="all"' : ''}><b>${pct(passed, total)}%</b><span>${passed}/${total}</span></td>`
        })
        .join('')
      return `<tr><th class="model">${esc(model)}</th>${cells}</tr>`
    })
    .join('')
  return `<table class="summary"><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table>`
}

function chip(score: Score): string {
  return `<li class="chip ${score.pass ? 'pass' : 'fail'}" title="${esc(score.reason)}">${esc(score.check)}</li>`
}

function judgeDetail(score: Score | undefined): string {
  if (!score?.verdicts) return ''
  const item = (v: Verdict) =>
    `<li class="v-${v.verdict}"><span class="verdict">${v.verdict.replace('-', ' ')}</span><p>${esc(v.rule)}</p>${v.evidence ? `<p class="evidence">${esc(v.evidence)}</p>` : ''}</li>`
  const of = (...kinds: Verdict['verdict'][]) => score.verdicts?.filter((v) => kinds.includes(v.verdict)) ?? []
  const open = of('breaks', 'unclear')
  const rest = of('follows', 'not-applicable')
  return `<details${open.length ? ' open' : ''}><summary>Judge: ${esc(score.reason)}</summary>
${open.length ? `<ul class="verdicts">${open.map(item).join('')}</ul>` : ''}
${rest.length ? `<details class="rest"><summary>${rest.length} followed or not applicable</summary><ul class="verdicts">${rest.map(item).join('')}</ul></details>` : ''}
</details>`
}

function card(row: Row): string {
  const title = `<header><b>${esc(row.model)}</b><span>try ${row.try} · ${row.seconds}s</span></header>`
  if (row.error) return `<article class="card error">${title}<div class="shot missing">No banner</div><p class="reason">${esc(row.error)}</p></article>`
  const passed = row.scores.filter((s) => s.pass).length
  const failed = row.scores.filter((s) => !s.pass && s.check !== 'brand-rules')
  const judged = row.scores.find((s) => s.check === 'brand-rules')
  return `<article class="card">${title}
<a class="shot" href="${esc(row.png ?? '')}" target="_blank"><img src="${esc(row.png ?? '')}" loading="lazy" alt="${esc(`${row.model} banner`)}"></a>
<div class="tally ${passed === row.scores.length ? 'pass' : 'fail'}">${passed}/${row.scores.length} checks</div>
<ul class="chips">${row.scores.map(chip).join('')}</ul>
${failed.map((s) => `<p class="reason"><b>${esc(s.check)}</b> ${esc(s.reason)}</p>`).join('')}
${judgeDetail(judged)}
</article>`
}

function adSection(run: Run, ad: Run['ads'][number]): string {
  const rows = run.rows
    .filter((r) => r.ad === ad.key)
    .sort((a, b) => run.models.indexOf(a.model) - run.models.indexOf(b.model) || a.try - b.try)
  return `<section>
<h2>${esc(ad.brand)} <span>${esc(ad.id)}</span></h2>
<p class="brief">“${esc(ad.message)}” · <b>${esc(ad.cta)}</b></p>
<div class="grid">${rows.length ? rows.map(card).join('') : '<p class="waiting">Waiting for banners…</p>'}</div>
</section>`
}

function gateBanner(run: Run): string {
  if (!run.gate) return ''
  if (run.gate.pass) return `<p class="gate pass">Gate passed: every model given the kit passed at least ${Math.round(run.gate.minPassRate * 100)}% of its checks${run.baselines.length ? ' and beat the baseline' : ''}.</p>`
  return `<div class="gate fail"><b>Gate failed</b><ul>${run.gate.failures.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div>`
}

export function renderReport(run: Run): string {
  const minutes = run.finishedAt ? Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 60000) : null
  const status = run.finishedAt ? `${run.rows.length} banners in ${minutes} min` : `running: ${run.rows.length} banners so far`
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Banner eval ${esc(run.id)}</title>
${run.finishedAt ? '' : '<meta http-equiv="refresh" content="20">'}
<style>
*{box-sizing:border-box}
body{margin:0;background:#f5f5f5;color:#111;font:14px/1.45 Inter,ui-sans-serif,system-ui,-apple-system,sans-serif}
main{max-width:1600px;margin:0 auto;padding:40px 32px 80px}
h1{font-size:26px;font-weight:500;letter-spacing:-.01em;margin:0}
.meta{color:#5f5e5b;margin:6px 0 28px}
.panel{background:#fff;border-radius:14px;box-shadow:0 0 0 1px rgba(0,0,0,.06),0 1px 3px rgba(0,0,0,.04);padding:20px;overflow-x:auto}
.summary{border-collapse:separate;border-spacing:3px;width:100%}
.summary th{font-weight:500;color:#5f5e5b;font-size:12px;text-align:center;padding:4px 6px;white-space:nowrap}
.summary th.model{text-align:left;color:#111;font-size:13px;padding-right:16px}
.summary td{text-align:center;border-radius:8px;padding:8px 6px;min-width:84px}
.summary td b{display:block;font-weight:600;font-size:15px}
.summary td span{color:#5f5e5b;font-size:11px}
.summary td.all{box-shadow:inset 0 0 0 1.5px rgba(0,0,0,.12)}
.note{color:#9c9b99;font-size:12px;margin:10px 2px 0}
section{margin-top:48px}
h2{font-size:20px;font-weight:500;margin:0}
h2 span{color:#9c9b99;font-weight:400}
.brief{color:#5f5e5b;margin:4px 0 16px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px}
.card{background:#fff;border-radius:14px;box-shadow:0 0 0 1px rgba(0,0,0,.06),0 1px 3px rgba(0,0,0,.04);padding:12px;display:flex;flex-direction:column;gap:10px}
.card header{display:flex;justify-content:space-between;align-items:baseline;gap:8px;padding:0 2px}
.card header b{font-weight:600;font-size:13px}
.card header span{color:#9c9b99;font-size:12px;white-space:nowrap}
.shot{display:block;aspect-ratio:1;border-radius:8px;overflow:hidden;background:#ebebeb}
.shot img{width:100%;height:100%;object-fit:cover;display:block}
.shot.missing{display:grid;place-items:center;color:#9c9b99}
.tally{font-weight:600;font-size:13px;padding:0 2px}
.tally.pass{color:#0e7a52}.tally.fail{color:#c0392b}
.chips{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:4px}
.chip{font-size:11px;padding:2px 8px;border-radius:999px;cursor:default}
.chip.pass{background:#e6f5ee;color:#0e7a52}
.chip.fail{background:#fdecea;color:#b3261e;font-weight:500}
.reason{margin:0;font-size:12px;color:#5f5e5b;padding:0 2px}
.reason b{color:#b3261e;font-weight:500}
details{font-size:12px;padding:0 2px}
summary{cursor:pointer;color:#5f5e5b}
.rest{margin-top:8px}
.verdicts{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:8px}
.verdicts li{border-left:3px solid #dcdcdc;padding-left:8px}
.verdicts p{margin:0}
.verdict{font-size:10px;text-transform:uppercase;letter-spacing:.04em;font-weight:600;color:#9c9b99}
.v-breaks{border-color:#e8432e!important}.v-breaks .verdict{color:#e8432e}
.v-follows{border-color:#0e9f6e!important}.v-follows .verdict{color:#0e9f6e}
.evidence{color:#5f5e5b}
.waiting{color:#9c9b99}
.gate{border-radius:10px;padding:10px 14px;margin:-12px 0 24px;font-size:13px}
.gate.pass{background:#e6f5ee;color:#0e7a52}
.gate.fail{background:#fdecea;color:#b3261e}
.gate ul{margin:4px 0 0;padding-left:18px}
</style></head><body><main>
<h1>Banner eval</h1>
<p class="meta">${esc(run.id)} · ${status} · judge ${esc(run.judge)}</p>
${gateBanner(run)}
<div class="panel">${summary(run)}
<p class="note">Share of each model's banners that passed. Hover a chip for its measurement; open "Judge" for every rule's verdict.</p></div>
${run.ads.map((ad) => adSection(run, ad)).join('\n')}
</main></body></html>
`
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
  if (!dir) throw new Error('usage: node src/report.ts runs/<id>')
  await writeReport(dir, JSON.parse(await readFile(join(dir, 'results.json'), 'utf8')) as Run)
  console.log(join(dir, 'report.html'))
}

import { readFileSync } from 'node:fs'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { parse } from 'yaml'
import { z } from 'zod'
import { type KitMode, makeBanner } from './banner.ts'
import { CHECK_NAMES, deterministicChecks, judge } from './checks.ts'
import { kitAt } from './kit.ts'
import { closeBrowser } from './render.ts'
import { markdownSummary, writeReport } from './report.ts'
import { gate, passRate, type Row, type Run } from './results.ts'

/**
 * Runs the eval: every model makes every ad `repeat` times, each banner is checked, and the results and the report
 * are written to `runs/<id>/` as they come in.
 *
 *   node src/run.ts [--only <text>]... [--repeat <n>]
 *
 * `--only` keeps the banners whose model label or ad key contains the text (several must all match). Exits 1 when
 * the gate in `evals.yaml` fails.
 */

const Config = z.object({
  repeat: z.number().int().min(1),
  concurrency: z.number().int().min(1),
  judge: z.string(),
  gate: z.object({ minPassRate: z.number().min(0).max(1) }),
  models: z.array(z.object({ model: z.string(), kit: z.enum(['full', 'name-only']).default('full') })).min(1),
  ads: z.array(z.object({ kit: z.string(), id: z.string(), message: z.string(), cta: z.string() })).min(1),
})

const { values: args } = parseArgs({ options: { only: { type: 'string', multiple: true }, repeat: { type: 'string' } } })
const config = Config.parse(parse(readFileSync('evals.yaml', 'utf8')))
const repeat = args.repeat ? Number(args.repeat) : config.repeat
const judgeModel = process.env.JUDGE_MODEL ?? config.judge

const label = (m: { model: string; kit: KitMode }) => `${m.model.split(':').pop()}${m.kit === 'name-only' ? ' (name only)' : ''}`
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

const ads = config.ads.map((ad) => ({ ...ad, key: `${basename(ad.kit)}/${ad.id}`, brand: kitAt(ad.kit).name }))
const jobs = ads.flatMap((ad) =>
  config.models.flatMap((model) => Array.from({ length: repeat }, (_, i) => ({ ad, model, label: label(model), try: i + 1 }))),
).filter((job) => (args.only ?? []).every((text) => `${job.label} ${job.ad.key}`.includes(text)))
if (!jobs.length) throw new Error('no banners to make: --only matched nothing')

const id = new Date().toISOString().slice(0, 19).replace(/:/g, '-')
const dir = join('runs', id)
await mkdir(dir, { recursive: true })
const run: Run = {
  id,
  startedAt: new Date().toISOString(),
  judge: judgeModel,
  models: [...new Set(jobs.map((j) => j.label))],
  ads: ads.filter((ad) => jobs.some((j) => j.ad === ad)),
  checks: CHECK_NAMES,
  baselines: [...new Set(jobs.filter((j) => j.model.kit === 'name-only').map((j) => j.label))],
  rows: [],
}

async function save(): Promise<void> {
  await writeFile(join(dir, 'results.json'), `${JSON.stringify(run, null, 2)}\n`)
  await writeReport(dir, run)
}

async function make(job: (typeof jobs)[number]): Promise<Row> {
  const started = Date.now()
  const row: Row = { ad: job.ad.key, model: job.label, try: job.try, scores: [], seconds: 0 }
  try {
    const kit = kitAt(job.ad.kit)
    const banner = await makeBanner(job.model.model, job.model.kit, kit, job.ad, join(dir, slug(job.ad.key), `${slug(job.label)}-${job.try}`))
    row.png = relative(dir, banner.pngPath)
    row.html = relative(dir, banner.htmlPath)
    row.scores = deterministicChecks(banner.measured)
    row.scores.push(await judge(judgeModel, kit, banner.pngPath).catch((error: unknown) => ({ check: 'brand-rules', pass: false, score: 0, reason: `judge failed: ${message(error)}` })))
  } catch (error) {
    row.error = message(error)
  }
  row.seconds = Math.round((Date.now() - started) / 1000)
  return row
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

console.log(`${jobs.length} banners → ${dir}/report.html`)
let next = 0
await Promise.all(
  Array.from({ length: Math.min(config.concurrency, jobs.length) }, async () => {
    for (let job = jobs[next++]; job; job = jobs[next++]) {
      const row = await make(job)
      run.rows.push(row)
      const passed = row.scores.filter((s) => s.pass).length
      console.log(`${row.error ? '✗' : '✓'} ${row.ad} · ${row.model} #${row.try}  ${row.error ?? `${passed}/${row.scores.length} checks`}  (${row.seconds}s)  [${run.rows.length}/${jobs.length}]`)
      await save()
    }
  }),
)
run.finishedAt = new Date().toISOString()
run.gate = gate(run, config.gate.minPassRate)
await save()
await closeBrowser()

console.table(
  Object.fromEntries(
    run.models.map((model) => [model, Object.fromEntries(['all', ...run.checks].map((check) => {
      const { passed, total } = passRate(run, model, check)
      return [check, `${passed}/${total}`]
    }))]),
  ),
)
console.log(`Report: ${join(dir, 'report.html')}`)
// On GitHub Actions, the job's summary page.
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, markdownSummary(run))
if (run.gate.pass) console.log('Gate: passed')
else {
  console.log(`Gate: failed\n${run.gate.failures.map((f) => `- ${f}`).join('\n')}`)
  process.exitCode = 1
}

import { existsSync, readFileSync } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { Browser } from 'puppeteer-core'
import { DEFAULT_SUITE, caseById, loadCases } from './cases.ts'
import { type BrandKit, type KitMode, kitRules } from './brand.ts'
import { parseModelSpec, specLabel } from './backends.ts'
import { generateDesign } from './generate.ts'
import { CRITERIA, type JudgeConfig, type Outcome, type PairVerdict, type Recognition, type RuleOutcome, judgePair, judgeRecognise, judgeRules } from './judge.ts'
import { DEFECT_NAMES, type Defect, OFF_BRAND_DEFECTS, perturb } from './perturb.ts'
import { renderKitSheet } from './kitsheet.ts'
import { launchBrowser, renderDesign } from './render.ts'
import { TELLS, type Tell, similarity, slopScore } from './slop.ts'
import { failuresHtml, page, shotsHtml } from './report.ts'
import { clusteredMean, formatEstimate } from './stats.ts'
import type { EvalCase, RenderResult } from './types.ts'
import { type DesignRef, escapeHtml, listDesigns, log, mapLimit } from './util.ts'

const USAGE = `design-evals <command> [options]

  run        Generate designs from a prompt, then render and check them
             --name <run> --prompt <file> [--suite ${DEFAULT_SUITE}] [--kit full|name-only] [--model [backend:]model, e.g. claude-cli:claude-opus-5-5, codex-cli:gpt-6.2-astra] [--effort high] [--samples 3] [--cases a,b] [--concurrency 4]
  import     Bring hand-made designs (<caseId>.html) in as a run
             --name <run> --dir <dir>
  check      Render and check every design in a run again
             --run <dir>
  compare    Pairwise-judge two runs; the same run twice is an A/A test (sample 0 vs 1, 2 vs 3...)
             --a <dir> --b <dir> [--judge-model [backend:]model] [--judge-effort medium] [--concurrency 4]
  calibrate  Inject known defects into a run's designs: does the judge, and do the checks, catch them?
             --run <dir> [--defects a,b] [--no-judge] [--judge-model ...] [--judge-effort ...] [--concurrency 4]
  slop       AI-slop metrics for one or more runs: tells per design, and sameness across different briefs
             --runs <dir,dir,...>
  brand      On-brand metrics for runs of a brand suite: palette, type, logo, rules, blind recognisability,
             brand separation and default leakage
             --runs <dir,dir,...> [--no-judge] [--judge-model ...] [--judge-effort ...] [--concurrency 4]

A run remembers its suite; --suite is for run and import (default ${DEFAULT_SUITE}; suites/general.yaml is the
mixed web and marketing set).

Backends: api (ANTHROPIC_API_KEY), claude-cli, codex-cli. A bare model id uses api when the key is set, else claude-cli.
Defects: ${DEFECT_NAMES.join(', ')}`

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    prompt: { type: 'string' },
    suite: { type: 'string', default: DEFAULT_SUITE },
    kit: { type: 'string', default: 'full' },
    model: { type: 'string', default: 'claude-opus-5-5' },
    effort: { type: 'string', default: 'high' },
    samples: { type: 'string', default: '3' },
    cases: { type: 'string' },
    concurrency: { type: 'string', default: '4' },
    dir: { type: 'string' },
    run: { type: 'string' },
    runs: { type: 'string' },
    a: { type: 'string' },
    b: { type: 'string' },
    defects: { type: 'string' },
    'no-judge': { type: 'boolean', default: false },
    'judge-model': { type: 'string', default: 'claude-opus-5-5' },
    'judge-effort': { type: 'string', default: 'medium' },
    help: { type: 'boolean', short: 'h', default: false },
  },
})

function required(value: string | undefined, flag: string): string {
  if (!value) throw new Error(`--${flag} is required\n\n${USAGE}`)
  return value
}
const concurrency = Number(values.concurrency)
const judgeConfig = (): JudgeConfig => parseModelSpec(values['judge-model'] as string, values['judge-effort'] as string)

/** The cases of a run: its own suite, recorded when it was made, else --suite. */
function casesOf(runDir: string): EvalCase[] {
  const configPath = join(runDir, 'config.json')
  const suite = existsSync(configPath) ? (JSON.parse(readFileSync(configPath, 'utf8')) as { suite?: string }).suite : undefined
  return loadCases(suite ?? (values.suite as string))
}

async function readRender(dir: string, prefix = ''): Promise<RenderResult | null> {
  const path = join(dir, `${prefix}checks.json`)
  return existsSync(path) ? (JSON.parse(await readFile(path, 'utf8')) as RenderResult) : null
}

/** Renders designs that have no checks yet (or all of them, with `force`), at most 3 pages at a time. */
async function renderAll(browser: Browser, cases: EvalCase[], refs: DesignRef[], force = false): Promise<void> {
  await mapLimit(refs, 3, async (ref) => {
    if (!force && (await readRender(ref.dir))) return
    try {
      await renderDesign(browser, ref.dir, caseById(cases, ref.caseId))
      log(`rendered ${ref.caseId}/${ref.sample}`)
    } catch (error) {
      log(`render failed ${ref.caseId}/${ref.sample}: ${String(error)}`)
    }
  })
}

async function printCheckSummary(refs: DesignRef[]): Promise<void> {
  const byCheck = new Map<string, { pass: number; total: number }>()
  for (const ref of refs) {
    const render = await readRender(ref.dir)
    for (const check of render?.checks ?? []) {
      const name = check.id.split(':')[1] ?? check.id
      const row = byCheck.get(name) ?? { pass: 0, total: 0 }
      row.total++
      if (check.pass) row.pass++
      byCheck.set(name, row)
    }
  }
  log(`\nChecks over ${refs.length} designs (each viewport counted):`)
  for (const [name, row] of byCheck) log(`  ${name.padEnd(18)} ${row.pass}/${row.total} pass`)
}

async function commandRun(): Promise<void> {
  const name = required(values.name, 'name')
  const promptPath = required(values.prompt, 'prompt')
  const suite = values.suite as string
  const cases = loadCases(suite)
  const kitMode = values.kit as KitMode
  if (kitMode !== 'full' && kitMode !== 'name-only') throw new Error('--kit must be full or name-only')
  const wanted = values.cases ? values.cases.split(',') : null
  const selected = wanted ? wanted.map((id) => caseById(cases, id)) : cases
  const samples = Number(values.samples)
  const runDir = join('runs', name)
  const config = {
    spec: parseModelSpec(values.model as string, values.effort as string),
    systemPrompt: await readFile(promptPath, 'utf8'),
    promptName: basename(promptPath),
    kitMode,
  }
  await mkdir(runDir, { recursive: true })
  await writeFile(join(runDir, 'config.json'), JSON.stringify({ ...config, suite, model: specLabel(config.spec), samples, cases: selected.map((c) => c.id) }, null, 2))

  const jobs = selected.flatMap((c) => Array.from({ length: samples }, (_, sample) => ({ c, sample })))
  await mapLimit(jobs, concurrency, async ({ c, sample }) => {
    const dir = join(runDir, c.id, String(sample))
    if (existsSync(join(dir, 'design.html'))) return
    await mkdir(dir, { recursive: true })
    try {
      const { html, meta, raw } = await generateDesign(c, sample, config)
      await writeFile(join(dir, 'response.md'), raw)
      await writeFile(join(dir, 'meta.json'), JSON.stringify(meta, null, 2))
      if (html) await writeFile(join(dir, 'design.html'), html)
      log(`${html ? 'generated' : 'NO HTML'} ${c.id}/${sample} (${meta.outputTokens} tokens, ${Math.round(meta.ms / 1000)}s)`)
    } catch (error) {
      await writeFile(join(dir, 'error.txt'), String(error))
      log(`generation failed ${c.id}/${sample}: ${String(error)}`)
    }
  })

  const browser = await launchBrowser()
  try {
    const refs = listDesigns(runDir)
    await renderAll(browser, cases, refs)
    await printCheckSummary(refs)
  } finally {
    await browser.close()
  }
}

async function commandImport(): Promise<void> {
  const name = required(values.name, 'name')
  const dir = required(values.dir, 'dir')
  const cases = loadCases(values.suite as string)
  const runDir = join('runs', name)
  await mkdir(runDir, { recursive: true })
  await writeFile(join(runDir, 'config.json'), JSON.stringify({ suite: values.suite, imported: dir }, null, 2))
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.html'))) {
    const caseId = file.replace(/\.html$/, '')
    caseById(cases, caseId)
    const target = join(runDir, caseId, '0')
    await mkdir(target, { recursive: true })
    await copyFile(join(dir, file), join(target, 'design.html'))
  }
  const browser = await launchBrowser()
  try {
    const refs = listDesigns(runDir)
    await renderAll(browser, cases, refs, true)
    await printCheckSummary(refs)
  } finally {
    await browser.close()
  }
}

async function commandCheck(): Promise<void> {
  const runDir = required(values.run, 'run')
  const refs = listDesigns(runDir)
  const browser = await launchBrowser()
  try {
    await renderAll(browser, casesOf(runDir), refs, true)
    await printCheckSummary(refs)
  } finally {
    await browser.close()
  }
}

/** Pairs to compare: sample i of A with sample i of B, or, for an A/A test, consecutive samples of one run. */
function pairsFor(aDir: string, bDir: string): { caseId: string; x: DesignRef; y: DesignRef }[] {
  const group = (refs: DesignRef[]) => Map.groupBy(refs, (ref) => ref.caseId)
  const a = group(listDesigns(aDir))
  if (resolve(aDir) === resolve(bDir)) {
    return [...a].flatMap(([caseId, refs]) =>
      refs.flatMap((ref, i) => (i % 2 === 0 && refs[i + 1] ? [{ caseId, x: ref, y: refs[i + 1] as DesignRef }] : [])),
    )
  }
  const b = group(listDesigns(bDir))
  return [...a].flatMap(([caseId, refsA]) => {
    const refsB = b.get(caseId) ?? []
    return refsA.slice(0, refsB.length).map((x, i) => ({ caseId, x, y: refsB[i] as DesignRef }))
  })
}

const SCORE: Record<Outcome, number> = { y: 1, tie: 0.5, x: 0 }
const outcomeClass = (o: Outcome) => (o === 'y' ? 'win' : o === 'x' ? 'loss' : 'tie')

async function commandCompare(): Promise<void> {
  const aDir = required(values.a, 'a')
  const bDir = required(values.b, 'b')
  const aa = resolve(aDir) === resolve(bDir)
  const cases = casesOf(aDir)
  const pairs = pairsFor(aDir, bDir)
  if (pairs.length === 0) throw new Error('No pairs: the runs share no cases (an A/A test needs 2+ samples per case)')
  const judgeName = judgeConfig().model.replace(/[^a-z0-9.-]/gi, '')
  const reportDir = join('runs', `compare-${basename(aDir)}-vs-${aa ? 'self' : basename(bDir)}-judge-${judgeName}`)
  await mkdir(reportDir, { recursive: true })

  const browser = await launchBrowser()
  try {
    await renderAll(browser, cases, pairs.flatMap((p) => [p.x, p.y]))
  } finally {
    await browser.close()
  }

  const judged = await mapLimit(pairs, concurrency, async (pair) => {
    const c = caseById(cases, pair.caseId)
    const [x, y] = [await readRender(pair.x.dir), await readRender(pair.y.dir)]
    if (!x || !y) return { pair, x, y, verdict: null }
    try {
      const verdict = await judgePair(c, { dir: pair.x.dir, shots: x.shots }, { dir: pair.y.dir, shots: y.shots }, judgeConfig())
      log(`judged ${pair.caseId}: ${verdict.winner === 'y' ? 'B' : verdict.winner === 'x' ? 'A' : 'tie'}${verdict.consistent ? '' : ' (orders disagreed)'}`)
      return { pair, x, y, verdict }
    } catch (error) {
      log(`judge failed ${pair.caseId}: ${String(error)}`)
      return { pair, x, y, verdict: null }
    }
  })
  const done = judged.filter((j): j is typeof j & { verdict: PairVerdict } => j.verdict !== null)
  await writeFile(join(reportDir, 'verdicts.json'), JSON.stringify(done.map(({ pair, verdict }) => ({ caseId: pair.caseId, a: pair.x.dir, b: pair.y.dir, ...verdict })), null, 2))

  const byCase = (score: (v: PairVerdict) => number) => {
    const map = new Map<string, number[]>()
    for (const { pair, verdict } of done) map.set(pair.caseId, [...(map.get(pair.caseId) ?? []), score(verdict)])
    return map
  }
  const overall = clusteredMean(byCase((v) => SCORE[v.winner]))
  const consistency = done.filter((j) => j.verdict.consistent).length / Math.max(done.length, 1)
  const failCount = (renders: (RenderResult | null)[]) => renders.reduce((n, r) => n + (r?.checks.filter((c) => !c.pass).length ?? 0), 0)
  const labelA = aa ? 'first sample' : basename(aDir)
  const labelB = aa ? 'second sample' : basename(bDir)

  const summary = `
    <div class="summary">
      <p>${aa ? '<b>A/A test.</b> Both sides are the same config; a working eval puts this near 50% with a CI covering 50%.<br>' : ''}
      <b>${escapeHtml(labelB)}</b> vs <b>${escapeHtml(labelA)}</b>: win rate <b>${formatEstimate(overall)}</b> (tie = half a win; CI bootstraps over cases)</p>
      <p>Judge order consistency: <b>${Math.round(consistency * 100)}%</b> of pairs got the same winner in both orders (disagreements count as ties)</p>
      <p>Check failures: ${escapeHtml(labelA)} <b>${failCount(judged.map((j) => j.x))}</b>, ${escapeHtml(labelB)} <b>${failCount(judged.map((j) => j.y))}</b></p>
      <table><tr><th>Criterion</th><th>${escapeHtml(labelB)} win rate</th></tr>
      ${CRITERIA.map((name) => `<tr><td>${name}</td><td>${formatEstimate(clusteredMean(byCase((v) => SCORE[v.criteria[name]])))}</td></tr>`).join('')}
      </table>
    </div>`
  const rows = done
    .map(({ pair, x, y, verdict }) => `
      <div class="row">
        <h3>${escapeHtml(pair.caseId)}: <span class="${outcomeClass(verdict.winner)}">${verdict.winner === 'y' ? `${escapeHtml(labelB)} wins` : verdict.winner === 'x' ? `${escapeHtml(labelA)} wins` : 'tie'}</span>${verdict.consistent ? '' : ' <span class="tie">(orders disagreed)</span>'}</h3>
        <div><b>${escapeHtml(labelA)}</b> (sample ${pair.x.sample})${shotsHtml(reportDir, pair.x.dir, x?.shots ?? [])}${failuresHtml(x?.checks ?? [])}</div>
        <div><b>${escapeHtml(labelB)}</b> (sample ${pair.y.sample})${shotsHtml(reportDir, pair.y.dir, y?.shots ?? [])}${failuresHtml(y?.checks ?? [])}</div>
        <details><summary>Judge reasoning</summary><pre>${escapeHtml(`${labelA} shown as A:\n${verdict.reasoning[0]}\n\n${labelB} shown as A:\n${verdict.reasoning[1]}`)}</pre></details>
      </div>`)
    .join('')
  await writeFile(join(reportDir, 'report.html'), page(`${labelB} vs ${labelA}`, `<h1>${escapeHtml(labelB)} vs ${escapeHtml(labelA)}</h1>${summary}<h2>Pairs</h2>${rows}`))
  log(`\n${labelB} win rate: ${formatEstimate(overall)}; order consistency ${Math.round(consistency * 100)}%`)
  log(`Report: ${join(reportDir, 'report.html')}`)
}

async function commandCalibrate(): Promise<void> {
  const runDir = required(values.run, 'run')
  const cases = casesOf(runDir)
  const branded = cases.some((c) => c.kit)
  const offBrand: readonly Defect[] = OFF_BRAND_DEFECTS
  const defects = values.defects ? (values.defects.split(',') as Defect[]) : DEFECT_NAMES.filter((d) => branded || !offBrand.includes(d))
  for (const d of defects) if (!DEFECT_NAMES.includes(d)) throw new Error(`Unknown defect ${d}`)
  const originals = [...Map.groupBy(listDesigns(runDir), (r) => r.caseId).values()].map((refs) => refs[0] as DesignRef)
  const outDir = join('runs', `calibrate-${basename(runDir)}${values['no-judge'] ? '' : `-judge-${judgeConfig().model.replace(/[^a-z0-9.-]/gi, '')}`}`)

  const browser = await launchBrowser()
  const jobs = originals.flatMap((original) => defects.map((defect) => ({ original, defect, dir: join(outDir, original.caseId, defect) })))
  try {
    await renderAll(browser, cases, originals)
    await mapLimit(jobs, 3, async ({ original, defect, dir }) => {
      await mkdir(dir, { recursive: true })
      const html = perturb(await readFile(join(original.dir, 'design.html'), 'utf8'), defect)
      await writeFile(join(dir, 'design.html'), html)
      await renderDesign(browser, dir, caseById(cases, original.caseId), { html })
    })
  } finally {
    await browser.close()
  }

  const results = await mapLimit(jobs, concurrency, async ({ original, defect, dir }) => {
    const c = caseById(cases, original.caseId)
    const before = (await readRender(original.dir)) as RenderResult
    const after = (await readRender(dir)) as RenderResult
    const passedBefore = new Set(before.checks.filter((k) => k.pass).map((k) => k.id))
    const caughtBy = after.checks.filter((k) => !k.pass && passedBefore.has(k.id)).map((k) => k.id)
    let verdict: PairVerdict | null = null
    if (after.perturbed === 'applied' && !values['no-judge']) {
      try {
        verdict = await judgePair(c, { dir: original.dir, shots: before.shots }, { dir, shots: after.shots }, judgeConfig())
        log(`judged ${c.id}/${defect}: ${verdict.winner === 'x' ? 'caught' : 'MISSED'}`)
      } catch (error) {
        log(`judge failed ${c.id}/${defect}: ${String(error)}`)
      }
    }
    return { caseId: c.id, defect, dir, original, before, after, applied: after.perturbed === 'applied', caughtBy, verdict }
  })
  await writeFile(
    join(outDir, 'results.json'),
    JSON.stringify(results.map(({ caseId, defect, applied, caughtBy, verdict }) => ({ caseId, defect, applied, caughtBy, verdict })), null, 2),
  )

  const tableRows = defects.map((defect) => {
    const applied = results.filter((r) => r.defect === defect && r.applied)
    const checks = clusteredMean(new Map(applied.map((r) => [r.caseId, [r.caughtBy.length > 0 ? 1 : 0]])))
    const judgedRows = applied.filter((r) => r.verdict)
    const judge = clusteredMean(new Map(judgedRows.map((r) => [r.caseId, [r.verdict?.winner === 'x' ? 1 : 0]])))
    const consistent = judgedRows.filter((r) => r.verdict?.consistent).length
    log(`${defect.padEnd(17)} applied ${applied.length}/${originals.length}  checks ${formatEstimate(checks)}  judge ${formatEstimate(judge)}`)
    return `<tr><td>${defect}</td><td>${applied.length}/${originals.length}</td><td>${formatEstimate(checks)}</td><td>${formatEstimate(judge)}</td><td>${judgedRows.length ? `${consistent}/${judgedRows.length}` : 'n/a'}</td></tr>`
  })
  const rows = results
    .filter((r) => r.applied)
    .map((r) => `
      <div class="row">
        <h3>${escapeHtml(r.caseId)} + ${r.defect}: checks ${r.caughtBy.length ? `<span class="win">caught (${escapeHtml(r.caughtBy.join(', '))})</span>` : '<span class="loss">missed</span>'}, judge ${r.verdict ? (r.verdict.winner === 'x' ? '<span class="win">caught</span>' : `<span class="loss">missed (${r.verdict.winner === 'y' ? 'preferred the defect' : 'tie'})</span>`) : '<span class="tie">not run</span>'}</h3>
        <div><b>Original</b>${shotsHtml(outDir, r.original.dir, r.before.shots)}</div>
        <div><b>With ${r.defect}</b>${shotsHtml(outDir, r.dir, r.after.shots)}${failuresHtml(r.after.checks)}</div>
        ${r.verdict ? `<details><summary>Judge reasoning</summary><pre>${escapeHtml(r.verdict.reasoning.join('\n\n'))}</pre></details>` : ''}
      </div>`)
    .join('')
  const body = `<h1>Calibration: ${escapeHtml(basename(runDir))}</h1>
    <div class="summary"><p>Each original is paired with a copy carrying one known defect. A trustworthy eval prefers the original (judge) or flags a new failure (checks). Low rates mark blind spots.</p>
    <table><tr><th>Defect</th><th>Applied</th><th>Checks detect</th><th>Judge detects</th><th>Judge orders agree</th></tr>${tableRows.join('')}</table></div>
    <h2>Pairs</h2>${rows}`
  await writeFile(join(outDir, 'report.html'), page(`Calibration: ${basename(runDir)}`, body))
  log(`Report: ${join(outDir, 'report.html')}`)
}

async function commandSlop(): Promise<void> {
  const runDirs = required(values.runs ?? values.run, 'runs').split(',')
  const tellNames = Object.keys(TELLS) as Tell[]
  const sections: string[] = []
  const summaryRows: string[] = []
  log(`${'run'.padEnd(14)} ${'slop score'.padEnd(34)} ${'sameness across briefs'.padEnd(24)} same brief`)
  for (const runDir of runDirs) {
    const cases = casesOf(runDir)
    const refs = listDesigns(runDir)
    const browser = await launchBrowser()
    try {
      const missing: DesignRef[] = []
      for (const ref of refs) if (!(await readRender(ref.dir))?.slop) missing.push(ref)
      await renderAll(browser, cases, missing, true)
    } finally {
      await browser.close()
    }
    const designs: { ref: DesignRef; render: RenderResult; slop: NonNullable<RenderResult['slop']>; kind: string }[] = []
    for (const ref of refs) {
      const render = await readRender(ref.dir)
      if (render?.slop) designs.push({ ref, render, slop: render.slop, kind: caseById(cases, ref.caseId).kind })
    }
    const score = clusteredMean(
      new Map([...Map.groupBy(designs, (d) => d.ref.caseId)].map(([id, ds]) => [id, ds.map((d) => slopScore(d.slop))])),
    )
    // Sameness: fingerprint similarity between designs of different briefs of the same kind; same-brief pairs for scale.
    const across: number[] = []
    const within: number[] = []
    for (const [i, a] of designs.entries()) {
      for (const b of designs.slice(i + 1)) {
        if (a.kind !== b.kind) continue
        ;(a.ref.caseId === b.ref.caseId ? within : across).push(similarity(a.slop.fingerprint, b.slop.fingerprint))
      }
    }
    const avg = (v: number[]) => (v.length ? v.reduce((x, y) => x + y, 0) / v.length : Number.NaN)
    const pct = (v: number) => (Number.isNaN(v) ? 'n/a' : `${Math.round(v * 100)}%`)
    const name = basename(runDir)
    log(`${name.padEnd(14)} ${formatEstimate(score).padEnd(34)} ${pct(avg(across)).padEnd(24)} ${pct(avg(within))}`)
    const frequency = tellNames.map((t) => designs.filter((d) => d.slop.tells.includes(t)).length)
    summaryRows.push(
      `<tr><td><b>${escapeHtml(name)}</b></td><td>${formatEstimate(score)}</td><td>${pct(avg(across))}</td><td>${pct(avg(within))}</td>${frequency
        .map((n) => `<td>${n}/${designs.length}</td>`)
        .join('')}</tr>`,
    )
    sections.push(
      `<h2>${escapeHtml(name)}</h2>${designs
        .map(
          (d) => `<div class="row"><h3>${escapeHtml(d.ref.caseId)}/${d.ref.sample}: slop ${Math.round(slopScore(d.slop) * 100)}%</h3>
          <div>${shotsHtml('runs', d.ref.dir, d.render.shots.slice(0, 1))}</div>
          <div><ul>${d.slop.tells.map((t) => `<li>${escapeHtml(TELLS[t])}</li>`).join('') || '<li>No tells</li>'}</ul>${
            d.slop.phrases.length ? `<p>Phrases: ${escapeHtml(d.slop.phrases.join(', '))}</p>` : ''
          }<p class="tie">${escapeHtml(d.slop.fingerprint.filter((f) => !f.startsWith('tell:')).join(' · '))}</p></div></div>`,
        )
        .join('')}`,
    )
  }
  const body = `<h1>AI slop</h1>
    <div class="summary"><p><b>Slop score</b>: share of the ${tellNames.length} tells a design shows (heuristics; each tell is a weak signal on its own). <b>Sameness across briefs</b>: how alike a run's designs for <i>different</i> briefs are in style (font, palette, shape, tells); high means one template for everything. Same-brief sameness is shown for scale.</p>
    <table><tr><th>Run</th><th>Slop score</th><th>Sameness across briefs</th><th>Same brief</th>${tellNames.map((t) => `<th title="${escapeHtml(TELLS[t])}">${t}</th>`).join('')}</tr>${summaryRows.join('')}</table></div>
    ${sections.join('')}`
  const out = join('runs', `slop-${runDirs.map((r) => basename(r)).join('-')}.html`)
  await writeFile(out, page('AI slop', body))
  log(`Report: ${out}`)
}

interface BrandJudgement {
  judge: string
  rules: RuleOutcome[] | null
  recognition: Recognition | null
}

/** Rule checklist and blind recognition for one design, cached beside it per judge model. */
async function brandJudgement(ref: DesignRef, c: EvalCase & { kit: BrandKit }, kits: BrandKit[], render: RenderResult, sheet?: string): Promise<BrandJudgement> {
  const config = judgeConfig()
  const judge = config.model.replace(/[^a-z0-9.-]/gi, '')
  const path = join(ref.dir, `brand-judge-${judge}.json`)
  const cached = existsSync(path) ? (JSON.parse(await readFile(path, 'utf8')) as BrandJudgement) : null
  // Recognition needs another kit to tell this one from.
  const recognise = kits.length > 1
  if (cached?.rules && (cached.recognition || !recognise)) return cached
  const design = { dir: ref.dir, shots: render.shots }
  const attempt = async <T>(what: string, work: () => Promise<T>): Promise<T | null> => {
    try {
      return await work()
    } catch (error) {
      log(`${what} failed ${ref.caseId}/${ref.sample}: ${String(error).slice(0, 300)}`)
      return null
    }
  }
  const [rules, recognition] = await Promise.all([
    cached?.rules ?? attempt('rule judge', () => judgeRules(c, design, config, sheet)),
    cached?.recognition ?? (recognise ? attempt('recognition judge', () => judgeRecognise(design, kits, `${ref.caseId}/${ref.sample}`, config)) : null),
  ])
  const result = { judge, rules, recognition }
  await writeFile(path, JSON.stringify(result, null, 2))
  log(`brand-judged ${ref.caseId}/${ref.sample}`)
  return result
}

async function commandBrand(): Promise<void> {
  const runDirs = required(values.runs ?? values.run, 'runs').split(',')
  const pct = (v: number) => (Number.isNaN(v) ? 'n/a' : `${Math.round(v * 100)}%`)
  const avg = (v: number[]) => (v.length ? v.reduce((x, y) => x + y, 0) / v.length : Number.NaN)
  const summaryRows: string[] = []
  const sections: string[] = []
  const header = ['palette', 'type', 'logo', 'device', 'imagery', 'proportions', 'rules followed', 'recognised (blind)', 'default leakage', 'same brief, other brand', 'same brand, other brief', 'required copy']
  log(`${'run'.padEnd(16)}${header.map((h) => h.slice(0, 14).padEnd(16)).join('')}`)

  for (const runDir of runDirs) {
    const cases = casesOf(runDir)
    const kits = [...new Map(cases.flatMap((c) => (c.kit ? [[c.kit.id, c.kit] as const] : []))).values()]
    if (kits.length < 1) throw new Error(`${runDir} is not a run of a brand suite`)
    const refs = listDesigns(runDir)
    const browser = await launchBrowser()
    const sheets = new Map<string, string>()
    try {
      await mkdir(join('runs', 'kits'), { recursive: true })
      for (const kit of kits) {
        const sheet = await renderKitSheet(browser, kit)
        await copyFile(sheet, join('runs', 'kits', `${kit.id}.png`))
        sheets.set(kit.id, sheet)
      }
      const missing: DesignRef[] = []
      for (const ref of refs) if (!(await readRender(ref.dir))?.brand) missing.push(ref)
      await renderAll(browser, cases, missing, true)
    } finally {
      await browser.close()
    }

    const designs = (
      await mapLimit(refs, concurrency, async (ref) => {
        const c = caseById(cases, ref.caseId)
        const render = await readRender(ref.dir)
        if (!c.kit || !render?.brand || !render.slop) return null
        const kit = c.kit
        const judged = values['no-judge'] ? null : await brandJudgement(ref, { ...c, kit }, kits, render, sheets.get(kit.id))
        return { ref, c, kit, render, brand: render.brand, slop: render.slop, judged }
      })
    ).filter((d) => d !== null)

    const byCase = (score: (d: (typeof designs)[number]) => number | null) =>
      new Map(
        [...Map.groupBy(designs, (d) => d.ref.caseId)].map(([id, ds]) => [id, ds.map(score).filter((v): v is number => v !== null && !Number.isNaN(v))]),
      )
    // A check at the first viewport (desktop, or a fixed asset); null where the kit has no such check.
    const passed = (d: (typeof designs)[number], check: string) => {
      const found = d.render.checks.find((k) => k.id.endsWith(`:${check}`))
      return found ? (found.pass ? 1 : 0) : null
    }
    const ruleShare = (d: (typeof designs)[number]) => {
      const rules = d.judged?.rules
      if (!rules) return null
      const decided = rules.filter((r) => r !== 'unclear')
      return decided.length ? decided.filter((r) => r === 'follows').length / decided.length : null
    }
    const recognised = (d: (typeof designs)[number]) => (d.judged?.recognition ? (kits[d.judged.recognition.picked]?.id === d.kit.id ? 1 : 0) : null)
    const leakage = (d: (typeof designs)[number]) => {
      const allowed = new Set<string>(d.kit.allowTells)
      const possible = (Object.keys(TELLS) as Tell[]).filter((t) => !allowed.has(t)).length
      return d.slop.tells.filter((t) => !allowed.has(t)).length / possible
    }
    const required = (d: (typeof designs)[number]) =>
      d.render.checks.filter((k) => k.id.endsWith(':required-copy')).every((k) => k.pass) ? 1 : 0

    // Separation: one brief for two brands should look different; one brand over its briefs should look alike.
    const otherBrand: number[] = []
    const otherBrief: number[] = []
    for (const [i, a] of designs.entries()) {
      for (const b of designs.slice(i + 1)) {
        const sim = similarity(a.slop.fingerprint, b.slop.fingerprint)
        if (a.kit.id !== b.kit.id && a.c.briefId === b.c.briefId) otherBrand.push(sim)
        if (a.kit.id === b.kit.id && a.c.briefId !== b.c.briefId) otherBrief.push(sim)
      }
    }

    const metrics = [
      clusteredMean(byCase((d) => passed(d, 'palette'))),
      clusteredMean(byCase((d) => passed(d, 'type'))),
      clusteredMean(byCase((d) => passed(d, 'logo'))),
      clusteredMean(byCase((d) => passed(d, 'device'))),
      clusteredMean(byCase((d) => passed(d, 'imagery'))),
      clusteredMean(byCase((d) => passed(d, 'proportions'))),
      clusteredMean(byCase(ruleShare)),
      clusteredMean(byCase(recognised)),
      clusteredMean(byCase(leakage)),
    ]
    const name = basename(runDir)
    const cells = [...metrics.map(formatEstimate), pct(avg(otherBrand)), pct(avg(otherBrief)), formatEstimate(clusteredMean(byCase(required)))]
    log(`${name.padEnd(16)}${[...metrics.map((m) => pct(m.mean)), pct(avg(otherBrand)), pct(avg(otherBrief)), pct(clusteredMean(byCase(required)).mean)].map((v) => v.padEnd(16)).join('')}`)
    summaryRows.push(`<tr><td><b>${escapeHtml(name)}</b></td>${cells.map((v) => `<td>${escapeHtml(v)}</td>`).join('')}</tr>`)

    const brandRows = kits.map((kit) => {
      const ds = designs.filter((d) => d.kit.id === kit.id)
      const mean = (f: (d: (typeof designs)[number]) => number | null) => pct(avg(ds.map(f).filter((v): v is number => v !== null)))
      const rules = kitRules(kit)
      const broken = rules
        .map((rule, i) => ({ rule, n: ds.filter((d) => d.judged?.rules?.[i] === 'breaks').length, of: ds.filter((d) => d.judged?.rules).length }))
        .filter((r) => r.n > 0)
        .sort((a, b) => b.n - a.n)
      return `<tr><td><b>${escapeHtml(kit.name)}</b><br><a href="kits/${kit.id}.png"><img src="kits/${kit.id}.png" style="width:220px;border:1px solid #ddd;margin-top:6px"></a></td><td>${mean((d) => d.brand.fill)} / ${mean((d) => d.brand.ink)}</td><td>${mean((d) => d.brand.type)}</td><td>${mean((d) => passed(d, 'logo'))}</td><td>${mean(ruleShare)}</td><td>${mean(recognised)}</td><td>${mean(leakage)}</td>
        <td>${broken.map((r) => `${escapeHtml(r.rule)} <span class="fail">(${r.n}/${r.of})</span>`).join('<br>') || 'none'}</td></tr>`
    })
    const cards = designs
      .map((d) => {
        const rec = d.judged?.recognition
        const picked = rec ? kits[rec.picked] : undefined
        const rules = kitRules(d.kit)
        return `<div class="row"><h3>${escapeHtml(d.ref.caseId)}/${d.ref.sample}</h3>
          <div>${shotsHtml('runs', d.ref.dir, d.render.shots)}</div>
          <div><p>Palette ${pct(d.brand.fill)} of area, ${pct(d.brand.ink)} of text · type ${pct(d.brand.type)} · logo ${passed(d, 'logo') ? 'ok' : 'missing'}${d.brand.imagery ? ` · ${d.brand.imagery.onBrand.length} library photos, ${d.brand.imagery.decoys.length} decoys, ${d.brand.imagery.offLibrary.length} from elsewhere` : ''} · leakage: ${escapeHtml(d.slop.tells.filter((t) => !(d.kit.allowTells as string[]).includes(t)).join(', ') || 'none')}</p>
          ${failuresHtml(d.render.checks)}
          ${rec ? `<p>Blind judge picked <b class="${picked?.id === d.kit.id ? 'win' : 'loss'}">${escapeHtml(picked?.name ?? '?')}</b></p><details><summary>Why</summary><pre>${escapeHtml(rec.reasoning)}</pre></details>` : ''}
          ${d.judged?.rules ? `<ul>${rules.map((r, i) => `<li class="${d.judged?.rules?.[i] === 'breaks' ? 'fail' : d.judged?.rules?.[i] === 'follows' ? '' : 'tie'}">${escapeHtml(d.judged?.rules?.[i] ?? '')}: ${escapeHtml(r)}</li>`).join('')}</ul>` : ''}</div></div>`
      })
      .join('')
    sections.push(`<h2>${escapeHtml(name)}</h2>
      <table><tr><th>Brand</th><th>Palette (area / text)</th><th>Type</th><th>Logo</th><th>Rules followed</th><th>Recognised</th><th>Leakage</th><th>Rules broken most</th></tr>${brandRows.join('')}</table>
      ${cards}`)
    if (kits.length > 1) log(`  chance for blind recognition: ${pct(1 / kits.length)}`)
  }

  const body = `<h1>On-brand</h1>
    <div class="summary"><p><b>Palette, type, logo</b>: share of designs passing the deterministic checks at desktop (palette: 85% of painted area and text within the kit's colours, tints and shades; type: 85% of text in a loaded kit font; logo: the kit's logo loaded in the first screen).
    <b>Rules followed</b>: share of the kit's rules (visual and voice) the rule judge saw followed, of those it could decide.
    <b>Recognised</b>: a judge shown the page and every kit of the suite, anonymised and shuffled, picked the right one (chance is one in the number of brands).
    <b>Default leakage</b>: share of the slop tells the kit did not ask for that appear anyway.
    <b>Same brief, other brand</b>: style similarity between two brands' designs for one brief; lower is better separated. <b>Same brand, other brief</b>: higher means the brand holds across pages.</p>
    <table><tr><th>Run</th>${header.map((h) => `<th>${h}</th>`).join('')}</tr>${summaryRows.join('')}</table></div>
    ${sections.join('')}`
  const out = join('runs', `brand-${runDirs.map((r) => basename(r)).join('-')}.html`)
  await writeFile(out, page('On-brand', body))
  log(`Report: ${out}`)
}

const COMMANDS: Record<string, () => Promise<void>> = {
  slop: commandSlop,
  brand: commandBrand,
  run: commandRun,
  import: commandImport,
  check: commandCheck,
  compare: commandCompare,
  calibrate: commandCalibrate,
}

const command = positionals[0]
if (values.help || !command || !COMMANDS[command]) {
  log(USAGE)
  process.exit(command && !values.help ? 2 : 0)
}
try {
  await COMMANDS[command]?.()
} catch (error) {
  log(error instanceof Error ? error.message : String(error))
  process.exit(1)
}

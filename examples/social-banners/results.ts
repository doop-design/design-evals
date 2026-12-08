import type { Ad } from './banner.ts'
import type { Score } from '../../src/checks.ts'

/**
 * A run's results, as eval platforms shape them: a run (an experiment) holds rows, one per banner, each with its
 * scores. Saved as `runs/<id>/results.json`; the report is drawn from it alone.
 */

export interface Run {
  id: string
  startedAt: string
  finishedAt?: string
  judge: string
  /** Model labels and ads in the order the config lists them. */
  models: string[]
  ads: (Ad & { key: string; brand: string })[]
  checks: string[]
  /** Model labels of the name-only baseline. */
  baselines: string[]
  rows: Row[]
  gate?: Gate
}

export interface Gate {
  pass: boolean
  minPassRate: number
  /** Why it failed, one line each. */
  failures: string[]
}

export interface Row {
  /** The ad's key, `<kit folder>/<id>`. */
  ad: string
  model: string
  try: number
  /** Relative to the run's folder. */
  png?: string
  html?: string
  error?: string
  scores: Score[]
  seconds: number
}

/** How many of a model's banners passed a check (an `all` check: every check), errors counting as failures. */
export function passRate(run: Run, model: string, check: string | 'all'): { passed: number; total: number } {
  const rows = run.rows.filter((r) => r.model === model)
  const passed = rows.filter((r) => !r.error && (check === 'all' ? r.scores.length > 0 && r.scores.every((s) => s.pass) : r.scores.find((s) => s.check === check)?.pass)).length
  return { passed, total: rows.length }
}

/** Share of a model's checks that passed, over all its banners; a banner that errored counts as failing every check. */
export function checkPassRate(run: Run, model: string): number {
  const rows = run.rows.filter((r) => r.model === model)
  const total = rows.length * run.checks.length
  const passed = rows.reduce((sum, r) => sum + (r.error ? 0 : r.scores.filter((s) => s.pass).length), 0)
  return total ? passed / total : 0
}

/** The gate: every model given the kit passes enough checks, and beats the baseline. */
export function gate(run: Run, minPassRate: number): Gate {
  const pct = (v: number) => `${Math.round(v * 100)}%`
  const kitModels = run.models.filter((m) => !run.baselines.includes(m))
  const failures: string[] = []
  for (const model of kitModels) {
    const rate = checkPassRate(run, model)
    if (rate < minPassRate) failures.push(`${model} passed ${pct(rate)} of its checks; at least ${pct(minPassRate)}`)
  }
  for (const baseline of run.baselines) {
    const rate = checkPassRate(run, baseline)
    const beaten = kitModels.filter((m) => checkPassRate(run, m) <= rate)
    if (beaten.length) failures.push(`the baseline ${baseline} (${pct(rate)}) did as well as ${beaten.join(', ')}: the checks do not separate them`)
  }
  return { pass: failures.length === 0, minPassRate, failures }
}

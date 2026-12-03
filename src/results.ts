import type { Ad } from './banner.ts'
import type { Score } from './checks.ts'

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
  rows: Row[]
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

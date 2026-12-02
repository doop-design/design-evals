export interface Estimate {
  mean: number
  low: number
  high: number
  n: number
}

/**
 * Mean of per-item scores with a 95% bootstrap interval, resampling whole clusters (cases), since samples of one
 * case are not independent. Scores are 1 win, 0.5 tie, 0 loss, or 1/0 for a detection rate.
 */
export function clusteredMean(scoresByCluster: Map<string, number[]>, iterations = 4000): Estimate {
  const clusters = [...scoresByCluster.values()].filter((scores) => scores.length > 0)
  const all = clusters.flat()
  const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length
  if (all.length === 0) return { mean: Number.NaN, low: Number.NaN, high: Number.NaN, n: 0 }
  let state = 12345
  const rand = () => (state = (state * 16807) % 2147483647) / 2147483647
  const means: number[] = []
  for (let i = 0; i < iterations; i++) {
    const draw: number[] = []
    for (let j = 0; j < clusters.length; j++) draw.push(...(clusters[Math.floor(rand() * clusters.length)] as number[]))
    means.push(mean(draw))
  }
  means.sort((a, b) => a - b)
  return {
    mean: mean(all),
    low: means[Math.floor(iterations * 0.025)] as number,
    high: means[Math.floor(iterations * 0.975)] as number,
    n: all.length,
  }
}

export function formatEstimate(e: Estimate): string {
  if (e.n === 0) return 'n/a'
  const pct = (v: number) => `${Math.round(v * 100)}%`
  return `${pct(e.mean)} (95% CI ${pct(e.low)}–${pct(e.high)}, n=${e.n})`
}

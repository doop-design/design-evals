import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Runs `work` over `items` with at most `limit` in flight, keeping input order in the result. */
export async function mapLimit<T, R>(items: T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index] as T, index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

export interface DesignRef {
  caseId: string
  sample: number
  dir: string
}

/** Every `<run>/<caseId>/<sample>/design.html` in a run directory. */
export function listDesigns(runDir: string): DesignRef[] {
  if (!existsSync(runDir)) throw new Error(`No run at ${runDir}`)
  const refs: DesignRef[] = []
  for (const caseId of readdirSync(runDir).sort()) {
    const caseDir = join(runDir, caseId)
    if (!statSync(caseDir).isDirectory()) continue
    for (const sample of readdirSync(caseDir).sort()) {
      const dir = join(caseDir, sample)
      if (existsSync(join(dir, 'design.html'))) refs.push({ caseId, sample: Number(sample), dir })
    }
  }
  return refs
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)
}

export function log(message: string): void {
  process.stderr.write(`${message}\n`)
}

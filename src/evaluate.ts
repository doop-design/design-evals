import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { deterministicChecks, judgeRules, type Score } from './checks.ts'
import { kitAt, kitRules, kitText } from './kit.ts'
import { inspectHtml } from './render.ts'

const positiveInteger = z.number().int().positive()
const CaseSchema = z.object({
  html: z.string().min(1),
  prompt: z.string().trim().min(1),
  rules: z.array(z.string().trim().min(1)).default([]),
  brandKit: z.string().min(1).optional(),
  screenshot: z.string().min(1).optional(),
  viewport: z.object({ width: positiveInteger, height: positiveInteger }),
  typography: z.object({ minSize: positiveInteger, maxSizes: positiveInteger }).optional(),
}).strict().refine((input) => input.rules.length > 0 || input.brandKit, {
  message: 'Provide at least one rule or a brandKit directory',
})
export type DesignCase = z.input<typeof CaseSchema>

export async function readCase(file: string): Promise<DesignCase> {
  return CaseSchema.parse(parse(await readFile(file, 'utf8')))
}

/** Paths in a case are relative to its YAML file. Each run measures the HTML anew. */
export async function evaluate(input: DesignCase, caseFile: string, capturePath: string, judgeModel?: string): Promise<Score[]> {
  const design = CaseSchema.parse(input)
  const dir = dirname(caseFile)
  const kit = design.brandKit ? kitAt(resolve(dir, design.brandKit)) : undefined
  const supplied = design.screenshot && resolve(dir, design.screenshot)
  const measured = await inspectHtml(resolve(dir, design.html), design.viewport, kit, supplied ? undefined : capturePath)
  const scores = deterministicChecks(measured, design.typography)
  if (!judgeModel) return scores

  const rules = [...design.rules, ...(kit ? kitRules(kit) : [])]
  const context = [`Original design prompt:\n${design.prompt}`, kit && kitText(kit, 'full')].filter(Boolean).join('\n\n')
  const check = design.rules.length ? 'design-rules' : 'brand-rules'
  try {
    scores.push(await judgeRules(judgeModel, supplied || capturePath, rules, context, check))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    scores.push({ check, pass: false, score: 0, reason: `judge failed: ${reason}` })
  }
  return scores
}

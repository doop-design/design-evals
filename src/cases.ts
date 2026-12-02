import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { z } from 'zod'
import type { EvalCase } from './types.ts'

const CaseSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  kind: z.enum(['web', 'marketing']),
  brief: z.string().min(1),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  requiredText: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
})

export function loadCases(path = 'cases/cases.yaml'): EvalCase[] {
  const cases = z.array(CaseSchema).parse(parse(readFileSync(path, 'utf8')))
  const ids = new Set<string>()
  for (const c of cases) {
    if (ids.has(c.id)) throw new Error(`Duplicate case id ${c.id}`)
    ids.add(c.id)
    if (c.kind === 'marketing' && (!c.width || !c.height)) throw new Error(`Marketing case ${c.id} needs width and height`)
  }
  return cases
}

export function caseById(cases: EvalCase[], id: string): EvalCase {
  const found = cases.find((c) => c.id === id)
  if (!found) throw new Error(`Unknown case ${id}`)
  return found
}

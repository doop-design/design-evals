import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { kitFields, loadKit } from './brand.ts'
import type { EvalCase } from './types.ts'

export const DEFAULT_SUITE = 'suites/on-brand/suite.yaml'

const CaseSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  kind: z.enum(['web', 'marketing']),
  brief: z.string().min(1),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  /** The product or brand the brief names; another case's design that names it has leaked between runs. */
  brand: z.string().optional(),
  requiredText: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
})

/** An on-brand suite: every brand kit crossed with every brief template. */
const BrandSuiteSchema = z.object({
  name: z.string(),
  brands: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1),
  briefs: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        template: z.string(),
        kind: z.enum(['web', 'marketing']).default('web'),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
      }),
    )
    .min(1),
})

function brandCases(path: string, suite: z.infer<typeof BrandSuiteSchema>): Omit<EvalCase, 'foreignBrands'>[] {
  return suite.brands.flatMap((brandId) => {
    const kit = loadKit(dirname(path), brandId)
    return suite.briefs.map((b) => {
      const cta = kit.ctas[b.id]
      if (!cta) throw new Error(`Brand ${brandId} has no cta for brief ${b.id}`)
      const fields = kitFields(kit)
      return {
        id: `${brandId}--${b.id}`,
        kind: b.kind,
        width: b.width,
        height: b.height,
        brief: b.template.replace(/\{(\w+)\}/g, (_, key: string) => {
          if (fields[key] === undefined) throw new Error(`Brand ${brandId} has no "${key}" for brief ${b.id}`)
          return fields[key]
        }),
        brand: kit.name,
        kit,
        briefId: b.id,
        requiredText: [kit.name, cta],
        tags: [brandId, b.id],
      }
    })
  })
}

/** Loads a suite file: a plain list of cases, or an on-brand suite of brands x briefs. */
export function loadCases(path = DEFAULT_SUITE): EvalCase[] {
  const raw: unknown = parse(readFileSync(path, 'utf8'))
  const cases = Array.isArray(raw) ? z.array(CaseSchema).parse(raw) : brandCases(path, BrandSuiteSchema.parse(raw))
  const ids = new Set<string>()
  for (const c of cases) {
    if (ids.has(c.id)) throw new Error(`Duplicate case id ${c.id}`)
    ids.add(c.id)
    if (c.kind === 'marketing' && (!c.width || !c.height)) throw new Error(`Marketing case ${c.id} needs width and height`)
  }
  return cases.map((c) => ({
    ...c,
    foreignBrands: [...new Set(cases.filter((o) => o.brand && o.brand !== c.brand).map((o) => o.brand as string))],
  }))
}

export function caseById(cases: EvalCase[], id: string): EvalCase {
  const found = cases.find((c) => c.id === id)
  if (!found) throw new Error(`Unknown case ${id}`)
  return found
}

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { evaluate, readCase } from './evaluate.ts'
import { closeBrowser } from './render.ts'

const usage = 'bun run check <case.yaml> [--judge claude:<model>|codex:<model>] [--measure-only]'
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { judge: { type: 'string' }, 'measure-only': { type: 'boolean' }, help: { type: 'boolean' } },
})
if (values.help) {
  console.log(usage)
} else {
  const [file] = positionals
  if (!file || positionals.length !== 1) throw new Error(usage)
  const design = await readCase(file)
  const judge = values['measure-only'] ? undefined : values.judge ?? process.env.JUDGE_MODEL ?? 'claude:claude-opus-5-5'
  const dir = await mkdtemp(join(tmpdir(), 'design-eval-'))
  try {
    const scores = await evaluate(design, file, join(dir, 'design.png'), judge)
    const pass = scores.every((score) => score.pass)
    console.log(JSON.stringify({ file, judge: judge ?? null, pass, scores }, null, 2))
    if (!pass) process.exitCode = 1
  } finally {
    await closeBrowser()
    await rm(dir, { recursive: true, force: true })
  }
}

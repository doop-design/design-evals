import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { z } from 'zod'

/**
 * Models run through the Claude Code and Codex CLIs, on whatever subscription they are signed in to, stripped of the
 * person's own setup (MCP servers, settings, hooks, skills) so it cannot leak into the designs. A model is named
 * `claude:<model>` or `codex:<model>`.
 */

export interface Request<T> {
  system: string
  prompt: string
  /** Images the model looks at (PNG paths). */
  images?: string[]
  /** Asks for JSON in this shape. */
  schema?: z.ZodType<T>
  effort: 'low' | 'medium' | 'high'
}

export interface Reply<T> {
  text: string
  parsed: T | null
}

const TIMEOUT_MS = 20 * 60_000

export async function complete<T>(model: string, request: Request<T>): Promise<Reply<T>> {
  const [cli, name] = model.split(':')
  if (!name || (cli !== 'claude' && cli !== 'codex')) throw new Error(`model must be claude:<model> or codex:<model>, not ${model}`)
  // The CLI runs in a scratch directory holding the images, so it can read them without permission prompts.
  const dir = await mkdtemp(join(tmpdir(), 'design-evals-'))
  try {
    const images = request.images ?? []
    for (const [i, image] of images.entries()) await copyFile(image, join(dir, `image-${i + 1}.png`))
    const schema = request.schema && JSON.stringify(jsonSchema(request.schema))
    const text = cli === 'claude' ? await claude(name, request, images.length, schema, dir) : await codex(name, request, images.length, schema, dir)
    return { text, parsed: request.schema ? request.schema.parse(JSON.parse(text)) : null }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function claude(model: string, request: Request<unknown>, images: number, schema: string | undefined, dir: string): Promise<string> {
  const note = images ? `First look at ${Array.from({ length: images }, (_, i) => `image-${i + 1}.png`).join(', ')} with the Read tool.\n\n` : ''
  const args = [
    '-p',
    '--model', model,
    '--effort', request.effort,
    '--system-prompt', request.system,
    '--tools', images ? 'Read' : '',
    ...(images ? ['--allowedTools', 'Read'] : []),
    '--strict-mcp-config',
    '--setting-sources', '',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--output-format', 'json',
    ...(schema ? ['--json-schema', schema] : []),
  ]
  const out = JSON.parse(await run(claudeBin(), args, dir, note + request.prompt)) as { is_error?: boolean; result?: string; structured_output?: unknown }
  if (out.is_error) throw new Error(`claude failed: ${out.result ?? 'unknown error'}`)
  return schema ? JSON.stringify(out.structured_output ?? null) : (out.result ?? '')
}

/** Codex cannot replace its own instructions, so the system prompt leads the message. */
async function codex(model: string, request: Request<unknown>, images: number, schema: string | undefined, dir: string): Promise<string> {
  if (schema) await writeFile(join(dir, 'schema.json'), schema)
  const args = [
    'exec',
    '-m', model,
    '-c', `model_reasoning_effort="${request.effort}"`,
    '-s', 'read-only',
    '--skip-git-repo-check',
    '--ephemeral',
    '--ignore-user-config',
    '-C', dir,
    '-o', join(dir, 'answer.txt'),
    ...Array.from({ length: images }, (_, i) => ['-i', join(dir, `image-${i + 1}.png`)]).flat(),
    ...(schema ? ['--output-schema', join(dir, 'schema.json')] : []),
    '-',
  ]
  await run(process.env.CODEX_BIN || 'codex', args, dir, `${request.system}\n\nGive your whole answer in your reply; run no commands.\n\n${request.prompt}`)
  return readFile(join(dir, 'answer.txt'), 'utf8')
}

/** CLAUDE_BIN, else `claude` on PATH, else the local install a shell alias usually points at (a child cannot see aliases). */
function claudeBin(): string {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN
  const onPath = (process.env.PATH ?? '').split(delimiter).some((dir) => dir && existsSync(join(dir, 'claude')))
  const local = join(homedir(), '.claude', 'local', 'claude')
  return !onPath && existsSync(local) ? local : 'claude'
}

/** Draft-07 without `$schema`: Claude Code's validator knows no 2020-12. */
function jsonSchema(schema: z.ZodType): object {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { target: 'draft-7' }) as Record<string, unknown>
  return rest
}

function run(command: string, args: string[], cwd: string, stdin: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(stdout)
      else reject(new Error(`${command} exited ${code}: ${(stderr || stdout).slice(-2000)}`))
    })
    child.stdin.end(stdin)
  })
}

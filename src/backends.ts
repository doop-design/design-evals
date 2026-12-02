import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { z } from 'zod'

/**
 * Where a model runs. `api` is the Anthropic API (ANTHROPIC_API_KEY). The CLI backends drive the Claude Code and
 * Codex CLIs on whatever subscription they are signed in to, stripped of the person's own setup (MCP servers,
 * settings, hooks, skills) so it cannot leak into the designs.
 */
export type BackendName = 'api' | 'claude-cli' | 'codex-cli'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface ModelSpec {
  backend: BackendName
  model: string
  effort: Effort
}

const BACKENDS: BackendName[] = ['api', 'claude-cli', 'codex-cli']
const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']

/** `claude-cli:claude-opus-5-5`, `codex-cli:gpt-6.2-astra`, or a bare model id on the default backend. */
export function parseModelSpec(value: string, effort: string): ModelSpec {
  if (!EFFORTS.includes(effort as Effort)) throw new Error(`Effort must be one of ${EFFORTS.join(', ')}`)
  const [first, ...rest] = value.split(':')
  const backend = rest.length ? (first as BackendName) : process.env.ANTHROPIC_API_KEY ? 'api' : 'claude-cli'
  if (!BACKENDS.includes(backend)) throw new Error(`Backend must be one of ${BACKENDS.join(', ')}`)
  return { backend, model: rest.length ? rest.join(':') : value, effort: effort as Effort }
}

export function specLabel(spec: ModelSpec): string {
  return `${spec.backend}:${spec.model}@${spec.effort}`
}

export interface LabelledImage {
  label: string
  path: string
}

export interface CompletionRequest<T> {
  system: string
  prompt: string
  images?: LabelledImage[]
  schema?: z.ZodType<T>
}

export interface Completion<T> {
  text: string
  parsed: T | null
  stopReason: string | null
  inputTokens: number
  outputTokens: number
}

/**
 * The Claude Code binary: CLAUDE_BIN, else `claude` on PATH, else the local install a shell alias usually points at
 * (`~/.claude/local/claude`), which a child process cannot see through the alias.
 */
function claudeBin(): string {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN
  const onPath = (process.env.PATH ?? '').split(delimiter).some((dir) => dir && existsSync(join(dir, 'claude')))
  const local = join(homedir(), '.claude', 'local', 'claude')
  return !onPath && existsSync(local) ? local : 'claude'
}

const CLI_TIMEOUT_MS = 20 * 60_000

/** JSON Schema for a CLI: draft-07 (Claude Code's validator knows no 2020-12 meta-schema), no `$schema` key. */
function jsonSchema(schema: z.ZodType): object {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { target: 'draft-7' }) as Record<string, unknown>
  return rest
}

export function complete<T>(spec: ModelSpec, request: CompletionRequest<T>): Promise<Completion<T>> {
  if (spec.backend === 'api') return completeApi(spec, request)
  if (spec.backend === 'claude-cli') return completeClaudeCli(spec, request)
  return completeCodexCli(spec, request)
}

let client: Anthropic | undefined

async function completeApi<T>(spec: ModelSpec, request: CompletionRequest<T>): Promise<Completion<T>> {
  client ??= new Anthropic()
  const content: Anthropic.ContentBlockParam[] = []
  for (const image of request.images ?? []) {
    const data = (await readFile(image.path)).toString('base64')
    content.push({ type: 'text', text: `${image.label}:` })
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })
  }
  content.push({ type: 'text', text: request.prompt })
  const base = {
    model: spec.model,
    max_tokens: 64000,
    thinking: { type: 'adaptive' as const },
    system: request.system,
    messages: [{ role: 'user' as const, content }],
  }
  if (request.schema) {
    const response = await client.messages.parse({
      ...base,
      max_tokens: 16000,
      output_config: { effort: spec.effort, format: zodOutputFormat(request.schema) },
    })
    return {
      text: response.content.map((b) => (b.type === 'text' ? b.text : '')).join(''),
      parsed: (response.parsed_output as T | null) ?? null,
      stopReason: response.stop_reason,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    }
  }
  const message = await client.messages.stream({ ...base, output_config: { effort: spec.effort } }).finalMessage()
  return {
    text: message.content.map((b) => (b.type === 'text' ? b.text : '')).join(''),
    parsed: null,
    stopReason: message.stop_reason,
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
  }
}

function run(command: string, args: string[], options: { cwd: string; stdin?: string }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), CLI_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(stdout)
      else reject(new Error(`${command} exited ${code}: ${(stderr || stdout).slice(-2000)}`))
    })
    child.stdin.end(options.stdin ?? '')
  })
}

/** Copies images into a scratch directory the CLI runs in, so it reads them without permission prompts. */
async function scratch(images: LabelledImage[]): Promise<{ dir: string; files: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), 'design-evals-'))
  const files: string[] = []
  for (const [i, image] of images.entries()) {
    const name = `image-${i + 1}.png`
    await copyFile(image.path, join(dir, name))
    files.push(name)
  }
  return { dir, files }
}

const ClaudeResult = z.object({
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  stop_reason: z.string().nullable().optional(),
  usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }).partial().optional(),
})

async function completeClaudeCli<T>(spec: ModelSpec, request: CompletionRequest<T>): Promise<Completion<T>> {
  const images = request.images ?? []
  const { dir, files } = await scratch(images)
  try {
    const imageNote = images.length
      ? `Look at every image with the Read tool before answering. The images are files in the working directory:\n${images
          .map((image, i) => `- ${files[i]}: ${image.label}`)
          .join('\n')}\n\n`
      : ''
    const args = [
      '-p',
      '--model', spec.model,
      '--effort', spec.effort,
      '--system-prompt', request.system,
      '--tools', images.length ? 'Read' : '',
      ...(images.length ? ['--allowedTools', 'Read'] : []),
      '--strict-mcp-config',
      '--setting-sources', '',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--output-format', 'json',
      ...(request.schema ? ['--json-schema', JSON.stringify(jsonSchema(request.schema))] : []),
    ]
    const out = ClaudeResult.parse(JSON.parse(await run(claudeBin(), args, { cwd: dir, stdin: imageNote + request.prompt })))
    if (out.is_error) throw new Error(`claude failed: ${out.result ?? 'unknown error'}`)
    return {
      text: out.result ?? '',
      parsed: request.schema && out.structured_output !== undefined ? request.schema.parse(out.structured_output) : null,
      stopReason: out.stop_reason ?? null,
      inputTokens: out.usage?.input_tokens ?? 0,
      outputTokens: out.usage?.output_tokens ?? 0,
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * Codex has no way to replace its own agent instructions, and it still reads the global `~/.codex/AGENTS.md`;
 * the system prompt under test goes first in the message instead. A confound to keep in mind when comparing.
 */
async function completeCodexCli<T>(spec: ModelSpec, request: CompletionRequest<T>): Promise<Completion<T>> {
  const images = request.images ?? []
  const { dir, files } = await scratch(images)
  try {
    const outFile = join(dir, 'answer.txt')
    const schemaFile = join(dir, 'schema.json')
    if (request.schema) await writeFile(schemaFile, JSON.stringify(jsonSchema(request.schema)))
    const imageNote = images.length
      ? `Attached images, in order:\n${images.map((image, i) => `${i + 1}. ${image.label}`).join('\n')}\n\n`
      : ''
    const prompt = `${request.system}\n\nDo not run commands or create files: give your whole answer in your reply.\n\n${imageNote}${request.prompt}`
    const args = [
      'exec',
      '-m', spec.model,
      '-c', `model_reasoning_effort="${spec.effort === 'max' ? 'xhigh' : spec.effort}"`,
      '-s', 'read-only',
      '--skip-git-repo-check',
      '--ephemeral',
      '--ignore-user-config',
      '-C', dir,
      '-o', outFile,
      ...files.flatMap((file) => ['-i', join(dir, file)]),
      ...(request.schema ? ['--output-schema', schemaFile] : []),
      '-',
    ]
    await run(process.env.CODEX_BIN || 'codex', args, { cwd: dir, stdin: prompt })
    const text = await readFile(outFile, 'utf8')
    return {
      text,
      parsed: request.schema ? request.schema.parse(JSON.parse(text)) : null,
      stopReason: null,
      inputTokens: 0,
      outputTokens: 0,
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'

/**
 * Serves `runs/` over HTTP, for viewing reports on another machine; on your own, open the report file directly.
 * The index lists the runs, newest first.
 *
 *   PORT=4173 node src/serve.ts
 */

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.json': 'application/json' }
const port = Number(process.env.PORT ?? 4173)

createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url ?? '/', 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '')
  try {
    if (path === '/') {
      const runs = (await readdir('runs')).sort().reverse()
      response.writeHead(200, { 'content-type': TYPES['.html'] })
      return void response.end(`<!doctype html><meta charset="utf-8"><title>Runs</title><body style="font:15px/1.8 system-ui;margin:40px"><h1 style="font-weight:500">Runs</h1>${runs.map((r) => `<div><a href="/${r}/report.html">${r}</a></div>`).join('')}`)
    }
    const body = await readFile(join('runs', path))
    response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'text/plain; charset=utf-8' })
    response.end(body)
  } catch {
    response.writeHead(404).end('not found')
  }
}).listen(port, '127.0.0.1', () => console.log(`Reports on http://localhost:${port}`))

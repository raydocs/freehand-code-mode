import { execFile } from 'node:child_process'

export function run(file, args = [], { input = '', cwd, timeout = 120000 } = {}) {
  if (!Array.isArray(args) || !args.every(x => typeof x === 'string'))
    throw new TypeError('Expected an array of string arguments')
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      cwd, timeout, maxBuffer: 8 * 1024 * 1024, killSignal: 'SIGKILL'
    }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout.trimEnd())
      const reason = err.killed ? 'killed or timed out' : String(err.code ?? err.signal)
      const error = new Error(file + ' (' + reason + ') ' + (stderr || stdout).slice(-800))
      error.code = err.code
      reject(error)
    })
    child.stdin.on('error', e => { if (e.code !== 'EPIPE') reject(e) })
    child.stdin.end(input)
  })
}

export async function mapLimit(items, limit, fn) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid concurrency')
  const out = []
  let next = 0
  let stopped = false
  async function worker() {
    while (!stopped && next < items.length) {
      const i = next++
      try { out[i] = await fn(items[i], i) }
      catch (err) { stopped = true; throw err }
    }
  }
  const workers = Array.from({length: Math.min(items.length, limit)}, worker)
  const results = await Promise.allSettled(workers)
  const failed = results.find(r => r.status === 'rejected')
  if (failed) throw failed.reason
  return out
}

const catalog = new Map()
export async function search(server, query = '') {
  if (!catalog.has(server)) {
    catalog.set(server, run('freehand', ['mcp', 'tools', server, '--json']).then(JSON.parse))
  }
  const needle = query.toLowerCase()
  return (await catalog.get(server)).filter(t =>
    (t.name + ' ' + (t.description ?? '')).toLowerCase().includes(needle))
}

export async function call(server, tool, args = {}) {
  const text = await run('freehand', ['mcp', 'call', server, tool, '-'],
    { input: JSON.stringify(args), timeout: 125000 })
  try { return JSON.parse(text) } catch { return text }
}

export const git = (...args) => run('git', args)
export const rex = {
  async panes(session) {
    return JSON.parse(await run('rex', ['block', 'ls', '-s', session, '--json']))
  },
  async wait(session, block, seconds = 300) {
    if (!Number.isSafeInteger(seconds) || seconds < 1) throw new RangeError('Invalid seconds')
    return JSON.parse(await run('rex', ['wait', '-s', session, block, '--for', seconds + 's', '--json'],
      { timeout: (seconds + 5) * 1000 }))
  }
}

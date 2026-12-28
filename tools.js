import { mkdir, mkdtemp, realpath, rmdir, writeFile, appendFile, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, basename } from 'node:path'
import { execFile } from 'node:child_process'

import { meter } from './usage.js'
export * as fh from './reads.js'
export { unfold } from './fold.js'

export function run(file, args = [], { input = '', cwd, timeout = 120000, env } = {}) {
  if (!Array.isArray(args) || !args.every(x => typeof x === 'string'))
    throw new TypeError('Expected an array of string arguments')
  meter.commands++
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {
      cwd, timeout, maxBuffer: 8 * 1024 * 1024, killSignal: 'SIGKILL',
      ...(env ? { env } : {})
    }, (err, stdout, stderr) => {
      meter.commandBytes += Buffer.byteLength(stdout)+Buffer.byteLength(stderr)
      if (!err) return resolve(stdout.trimEnd())
      const reason = err.killed ? 'killed or timed out' : String(err.code ?? err.signal)
      const error = new Error(file + ' (' + reason + ') ' + (stderr || stdout).slice(-800))
      error.code = err.code
      Object.defineProperty(error, 'stdout', {value: stdout})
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

// Independent reads only. Preserve partial results without retrying any item.
export async function gather(items, fn, concurrency = 3) {
  if (![1,2,3].includes(concurrency)) throw Error('Expected concurrency 1 to 3')
  if (!Array.isArray(items) || typeof fn !== 'function')
    throw new TypeError('Expected gather(items, fn)')
  const errors = {}
  const values = await mapLimit(items, concurrency, async (item, index) => {
    try {
      const value = await fn(item, index)
      if (value === undefined) throw Error('Missing return value')
      return value
    } catch (err) {
      const message = String(err?.message ?? err).replace(/[\x00-\x1f\x7f-\x9f]/g,' ').trim()
      const code = err?.code
      meter.itemErrors++
      errors[index] = {
        code: Number.isInteger(code) ? code : typeof code === 'string' ? code.slice(0,48) : null,
        message: message.length > 240 ? message.slice(0,120)+'…'+message.slice(-119) : message
      }
      return null
    }
  })
  return {values, errors}
}

const catalog = new Map()
export async function search(server, query = '', {brief=false} = {}) {
  if (!catalog.has(server)) {
    catalog.set(server, run('freehand', ['mcp', 'tools', server, '--json']).then(JSON.parse))
  }
  const needle = query.toLowerCase()
  const matches = (await catalog.get(server)).filter(t =>
    (t.name + ' ' + (t.description ?? '')).toLowerCase().includes(needle))
  return brief ? matches.map(t=>({name:t.name,description:(t.description??'').slice(0,160)})) : matches
}

export async function describe(server, name) {
  const result = (await search(server,name)).find(t=>t.name===name)
  if (!result) throw Error('No matching tool')
  return result
}

export async function call(server, tool, args = {}) {
  const text = await run('freehand', ['mcp', 'call', server, tool, '-'],
    { input: JSON.stringify(args), timeout: 125000 })
  try { return JSON.parse(text) } catch { return text }
}

export const git = (...args) => run('git', args)
export const rex = {
  async spawn(session, name, argv, cwd = process.cwd(), title) {
    checkJob({name, argv})
    const result = JSON.parse(await run('rex', ['run', '-s', session, '-c', cwd,
      '--label', title || name, '--keep-open', '--focus=false', '--shell=none', '--json', '--', ...argv]))
    const block = result.block_ids?.[0]
    if (!block) throw new Error('Missing Rex block ID')
    if (title && result.window_id)
      await run('rex',['window','rename','-s',session,result.window_id,title]).catch(()=>{})
    return block
  },
  async tail(session, block, lines = 20) {
    if (!Number.isSafeInteger(lines) || lines < 1) throw new RangeError('Invalid lines')
    const text = await run('rex', ['capture', '-s', session, '-b', block, '--trim', '--unwrap'])
    return text.split('\n').slice(-lines).join('\n')
  },
  async panes(session) {
    return JSON.parse(await run('rex', ['block', 'ls', '-s', session, '--json']))
  },
  async wait(session, block, seconds = 300) {
    if (!Number.isSafeInteger(seconds) || seconds < 1) throw new RangeError('Invalid seconds')
    return JSON.parse(await run('rex', ['wait', '-s', session, block, '--for', seconds + 's', '--json'],
      { timeout: (seconds + 5) * 1000 }))
  }
}

function checkJob({name, argv}) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(name) || typeof name !== 'string')
    throw new Error('Expected a short alphanumeric job name with optional _ or -')
  if (!Array.isArray(argv) || !argv[0] || !argv.every(a => typeof a === 'string' && !a.includes('\0')))
    throw new Error('Expected a command argv array')
}

export const workspace = {
  async create(name, base = 'HEAD') {
    checkJob({name, argv: ['git']})
    const commit = await git('rev-parse', '--verify', '--end-of-options', base + '^{commit}')
    const root = process.env.FH_CODE_WORKTREES || join(homedir(), '.local', 'share', 'fh-code', 'trees')
    await mkdir(root, {recursive:true, mode:0o700})
    const cwd = await realpath(await mkdtemp(join(root, 'fh-code-' + name + '-')))
    const branch = 'fh/' + basename(cwd)
    try {
      await git('worktree', 'add', '-b', branch, cwd, commit)
      return {cwd, branch, base: commit}
    } catch (error) {
      await rmdir(cwd).catch(() => {})
      throw error
    }
  },
  async inspect({cwd, branch}) {
    if (typeof cwd !== 'string' || !branch?.startsWith('fh/fh-code-') ||
        branch !== 'fh/' + basename(cwd)) throw new Error('Unknown workspace')
    const actual = await git('-C', cwd, 'branch', '--show-current')
    if (actual !== branch) throw new Error('Workspace branch changed')
    const head = await git('-C', cwd, 'rev-parse', 'HEAD')
    const changes = await git('-C', cwd, 'status', '--porcelain', '--ignored', '-z')
    return {head, dirty: Boolean(changes)}
  },
  async remove(tree) {
    const state = await workspace.inspect(tree)
    if (state.dirty) throw new Error('Workspace contains changes or ignored files')
    await git('worktree', 'remove', tree.cwd)
    return tree.branch
  }
}

// Rex returns nonzero for both failed children and lost waits. Only a
// structured exit code confirms the child is no longer running.
async function exitCode(session, block, seconds) {
  let result
  try {
    result = await rex.wait(session, block, seconds)
  } catch (error) {
    try { result = JSON.parse(error.stdout) } catch { throw error }
    if (!Number.isInteger(result?.exit_code)) throw error
  }
  if (!Number.isInteger(result?.exit_code)) throw new Error('Unknown Rex exit status')
  return result.exit_code
}

export async function swarm(jobs, {session, limit = 2, seconds = 300, base = 'HEAD', journal, onReady} = {}) {
  if (typeof session !== 'string' || !session.trim()) throw new Error('Specify a Rex session')
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86400)
    throw new RangeError('Expected 1 to 86400 seconds')
  if (!Array.isArray(jobs) || !jobs.length) throw new Error('Expected jobs')
  const {prepare, verifyDelivery} = await import('./delivery.js')
  jobs = prepare(jobs)
  jobs.forEach(checkJob)
  if (new Set(jobs.map(j => j.name)).size !== jobs.length) throw new Error('Duplicate job name')
  await rex.panes(session)
  if (jobs.some(job=>job.task)) {
    const {ensureDashboard} = await import('./dashboard.js')
    const home = process.env.FREEHAND_SESSION
    await ensureDashboard(session, home && basename(home)).catch(()=>{})
  }
  const commit = await git('rev-parse', '--verify', '--end-of-options', base + '^{commit}')
  if (!journal && jobs.some(job => job.task)) {
    const root = join(homedir(), '.local', 'share', 'fh-code', 'boards')
    await mkdir(root, {recursive:true, mode:0o700})
    journal = join(await mkdtemp(join(root,'wave-')), 'jobs.jsonl')
  }
  if (journal) {
    const plan = jobs.map(({name,files}) => JSON.stringify({name,files,session,status:'queued'}))
    await writeFile(journal, plan.join('\n') + '\n', {flag:'wx', mode:0o600})
    console.error('Board:', journal)
  }
  onReady?.()
  let pending = Promise.resolve()
  function save(row, phase) {
    if (!journal) return
    const line = JSON.stringify({...row,phase}) + '\n'
    pending = pending.then(() => appendFile(journal, line))
    return pending
  }
  // Worktree creation writes shared Git metadata. Only serialize this step.
  let setup = Promise.resolve()
  let paused = false
  return mapLimit(jobs, limit, async job => {
    const {name, argv} = job
    const row = {name, session, status: 'skipped'}
    if (job.files) Object.assign(row, {delivery:'pending', files:job.files})
    if (paused) { await save(row); return row }
    try {
      const created = setup.then(() => paused ? undefined : workspace.create(name, commit))
      setup = created.then(() => {}, () => { paused = true })
      row.tree = await created
      if (paused) { await save(row); return row }
      row.status = 'unknown'
      await save(row,'starting')
      const title = job.files && ('● '+name+' · '+basename(job.files[0]).slice(0,42))
      row.block = await rex.spawn(session, name, argv, row.tree.cwd, title)
      await save(row,'running')
      row.code = await exitCode(session, row.block, seconds)
      row.status = row.code === 0 ? 'ok' : 'failed'
      row.state = await workspace.inspect(row.tree)
      if (job.files && row.code === 0) {
        await save({...row,status:'unknown'},'checking')
        try {
          row.changed = await verifyDelivery(row, job, run)
          row.delivery = 'verified'
        } catch (error) {
          row.status = 'failed'
          row.error = error.message.slice(-400)
        }
      }
      if (job.files && row.status === 'failed') {
        row.delivery = 'rejected'
        paused = true
      }
    } catch (e) {
      paused = true
      if (row.status !== 'unknown') row.status = 'error'
      row.error = e.message
    }
    await save(row)
    if (row.delivery === 'verified' && process.env.FH_CODE_KEEP_WORKERS !== '1') {
      try {
        await run('rex',['block','close','-s',session,row.block])
        row.closed = true
      } catch { row.closed = false }
      await save(row)
    }
    if (job.files && row.block && !row.closed) {
      const tag = row.status === 'ok' ? '✓' : row.status === 'unknown' ? '?' : '!'
      const title = tag+' '+row.status+' · '+basename(job.files[0]).slice(0,42)
      await renameWorker(session,row.block,title).catch(()=>{})
    }
    return row
  })
}

async function renameWorker(session,block,title) {
  const target = (await rex.panes(session)).blocks.find(b=>b.block_id===block)
  if (!target) return
  await run('rex',['block','rename','-s',session,block,title])
  await run('rex',['window','rename','-s',session,target.window_id,title])
}

// Explicit cleanup. Never force a close, drop a branch or merge changes.
export async function cleanup(row) {
  if (!['ok','failed'].includes(row.status) || !row.block?.startsWith('block:'))
    throw new Error('Expected a completed swarm job')
  if (!row.closed) await exitCode(row.session, row.block, 1)
  const branch = await workspace.remove(row.tree)
  if (!row.closed) await run('rex', ['block','close','-s',row.session,row.block])
  return branch
}

// Inspect existing jobs only. Recovery never replays a command.
export async function recover(journal, seconds = 1) {
  const rows = new Map()
  for (const line of (await readFile(journal, 'utf8')).split('\n')) {
    if (!line) continue
    const row = JSON.parse(line)
    rows.set(row.name, row)
  }
  return mapLimit([...rows.values()], 4, async row => {
    if (row.status !== 'unknown' || !row.block) return row
    try {
      row.code = await exitCode(row.session, row.block, seconds)
      row.status = row.code === 0 ? 'ok' : 'failed'
      delete row.error
      row.state = await workspace.inspect(row.tree)
      delete row.phase
      if (row.delivery === 'pending' && row.code === 0) row.status = 'unverified'
    } catch (error) {
      row.error = error.message
      if (row.status !== 'unknown') row.status = 'error'
    }
    return row
  })
}

// Only exposed to a goal with a validated Rex session. Keep the lead's
// context small and reuse the existing worktree and acceptance checks.
async function planWave(jobs, shared, {min = 2, max = 4} = {}) {
  if (typeof shared !== 'string' || shared.length > 1200) throw Error('Shared notes must be at most 1200 characters')
  const {FH_CODE_REX:session, FREEHAND_SESSION:home, FH_CODE_MODEL:override} = process.env
  if (!session || !home) throw Error('pair requires an active fh-code goal with Rex')
  if (!Array.isArray(jobs) || jobs.length < min || jobs.length > max)
    throw Error(min === 2 && max === 2 ? 'Expected exactly two jobs' : 'Expected ' + min + ' to ' + max + ' jobs')
  const model = override || JSON.parse(await readFile(join(home,'config.json'),'utf8')).model
  const wave = jobs.map(({task,files,check,maxCalls,maxOutput,effort='low'}, i) => {
    if (typeof task !== 'string') throw Error('Each worker needs a task')
    if (shared) task += '\nShared contract: ' + shared
    return {name:'part-'+(i+1), task, files, check, model, effort,
      ...(maxCalls !== undefined ? {maxCalls} : {}),
      ...(maxOutput !== undefined ? {maxOutput} : {})}
  })
  return {wave, session, home}
}

export async function diffSummary(base, head = 'HEAD') {
  const {summarize} = await import('./review.js')
  return summarize(git,base,head)
}

export async function pair(jobs, shared = '') {
  const {wave,session,home} = await planWave(jobs, shared, {min: 2, max: 2})
  const {receipts, pending} = await import('./batch.js')
  if (await pending(home)) throw Error('Collect the active wave first')
  return receipts(await swarm(wave, {session,limit:2,seconds:600}))
}

export async function dispatch(jobs, shared = '') {
  const plan = await planWave(jobs, shared, {min: 2, max: 4})
  const {launch} = await import('./batch.js')
  return launch(plan)
}

export async function collect(seconds = 600) {
  const {receive} = await import('./batch.js')
  return receive(process.env.FREEHAND_SESSION, seconds)
}

// One explicitly requested specialist from an ordinary interactive Freehand session.
// Same worktree/verification rules as pair(), without changing the lead provider.
export async function deepseek(job) {
  const {FREEHAND_SESSION:home,REX_SESSION:session,FH_CODE_NEXUS_WORKER:nested} = process.env
  if (nested || !home || !session) throw Error('Use deepseek from a lead Freehand session inside Rex')
  if (!job || typeof job.task!=='string' || !job.task.trim() ||
      Object.keys(job).some(k=>!['task','files','check','maxCalls','maxOutput'].includes(k)))
    throw Error('Expected one {task,files,check} job. No model or provider overrides.')
  const {model1214, profile1214, nexus} = await import('./nexus.js')
  const {pending,receipts} = await import('./batch.js')
  if (await pending(home)) throw Error('Collect the active wave first')
  if (!nexus(['status']).keychainItem) throw Error('Run fh-code nexus setup in a separate macOS terminal first')
  const pinned = {name:'deepseek-1214',task:job.task,files:job.files,check:job.check,
    maxCalls:job.maxCalls,maxOutput:job.maxOutput,model:model1214,profile:profile1214}
  const rows = await swarm([pinned],{session,limit:1,seconds:600})
  const [receipt] = await receipts(rows)
  return {model:model1214,...receipt}
}

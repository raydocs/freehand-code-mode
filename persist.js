import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const persistUsage = 'fh-code persist [--resume FULL_ID] [--max 4] [--minutes 60] [--model NAME] -- "goal or -"'
const idPattern = /^\d{8}-\d{6}-[a-f0-9]{6}$/
const protocol = `Work toward the requested goal and verify it. Stay within the original permissions.
End your final answer with exactly one separate line:
FH_DONE if complete,
FH_MORE if you made progress and have a concrete authorized next step (describe it),
FH_STOP if blocked, unsure, awaiting input, denied, or repeating work.
Never replay uncertain side effects. Do not start another persistence loop.`

async function turn(args, message, signal, expected) {
  const child = spawn('freehand', [...args, '--json', '-p', '-'], {
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  const interrupt = () => child.kill('SIGINT')
  signal.addEventListener('abort', interrupt, {once:true})
  child.stdin.on('error', () => {}) // An early CLI exit is checked below.
  child.stdin.end(message)
  let id, result, malformed = false, calls = 0
  const lines = createInterface({input: child.stdout})
  try {
    const read = async () => {
      for await (const line of lines) {
        let event
        try { event = JSON.parse(line) } catch { malformed = true; continue }
        if (event?.type === 'session') {
          if (id || !idPattern.test(event.id) || (expected && event.id !== expected)) malformed = true
          id = event.id
          if (!malformed) console.error('Freehand session', id)
        }
        if (event?.type === 'tool_end' && ++calls % 10 === 0 && process.stderr.isTTY)
          console.error('Tools completed this reply:', calls)
        if (event?.type === 'result') {
          if (result) malformed = true
          result = event
        }
      }
    }
    const [code] = await Promise.all([closed, read()])
    if (signal.aborted) return
    if (malformed || !id || !result || typeof result.summary !== 'string')
      throw Error('Invalid or incomplete Freehand events. No retry.')
    if (code !== 0 || !['done','replied'].includes(result.status))
      throw Error('Freehand stopped: ' + result.status + ' ' + result.summary.slice(-600))
    return {id, summary:result.summary.trim()}
  } finally {
    signal.removeEventListener('abort', interrupt)
  }
}

// No shell, no test log in the model context. Only exit 1 means "fix and retry".
async function verify([file, ...args], signal) {
  const child = spawn(file, args, {stdio:'ignore', signal, timeout:120000, killSignal:'SIGKILL'})
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  if (code !== 0 && code !== 1) throw Error('Check interrupted or failed to run (exit ' + code + ')')
  return code === 0
}

export async function persist(args, goalMode = false) {
  const usage = goalMode ?
    'fh-code goal [--resume FULL_ID] [--max 12] [--minutes 240] [--model NAME] [--swarm SESSION_ID] -- "goal or -" [CHECK ARG...]' :
    persistUsage
  const {values, positionals} = parseArgs({args, allowPositionals:true, options:{
    ...(goalMode ? {swarm:{type:'string'}} : {}),
    help:{type:'boolean'}, resume:{type:'string'}, max:{type:'string',default:goalMode?'12':'4'},
    minutes:{type:'string',default:goalMode?'240':'60'}, model:{type:'string'}
  }})
  if (values.help) return console.log(usage +
    (goalMode ? '\nOptional local check: 0 accepts, 1 requests repair, other errors stop. Use repeatable checks only.' : '') + '\nLimits apply between replies. Ctrl-C stops. Use only an idle session.')
  const max = Number(values.max), minutes = Number(values.minutes)
  let id = values.resume
  if (!positionals.length || (!goalMode && positionals.length !== 1) || !Number.isInteger(max) || max < 1 || max > 50 ||
      !Number.isInteger(minutes) || minutes < 1 || minutes > 1440 ||
      (id !== undefined && !idPattern.test(id))) throw Error(usage)
  if (process.env.FREEHAND_SESSION) throw Error('Start persist from a separate terminal outside Freehand.')
  const goal = positionals[0] === '-' ? readFileSync(0,'utf8') : positionals[0]
  if (!goal.trim()) throw Error(usage)
  const check = positionals.slice(1)
  if (check.length && !check[0]) throw Error(usage)
  let delegation = ''
  if (values.swarm !== undefined) {
    if (!/^session:[a-f0-9-]{36}$/.test(values.swarm) || !/^[a-zA-Z0-9._/-]+$/.test(values.model || ''))
      throw Error('Use --model NAME and --swarm with a full Rex session ID')
    const {rex} = await import('./tools.js')
    await rex.panes(values.swarm)
    delegation = `\nDefault solo. Delegate only if independent, testable changes justify parallel cost.
Use fh-code - with Bash timeout_s 900 and trusted JS: return swarm([{name,task,model:"${values.model}",files,check}],{session:"${values.swarm}",limit:2,seconds:600}).
At most two small jobs per wave. Supply exact disjoint file arrays, focused briefs with constraints, and independent acceptance argv arrays. Workers start at committed HEAD. Review verified diffs before integrating, test together. Take over rejected work. Never replay unknown jobs.`
  }
  const instruction = goalMode ? protocol +
    '\nKeep working through milestones without asking to continue. Skip recaps. Use brief progress lines.' +
    delegation + (check.length ? '\nFinal acceptance command (run by host): ' + JSON.stringify(check) : '') : protocol
  const next = goalMode ? 'Continue the goal. Same limits and markers.' :
    'Continue the same goal within its original scope. Verify progress. End with FH_DONE, FH_MORE or FH_STOP.'
  let followup = next
  const deadline = performance.now() + minutes * 60000
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  const seen = new Set()
  try {
    for (let n = 1; n <= max; n++) {
      const flags = id ? ['--resume',id] : []
      if (values.model) flags.push('--model', values.model)
      const message = n === 1 ? instruction + '\n\nGoal:\n' + goal : followup
      console.error('Reply', n, 'of', max)
      const reply = await turn(flags, message, controller.signal, id)
      if (controller.signal.aborted) { process.exitCode = 130; return }
      id = reply.id
      const parts = reply.summary.split('\n')
      const marker = parts.at(-1).trim()
      const text = /^FH_(DONE|MORE|STOP)$/.test(marker) ? parts.slice(0,-1).join('\n').trim() : reply.summary
      const done = marker === 'FH_DONE' && Boolean(text)
      if (done && (!check.length || await verify(check, controller.signal))) {
        console.log(text)
        return
      }
      if (controller.signal.aborted) { process.exitCode = 130; return }
      if (done) {
        console.error('Acceptance check exited 1')
        followup = 'Local check exited 1. Diagnose and fix within scope. Same markers.'
      } else {
        if (text) console.log(text)
        followup = next
      }
      let reason
      if (!done && marker !== 'FH_MORE') reason = 'Blocked or missing continuation marker'
      else if (!text || seen.has(text)) reason = 'No new progress reported'
      else if (n === max || performance.now() >= deadline) reason = 'Continuation limit reached'
      if (reason) {
        console.error(reason + '. Paused session ' + id)
        process.exitCode = 2
        return
      }
      seen.add(text)
    }
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

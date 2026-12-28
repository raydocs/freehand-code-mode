import { progress } from './live.js'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const persistUsage = 'fh-code persist [--resume FULL_ID] [--max 4] [--minutes 60] [--model NAME] [--effort LEVEL] -- "goal or -"'
const idPattern = /^\d{8}-\d{6}-[a-f0-9]{6}$/
const protocol = `Work toward the requested goal and verify it. Stay within the original permissions.
End your final answer with exactly one separate line:
FH_DONE if complete,
FH_MORE if you made progress and have a concrete authorized next step (describe it),
FH_STOP if blocked, unsure, awaiting input, denied, or repeating work.
Never replay uncertain side effects. Do not start another persistence loop.`

export async function turn(args, message, signal, expected, env) {
  const child = spawn('freehand', [...args, '--json', '-p', '-'], {
    stdio: ['pipe', 'pipe', 'inherit'], env
  })
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  const interrupt = () => child.kill('SIGINT')
  signal.addEventListener('abort', interrupt, {once:true})
  child.stdin.on('error', () => {}) // An early CLI exit is checked below.
  child.stdin.end(message)
  let id, path, result, malformed = false
  const live = progress(process.stderr)
  const lines = createInterface({input: child.stdout})
  try {
    const read = async () => {
      for await (const line of lines) {
        let event
        try { event = JSON.parse(line) } catch { malformed = true; continue }
        if (event?.type === 'session') {
          if (id || !idPattern.test(event.id) || (expected && event.id !== expected)) malformed = true
          id = event.id
          path = event.path
          if (!malformed) console.error('Freehand session', id)
          if (!malformed && env.FH_CODE_REX && !env.FH_CODE_VIEW_STARTED) {
            env.FH_CODE_VIEW_STARTED = '1'
            const {ensureDashboard} = await import('./dashboard.js')
            ensureDashboard(env.FH_CODE_REX,id).catch(()=>{})
          }
        }
        live.event(event)
        if (event?.type === 'result') {
          if (result) malformed = true
          result = event
        }
      }
    }
    const [code] = await Promise.all([closed, read()])
    if (signal.aborted) return
    if (malformed || !result || typeof result.summary !== 'string')
      throw Error('Invalid or incomplete Freehand events. No retry.')
    if (code !== 0 || !['done','replied'].includes(result.status)) {
      const tag = result.error_code ? result.status + ' (' + result.error_code + ')' : result.status
      throw Error('Freehand stopped: ' + tag + ' ' + result.summary.slice(-600))
    }
    if (!id) throw Error('Invalid or incomplete Freehand events. No retry.')
    return {id, path, summary:result.summary.trim(), usage:result.usage}
  } finally {
    live.clear()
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
    'fh-code goal [--resume FULL_ID] [--max 12] [--minutes 240] [--model NAME] [--effort LEVEL] [--solo | --swarm SESSION_ID] -- "goal or -" [CHECK ARG...]' :
    persistUsage
  const {values, positionals} = parseArgs({args, allowPositionals:true, options:{
    ...(goalMode ? {swarm:{type:'string'},solo:{type:'boolean'}} : {}),
    help:{type:'boolean'}, resume:{type:'string'}, max:{type:'string',default:goalMode?'12':'4'},
    minutes:{type:'string',default:goalMode?'240':'60'}, model:{type:'string'}, effort:{type:'string'}
  }})
  if (values.help) return console.log(usage +
    (goalMode ? '\nAuto: high/low handoffs and optional Rex pair. --solo disables both.\nOptional local check: 0 accepts, 1 requests repair, other errors stop. Use repeatable checks only.' : '') + '\nLimits apply between replies. Ctrl-C stops. Use only an idle session.')
  const max = Number(values.max), minutes = Number(values.minutes)
  let id = values.resume
  if (!positionals.length || (!goalMode && positionals.length !== 1) || !Number.isInteger(max) || max < 1 || max > 50 ||
      !Number.isInteger(minutes) || minutes < 1 || minutes > 1440 ||
      (values.effort !== undefined && !/^(low|medium|high|xhigh|max|persistent)$/.test(values.effort)) ||
      (id !== undefined && !idPattern.test(id))) throw Error(usage)
  if (process.env.FREEHAND_SESSION) throw Error('Start persist from a separate terminal outside Freehand.')
  const goal = positionals[0] === '-' ? readFileSync(0,'utf8') : positionals[0]
  if (!goal.trim()) throw Error(usage)
  const check = positionals.slice(1)
  if (check.length && !check[0]) throw Error(usage)
  if (values.solo && values.swarm !== undefined) throw Error(usage)
  const auto = goalMode && !values.solo
  const env = {...process.env}
  delete env.FH_CODE_REX
  delete env.FH_CODE_MODEL
  const session = values.swarm ?? process.env.REX_SESSION
  if (auto && session !== undefined) {
    try {
      if (!/^session:[a-f0-9-]{36}$/.test(session)) throw Error('Expected a full Rex session ID')
      const {rex} = await import('./tools.js')
      await rex.panes(session)
      env.FH_CODE_REX = session
      if (values.model) env.FH_CODE_MODEL = values.model
    } catch (error) {
      if (values.swarm !== undefined) throw error
      console.error('Rex unavailable. Continuing without parallel workers.')
    }
  }
  const leadEffort = values.effort ?? (auto ? 'high' : undefined)
  let effort = leadEffort
  const instruction = (auto ?
    `Finish directly. Batch independent reads with fh-code gather(items, fn). Check errors. Stay in scope. Never replay uncertain actions or nest loops.
End with one marker on its own line: FH_DONE verified, FH_STOP blocked or awaiting permission, FH_MORE progress with next step, FH_EXEC short plan for routine work at low effort, FH_REVIEW back to high for review. Include a short summary.` +
    (env.FH_CODE_REX ? '\nOnly for 2-4 substantial independent changes: fh-code - with return dispatch([{task,files,check},...],sharedNotes) from HEAD. Use disjoint paths and test argv. Work locally, then return collect() once (timeout_s 900). Avoid polling. Inspect sensitive diffs before integrating.' : '')
    : protocol + (values.solo ? '\nWork alone.' : '')) + (check.length ? '\nFinal acceptance command (run by host): ' + JSON.stringify(check) : '')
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
      if (effort) flags.push('--effort', effort)
      const message = n === 1 ? instruction + '\n\nGoal:\n' + goal : followup
      console.error('Reply', n, 'of', max, effort ?? '')
      const reply = await turn(flags, message, controller.signal, id, env)
      if (controller.signal.aborted) { process.exitCode = 130; return }
      id = reply.id
      const u = reply.usage
      if (u && Number.isFinite(u.model_calls)) {
        const inTok = Number.isFinite(u.input_tokens) ? u.input_tokens : 0
        const caTok = Number.isFinite(u.cached_tokens) ? u.cached_tokens : 0
        const outTok = Number.isFinite(u.output_tokens) ? u.output_tokens : 0
        const cachePct = inTok > 0 ? Math.round(100 * caTok / inTok) : 0
        const cost = Number.isFinite(u.cost_usd) && u.cost_usd > 0 ? ' · $' + u.cost_usd.toFixed(2) : ''
        console.error(`Usage: ${u.model_calls} calls · ${inTok.toLocaleString('en-US')} in (${cachePct}% cached) · ${outTok.toLocaleString('en-US')} out${cost}`)
      }
      const parts = reply.summary.split('\n')
      const marker = parts.at(-1).trim()
      const execute = auto && effort === leadEffort && leadEffort !== 'low' && leadEffort !== 'persistent' && marker === 'FH_EXEC'
      const review = auto && effort === 'low' && leadEffort !== 'low' && (marker === 'FH_REVIEW' || marker === 'FH_DONE')
      const text = (execute || review || /^FH_(DONE|MORE|STOP)$/.test(marker)) ? parts.slice(0,-1).join('\n').trim() : reply.summary
      const done = !review && marker === 'FH_DONE' && Boolean(text)
      const outstanding = done && auto && reply.path && await (await import('./batch.js')).pending(reply.path)
      if (done && !outstanding && (!check.length || await verify(check, controller.signal))) {
        console.log(text)
        return
      }
      if (controller.signal.aborted) { process.exitCode = 130; return }
      if (outstanding) {
        console.error('Pending worker receipts:', outstanding)
        followup = 'Use fh-code - with return collect() before finishing. Inspect results. Never replay a pending job.'
      } else if (execute || review) {
        effort = execute ? 'low' : leadEffort
        followup = execute ? 'Implement the plan. End with FH_REVIEW or FH_STOP.' :
          'Review the changes and verify the goal. Same markers.'
      } else if (done) {
        console.error('Acceptance check exited 1')
        followup = 'Local check exited 1. Diagnose and fix within scope. Same markers.'
      } else {
        if (text) console.log(text)
        followup = next
      }
      let reason
      if (!done && !execute && !review && marker !== 'FH_MORE') reason = 'Blocked or missing continuation marker'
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

import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

const usage = 'fh-code persist [--resume FULL_ID] [--max 4] [--minutes 60] [--model NAME] -- "goal or -"'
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

export async function persist(args) {
  const {values, positionals} = parseArgs({args, allowPositionals:true, options:{
    help:{type:'boolean'}, resume:{type:'string'}, max:{type:'string',default:'4'},
    minutes:{type:'string',default:'60'}, model:{type:'string'}
  }})
  if (values.help) return console.log(usage + '\nLimits apply between replies. Ctrl-C stops. Use only an idle session.')
  const max = Number(values.max), minutes = Number(values.minutes)
  let id = values.resume
  if (positionals.length !== 1 || !Number.isInteger(max) || max < 1 || max > 50 ||
      !Number.isInteger(minutes) || minutes < 1 || minutes > 1440 ||
      (id !== undefined && !idPattern.test(id))) throw Error(usage)
  if (process.env.FREEHAND_SESSION) throw Error('Start persist from a separate terminal outside Freehand.')
  const goal = positionals[0] === '-' ? readFileSync(0,'utf8') : positionals[0]
  if (!goal.trim()) throw Error(usage)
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
      const message = n === 1 ? protocol + '\n\nGoal:\n' + goal :
        'Continue the same goal within its original scope. Verify progress. End with FH_DONE, FH_MORE or FH_STOP.'
      console.error('Reply', n, 'of', max)
      const reply = await turn(flags, message, controller.signal, id)
      if (controller.signal.aborted) { process.exitCode = 130; return }
      id = reply.id
      const parts = reply.summary.split('\n')
      const marker = parts.at(-1).trim()
      const text = /^FH_(DONE|MORE|STOP)$/.test(marker) ? parts.slice(0,-1).join('\n').trim() : reply.summary
      if (text) console.log(text)
      if (marker === 'FH_DONE' && text) return
      let reason
      if (marker !== 'FH_MORE') reason = 'Blocked or missing continuation marker'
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

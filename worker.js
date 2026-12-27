import { progress } from './live.js'
// Invoked in a fresh Rex worktree. No inherited orchestrator conversation.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const [model, maxCalls, maxOutput, prompt, effort] = process.argv.slice(2)
const env = {...process.env}
delete env.FH_CODE_REX
delete env.FH_CODE_MODEL
delete env.FREEHAND_SESSION
const child = spawn('freehand', ['--model', model, ...(effort ? ['--effort', effort] : []), '--json', '-p', '-'], {
  env, stdio:['pipe','pipe','inherit']
})
const close = new Promise(resolve => {
  child.once('error', e => console.error(e.message))
  child.once('close', resolve)
})
child.stdin.on('error', () => {})
child.stdin.end(prompt)
let session, result, calls = 0, stopped
function interrupt(reason) {
  if (stopped) return
  stopped = reason
  child.kill('SIGINT')
}
process.on('SIGINT', () => interrupt('interrupted'))
process.on('SIGTERM', () => interrupt('terminated'))
const live = progress(process.stdout)
for await (const line of createInterface({input:child.stdout})) {
  if (stopped) {
    try {
      const ev = JSON.parse(line)
      if (ev?.type === 'result') result = ev
    } catch {}
    continue
  }
  try {
    const event = JSON.parse(line)
    if (event.type === 'session') {
      if (event.resumed || session) throw Error('Expected a fresh session')
      session = event.path
      console.log('Worker session', event.id)
    }
    if (event.type === 'model_call') {
      live.clear()
      calls++
      console.log('●',model,effort || '', '· call',calls,'/ target',maxCalls)
      if (calls > Number(maxCalls)) interrupt('call budget reached')
      // Freehand 0.1.5 saves counters between steps. Never poll the model.
      if (calls > 1 && !stopped) {
        const meta = JSON.parse(readFileSync(join(session,'.state','meta.json'),'utf8'))
        if (!Number.isFinite(meta.output_tokens)) throw Error('Missing output counter')
        console.log('  Output',meta.output_tokens,'/ target',maxOutput,'· tools',meta.tool_calls ?? 0)
        if (meta.output_tokens >= Number(maxOutput)) interrupt('output budget reached')
      }
    }
    live.event(event)
    if (event.type === 'result') result = event
  } catch (err) { interrupt(err.message) }
}
live.clear()
const code = await close
const u = result?.usage
if (u) console.log('Usage', JSON.stringify({calls:u.model_calls,input:u.input_tokens,
  cached:u.cached_tokens,output:u.output_tokens,
  ...(Number.isFinite(u.cost_usd) && u.cost_usd > 0 ? {cost_usd: Number(u.cost_usd.toFixed(4))} : {})}))
if (stopped || code !== 0 || !session || !calls || result?.status !== 'done') {
  const detail = result?.error_code ? result.status + ' (' + result.error_code + ')' : result?.status
  const msg = stopped || (detail ? detail + (result?.summary ? ': ' + result.summary.slice(-400) : '') : 'Incomplete worker')
  console.error(msg)
  process.exitCode = 1
}

import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

// Counters only. No command names, paths, arguments, source, results or model text.
const start = performance.now()
const zero = {calls:0,failed:0,commands:0,commandBytes:0,readBytes:0,itemErrors:0,rawBytes:0,returnedBytes:0,folds:0,restores:0,ms:0}
export const meter = {...zero}
const limit = 4*1024*1024
const valid = n => Number.isSafeInteger(n) && n >= 0
const session = () => process.env.FREEHAND_SESSION

export async function usage(home = session()) {
  if (!home || !isAbsolute(home)) return null
  const get = async path => JSON.parse(await readFile(join(home,path),'utf8'))
  const [config,meta] = await Promise.all([get('config.json'),get('.state/meta.json')])
  return {
    model:typeof config.model==='string' ? config.model : null,
    window:valid(config.context_window) ? config.context_window : null,
    context:valid(meta.last_context_tokens) ? meta.last_context_tokens : null,
    modelCalls:valid(meta.model_calls) ? meta.model_calls : null,
    toolCalls:valid(meta.tool_calls) ? meta.tool_calls : null,
    input:valid(meta.input_tokens) ? meta.input_tokens : null,
    cached:valid(meta.cached_tokens) ? meta.cached_tokens : null,
    output:valid(meta.output_tokens) ? meta.output_tokens : null,
    usd:meta.cost_known===true && Number.isFinite(meta.cost_usd) && meta.cost_usd>=0 ? meta.cost_usd : null
  }
}

// A conservative response-size policy, not a byte-to-token conversion.
export function policy(snapshot) {
  const {window,context} = snapshot ?? {}
  if (!window || !valid(context)) return {source:'fallback',bytes:4096}
  const used = context / window
  const remaining = Math.max(0,window-context)
  const cap = used >= 0.95 ? 512 : used >= 0.85 ? 1024 : used >= 0.75 ? 2048 : used >= 0.5 ? 4096 : 8192
  return {source:'session',window,context,remaining,bytes:Math.max(512,Math.min(cap,Math.floor(remaining/8)))}
}
export async function budget() { return policy(await usage().catch(()=>null)) }

async function logPath(create) {
  if (!session() || !isAbsolute(session())) throw Error('Stats require a Freehand session')
  const state = join(session(),'.state')
  if (create) await mkdir(state,{mode:0o700}).catch(e=>{if (e.code!=='EEXIST') throw e})
  const info = await lstat(state)
  if (!info.isDirectory() || info.uid !== process.getuid()) throw Error('Invalid session state directory')
  return join(state,'fh-code-metrics.jsonl')
}
async function log(flags,create=false) {
  const path = await logPath(create)
  const file = await open(path,flags|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600)
  const stat = await file.stat()
  if (!stat.isFile() || stat.uid!==process.getuid() || stat.mode & 0o077 || stat.nlink!==1) {
    await file.close()
    throw Error('Invalid metrics file')
  }
  return {file,size:stat.size}
}
export async function record(failed) {
  if (!session()) return
  let handle
  try {
    const autoCreate = process.env.FH_CODE_STATS === '1'
    handle = await log(constants.O_WRONLY | constants.O_APPEND | (autoCreate ? constants.O_CREAT : 0), autoCreate)
    if (handle.size >= limit) return
    const row = {...meter,at:Date.now(),calls:1,failed:Number(failed),ms:Math.round(performance.now()-start)}
    await handle.file.writeFile(JSON.stringify(row)+'\n')
  } catch (e) {
    if (e.code!=='ENOENT') console.error('fh-code: metrics not recorded')
  } finally { await handle?.file.close().catch(()=>{}) }
}
export async function stats(args) {
  const [mode='show'] = args
  if (args.length>1 || !['on','off','show','--today'].includes(mode)) throw Error('Usage: fh-code stats [on|off|--today]')
  if (mode==='off') {
    try { await unlink(await logPath(false)) } catch (e) { if (e.code!=='ENOENT') throw e }
    return {enabled:false,cleared:true}
  }
  const snapshot = await usage().catch(()=>null)
  let handle
  try { handle = await log(constants.O_RDONLY | (mode==='on'?constants.O_CREAT:0), mode==='on') }
  catch (e) { if (e.code==='ENOENT') return {enabled:false,session:snapshot}; throw e }
  const totals = {...zero}
  const since = mode==='--today' ? new Date().setHours(0,0,0,0) : 0
  try {
    if (handle.size>limit+65536) throw Error('Invalid metrics size')
    for (const line of (await handle.file.readFile('utf8')).split('\n')) {
      if (!line) continue
      const row = JSON.parse(line)
      if (!valid(row.at) || !Object.keys(zero).every(k=>valid(row[k]))) throw Error('Invalid metrics row')
      if (row.at>=since) for (const k in totals) totals[k]+=row[k]
    }
  } finally { await handle.file.close() }
  return {enabled:true,full:handle.size>=limit,totals,session:snapshot}
}

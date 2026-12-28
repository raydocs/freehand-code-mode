import { meter } from './usage.js'
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

const refPattern = /^f_[a-f0-9]{24}$/
const lifetime = 60 * 60 * 1000
const maxBytes = 16 * 1024 * 1024
const bytes = text => Buffer.byteLength(text)

function session() {
  const home = process.env.FREEHAND_SESSION
  if (!home || !isAbsolute(home)) throw Error('Folding requires an active Freehand session')
  return home
}

export function foldBudget(arg) {
  if (!/^\d+$/.test(arg) || Number(arg) < 512 || Number(arg) > 65536)
    throw Error('Expected --fold BYTES (512 to 65536) followed by a script or search')
  session()
  return Number(arg)
}

async function directory(create) {
  const state = join(session(), '.state')
  const dir = join(state, 'fh-code-folds')
  for (const path of [state, dir]) {
    if (create) await mkdir(path, {mode:0o700}).catch(e => { if (e.code !== 'EEXIST') throw e })
    const stat = await lstat(path)
    if (!stat.isDirectory() || stat.uid !== process.getuid() || (path === dir && (stat.mode & 0o077)))
      throw Error('Expected a private fold directory in the current session')
  }
  return dir
}

// Clean up opportunistically, never run a daemon or evict live references to make space.
async function save(id, json) {
  const dir = await directory(true)
  let total = bytes(json)
  const cutoff = Date.now() - lifetime
  for (const name of await readdir(dir)) {
    if (!refPattern.test(name)) continue
    const path = join(dir,name)
    try {
      const stat = await lstat(path)
      if (!stat.isFile()) continue
      if (stat.mtimeMs <= cutoff) await unlink(path)
      else total += stat.size
    } catch (e) { if (e.code !== 'ENOENT') throw e }
  }
  if (total > 4 * maxBytes) throw Error('Fold storage full (64 MiB per session). Filter the result.')
  const path = join(dir,id)
  const file = await open(path,'wx',0o600)
  try { await file.writeFile(json) }
  catch (e) { await unlink(path).catch(()=>{}); throw e }
  finally { await file.close() }
}

async function raw(id) {
  if (typeof id !== 'string' || !refPattern.test(id)) throw Error('Invalid fold ID')
  try {
    const path = join(await directory(false),id)
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > maxBytes)
        throw Error('Invalid fold file')
      if (stat.mtimeMs <= Date.now() - lifetime) {
        await unlink(path)
        throw Error('Fold expired')
      }
      const text = await file.readFile('utf8')
      meter.restores++
      return text
    } finally { await file.close() }
  } catch (e) {
    if (e.code === 'ENOENT') throw Error('Fold not found in this session or expired')
    throw e
  }
}

export async function unfold(id) {
  return JSON.parse(await raw(id))
}

// CLI pages reassemble to the exact serialized JSON. Don't split a surrogate pair.
export async function page([id, offset = '0', ...extra]) {
  if (extra.length || !/^\d+$/.test(offset)) throw Error('Usage: fh-code unfold ID [OFFSET]')
  const json = await raw(id)
  const start = Number(offset)
  if (start >= json.length || /[\uDC00-\uDFFF]/.test(json[start])) throw Error('Invalid offset')
  let end = Math.min(start + 4096,json.length)
  if (end < json.length && /[\uDC00-\uDFFF]/.test(json[end])) end--
  return {text:json.slice(start,end),next:end < json.length ? end : null}
}

function preview(value, json) {
  const text = typeof value === 'string' ? value : json
  return {first:text.slice(0,80).replace(/[\uD800-\uDBFF]$/,''),last:text.slice(-80).replace(/^[\uDC00-\uDFFF]/,'')}
}

// Replace the largest successes first. Size deltas avoid re-encoding the entire batch per slot.
function compactBatch({values, errors}, folded, budget) {
  if (values.length * 2 > budget) return
  const result = {folded,values,errors}
  let size = bytes(JSON.stringify(result))
  const slots = values.map((v,i) => ({i,size:bytes(JSON.stringify(v))}))
    .filter(s => s.size > 32).sort((a,b) => b.size - a.size)
  for (const slot of slots) {
    const marker = {$folded:true,bytes:slot.size}
    const original = values[slot.i]
    size += bytes(JSON.stringify(marker)) - slot.size
    values[slot.i] = marker
    if (size > budget) continue
    const full = {...marker,...preview(original,JSON.stringify(original))}
    if (size + bytes(JSON.stringify(full)) - bytes(JSON.stringify(marker)) <= budget) values[slot.i] = full
    return JSON.stringify(result)
  }
}

// The ID always restores the entire result, even if only the error count fits.
function digest(json, budget, id) {
  const value = JSON.parse(json)
  const folded = {id,bytes:bytes(json)}
  const fallback = {folded}
  if (Array.isArray(value?.values) && value.errors && typeof value.errors === 'object' && Object.keys(value).length === 2) {
    folded.items = value.values.length
    folded.errorCount = Object.keys(value.errors).length
    if (bytes(JSON.stringify({folded,errors:value.errors})) <= budget) {
      fallback.errors = value.errors
      const batch = compactBatch(value, folded, budget)
      if (batch) return batch
    }
  }
  const note = JSON.stringify({...fallback,...preview(value,json)})
  return bytes(note) <= budget ? note : JSON.stringify(fallback)
}

export async function fold(json, budget) {
  if (bytes(json) <= budget) return json
  if (bytes(json) > maxBytes) throw Error('Result exceeds 16 MiB. Filter it before folding.')
  const id = 'f_' + randomBytes(12).toString('hex')
  const note = digest(json,budget,id)
  await save(id,json)
  meter.folds++
  return note
}

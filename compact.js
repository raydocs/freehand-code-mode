import { createHash } from 'node:crypto'
import { constants, lstatSync, renameSync, unlinkSync } from 'node:fs'
import { lstat, open, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { parseArgs } from 'node:util'

const maxTranscriptBytes = 64 * 1024 * 1024
const marker = '[compacted by fh-code:'
const sha256 = buf => createHash('sha256').update(buf).digest('hex')

function parseIntOpt(raw, name, min, max) {
  if (!/^\d+$/.test(raw)) throw Error(`Invalid --${name} (expected ${min} to ${max})`)
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n < min || n > max) throw Error(`Invalid --${name} (expected ${min} to ${max})`)
  return n
}

function takeHead(lines, maxChars) {
  const out = lines.slice(0, 6).join('\n')
  if (out.length <= maxChars) return out
  let end = maxChars
  if (end > 0 && out.charCodeAt(end - 1) >= 0xd800 && out.charCodeAt(end - 1) <= 0xdbff) end--
  return out.slice(0, end)
}

function takeTail(lines, maxChars) {
  const out = lines.slice(-6).join('\n')
  if (out.length <= maxChars) return out
  let start = out.length - maxChars
  if (start < out.length && out.charCodeAt(start) >= 0xdc00 && out.charCodeAt(start) <= 0xdfff &&
      start > 0 && out.charCodeAt(start - 1) >= 0xd800 && out.charCodeAt(start - 1) <= 0xdbff) {
    start++
  }
  return out.slice(start)
}

function shrink(str, minChars) {
  if (typeof str !== 'string' || str.length < minChars || str.includes(marker)) return null
  const lines = str.split(/\r?\n/)
  const head = takeHead(lines, 600)
  const tail = takeTail(lines, 600)
  const omitted = str.length - head.length - tail.length
  if (omitted <= 200) return null
  return `${head}\n...${marker} ${omitted} chars omitted; raw logs remain in $FREEHAND_SESSION/log/outputs/]...\n${tail}`
}

async function readTranscript(path) {
  let handle
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1)
      throw Error('Invalid transcript.json')
    if (info.size > maxTranscriptBytes)
      throw Error('transcript.json exceeds 64 MiB safety limit')
    const rawBuf = await handle.readFile()
    return {info, rawBuf, hash: sha256(rawBuf)}
  } finally {
    await handle?.close().catch(() => {})
  }
}

// Safely compact only bulky tool-output bodies in $FREEHAND_SESSION/transcript.json.
// Never delete, reorder, or modify call_id / tool_use_id / reasoning / encrypted_content items.
export async function compact(args = []) {
  const {values} = parseArgs({args, options:{
    'dry-run': {type:'boolean'},
    'keep-last': {type:'string'},
    'min-chars': {type:'string'},
  }})
  const dryRun = Boolean(values['dry-run'])
  const keepLast = parseIntOpt(values['keep-last'] ?? '12', 'keep-last', 0, 500)
  const minChars = parseIntOpt(values['min-chars'] ?? '4000', 'min-chars', 500, 1000000)

  const home = process.env.FREEHAND_SESSION
  if (!home || !isAbsolute(home)) throw Error('compact requires an active Freehand session (FREEHAND_SESSION)')
  const homeInfo = await lstat(home)
  if (!homeInfo.isDirectory() || homeInfo.uid !== process.getuid())
    throw Error('Invalid FREEHAND_SESSION directory')

  const path = join(home, 'transcript.json')
  const origLstat = lstatSync(path, {bigint: true})
  if (!origLstat.isFile() || origLstat.nlink !== 1n || origLstat.uid !== BigInt(process.getuid()))
    throw Error('Invalid transcript.json')
  const {info: origInfo, rawBuf, hash: origHash} = await readTranscript(path)
  if (BigInt(origInfo.ino) !== origLstat.ino || BigInt(origInfo.size) !== origLstat.size)
    throw Error('transcript.json changed during compaction; retry when idle')

  const doc = JSON.parse(rawBuf.toString('utf8'))
  const isWrapped = Boolean(doc && typeof doc === 'object' && !Array.isArray(doc) && Array.isArray(doc.items))
  const items = isWrapped ? doc.items : (Array.isArray(doc) ? doc : null)
  if (!items || !items.every(it => it && typeof it === 'object' && !Array.isArray(it)))
    throw Error('Expected transcript.json to hold {"items": [...]} or [...]')

  const cutoff = Math.max(0, items.length - keepLast)
  let compactedOutputs = 0
  for (let i = 0; i < cutoff; i++) {
    const item = items[i]
    if (item.type === 'function_call_output' && typeof item.output === 'string') {
      const next = shrink(item.output, minChars)
      if (next !== null) {
        item.output = next
        compactedOutputs++
      }
    } else if (item.role === 'user' && Array.isArray(item.content)) {
      for (const block of item.content) {
        if (block && typeof block === 'object' && block.type === 'tool_result' && typeof block.content === 'string') {
          const next = shrink(block.content, minChars)
          if (next !== null) {
            block.content = next
            compactedOutputs++
          }
        }
      }
    }
  }

  const bytesBefore = rawBuf.length
  const nextJson = JSON.stringify(isWrapped ? {...doc, items} : items)
  const nextBytes = Buffer.byteLength(nextJson)
  const shouldWrite = !dryRun && compactedOutputs > 0 && nextBytes < bytesBefore
  if (shouldWrite) {
    const tmp = join(home, `.transcript.fh-compact-${process.pid}-${Date.now()}.tmp`)
    try {
      await writeFile(tmp, nextJson, {flag: 'wx', mode: 0o600})
      const current = await readTranscript(path)
      if (current.info.ino !== origInfo.ino || current.info.size !== origInfo.size || current.hash !== origHash) {
        throw Error('transcript.json changed during compaction; retry when idle')
      }
      // Synchronous check-and-replace with no async yields before renameSync.
      let writerBusy = false
      try {
        lstatSync(join(home, 'transcript.json.tmp'))
        writerBusy = true
      } catch (e) {
        if (e?.code !== 'ENOENT') throw e
      }
      if (writerBusy) throw Error('transcript.json changed during compaction; retry when idle')
      const live = lstatSync(path, {bigint: true})
      if (
        !live.isFile() ||
        live.nlink !== 1n ||
        live.uid !== BigInt(process.getuid()) ||
        live.ino !== origLstat.ino ||
        live.size !== origLstat.size ||
        live.mtimeNs !== origLstat.mtimeNs ||
        live.ctimeNs !== origLstat.ctimeNs
      ) {
        throw Error('transcript.json changed during compaction; retry when idle')
      }
      renameSync(tmp, path)
    } catch (err) {
      try { unlinkSync(tmp) } catch {}
      throw err
    }
  }
  const bytesAfter = compactedOutputs > 0 && nextBytes < bytesBefore ? nextBytes : bytesBefore
  return {
    dryRun,
    items: items.length,
    keepLast,
    compactedOutputs,
    bytesBefore,
    bytesAfter,
    savedBytes: Math.max(0, bytesBefore - bytesAfter),
  }
}

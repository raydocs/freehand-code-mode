#!/usr/bin/env node
import { Console } from 'node:console'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { fold, foldBudget, page } from './fold.js'
import { budget, meter, record, stats } from './usage.js'
import * as tools from './tools.js'

const [file, ...args] = process.argv.slice(2)
const help = `Freehand Code Mode  ·  local tools, bounded results

  fh-code demo [--html FILE] [--json]      offline, no models or API keys
  fh-code eval plan skill|workers TASK...  create a matched study template
  fh-code eval score TRIALS.json           compare matched Freehand sessions
  fh-code eval sessions [--home DIR] [--limit N|--all] [--json]  real session telemetry
  fh-code auto [--plan] [--fold] [-t|--text] [-n|--numbered] [-o|--outline] [--rev REF] [--match TEXT | --regex RE] [-C|--context N] [--lines A:B] -- FILE[:A-B[,C-D]]...|DIR
  fh-code [--fold BYTES|auto] (-e|--eval CODE | <file.js|->) [args...]
  fh-code compact [--dry-run] [--keep-last N] [--min-chars N]
  fh-code unfold ID [OFFSET]               page through a saved result
  fh-code check -- COMMAND [ARGS...]       quiet success, first diagnostic and failure tail
  fh-code route [--lead astra|opus] -- TASK    local decision only
  fh-code hybrid [--lead astra|opus]          foreground, one model per user turn
  fh-code nexus [setup|status]             optional pinned DeepSeek 1214 worker (macOS)
  fh-code budget | stats [on|off|--today]  current session
  fh-code lessons [query] | checkpoint [save|show|clear]
  fh-code search SERVER [query] | discover SERVER [query] | describe SERVER TOOL
  fh-code dashboard [SESSION_ID] | board JOURNAL [--follow]
  fh-code goal --help | persist --help

Trusted local JS with full shell permissions. Return a JSON value.
Helpers: args, ${Object.keys(tools).join(', ')}
fh.read, fh.json, fh.head, fh.tail, fh.lines, fh.numbered, fh.grep. Independent reads: gather(items, fn, {concurrency, timeout, signal}).
Env: FH_CODE_MAX_BYTES (512–65536), FH_CODE_AUTO_FOLD=1, FH_CODE_STATS=1.`

let measured = false
try { await main() }
catch (err) {
  console.error('fh-code:', err?.message ?? String(err))
  process.exitCode = 1
} finally {
  if (measured) await record(Boolean(process.exitCode))
}

async function main() {
  if (!file || ['-h','--help'].includes(file)) return console.log(help)
  if (file==='demo' || file==='eval') return (await import('./evaluation.js')).evaluate(args)
  if (file==='dashboard') return (await import('./dashboard.js')).dashboard(args)
  if (file==='board') return (await import('./board.js')).board(args)
  if (file==='persist' || file==='goal') return (await import('./persist.js')).persist(args,file==='goal')
  if (file==='hybrid' || file==='route') return (await import('./hybrid.js')).hybrid(file,args)
  if (file==='nexus') return output((await import('./nexus.js')).nexus(args))
  if (file==='stats') return output(await stats(args))
  if (file==='budget') return output(await budget())
  if (file==='checkpoint') return output(await (await import('./project.js')).checkpoint(args))
  if (file==='compact') return output(await (await import('./compact.js')).compact(args))
  measured = true
  if (file==='lessons') return output(await (await import('./project.js')).lessons(args.join(' ')))
  if (file==='check') {
    if (args[0]!=='--' || !args[1]) throw new Error('Usage: fh-code check -- COMMAND [ARGS...]')
    return (await import('./check.js')).check(args.slice(1))
  }
  if (file==='unfold') return output(await page(args))
  if (file==='auto') {
    const {result,bytes,plainText} = await tools.fh.auto(args,tools.gather)
    return plainText ? outputText(result,bytes) : output(result,bytes)
  }
  let bytes = null, script = file, inlineSource = null
  if (file==='--fold') {
    const size = args.shift()
    bytes = foldBudget(size==='auto' ? String((await budget()).bytes) : size)
    script = args.shift()
    if (!script) throw Error('Expected a script or search after --fold BYTES')
  }
  if (script==='-e' || script==='--eval') {
    inlineSource = args.shift()
    if (inlineSource===undefined) throw Error('Expected JavaScript source after -e/--eval')
  }
  globalThis.console = new Console(process.stderr)
  return output(await executeProgram(script, inlineSource),bytes)
}

function maxOutputBytes() {
  const raw = process.env.FH_CODE_MAX_BYTES
  if (!raw) return 65536
  if (!/^\d+$/.test(raw) || Number(raw) < 512 || Number(raw) > 65536)
    throw new Error('Invalid FH_CODE_MAX_BYTES (expected 512 to 65536)')
  return Number(raw)
}

function resolveFoldBudget(rawBytes, explicitBytes) {
  const limit = maxOutputBytes()
  let effBytes = explicitBytes
  if (!effBytes && rawBytes > limit) {
    if (process.env.FH_CODE_AUTO_FOLD === '1' && process.env.FREEHAND_SESSION && isAbsolute(process.env.FREEHAND_SESSION)) {
      effBytes = limit
    } else {
      throw new Error(
        limit === 65536
          ? 'Result exceeds 64 KiB. Filter it before returning.'
          : `Result exceeds ${limit} bytes (FH_CODE_MAX_BYTES). Filter it before returning.`
      )
    }
  }
  return effBytes
}

function truncateUtf8(str, maxBytes) {
  if (maxBytes <= 0) return ''
  const buf = Buffer.from(str, 'utf8')
  if (buf.length <= maxBytes) return str
  let end = maxBytes
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--
  return buf.subarray(0, end).toString('utf8')
}

async function outputText(text, bytes) {
  meter.rawBytes = Buffer.byteLength(text)
  const effBytes = resolveFoldBudget(meter.rawBytes, bytes)
  let out = text
  if (effBytes && meter.rawBytes > effBytes) {
    const foldedJson = await fold(JSON.stringify(text), effBytes)
    const parsed = JSON.parse(foldedJson)
    const id = parsed.folded?.id
    const unfoldCmd = effBytes < 8192 ? `FH_CODE_MAX_BYTES=8192 fh-code unfold ${id}` : `fh-code unfold ${id}`
    const footer = `\n...[folded ${meter.rawBytes} bytes -> id=${id}; run: ${unfoldCmd}]`
    const footerBytes = Buffer.byteLength(footer)
    const headBudget = Math.max(0, effBytes - footerBytes - 1)
    out = headBudget > 0 ? truncateUtf8(text, headBudget) + footer : footer.trimStart()
  }
  meter.returnedBytes = Buffer.byteLength(out)
  process.stdout.write(out + '\n')
}

async function output(value,bytes) {
  const json = JSON.stringify(value)
  if (json === undefined) throw new Error('Return a JSON value from your script')
  meter.rawBytes = Buffer.byteLength(json)
  const effBytes = resolveFoldBudget(meter.rawBytes, bytes)
  const text = effBytes ? await fold(json,effBytes) : json
  meter.returnedBytes = Buffer.byteLength(text)
  process.stdout.write(text+'\n')
}

async function executeProgram(script, inlineSource = null) {
  if (inlineSource !== null) {
    const AsyncFunction = (async () => {}).constructor
    const execute = new AsyncFunction(...Object.keys(tools), 'args', '"use strict";\n' + inlineSource)
    return execute(...Object.values(tools), args)
  }
  if (script==='search' || script==='discover') {
    if (!args.length) throw new Error('Expected a Freehand MCP server name')
    return tools.search(args[0], args.slice(1).join(' '), {brief:script==='discover'})
  }
  if (script==='describe') {
    if (args.length!==2) throw Error('Usage: fh-code describe SERVER TOOL')
    return tools.describe(...args)
  }
  const source = readFileSync(script === '-' ? 0 : script, 'utf8')
  const AsyncFunction = (async () => {}).constructor
  const execute = new AsyncFunction(...Object.keys(tools), 'args', '"use strict";\n' + source)
  return execute(...Object.values(tools), args)
}

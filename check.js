import { meter } from './usage.js'
import { spawn } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import { constants } from 'node:os'

const diagnostic = /\b(?:fatal|panic|errors?|exceptions?|traceback|fail(?:ed|ures?)?|timeout)\b|\w(?:Error|Exception)\b|错误|失败|异常|超时/i

// Drain both streams. Keep one early diagnostic and a suffix, never the full build log.
export async function check([file, ...argv]) {
  if (!file) throw new Error('Usage: fh-code check -- COMMAND [ARGS...]')
  meter.commands++
  const child = spawn(file, argv, {stdio: ['ignore', 'pipe', 'pipe']})
  let tail = '', first = ''
  function inspect(line) {
    const text = stripVTControlCharacters(line.slice(0,2048)).trim()
    if (diagnostic.test(text.replace(/\b0\s+(?:errors?|failures?|failed)\b/gi,''))) first = text.slice(0,360)
  }
  for (const stream of [child.stdout, child.stderr]) {
    let pending = ''
    stream.setEncoding('utf8')
    stream.on('data', chunk => {
      meter.commandBytes += Buffer.byteLength(chunk)
      tail = (tail + chunk).slice(-2048)
      if (first) return
      const lines = chunk.split(/[\r\n]/)
      for (let i=0; i<lines.length; i++) {
        if (pending.length < 2048) pending = (pending + lines[i]).slice(0,2048)
        if (i === lines.length - 1) break
        inspect(pending)
        if (first) break
        pending = ''
      }
    })
    stream.on('end', () => { if (!first && pending) inspect(pending) })
  }
  const [code, signal] = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve([code, signal]))
  })
  meter.rawBytes = meter.commandBytes
  if (code === 0) { meter.returnedBytes=2; return console.log('OK') }
  process.exitCode = code ?? 128 + (constants.signals[signal] ?? 1)
  const status = 'FAIL ' + (signal ?? code)
  meter.returnedBytes = Buffer.byteLength(status)
  console.error(status)
  const lines = stripVTControlCharacters(tail).trim().split(/\r?\n/)
  let text = lines.slice(-12).join('\n').slice(-1200)
  if (first && !text.includes(first)) {
    const prefix = 'First match: ' + first + '\n'
    text = prefix + lines.slice(-11).join('\n').slice(-(1200 - prefix.length))
  }
  if (text) { meter.returnedBytes+=Buffer.byteLength(text)+1; console.error(text) }
}

import { spawn } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import { constants } from 'node:os'

// Drain both streams even for very noisy builds. Keep only a bounded suffix.
export async function check([file, ...argv]) {
  if (!file) throw new Error('Usage: fh-code check -- COMMAND [ARGS...]')
  const child = spawn(file, argv, {stdio: ['ignore', 'pipe', 'pipe']})
  let tail = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', chunk => { tail = (tail + chunk).slice(-2048) })
  }
  const [code, signal] = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve([code, signal]))
  })
  if (code === 0) return console.log('OK')
  process.exitCode = code ?? 128 + (constants.signals[signal] ?? 1)
  console.error('FAIL', signal ?? code)
  const text = stripVTControlCharacters(tail).trim().split(/\r?\n/).slice(-12).join('\n')
  if (text) console.error(text.slice(-1200))
}

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { run, call } from '../tools.js'
import assert from 'node:assert/strict'

const home = mkdtempSync(join(tmpdir(), 'fh-bench-'))
delete process.env.FREEHAND_SESSION
process.env.FREEHAND_HOME = home
try {
  await run('freehand',['mcp','add','demo','--',process.execPath,resolve('test/server.js')])
  const serial = [], composed = []
  for (let i = 0; i < 5; i++) {
    const start = performance.now()
    const ids = await call('demo','list')
    const rows = []
    for (const id of ids) rows.push(await call('demo','detail',{id}))
    const split = performance.now()
    const titles = await run(process.execPath,['cli.js','examples/tickets.js','demo'])
    serial.push(Math.round(split-start))
    composed.push(Math.round(performance.now()-split))
    assert.deepEqual(JSON.parse(titles),rows.map(r=>r.title))
    if (!i) console.log({rawBytes:Buffer.byteLength(JSON.stringify([ids,...rows])),summaryBytes:Buffer.byteLength(titles)})
  }
  console.log({serial,composed})
} finally { rmSync(home,{recursive:true,force:true}) }

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {render,ensureDashboard} from '../dashboard.js'
import {run,rex} from '../tools.js'

test('dashboard distinguishes live work, verified output and failures',()=>{
  const rows=[
    {name:'transport.ts',state:'running',calls:7,tools:6,output:900,activity:'检查设备身份'},
    {name:'protocol.ts',state:'verified',commit:'abcd123'},
    {name:'\x1b[2Jtests.ts',state:'failed'}
  ]
  const screen=render(rows)
  for(const word of ['1 active','RUNNING','7 calls','900 out','检查设备身份','VERIFIED','abcd123','FAILED'])
    assert.ok(screen.includes(word))
  assert.ok(!screen.includes('\x1b'))
  assert.ok(render(rows,{height:8,width:54}).split('\n').length<=8)
})

test('one live dashboard per Rex session', {skip:!process.env.TEST_REX}, async()=>{
  const session=JSON.parse(await run('rex',['new','--shell=none','--json','--','/bin/sleep','60'])).session_id
  try {
    await ensureDashboard(session)
    await ensureDashboard(session)
    const blocks=(await rex.panes(session)).blocks.filter(b=>b.label==='fh-code · Live')
    assert.equal(blocks.length,1)
    let output=''
    for(let i=0;i<20 && !output.includes('FH-CODE');i++){
      await new Promise(r=>setTimeout(r,100))
      output=await rex.tail(session,blocks[0].block_id)
    }
    assert.match(output,/FH-CODE/)
  } finally {await run('rex',['kill',session])}
})

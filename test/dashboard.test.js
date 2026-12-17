import {test} from 'node:test'
import assert from 'node:assert/strict'
import {render,ensureDashboard} from '../dashboard.js'
import {run,rex} from '../tools.js'

test('dashboard distinguishes live work, verified output and failures',()=>{
  const rows=[
    {name:'transport.ts',state:'running',calls:7,tools:6,output:900,updated:1000,phase:'检查设备身份'},
    {name:'protocol.ts',state:'verified',commit:'abcd123'},
    {name:'\x1b[2Jtests.ts',state:'failed'}
  ]
  const screen=render(rows,{now:1001000,expanded:true})
  for(const word of ['1 active','运行中','7 calls','900 out','检查设备身份','已验收','abcd123','FAILED'])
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

test('only recent work spins and verified jobs fold away',()=>{
  const rows=[{state:'running',name:'api',updated:1000,start:980,phase:'模型生成中',
    events:[{ts:970,title:'old'},{ts:975,title:'new',failed:true}]},
    {name:'done',state:'verified',commit:'abc1234'}]
  const frame=now=>render(rows,{now})
  assert.match(frame(1000000),/20s  模型生成中/)
  assert.notEqual(frame(1000000),frame(1000120))
  assert.match(frame(1090000),/等待更新/)
  assert.doesNotMatch(frame(1090000),/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]|abc1234|模型生成中/)
  assert.match(frame(1000000),/×.*\n.*new.*\n.*old/)
})

test('pipe emits sanitized tool descriptions without frames or private output',async()=>{
  const {progress}=await import('../live.js')
  let out=''
  const live=progress({write:s=>{out+=s}})
  live.event({type:'model_call'})
  live.event({type:'reasoning',text:'private'})
  live.event({type:'tool_start',args:{command:'private',description:'check\nfiles'}})
  live.event({type:'tool_end',output:'private'})
  live.clear()
  assert.equal(out,'  ↳ check files\n')
})

test('interactive progress counts streamed text without printing content',async()=>{
  const {progress}=await import('../live.js')
  let out=''
  const live=progress({isTTY:true,columns:80,write:s=>{out+=s}})
  try {
    live.event({type:'model_call'})
    live.event({type:'reasoning',delta:'private'})
    live.event({type:'text',delta:'secret'})
    await new Promise(resolve=>setTimeout(resolve,180))
    assert.match(out,/6 字符/)
    assert.doesNotMatch(out,/private|secret/)
  } finally { live.clear() }
})

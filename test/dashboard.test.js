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

test('description summarizes headless commands with redaction and prefers explicit description',async()=>{
  const {description}=await import('../live.js')
  assert.equal(description({description:'explicit\ntitle',command:'git status'}),'explicit title')
  assert.equal(description({command:'# comment\ncd /tmp/repo && git diff HEAD\nmore'}),'git diff HEAD')
  assert.equal(description({command:"cat <<'EOF'\nsecret body\nEOF"}),'cat')
  const redacted=description({command:"OPENAI_API_KEY='sk-123' curl --token secret99 -H 'Authorization: Bearer tok-abc' -H \"X-Api-Key: k-xyz\" -H 'Cookie: sid=999' https://example.com"})
  for (const secret of ['sk-123','secret99','tok-abc','k-xyz','sid=999'])
    assert.ok(!redacted.includes(secret),'leaked '+secret+' in '+redacted)
  assert.match(redacted,/OPENAI_API_KEY=\*\*\*/)
  assert.equal(description({command:''}),'执行工具')
})

test('dashboard renders cache and cost metrics and pairs parallel tool calls in one turn',async t=>{
  const screen=render([
    {name:'review',state:'running',calls:5,tools:8,output:1200,cache:92,cost:1.25,updated:1000,phase:'执行工具'}
  ],{now:1001000,width:110,color:false})
  assert.ok(screen.includes('cache 92%'))
  assert.ok(screen.includes('$1.25'))
  assert.ok(!screen.includes('\x1b'))

  const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises')
  const {join,resolve}=await import('node:path')
  const {tmpdir}=await import('node:os')
  const home=await mkdtemp(join(tmpdir(),'fh-dash-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const sid='20261227-120000-abcdef'
  const sdir=join(home,'sessions',sid)
  await mkdir(join(sdir,'.state'),{recursive:true})
  await mkdir(join(sdir,'log'),{recursive:true})
  await writeFile(join(sdir,'.state','meta.json'),JSON.stringify({
    status:'running',t0:1000,model_calls:1,tool_calls:2,input_tokens:1000,cached_tokens:900,
    output_tokens:50,cost_known:true,cost_usd:0.42
  }))
  await writeFile(join(sdir,'config.json'),JSON.stringify({model:'gpt-6.3-astra',context_window:100000}))
  const lines=[
    {ts:1001,turn:1,kind:'tool_call',args:JSON.stringify({command:'git status'})},
    {ts:1002,turn:1,kind:'tool_call',args:JSON.stringify({command:'git diff'})},
    {ts:1003,turn:1,kind:'tool_result',exit_code:0,duration_s:1.2},
    {ts:1004,turn:1,kind:'tool_result',exit_code:0,duration_s:2.5}
  ]
  await writeFile(join(sdir,'log','journal.jsonl'),lines.map(x=>JSON.stringify(x)).join('\n')+'\n')
  const {execFile}=await import('node:child_process')
  const {promisify}=await import('node:util')
  const code=`import {rowsFor} from ${JSON.stringify(resolve('dashboard.js'))};
console.log(JSON.stringify(rowsFor('session:00000000-0000-0000-0000-000000000000',['${sid}=Lead'])))`
  const {stdout}=await promisify(execFile)(process.execPath,['--input-type=module','-e',code],{env:{...process.env,FREEHAND_HOME:home}})
  const [row]=JSON.parse(stdout)
  assert.equal(row.cache,90)
  assert.equal(row.cost,0.42)
  assert.equal(row.events.length,2)
  assert.equal(row.events[0].title,'git status')
  assert.equal(row.events[0].seconds,2.5)
  assert.equal(row.events[1].title,'git diff')
  assert.equal(row.events[1].seconds,1.2)
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile, execFileSync} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'

function fixture(t, script, mode = 'persist', extra = {}) {
  const cwd = mkdtempSync(join(tmpdir(),'fh-persist-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const env = {...extra,REX_SERVER:process.env.REX_SERVER,HOME:cwd,PATH:cwd+':'+process.env.PATH,FREEHAND_HOME:join(cwd,'.freehand')}
  writeFileSync(join(cwd,'freehand'),script,{mode:0o700})
  return (...args)=>promisify(execFile)(process.execPath,[resolve('cli.js'),mode,...args],
    {cwd,env,timeout:10000})
}

test('pause on blockers, unmarked answers, caps, repeats and upstream limits',async t=>{
  const run=fixture(t,`#!/usr/bin/env node
const msg = require('fs').readFileSync(0,'utf8')
console.log(JSON.stringify({type:'session',id:'20260101-010101-abcdef'}))
const status=msg.includes('quota')?'stopped_usage_limit':'done'
const summary=msg.endsWith('blocked')?'wait\\nFH_STOP':msg.includes('unmarked')?'wait':'step\\nFH_MORE'
console.log(JSON.stringify({type:'result',status,summary}))
`)
  for (const task of ['blocked','unmarked','quota']) {
    await assert.rejects(run(task),e=>e.code===(task==='quota'?1:2)&&!e.stderr.includes('Reply 2'))
  }
  await assert.rejects(run('--max','1','task'),e=>e.code===2&&e.stderr.includes('limit reached'))
  await assert.rejects(run('repeat'),e=>e.code===2&&e.stderr.includes('No new progress'))
  await assert.rejects(run('--resume','2026','task'),e=>!e.stderr.includes('Reply 1'))
})

test('actual Freehand resumes one session against a local streaming endpoint',
  {skip:!process.env.TEST_FREEHAND}, async t=>{
  const requests=[]
  const server=createServer(async (req,res)=>{
    let body=''
    for await (const chunk of req) body+=chunk
    requests.push(JSON.parse(body))
    const content=['phase one\nFH_MORE','verified\nFH_DONE','plan\nFH_EXEC','patched\nFH_DONE','checked\nFH_DONE'][requests.length-1]
    const chunk={id:'fixture',object:'chat.completion.chunk',model:'local',created:1,
      choices:[{index:0,delta:{role:'assistant',content},finish_reason:'stop'}]}
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    res.end('data: '+JSON.stringify(chunk)+'\n\ndata: [DONE]\n\n')
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const bin=execFileSync('sh',['-c','command -v freehand'],{encoding:'utf8'}).trim()
  const script=`#!/bin/sh
if [ "$1" = "--resume" ]; then exec "${bin}" "$@"; fi
exec "${bin}" --provider openai-chat --api-base http://127.0.0.1:${server.address().port}/v1 --model gpt-6.3-astra "$@"
`
  const run=fixture(t,script)
  const {stdout,stderr}=await run('test-goal')
  assert.equal(stdout,'phase one\nverified\n')
  assert.equal(requests.length,2)
  assert.match(JSON.stringify(requests[1].messages),/phase one/)
  const ids=stderr.match(/Freehand session .+/g)
  assert.equal(ids.length,2)
  assert.equal(ids[0],ids[1])
  const goal=fixture(t,script,'goal')
  const result=await goal('implement')
  assert.equal(result.stdout,'checked\n')
  assert.deepEqual(requests.slice(2).map(x=>x.reasoning_effort),['high','low','high'])
  assert.match(JSON.stringify(requests.at(-1).messages), /patched/)
  assert.equal(new Set(result.stderr.match(/Freehand session .+/g)).size,1)
})

test('an interrupted CLI or a changed session cannot trigger another reply',async t=>{
  const run=fixture(t,`#!/usr/bin/env node
const msg=require('fs').readFileSync(0,'utf8')
console.log(JSON.stringify({type:'session',id:'20260101-010101-abcdef'}))
console.log(JSON.stringify({type:'result',status:'done',summary:'step\\nFH_MORE'}))
if (msg.endsWith('interrupt')) process.exitCode=130
`)
  for(const args of [['interrupt'],['--resume','20260101-010101-aaaaaa','continue']]) {
    await assert.rejects(run(...args),e=>e.code===1&&!e.stderr.includes('Reply 2'))
  }
})

test('goal retries a failed local check without repeating the goal or logs',async t=>{
  const run=fixture(t,`#!/usr/bin/env node
const fs=require('fs')
const msg=fs.readFileSync(0,'utf8')
const resumed=process.argv.includes('--resume')
if (resumed && (msg.includes('original goal') || msg.includes('large log') || !msg.includes('exited 1'))) process.exit(9)
if (resumed) fs.writeFileSync('fixed','yes')
console.log(JSON.stringify({type:'session',id:'20260101-010101-abcdef'}))
const summary=(resumed?'verified':'initial')+'\\nFH_DONE'
console.log(JSON.stringify({type:'result',status:'done',summary}))
`, 'goal')
  const result=await run('--','original goal',process.execPath,'-e',
    'console.log("large log".repeat(5000));process.exitCode=require("fs").existsSync("fixed")?0:1')
  assert.equal(result.stdout,'verified\n')
  assert.match(result.stderr,/Reply 2 of 12/)
  assert.doesNotMatch(result.stderr,/large log/)
})

test('goal does not invoke a verifier for blocked work',async t=>{
  const run=fixture(t,`#!/usr/bin/env node
console.log(JSON.stringify({type:'session',id:'20260101-010101-abcdef'}))
console.log(JSON.stringify({type:'result',status:'done',summary:'need permission\\nFH_STOP'}))
`,'goal')
  await assert.rejects(run('--','goal','missing-executable'), e=>e.code===2&&!e.stderr.includes('Reply 2'))
})

test('automatic pair guidance requires a live Rex session and respects --solo',
  {skip:!process.env.TEST_REX}, async t=>{
    const id=JSON.parse(execFileSync('rex',['new','--shell=none','--json','--','/bin/sleep','60'])).session_id
    try {
      const run=fixture(t,`#!/usr/bin/env node
const msg=require('fs').readFileSync(0,'utf8')
const uses=msg.includes('return dispatch(')&&process.env.FH_CODE_REX==='${id}'
console.log(JSON.stringify({type:'session',id:'20260101-010101-abcdef'}))
console.log(JSON.stringify({type:'result',status:'done',summary:(uses?'parallel':'solo')+'\\nFH_DONE'}))
`,'goal',{REX_SESSION:id})
      assert.equal((await run('test')).stdout,'parallel\n')
      assert.equal((await run('--solo','test')).stdout,'solo\n')
      assert.equal((await run('--model','gpt-6.3-astra','--swarm',id,'test')).stdout,'parallel\n')
    } finally { execFileSync('rex',['kill',id]) }
  })

test('goal cannot finish until the background receipts have been collected',async t=>{
  const run=fixture(t,`#!/usr/bin/env node
const fs=require('fs')
const msg=fs.readFileSync(0,'utf8')
fs.mkdirSync('.state',{recursive:true})
if(msg.includes('return collect() before finishing')) fs.unlinkSync('.state/fh-code-pending')
else fs.writeFileSync('.state/fh-code-pending','pending')
console.log(JSON.stringify({type:'session',path:process.cwd(),id:'20260101-010101-abcdef'}))
console.log(JSON.stringify({type:'result',status:'done',summary:'checked\\nFH_DONE'}))
`,'goal')
  const result=await run('finish')
  assert.match(result.stderr,/Reply 2 of 12/)
  assert.equal(result.stdout,'checked\n')
})

test('surfaces FreeHand 0.2.0 startup_error without session and rejects sessionless done',async t=>{
  const startup=fixture(t,`#!/usr/bin/env node
console.log(JSON.stringify({type:'result',status:'error',error_code:'credentials',summary:'Missing API key'}))
process.exitCode=2
`)
  await assert.rejects(startup('task'),e=>
    e.code===1 &&
    e.stderr.includes('error (credentials)') &&
    e.stderr.includes('Missing API key') &&
    !e.stderr.includes('Invalid or incomplete Freehand events'))

  const missingSession=fixture(t,`#!/usr/bin/env node
console.log(JSON.stringify({type:'result',status:'done',summary:'ok\\nFH_DONE'}))
`)
  await assert.rejects(missingSession('task'),e=>
    e.code===1 && e.stderr.includes('Invalid or incomplete Freehand events'))
})

test('forwards --effort, logs usage to stderr, and rejects invalid --effort',async t=>{
  const runPersist=fixture(t,`#!/usr/bin/env node
const idx=process.argv.indexOf('--effort')
const eff=idx>=0?process.argv[idx+1]:'none'
console.log(JSON.stringify({type:'session',id:'20260101-010101-abcdef'}))
console.log(JSON.stringify({type:'result',status:'done',summary:eff+'\\nFH_DONE',
  usage:{model_calls:1,input_tokens:1000,cached_tokens:800,output_tokens:50,cost_usd:0.123}}))
`)
  const p=await runPersist('--effort','xhigh','task')
  assert.equal(p.stdout,'xhigh\n')
  assert.match(p.stderr,/Usage: 1 calls · 1,000 in \(80% cached\) · 50 out · \$0\.12/)
  await assert.rejects(runPersist('--effort','bogus','task'),e=>e.code===1&&!e.stderr.includes('Reply 1'))

  const runGoal=fixture(t,`#!/usr/bin/env node
const idx=process.argv.indexOf('--effort')
const eff=idx>=0?process.argv[idx+1]:'none'
const resumed=process.argv.includes('--resume')
console.log(JSON.stringify({type:'session',id:'20260101-010101-abcdef'}))
let summary='checked:'+eff+'\\nFH_DONE'
if (!resumed) summary='plan:'+eff+'\\nFH_EXEC'
else if (eff==='low') summary='patched:'+eff+'\\nFH_REVIEW'
console.log(JSON.stringify({type:'result',status:'done',summary}))
`,'goal')
  const g=await runGoal('--effort','xhigh','task')
  assert.equal(g.stdout,'checked:xhigh\n')
  assert.match(g.stderr,/Reply 1 of 12 xhigh/)
  assert.match(g.stderr,/Reply 2 of 12 low/)
  assert.match(g.stderr,/Reply 3 of 12 xhigh/)
})

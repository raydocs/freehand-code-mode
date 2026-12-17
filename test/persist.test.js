import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile, execFileSync} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'

function fixture(t, script) {
  const cwd = mkdtempSync(join(tmpdir(),'fh-persist-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const env = {HOME:cwd,PATH:cwd+':'+process.env.PATH,FREEHAND_HOME:join(cwd,'.freehand')}
  writeFileSync(join(cwd,'freehand'),script,{mode:0o700})
  return (...args)=>promisify(execFile)(process.execPath,[resolve('cli.js'),'persist',...args],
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
    const content=requests.length===1?'phase one\nFH_MORE':'verified\nFH_DONE'
    const chunk={id:'fixture',object:'chat.completion.chunk',model:'local',created:1,
      choices:[{index:0,delta:{role:'assistant',content},finish_reason:'stop'}]}
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    res.end('data: '+JSON.stringify(chunk)+'\n\ndata: [DONE]\n\n')
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const bin=execFileSync('sh',['-c','command -v freehand'],{encoding:'utf8'}).trim()
  const run=fixture(t,`#!/bin/sh
if [ "$1" = "--resume" ]; then exec "${bin}" "$@"; fi
exec "${bin}" --provider openai-chat --api-base http://127.0.0.1:${server.address().port}/v1 --model local "$@"
`)
  const {stdout,stderr}=await run('test-goal')
  assert.equal(stdout,'phase one\nverified\n')
  assert.equal(requests.length,2)
  assert.match(JSON.stringify(requests[1].messages),/phase one/)
  const ids=stderr.match(/Freehand session .+/g)
  assert.equal(ids.length,2)
  assert.equal(ids[0],ids[1])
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

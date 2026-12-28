import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp,rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { route,conversation } from '../hybrid.js'
import { workerLaunch,model1214 } from '../nexus.js'
import { turn } from '../persist.js'

const signal = new AbortController().signal
const mockLaunch = (model,effort,profile)=>workerLaunch(model,effort,profile,async()=>'dummy-test-only')
test('route: routine vs sensitive, complex, ambiguous, follow-up and manual override',()=>{
  for (const text of ['给这个函数补单元测试','翻译这段英文','Fix typos in README','给组件补测试用例']) {
    const result = route(text)
    assert.equal(result.model,model1214)
    assert.equal(result.effort,'low')
  }
  for (const text of ['给支付模块写单元测试','Review the README design','全面重构和格式化','继续','搞一下','查清性能问题的根因'])
    assert.equal(route(text).model,'gpt-6.3-astra')
  assert.equal(route('设计架构','opus').model,'claude-opus-5-6')
  assert.equal(route('@lead 翻译文档').role,'lead')
  assert.equal(route('@1214 做一次检查').role,'1214')
  assert.throws(()=>route('@1214 修改数据库权限'),/敏感/)
  assert.throws(()=>route('fw_'+'a'.repeat(20)),/凭据/)
  assert.throws(()=>route('test','auto'),/Expected/)
  assert.equal(route('继续','astra',route('写测试用例')).role,'1214')
  assert.equal(route('继续审查架构','astra',route('写测试用例')).role,'lead')
})

test('one call per user turn, separated provider histories and no failure replay',async()=>{
  const calls=[]
  const chat=conversation('astra',{launch:mockLaunch,invoke:async(args,text,signal,expected,env)=>{
    const model=args[args.indexOf('--model')+1]
    calls.push({model,expected,text,args})
    assert.equal(!!env.FIREWORKS_API_KEY,model===model1214)
    if (text==='补测试失败') throw Error('quota')
    return {id:model==='gpt-6.3-astra'?'A':'D',summary:'fixture'}
  }})
  assert.equal(chat.preview('翻译文档').role,'1214')
  assert.equal(calls.length,0)
  for (const text of ['架构设计','整理日志','继续','@lead 基于此审查']) await chat.send(text,signal)
  assert.deepEqual(calls.map(c=>c.expected),[undefined,undefined,'D','A'])
  assert.equal(calls[3].text,'基于此审查')
  assert.equal(calls[2].args.includes('--provider'),false)
  assert.equal(calls[1].args.includes('openai-chat'),true)
  await assert.rejects(chat.send('补测试失败',signal),/quota/)
  assert.equal(calls.length,5)
  assert.equal(chat.preview('继续').role,'lead')
})

test('key denial and cancellation never launch a fallback',async()=>{
  const chat=conversation('opus',{launch:async()=>{throw Error('denied')},invoke:()=>assert.fail('must not run')})
  await assert.rejects(chat.send('整理日志',signal),/denied/)
  await assert.rejects(chat.send('给个方案',AbortSignal.abort()),/aborted/)
})

test('installed Freehand sends the pinned ID and level on both loopback turns',{skip:!process.env.TEST_FREEHAND},async t=>{
  const home=await mkdtemp(join(tmpdir(),'fh-route-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const requests=[]
  const server=createServer(async(req,res)=>{
    let body=''
    for await (const chunk of req) body+=chunk
    const value=JSON.parse(body)
    requests.push({model:value.model,effort:value.reasoning_effort,auth:req.headers.authorization==='Bearer dummy-test-only',url:req.url})
    const chunk={id:'fixture',object:'chat.completion.chunk',model:model1214,created:1,choices:[{index:0,delta:{role:'assistant',content:'fixture-ok'},finish_reason:'stop'}]}
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    res.end('data: '+JSON.stringify(chunk)+'\n\ndata: [DONE]\n\n')
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const chat=conversation('astra',{launch:async(...args)=>{
    const {flags}=await mockLaunch(...args)
    flags[flags.indexOf('--api-base')+1]=`http://127.0.0.1:${server.address().port}/v1`
    return {env:{PATH:process.env.PATH,HOME:home,FREEHAND_HOME:home,FIREWORKS_API_KEY:'dummy-test-only'},flags}
  },invoke:turn})
  for (const text of ['整理日志','继续']) assert.equal(await chat.send(text,signal),'fixture-ok')
  assert.equal(requests.length,2)
  for (const request of requests) assert.deepEqual(request,{model:model1214,effort:'low',auth:true,url:'/v1/chat/completions'})
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { model1214, profile1214, workerLaunch } from '../nexus.js'
import { prepare } from '../delivery.js'
import { deepseek } from '../tools.js'

const task = {name:'deepseek-1214',task:'add tests',files:['unit.js'],check:['node','--check','unit.js']}
const pinned = {...task,model:model1214,profile:profile1214}

test('independent lead providers stay untouched; only the named worker gets a Nexus key',async()=>{
  const original = process.env.FIREWORKS_API_KEY
  for (const lead of ['gpt-6.3-astra','claude-opus-5-6']) {
    const base = await workerLaunch(lead,'low',undefined,()=>assert.fail('unexpected key lookup'))
    assert.deepEqual(base.flags,['--model',lead,'--effort','low'])
    assert.equal(base.env.FIREWORKS_API_KEY,original)
  }
  const job = prepare([pinned])[0]
  const [model,,,prompt,effort,profile] = job.argv.slice(2)
  assert.equal(profile,'nexus-1214')
  assert.ok(prompt.includes('add tests'))
  const {env,flags} = await workerLaunch(model,effort,profile,async()=>'fixture-private-value')
  assert.deepEqual(flags,['--model','deepseek-v4p1-flash-1214','--provider','openai-chat',
    '--api-base','https://api.fireworks.ai/inference/v1','--api-key-env','FIREWORKS_API_KEY'])
  assert.equal(env.FIREWORKS_API_KEY,'fixture-private-value')
  assert.equal(process.env.FIREWORKS_API_KEY,original)
  assert.equal(env.FREEHAND_SESSION,undefined)
  assert.equal(env.FH_CODE_NEXUS_WORKER,'1')
  assert.doesNotMatch(JSON.stringify([job,flags]),/fixture-private-value|deepseek-flash-latest|"auto"/)
})

test('rejects alias, profile mismatch and missing credentials rather than falling back',async()=>{
  for (const model of ['auto','deepseek-flash-latest','gpt-6.3-astra']) {
    assert.throws(()=>prepare([{...pinned,model}]),/Invalid worker/)
    await assert.rejects(workerLaunch(model,'',profile1214,()=>assert.fail('unexpected lookup')),/refusing fallback/)
  }
  await assert.rejects(workerLaunch(model1214,'',profile1214,async()=>''),/Invalid Nexus key/)
  await assert.rejects(deepseek({...task,model:'auto'}),/No model or provider overrides|lead Freehand/)
  const cli = promisify(execFile)
  await assert.rejects(cli(process.execPath,['cli.js','nexus','setup'],{env:{...process.env,FREEHAND_SESSION:'/test'}}),/separate interactive terminal|requires macOS/)
})

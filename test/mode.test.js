import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { run, mapLimit } from '../tools.js'

test('stdin program handles argv literally', () => {
  const value = '$(echo hi) & *'
  const out = execFileSync(process.execPath, ['cli.js','-',value],
    {input:'return await run(process.execPath, ["-p", "process.argv[1]", args[0]])'})
  assert.equal(JSON.parse(out), value)
})
test('bounded concurrency preserves input order', async () => {
  let active = 0, peak = 0
  const out = await mapLimit([30,10,5], 2, async ms => {
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, ms))
    active--
    return ms
  })
  assert.deepEqual(out,[30,10,5])
  assert.equal(peak,2)
})
test('stops scheduling on error', async () => {
  let attempts = 0
  await assert.rejects(mapLimit([1,2],1,async () => { attempts++; throw Error('failed') }))
  assert.equal(attempts,1)
  await assert.rejects(mapLimit([],0,()=>{}),RangeError)
})
test('failed command and timeout propagate', async () => {
  await assert.rejects(run(process.execPath,['-e','process.exit(7)']),{code:7})
  await assert.rejects(run(process.execPath,['-e','setInterval(()=>{},1000)'],{timeout:100}),/timed out/)
})
test('requires an explicit compact result', async () => {
  for (const input of ['','return "x".repeat(65537)']) {
    await assert.rejects(run(process.execPath,['cli.js','-'],{input}),{code:1})
  }
})
test('real Freehand CLI and temporary stdio MCP server', {skip: !process.env.TEST_FREEHAND}, t => {
  const home = mkdtempSync(join(tmpdir(),'fh-code-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const env = {...process.env, FREEHAND_HOME:home}
  delete env.FREEHAND_SESSION
  execFileSync('freehand',['mcp','add','demo','--',process.execPath,resolve('test/server.js')],{env})
  const cli = (...args) => JSON.parse(execFileSync(process.execPath,['cli.js',...args],{env}))
  assert.deepEqual(cli('search','demo','DETAIL').map(x=>x.name),['detail'])
  assert.deepEqual(cli('discover','demo','DETAIL'),[{name:'detail',description:'detail tickets'}])
  assert.deepEqual(cli('describe','demo','detail').inputSchema,{type:'object'})
  assert.deepEqual(cli('examples/tickets.js','demo'),['issue 1','issue 2','issue 3'])
})

test('quiet check drains large streams and forwards argv literally', async () => {
  const src = `if (process.argv[1] !== '$HOME') process.exit(9)
    process.stdout.write('x'.repeat(9000000))
    console.error('warning')`
  assert.equal(await run(process.execPath,['cli.js','check','--',process.execPath,'-e',src,'$HOME']), 'OK')
})
test('quiet check bounds failure output and preserves nonzero status', () => {
  const src = 'console.log("x".repeat(4000) + " failure"); process.exitCode=7'
  assert.throws(() => execFileSync(process.execPath,
    ['cli.js','check','--',process.execPath,'-e',src],{stdio:'pipe'}), e =>
    e.status===7 && e.stderr.length < 1250 && /failure/.test(e.stderr.toString()))
})

test('gather retains independent reads after a failed command, including empty output',async()=>{
  const input = `return gather(['ok','fail','','last'], async item => {
    if (item==='fail') return run(process.execPath,['-e','console.error("bad path");process.exit(7)'])
    return item
  })`
  const result=JSON.parse(await run(process.execPath,['cli.js','-'],{input}))
  assert.deepEqual(result.values,['ok',null,'','last'])
  assert.deepEqual(Object.keys(result.errors),['1'])
  assert.equal(result.errors[1].code,7)
  assert.match(result.errors[1].message,/bad path/)
})

test('gather bounds concurrency and errors, preserves order and never retries',async()=>{
  const {gather}=await import('../tools.js')
  let active=0, peak=0
  const attempts=[0,0,0,0,0]
  const {values,errors}=await gather([20,10,5,10,1],async(ms,i)=>{
    attempts[i]++
    peak=Math.max(peak,++active)
    await new Promise(resolve=>setTimeout(resolve,ms))
    active--
    if (i===1) throw Error('bad\n'+'x'.repeat(500)+'end')
    if (i===2) return
    if (i===3) return null
    return i
  })
  assert.deepEqual(attempts,[1,1,1,1,1])
  assert.equal(peak,3)
  assert.deepEqual(values,[0,null,null,null,4])
  assert.deepEqual(Object.keys(errors),['1','2'])
  assert.equal(errors[1].message.length,240)
  assert.match(errors[1].message,/^bad .*end$/)
  assert.match(errors[2].message,/Missing return/)
  assert.deepEqual(await gather([],String),{values:[],errors:{}})
})

test('run forwards optional env overrides', async () => {
  const out = await run(process.execPath, ['-p', 'process.env.FH_TEST_ENV'],
    { env: { ...process.env, FH_TEST_ENV: 'forwarded-value' } })
  assert.equal(out, 'forwarded-value')
})

test('quiet check retains an early diagnostic across chunks without treating keywords as a verdict',async()=>{
  const src = `console.log('0 errors')
    process.stdout.write('\\x1b[31mTypeEr')
    setTimeout(()=>{
      console.log('ror: original cause\\x1b[0m')
      for(let i=0; i<60; i++) console.log('cleanup',i,'x'.repeat(120))
      process.exitCode=9
    },20)`
  assert.throws(()=>execFileSync(process.execPath,['cli.js','check','--',process.execPath,'-e',src],{stdio:'pipe'}), e=>{
    const text = e.stderr.toString()
    return e.status===9 && text.includes('TypeError: original cause') && text.includes('cleanup 59') &&
      !text.includes('\x1b') && text.length<1250 && text.trim().split('\n').length<=13
  })
  assert.equal(await run(process.execPath,['cli.js','check','--',process.execPath,'-e',`console.error('fatal: simulated')`]),'OK')
})

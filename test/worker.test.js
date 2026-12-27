import {test} from 'node:test'
import assert from 'node:assert/strict'
import {promisify} from 'node:util'
import {execFile} from 'node:child_process'
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'

test('Freehand worker interrupts over-budget runs and accepts a completed job',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'fh-worker-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  await mkdir(join(dir,'.state'))
  await writeFile(join(dir,'.state','meta.json'),JSON.stringify({output_tokens:500}))
  await writeFile(join(dir,'freehand'),`#!/usr/bin/env node
const emit = obj => console.log(JSON.stringify(obj))
emit({type:'session',path:process.cwd(),id:'fixture'})
emit({type:'model_call'})
emit({type:'model_call'})
setTimeout(()=>emit({type:'result',status:'done',usage:{model_calls:2,output_tokens:501}}),200)
`,{mode:0o700})
  const run=(calls,out)=>promisify(execFile)(process.execPath,
    [resolve('worker.js'),'test',calls,out,'local'],{cwd:dir,env:{PATH:dir+':'+process.env.PATH}})
  await assert.rejects(run('1','1000'),e=>e.stderr.includes('call budget'))
  await assert.rejects(run('3','400'),e=>e.stderr.includes('output budget'))
  assert.match((await run('3','1000')).stdout,/501/)
})

test('pair uses two low-effort workers, isolated commits and compact receipts',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'fh-pair-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const exec=promisify(execFile)
  const repo=join(dir,'repo')
  await mkdir(repo)
  const env={HOME:dir,PATH:dir+':'+process.env.PATH,FREEHAND_SESSION:dir,
    FH_CODE_REX:'fixture',FH_CODE_WORKTREES:join(dir,'trees')}
  const opts={cwd:repo,env}
  await exec('git',['init','-b','main'],opts)
  await exec('git',['config','user.email','test@example.org'],opts)
  await exec('git',['config','user.name','Test'],opts)
  await exec('git',['commit','--allow-empty','-m','init'],opts)
  await writeFile(join(dir,'config.json'),JSON.stringify({model:'fixture-model'}))
  await writeFile(join(dir,'rex'),`#!/usr/bin/env node
const args=process.argv.slice(2)
if (args[0]==='block') console.log('{}')
else if (args[0]==='wait') console.log('{"exit_code":0}')
else if (args[0]==='run') {
  const [cmd,...argv]=args.slice(args.indexOf('--')+1)
  require('node:child_process').execFileSync(cmd,argv,{cwd:args[args.indexOf('-c')+1]})
  console.log(JSON.stringify({block_ids:['block:'+process.pid]}))
} else process.exit(7)
`,{mode:0o700})
  await writeFile(join(dir,'freehand'),`#!/usr/bin/env node
const fs=require('node:fs')
if (process.env.FH_CODE_REX || process.env.FREEHAND_SESSION ||
    !process.argv.includes('low') || !process.argv.includes('fixture-model')) process.exit(9)
const prompt=fs.readFileSync(0,'utf8')
const path=prompt.split('\\n')[0]
if (path==='c' || path==='d') {
  if (!prompt.includes('Shared contract: shared fixture')) process.exit(8)
  const until=Date.now()+5000
  while(!fs.existsSync(process.env.HOME+'/release') && Date.now()<until)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25)
  if (!fs.existsSync(process.env.HOME+'/release')) process.exit(7)
}
fs.writeFileSync(path,'pass')
const git=(...argv)=>require('node:child_process').execFileSync('git',argv)
git('add',path)
git('commit','-qm','fixture')
console.log(JSON.stringify({type:'session',path:process.cwd(),id:'fixture'}))
console.log(JSON.stringify({type:'model_call'}))
console.log(JSON.stringify({type:'result',status:'done',summary:'private worker output'}))
`,{mode:0o700})
  const jobs=['a','b'].map(task=>({task,files:[task],check:['test','-s',task]}))
  const script=join(dir,'pair.js')
  await writeFile(script,'return pair('+JSON.stringify(jobs)+')')
  const {stdout}=await exec(process.execPath,[resolve('cli.js'),script],opts)
  assert.deepEqual(JSON.parse(stdout).map(r=>r.delivery),['verified','verified'])
  assert.doesNotMatch(stdout,/private worker output/)
  const invoke=async code=>{
    await writeFile(script,'return '+code)
    return JSON.parse((await exec(process.execPath,[resolve('cli.js'),script],opts)).stdout)
  }
  const second=['c','d'].map(task=>({task,files:[task],check:['test','-s',task]}))
  const dispatch='dispatch('+JSON.stringify(second)+',"shared fixture")'
  const ticket=await invoke(dispatch)
  assert.match(ticket.journal,/jobs.jsonl$/)
  assert.equal((await invoke('collect(0)')).status,'pending')
  await assert.rejects(invoke(dispatch),/active wave/)
  await writeFile(join(dir,'release'),'ready')
  const rows=await invoke('collect(8)')
  assert.deepEqual(rows.map(r=>r.delivery),['verified','verified'])
  assert.equal(rows[0].base,ticket.base)
  assert.equal(rows[1].review.files[0].file,'d')
  assert.equal(rows[0].commit.length,40)
  await assert.rejects(invoke('collect(0)'),/No pending/)
  assert.equal((await exec('git',['status','--porcelain'],opts)).stdout,'')
})

test('worker surfaces FreeHand 0.2.0 startup_error and captures post-interrupt result usage',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'fh-worker-020-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const run=()=>promisify(execFile)(process.execPath,
    [resolve('worker.js'),'test','1','1000','prompt'],{cwd:dir,env:{PATH:dir+':'+process.env.PATH}})

  await writeFile(join(dir,'freehand'),`#!/usr/bin/env node
console.log(JSON.stringify({type:'result',status:'error',error_code:'credentials',summary:'Not signed in'}))
process.exitCode=2
`,{mode:0o700})
  await assert.rejects(run(),e=>
    e.code===1 && e.stderr.includes('error (credentials)') && e.stderr.includes('Not signed in'))

  await writeFile(join(dir,'freehand'),`#!/usr/bin/env node
const emit = obj => console.log(JSON.stringify(obj))
emit({type:'session',path:process.cwd(),id:'fixture'})
emit({type:'model_call'})
emit({type:'model_call'})
process.on('SIGINT',()=>{
  emit({type:'result',status:'interrupted',usage:{model_calls:1,input_tokens:500,cached_tokens:200,output_tokens:123,cost_usd:0.0456}})
  process.exit(130)
})
setInterval(()=>{},1000)
`,{mode:0o700})
  await assert.rejects(run(),e=>
    e.code===1 &&
    e.stderr.includes('call budget reached') &&
    e.stdout.includes('"output":123') &&
    e.stdout.includes('"cost_usd":0.0456'))
})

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
const path=fs.readFileSync(0,'utf8').split('\\n')[0]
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
  assert.equal((await exec('git',['status','--porcelain'],opts)).stdout,'')
})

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

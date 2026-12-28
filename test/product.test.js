import test from 'node:test'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { policy } from '../usage.js'
import { score } from '../score.js'

const exec = promisify(execFile)
const cli = resolve('cli.js')
const put = (path,obj) => writeFile(path,JSON.stringify(obj))
async function session(home, cost=0.25, model='local') {
  await mkdir(join(home,'.state'),{recursive:true})
  await put(join(home,'config.json'),{model,context_window:100000})
  await put(join(home,'.state/meta.json'),{model_calls:1,tool_calls:2,input_tokens:500,cached_tokens:50,output_tokens:80,
    last_context_tokens:96000,cost_usd:cost,cost_known:cost!==null})
}
async function setup(t) {
  const cwd = await mkdtemp(join(tmpdir(),'fh-product-'))
  t.after(()=>rm(cwd,{recursive:true,force:true}))
  const home = join(cwd,'.session')
  await session(home)
  const env = {HOME:cwd,PATH:process.env.PATH,FREEHAND_SESSION:home,GIT_CONFIG_NOSYSTEM:'1',GIT_CEILING_DIRECTORIES:cwd}
  const run = async (argv,input,override={})=>{
    const child = exec(process.execPath,[cli,...argv],{cwd,env:{...env,...override},timeout:15000})
    child.child.stdin.on('error',()=>{})
    child.child.stdin.end(input)
    const {stdout,stderr} = await child
    assert.equal(stderr,'')
    return JSON.parse(stdout)
  }
  return {cwd,home,env,run}
}

test('budget never uses cumulative input as context; auto batches current files and treats matches literally',async t=>{
  const {cwd,run} = await setup(t)
  assert.equal(policy(null).bytes,4096)
  assert.equal(policy({window:500000,context:0}).bytes,8192)
  assert.equal(policy({window:500000,context:500000}).bytes,512)
  assert.equal((await run(['budget'])).bytes,512)
  const path = join(cwd,'--strange.txt')
  await writeFile(path,'first\n[x] yes\nx no\n')
  const small = await run(['auto','--plan','--','--strange.txt'])
  assert.equal(small.strategy,'bash')
  const r = await run(['auto','--match','[x]','--lines','2:3','--','--strange.txt','missing','--strange.txt'])
  assert.deepEqual(r.values,['[x] yes',null,'[x] yes'])
  assert.equal(r.errors[1].code,'ENOENT')
  await writeFile(path,'changed\n'+'文'.repeat(500))
  const auto = await run(['auto','--fold','--','--strange.txt'])
  assert.ok(auto.folded.id)
  assert.ok(Buffer.byteLength(JSON.stringify(auto))<=512)
  const again = await run(['-',auto.folded.id],`return fh.head((await unfold(args[0])).values[0],1)`)
  assert.equal(again,'changed')
  await assert.rejects(run(['auto','--lines','3:2','--','--strange.txt']),/line range/)
  const normal = await run(['--fold','auto','-'],`return 'Ω'.repeat(400)`)
  assert.equal(normal.folded.bytes,802)
})

test('auto supports per-file slices, numbered lines, regex, context, and literal colon filenames',async t=>{
  const {cwd,run} = await setup(t)
  const fa = join(cwd,'a.txt')
  const fb = join(cwd,'b.txt')
  const fodd = join(cwd,'odd:1-2')
  await writeFile(fa,'l1\nl2 hitA\nl3\nl4\nl5\nl6 hitB\nl7\n')
  await writeFile(fb,'b1\nb2\nb3\n')
  await writeFile(fodd,'lit1\nlit2\nlit3\n')

  const sliced = await run(['auto','-n','--','a.txt:2-3','b.txt:1-2','odd:1-2'])
  assert.deepEqual(sliced.errors,{})
  assert.equal(sliced.values[0],'2: l2 hitA\n3: l3')
  assert.equal(sliced.values[1],'1: b1\n2: b2')
  assert.equal(sliced.values[2],'1: lit1\n2: lit2\n3: lit3')

  const rx = await run(['auto','--regex','hit[AB]','-C','1','-n','--','a.txt'])
  assert.equal(rx.values[0],'1: l1\n2: l2 hitA\n3: l3\n--\n5: l5\n6: l6 hitB\n7: l7')

  await assert.rejects(run(['auto','--match','x','--regex','y','--','a.txt']),/either --match or --regex/)
  await assert.rejects(run(['auto','-C','1','--','a.txt']),/requires --match or --regex/)
  await assert.rejects(run(['auto','--regex','[unclosed','--','a.txt']),/SyntaxError|Invalid regular expression/)
  await assert.rejects(run(['auto','--','a.txt:4-2']),/line range/)
})

test('opt-in stats collect numeric data only, including partial failures and restores; off clears',async t=>{
  const {home,run} = await setup(t)
  const path=join(home,'.state','fh-code-metrics.jsonl')
  assert.equal((await run(['stats'])).enabled,false)
  assert.equal((await run(['stats','on'])).enabled,true)
  const x = await run(['--fold','auto','-'],`return gather([1,2],i=>{if(i===2)throw Error('private-note');return 'SECRET'.repeat(500)})`)
  await run(['-',x.folded.id],`return (await unfold(args[0])).values[0].length`)
  await run(['-'],`return run(process.execPath,['-p','123'])`)
  await assert.rejects(run(['-'],`throw Error('bad')`),/bad/)
  const s = await run(['stats','--today'])
  assert.equal(s.session.usd,0.25)
  assert.equal(s.totals.calls,4)
  assert.equal(s.totals.commands,1)
  assert.equal(s.totals.failed,1)
  assert.equal(s.totals.itemErrors,1)
  assert.equal(s.totals.folds,1)
  assert.equal(s.totals.restores,1)
  assert.ok(s.totals.rawBytes>s.totals.returnedBytes)
  assert.equal((await stat(path)).mode&0o777,0o600)
  const rows=(await readFile(path,'utf8')).trim().split('\n').map(JSON.parse)
  for (const r of rows) assert.ok(Object.values(r).every(Number.isSafeInteger))
  await run(['stats','off'])
  await assert.rejects(stat(path),{code:'ENOENT'})
  const target = join(home,'config.json')
  const before = await readFile(target,'utf8')
  await symlink(target,path)
  await assert.rejects(run(['stats','on']),/ELOOP/)
  assert.equal(await readFile(target,'utf8'),before)
})

test('worktree lessons and checkpoint survive a new session, warn on changes and do not run note text',async t=>{
  const {cwd,env,run} = await setup(t)
  const git = (...args)=>exec('git',args,{cwd,env})
  await git('init','-q')
  await writeFile(join(cwd,'.gitignore'),'.session*\n')
  await writeFile(join(cwd,'LESSONS.md'),'- read live files\n- skip this\n')
  await git('add','.gitignore','LESSONS.md')
  await git('-c','user.name=Test','-c','user.email=local@example.invalid','commit','-qm','fixture')
  assert.deepEqual((await run(['lessons','LIVE'])).lines,['- read live files'])
  const note={done:'read',verified:'test',next:'$(touch SHOULD_NOT_EXIST)'}
  assert.equal((await run(['checkpoint','save'],JSON.stringify(note))).dirty,false)
  const next = join(cwd,'.session2')
  await session(next)
  const r = await run(['checkpoint'],undefined,{FREEHAND_SESSION:next})
  assert.deepEqual(r.note,note)
  assert.equal(r.recheck,false)
  await assert.rejects(run(['checkpoint','save'],'{}'),/done,verified,next/)
  await writeFile(join(cwd,'LESSONS.md'),'- revised\n')
  assert.equal((await run(['checkpoint'])).recheck,true)
  await assert.rejects(stat(join(cwd,'SHOULD_NOT_EXIST')),{code:'ENOENT'})
  await git('checkout','-qb','other')
  assert.equal((await run(['checkpoint'])).changed,true)
  await run(['checkpoint','clear'])
  assert.deepEqual(await run(['checkpoint']),{found:false})
})

test('real session scoring is paired, sums lead and worker spend, includes failures and refuses mixed data',async t=>{
  const {cwd,run} = await setup(t)
  for(const name of ['a','b','c','d']) await session(join(cwd,name))
  const file = join(cwd,'trials.json')
  const solo={task:'edit',arm:'solo',pass:true,wallMs:2000,sessions:['a']}
  const pair={task:'edit',arm:'pair',pass:true,wallMs:1200,sessions:['b','c','d']}
  const write=async trials=>{await put(file,{mode:'workers',trials});return score(file)}
  const study=await write([solo,pair])
  assert.equal(study.totals[1].usdPerSolve,0.75)
  assert.equal(study.totals[1].modelCalls,3)
  assert.equal(study.comparisons[0].savedMs,800)
  assert.equal(study.comparisons[0].extraUsd,0.5)
  await assert.rejects(write([solo]),/Unpaired/)
  await assert.rejects(write([solo,solo]),/Duplicate/)
  await assert.rejects(write([solo,{...pair,sessions:['a','c','d']}]),/twice/)
  const failed=await write([solo,{...pair,pass:false}])
  assert.equal(failed.totals[1].usd,0.75)
  assert.equal(failed.totals[1].usdPerSolve,null)
  assert.equal(failed.comparisons[0].savedMs,null)
  await session(join(cwd,'d'),null)
  assert.equal((await write([solo,pair])).totals[1].usd,null)
  await put(file,{mode:'skill',trials:['A','B','C','D'].map(arm=>({...solo,arm,sessions:[arm.toLowerCase()]}))})
  assert.equal((await run(['eval','score',file])).totals.length,4)
  await session(join(cwd,'d'),0.5,'other')
  await assert.rejects(score(file),/single configured model/)
})

test('demo grades every answer offline, writes a standalone report and never overwrites it',async t=>{
  const {cwd,run} = await setup(t)
  const path=join(cwd,'replay.html')
  const r = await run(['demo','--json','--html',path])
  assert.equal(r.rows.length,30)
  assert.ok(r.rows.every(x=>x.pass))
  assert.ok(r.totals[2].restores>0 && r.totals[1].rereads>0)
  const html=await readFile(path,'utf8')
  assert.match(html,/Freehand Code Mode/)
  assert.doesNotMatch(html,/https?:\/\//)
  await assert.rejects(run(['demo','--html',path]),/EEXIST/)
})

test('study plan rotates task order and cannot be mistaken for scored trials',async t=>{
  const {cwd,run}=await setup(t)
  const plan=await run(['eval','plan','workers','fix A','fix B'])
  assert.deepEqual(plan.trials.map(r=>r.arm),['solo','pair','pair','solo'])
  const file=join(cwd,'incomplete.json')
  await put(file,plan)
  await assert.rejects(score(file),/Invalid trial/)
})

test('triage example deduplicates across files and flags unresolved inputs',async t=>{
  const {run}=await setup(t)
  const paths=['triage.js','owners.json','jobs-a.json','jobs-b.json'].map(f=>resolve('examples',f))
  const ok=await run(paths)
  assert.equal(ok.complete,true)
  assert.equal(ok.failed,3)
  assert.deepEqual(ok.byOwner.map(r=>r.count),[2,1])
  const partial=await run([...paths,'missing.json'])
  assert.equal(partial.complete,false)
  assert.equal(partial.errors[2].code,'ENOENT')
})

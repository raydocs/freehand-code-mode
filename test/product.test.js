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

test('auto preserves sliced blank lines, supports multi-range slices, directory regex, and plain-text -t mode', async t => {
  const {cwd,env,run} = await setup(t)
  const runRaw = async (argv, override={}) => {
    const {stdout,stderr} = await exec(process.execPath,[cli,...argv],{cwd,env:{...env,...override},timeout:15000})
    assert.equal(stderr,'')
    return stdout
  }
  await writeFile(join(cwd,'blank.txt'),'before\n\nafter\n')
  assert.deepEqual((await run(['auto','-n','--regex','^$','--','blank.txt:2-2'])).values,['2: '])
  assert.deepEqual((await run(['auto','-n','--regex','^$','--lines','2:2','--','blank.txt'])).values,['2: '])

  await writeFile(join(cwd,'multi.txt'),'l1\nl2\nl3\nl4\nl5\nl6\n')
  const multiJson = await run(['auto','-n','--','multi.txt:1-2,5-6'])
  assert.equal(multiJson.values[0],'1: l1\n2: l2\n...\n5: l5\n6: l6')
  const multiText = await runRaw(['auto','-t','-n','--','multi.txt:1-2,5-6','missing.txt'])
  assert.match(multiText,/^==> multi\.txt:1-2,5-6 <==\n1: l1\n2: l2\n\.\.\.\n5: l5\n6: l6\n\n==> \[ERROR\] missing\.txt:/)
  await assert.rejects(runRaw(['auto','-t','--plan','--','multi.txt']),/cannot be combined/)

  await mkdir(join(cwd,'src','node_modules'),{recursive:true})
  await writeFile(join(cwd,'src','hit.js'),'a\nexport function target()\nb\n')
  await writeFile(join(cwd,'src','miss.js'),'nothing here\n')
  await writeFile(join(cwd,'src','bin.dat'),Buffer.from([0,1,2,3,65]))
  await writeFile(join(cwd,'src','node_modules','skip.js'),'export function target()\n')
  const dirSearch = await runRaw(['auto','-t','-n','--regex','function target','-C','1','--','src'])
  assert.match(dirSearch,/==> src\/hit\.js <==\n1: a\n2: export function target\(\)\n3: b/)
  assert.doesNotMatch(dirSearch,/miss\.js|bin\.dat|node_modules/)
  const noMatch = await runRaw(['auto','-t','--match','NEVER_PRESENT_XYZ','--','src'])
  assert.equal(noMatch.trim(),'(no matches)')
  const dirNoMatch = await run(['auto','--','src'])
  assert.ok(dirNoMatch.errors[0])

  // Plain-text folding honors byte budget (including trailing newline) and saves an unfoldable snapshot.
  await writeFile(join(cwd,'big.txt'),'line\n'.repeat(1200))
  const foldedText = await runRaw(['auto','-t','--fold','--','big.txt'])
  assert.ok(Buffer.byteLength(foldedText) <= 512)
  assert.match(foldedText,/FH_CODE_MAX_BYTES=8192 fh-code unfold /)
  const m = /id=(f_[0-9a-f]+)/.exec(foldedText)
  assert.ok(m, 'expected fold ID in footer: '+foldedText)
  const unfolded = await run(['unfold',m[1]])
  assert.match(unfolded.text,/==> big\.txt <==/)

  // Symlinked root directory is not followed, and [0,1] range rejects.
  await symlink(join(cwd,'src'),join(cwd,'src-link'))
  const symOut = await runRaw(['auto','-t','--match','function target','--','src-link'])
  assert.doesNotMatch(symOut,/src-link\/hit\.js/)
  await assert.rejects(run(['-',join(cwd,'blank.txt')],`return fh.read(args[0],{range:[0,1]})`),/line range/)

  // Expanded directory cap > 128 files fails cleanly.
  await mkdir(join(cwd,'many'))
  for (let i=0; i<129; i++) await writeFile(join(cwd,'many',`f${i}.txt`),'hi\n')
  await assert.rejects(runRaw(['auto','-t','--match','hi','--','many']),/exceeds 128 files/)
})

test('FH_CODE_STATS=1 auto-creates numeric metrics and eval sessions aggregates cohorts without leaking commands', async t => {
  const {cwd,home,env,run} = await setup(t)
  const metricsPath = join(home,'.state','fh-code-metrics.jsonl')
  await assert.rejects(stat(metricsPath),{code:'ENOENT'})
  await run(['-'],`return 1`,{FH_CODE_STATS:'1'})
  assert.equal((await stat(metricsPath)).mode&0o777,0o600)

  const fhHome = join(cwd,'fake-fh-home')
  const s1 = join(fhHome,'sessions','s1')
  const s2 = join(fhHome,'sessions','s2')
  await mkdir(join(s1,'.state'),{recursive:true})
  await mkdir(join(s1,'log'),{recursive:true})
  await mkdir(join(s2,'.state'),{recursive:true})
  await mkdir(join(s2,'log'),{recursive:true})
  await put(join(s1,'config.json'),{model:'gpt-6.3-astra',context_window:200000})
  await put(join(s1,'.state','meta.json'),{status:'done',model_calls:4,bash_calls:3,input_tokens:1000,cached_tokens:500,output_tokens:100,last_context_tokens:800,cost_usd:0.5,cost_known:true})
  await writeFile(join(s1,'.state','fh-code-metrics.jsonl'),JSON.stringify({calls:2,readBytes:5000,rawBytes:4000,returnedBytes:1000,folds:1,restores:0,ms:50})+'\n',{mode:0o600})
  await writeFile(join(s1,'log','journal.jsonl'),[
    {kind:'tool_call',tool:'bash',args:JSON.stringify({command:'fh-code auto -t -n -- secret_file.go:1-10'})},
    {kind:'tool_result',tool:'bash',chars:1000,duration_s:0.2},
  ].map(JSON.stringify).join('\n')+'\n')

  await put(join(s2,'config.json'),{model:'gpt-6.3-astra',context_window:200000})
  await put(join(s2,'.state','meta.json'),{status:'done',model_calls:8,bash_calls:6,input_tokens:3000,cached_tokens:1000,output_tokens:200,last_context_tokens:2000,cost_usd:1.5,cost_known:true})
  await writeFile(join(s2,'log','journal.jsonl'),[
    {kind:'tool_call',tool:'bash',args:JSON.stringify({command:'nl -ba secret_other.go | sed -n 1,50p'})},
    {kind:'tool_result',tool:'bash',chars:4000,duration_s:0.4},
    {kind:'tool_call',tool:'bash',args:JSON.stringify({command:'rg -n fh-code secret_sym'})},
    {kind:'tool_result',tool:'bash',chars:500,duration_s:0.1},
  ].map(JSON.stringify).join('\n')+'\n')
  await symlink(join(s1,'.state','fh-code-metrics.jsonl'),join(s2,'.state','fh-code-metrics.jsonl'))

  const report = await run(['eval','sessions','--home',fhHome,'--limit','10','--json'],undefined,{env})
  assert.equal(report.home,undefined)
  assert.equal(report.cohorts.withFhCode.sessions,1)
  assert.equal(report.cohorts.bashOnly.sessions,1)
  assert.equal(report.cohorts.withFhCode.totalFhSavedBytes,3000)
  assert.equal(report.cohorts.bashOnly.commands.sliceRead,1)
  assert.equal(report.cohorts.bashOnly.commands.rg,1)
  assert.equal(report.cohorts.bashOnly.commands.fhCode,0)
  assert.doesNotMatch(JSON.stringify(report),/secret_file|secret_other|secret_sym/)
})

test('auto -o extracts declarations, --rev reads git commits safely, and eval sessions tracks v0.13 counters', async t => {
  const {cwd,env,run} = await setup(t)
  const runRaw = async argv => {
    const {stdout,stderr} = await exec(process.execPath,[cli,...argv],{cwd,env,timeout:15000})
    assert.equal(stderr,'')
    return stdout
  }
  const git = (...a) => exec('git',a,{cwd,env})
  await git('init','-q')
  await mkdir(join(cwd,'code'),{recursive:true})
  await writeFile(join(cwd,'code','svc.go'),'package svc\n\ntype Server struct{}\n\nfunc Run() error { return nil }\n')
  await writeFile(join(cwd,'code','app.py'),'class App:\n  def start(self):\n    pass\n\nasync def main():\n  pass\n')
  await writeFile(join(cwd,'code','mod.js'),'export function greet(x) { return x }\nconst helper = () => 1\n')
  await writeFile(join(cwd,'code','lib.rs'),'pub struct Cfg {}\npub async fn run() {}\n')
  await writeFile(join(cwd,'code','types.ts'),'export interface Props extends BaseProps {\n  id: string\n}\n')
  await writeFile(join(cwd,'code','empty.txt'),'just plain prose\n')
  await writeFile(join(cwd,'foo.js'),'root foo\n')
  await writeFile(join(cwd,'code','foo.js'),'sub foo\n')
  await symlink('foo.js',join(cwd,'code','foo-link.js'))
  await git('add','code','foo.js')
  await git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','v1')
  const v1 = (await git('rev-parse','HEAD')).stdout.trim()

  await writeFile(join(cwd,'code','svc.go'),'package svc\n\nfunc Changed() {}\n')
  await git('add','code/svc.go')
  await git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','v2')

  const outlined = await runRaw(['auto','-t','-o','--','code'])
  assert.match(outlined,/==> code\/svc\.go <==\n3: func Changed\(\) \{\}/)
  assert.match(outlined,/==> code\/app\.py <==\n1: class App:\n2:   def start\(self\):/)
  assert.match(outlined,/==> code\/mod\.js <==\n1: export function greet\(x\)/)
  assert.match(outlined,/==> code\/lib\.rs <==\n1: pub struct Cfg \{\}\n2: pub async fn run\(\) \{\}/)
  assert.match(outlined,/==> code\/types\.ts <==\n1: export interface Props extends BaseProps \{/)
  assert.doesNotMatch(outlined,/empty\.txt/)
  await assert.rejects(runRaw(['auto','-o','--match','func','--','code/svc.go']),/cannot be combined/)

  const revSlice = await runRaw(['auto','-t','-n','--rev',v1,'--','code/svc.go:3-5'])
  assert.match(revSlice,/==> .*:code\/svc\.go:3-5 <==\n3: type Server struct\{\}\n4: \n5: func Run\(\) error \{ return nil \}/)
  // Subdirectory relative and absolute path resolution + skipping tracked symlink.
  const subEnv = {...env, GIT_CEILING_DIRECTORIES: tmpdir()}
  const subRead = (await exec(process.execPath,[cli,'auto','-t','--rev',v1,'--','./foo.js'],{cwd:join(cwd,'code'),env:subEnv})).stdout
  assert.match(subRead,/sub foo/)
  assert.doesNotMatch(subRead,/root foo/)
  const revDirMatch = await runRaw(['auto','-t','--rev',v1,'--match','foo','--','code'])
  assert.match(revDirMatch,/code\/foo\.js/)
  assert.doesNotMatch(revDirMatch,/foo-link\.js/)
  const revDirNoFlag = await run(['auto','--rev',v1,'--','code'])
  assert.ok(revDirNoFlag.errors[0])
  const revOutline = await runRaw(['auto','-t','-o','--rev',v1,'--','code'])
  assert.match(revOutline,/5: func Run\(\) error/)
  const revRegex = await runRaw(['auto','-t','-n','--rev',v1,'--regex','func Run','--','code'])
  assert.match(revRegex,/5: func Run\(\) error/)
  await assert.rejects(runRaw(['auto','--rev=--bad-flag','--','code/svc.go']),/Invalid --rev/)
  await assert.rejects(runRaw(['auto','--rev','no_such_commit_xyz','--','code/svc.go']),/Unknown Git revision/)

  // Deep v0.13 session counters without filename leakage.
  const fhHome = join(cwd,'fh-v13')
  const sx = join(fhHome,'sessions','sx')
  await mkdir(join(sx,'.state'),{recursive:true})
  await mkdir(join(sx,'log'),{recursive:true})
  await put(join(sx,'config.json'),{model:'gpt-6.3-astra'})
  await put(join(sx,'.state','meta.json'),{status:'done',model_calls:5,bash_calls:4,transcript_edits:2,last_context_tokens:150000,input_tokens:50000,cost_usd:1.2,cost_known:true})
  await writeFile(join(sx,'log','journal.jsonl'),[
    {kind:'tool_call',tool:'bash',args:JSON.stringify({command:'fh-code auto -t -o -- secret_alpha.go'})},
    {kind:'tool_result',tool:'bash',chars:45000,duration_s:0.3,exit_code:0,killed:false},
    {kind:'tool_call',tool:'bash',args:JSON.stringify({command:'fh-code -e "return 1" secret_alpha.go'})},
    {kind:'tool_result',tool:'bash',chars:200,duration_s:1.2,exit_code:1,killed:true},
    {kind:'transcript_revert',error:'simulated'},
  ].map(JSON.stringify).join('\n')+'\n')
  const rep = await run(['eval','sessions','--all','--home',fhHome,'--json'])
  assert.equal(rep.cohorts.withFhCode.truncated40k,1)
  assert.equal(rep.cohorts.withFhCode.nonZeroExits,1)
  assert.equal(rep.cohorts.withFhCode.timeouts,1)
  assert.equal(rep.cohorts.withFhCode.transcriptEdits,2)
  assert.equal(rep.cohorts.withFhCode.transcriptReverts,1)
  assert.equal(rep.cohorts.withFhCode.rereadPct,50)
  assert.equal(rep.cohorts.withFhCode.fhSubcommands.auto,1)
  assert.equal(rep.cohorts.withFhCode.fhSubcommands.evalOrStdin,1)
  assert.doesNotMatch(JSON.stringify(rep),/secret_alpha/)
})

test('compact atomically shrinks old bulky tool outputs for Responses and Anthropic while keeping pairs intact', async t => {
  const {home,run} = await setup(t)
  const big = Array.from({length:120},(_,i)=>`row-${i}: ${'x'.repeat(45)}`).join('\n') + '\n[exit 0, 0.1s]'
  const doc = {
    meta: 'preserve-me',
    items: [
      {type:'function_call',id:'fc_1',call_id:'call_1',name:'bash',arguments:'{"command":"old"}'},
      {type:'function_call_output',call_id:'call_1',output:big},
      {type:'reasoning',id:'rs_1',encrypted_content:'ENC_KEEP',summary:[]},
      {role:'assistant',content:[{type:'tool_use',id:'tu_1',name:'bash',input:{command:'anth'}}]},
      {role:'user',content:[{type:'tool_result',tool_use_id:'tu_1',content:big}]},
      {type:'function_call',id:'fc_2',call_id:'call_2',name:'bash',arguments:'{"command":"recent"}'},
      {type:'function_call_output',call_id:'call_2',output:big},
    ],
  }
  const tp = join(home,'transcript.json')
  await writeFile(tp,JSON.stringify(doc),{mode:0o600})

  const dry = await run(['compact','--dry-run','--keep-last','2','--min-chars','2000'])
  assert.equal(dry.dryRun,true)
  assert.equal(dry.compactedOutputs,2)
  assert.ok(dry.savedBytes > 5000)
  assert.equal(JSON.parse(await readFile(tp,'utf8')).items[1].output,big)

  const live = await run(['compact','--keep-last','2','--min-chars','2000'])
  assert.equal(live.dryRun,false)
  assert.equal(live.compactedOutputs,2)
  assert.equal((await stat(tp)).mode & 0o777,0o600)
  const after = JSON.parse(await readFile(tp,'utf8'))
  assert.equal(after.meta,'preserve-me')
  assert.equal(after.items.length,doc.items.length)
  assert.equal(after.items[1].call_id,'call_1')
  assert.match(after.items[1].output,/\[compacted by fh-code:/)
  assert.match(after.items[1].output,/\[exit 0, 0\.1s\]$/)
  assert.equal(after.items[2].encrypted_content,'ENC_KEEP')
  assert.equal(after.items[4].content[0].tool_use_id,'tu_1')
  assert.match(after.items[4].content[0].content,/\[compacted by fh-code:/)
  // Recent tail item untouched.
  assert.equal(after.items[6].output,big)

  // Idempotent second pass.
  const again = await run(['compact','--keep-last','2','--min-chars','2000'])
  assert.equal(again.compactedOutputs,0)
  assert.equal(again.savedBytes,0)

  // Emoji placed right across the 600-unit head/tail cut must never produce lone surrogates.
  const emojiOut = 'a'.repeat(599) + '😀' + 'b'.repeat(2500) + '😀' + 'c'.repeat(599)
  const doc2 = {items:[{type:'function_call_output',call_id:'call_e',output:emojiOut}]}
  await writeFile(tp,JSON.stringify(doc2),{mode:0o600})
  const eRes = await run(['compact','--keep-last','0','--min-chars','1000'])
  assert.equal(eRes.compactedOutputs,1)
  const eText = JSON.parse(await readFile(tp,'utf8')).items[0].output
  assert.equal(Buffer.from(eText,'utf8').toString('utf8'),eText)
})

test('v0.13.0 round-2 hardening: compact live-pathname recheck, rev SHA pinning, symlinks, newline paths, TS ambient outline', async t => {
  const {fh} = await import('../tools.js')
  assert.equal(
    fh.outline('declare const buildId: string;\ndeclare function start(): void;', 'globals.d.ts'),
    '1: declare const buildId: string;\n2: declare function start(): void;',
  )

  // Compact must preserve a newer transcript atomically renamed onto transcript.json during revalidation.
  const fsPromises = await import('node:fs/promises')
  const {syncBuiltinESMExports} = await import('node:module')
  const {readdirSync, renameSync, writeFileSync: writeSync} = await import('node:fs')
  const {compact} = await import('../compact.js')
  const {home} = await setup(t)
  const tp = join(home, 'transcript.json')
  const origItems = [
    {type:'function_call',name:'bash',call_id:'c1',arguments:'{}'},
    {type:'function_call_output',call_id:'c1',output:'abcdef'.repeat(5000)},
  ]
  writeSync(tp, JSON.stringify({items:origItems}), {mode:0o600})
  const newerItem = {type:'message',role:'user',content:[{type:'input_text',text:'keep-me'}]}
  const replacement = join(home, 'writer.tmp')
  writeSync(replacement, JSON.stringify({items:[...origItems, newerItem]}), {mode:0o600})

  const origOpen = fsPromises.default.open
  const priorSession = process.env.FREEHAND_SESSION
  process.env.FREEHAND_SESSION = home
  let opens = 0
  let saved = false
  fsPromises.default.open = async (...args) => {
    const handle = await origOpen(...args)
    if (args[0] === tp && ++opens === 2) {
      const read = handle.readFile.bind(handle)
      handle.readFile = async (...rArgs) => {
        renameSync(replacement, tp)
        saved = true
        return read(...rArgs)
      }
    }
    return handle
  }
  syncBuiltinESMExports()
  try {
    await assert.rejects(() => compact(['--keep-last', '0']), /changed|retry/i)
    assert.ok(saved)
    assert.deepEqual(JSON.parse(await readFile(tp, 'utf8')).items.at(-1), newerItem)
    assert.deepEqual(readdirSync(home).sort(), ['.state', 'config.json', 'transcript.json'])
  } finally {
    fsPromises.default.open = origOpen
    syncBuiltinESMExports()
    if (priorSession === undefined) delete process.env.FREEHAND_SESSION
    else process.env.FREEHAND_SESSION = priorSession
  }

  // Git --rev: explicit symlink rejection, spaces/newlines in tracked paths, and immutable SHA pinning.
  const {execFileSync, spawnSync} = await import('node:child_process')
  const {symlinkSync, chmodSync} = await import('node:fs')
  const {cwd} = await setup(t)
  const gitBin = execFileSync('sh', ['-c', 'command -v git'], {encoding:'utf8'}).trim()
  const gitEnv = {HOME:cwd, PATH:process.env.PATH, GIT_CONFIG_NOSYSTEM:'1'}
  const git = (...a) => execFileSync(gitBin, a, {cwd, env:gitEnv, encoding:'utf8'}).trim()
  git('init', '-q')
  const commit = () => {
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  writeSync(join(cwd, 'payload.js'), 'const initial = 1;\n')
  writeSync(join(cwd, 'with space.txt'), 'space\n')
  writeSync(join(cwd, 'with\nnewline.txt'), 'newline\n')
  symlinkSync('payload.js', join(cwd, 'link.js'))
  const oldSha = commit()
  writeSync(join(cwd, 'payload.js'), 'const moved = 2;\n')
  const newSha = commit()
  git('update-ref', 'refs/heads/read-target', oldSha)

  const cliPath = join(import.meta.dirname, '..', 'cli.js')
  const runAuto = (args, extra={}) => {
    const r = spawnSync(process.execPath, [cliPath, 'auto', ...args], {cwd, env:{...gitEnv, ...extra}, encoding:'utf8', timeout:15000})
    assert.ifError(r.error)
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }

  const mixed = runAuto(['--rev', 'HEAD', '--', 'payload.js', 'link.js'])
  assert.equal(mixed.values[0], 'const moved = 2;\n')
  assert.ok(mixed.errors[1], 'explicit symlink must error')

  const special = runAuto(['--rev', 'HEAD', '--', 'with space.txt', 'with\nnewline.txt'])
  assert.deepEqual(special, {values:['space\n', 'newline\n'], errors:{}})

  const wrapperDir = join(cwd, 'git-wrap')
  await mkdir(wrapperDir)
  const wrapper = join(wrapperDir, 'git')
  writeSync(wrapper, `#!${process.execPath}
const {execFileSync, spawnSync} = require('node:child_process')
const git = ${JSON.stringify(gitBin)}, args = process.argv.slice(2)
if (args.includes('cat-file') && args.includes('-p')) {
  execFileSync(git, ['update-ref', 'refs/heads/read-target', ${JSON.stringify(newSha)}])
}
const child = spawnSync(git, args, {stdio:'inherit'})
if (child.error) throw child.error
process.exitCode = child.status ?? 1
`)
  chmodSync(wrapper, 0o700)
  const pinned = runAuto(['--rev', 'read-target', '--', 'payload.js'], {PATH:`${wrapperDir}:${process.env.PATH}`})
  assert.equal(git('rev-parse', 'read-target'), newSha)
  assert.deepEqual(pinned, {values:['const initial = 1;\n'], errors:{}})
})

test('v0.13.1 hardening: partial-clone no-lazy-fetch, recursive --rev >8 MiB skip & 128-cap parity, quoted TS declare module', async t => {
  const {fh} = await import('../tools.js')
  assert.equal(
    fh.outline("declare module '*.svg' {\n  const url: string;\n  export default url;\n}", 'assets.d.ts'),
    "1: declare module '*.svg' {",
  )
  assert.equal(
    fh.outline('declare module "custom-pkg" {\n  export const v: number;\n}', 'types.d.ts'),
    '1: declare module "custom-pkg" {',
  )

  const {execFileSync, spawnSync} = await import('node:child_process')
  const {writeFileSync: writeSync} = await import('node:fs')
  const {cwd} = await setup(t)
  const cliPath = join(import.meta.dirname, '..', 'cli.js')
  const gitBin = execFileSync('sh', ['-c', 'command -v git'], {encoding:'utf8'}).trim()
  const gitEnv = {HOME:cwd, PATH:process.env.PATH, GIT_CONFIG_NOSYSTEM:'1', GIT_TERMINAL_PROMPT:'0'}
  const git = (dir, ...a) => execFileSync(gitBin, a, {cwd:dir, env:gitEnv, encoding:'utf8'}).trim()
  const runAuto = (dir, args) => {
    const r = spawnSync(process.execPath, [cliPath, 'auto', ...args], {cwd:dir, env:gitEnv, encoding:'utf8', timeout:15000})
    assert.ifError(r.error)
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }

  // 128 eligible files + one >8 MiB bundle: recursive --rev skips bundle before counting toward cap.
  const srcDir = join(cwd, 'src')
  await mkdir(srcDir)
  for (let i = 0; i < 128; i++) writeSync(join(srcDir, `${i}.js`), `const x${i} = 1;\n`)
  writeSync(join(srcDir, 'bundle.js'), Buffer.alloc(8 * 1024 * 1024 + 1, 0x61))
  git(cwd, 'init', '-q')
  git(cwd, 'add', '.')
  git(cwd, '-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'cap-fixture')

  const live = runAuto(cwd, ['-o', '--', 'src'])
  const hist = runAuto(cwd, ['-o', '--rev', 'HEAD', '--', 'src'])
  assert.equal(live.values.length, 128)
  assert.deepEqual(live.errors, {})
  assert.deepEqual(hist, live)

  const explicitBig = runAuto(cwd, ['-o', '--rev', 'HEAD', '--', 'src/bundle.js'])
  assert.match(explicitBig.errors[0].message, /8 MiB/)

  // Blobless partial clone: --plan and --rev must fail per-target without lazy-fetching missing 9 MiB blob.
  const originDir = join(cwd, 'origin-partial')
  const cloneDir = join(cwd, 'clone-partial')
  await mkdir(originDir)
  git(originDir, 'init', '-q')
  writeSync(join(originDir, 'large.dat'), Buffer.alloc(9 * 1024 * 1024, 0x41))
  git(originDir, 'add', '.')
  git(originDir, '-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'large')
  git(originDir, 'config', 'uploadpack.allowFilter', 'true')
  execFileSync(gitBin, ['clone', '-q', '--no-checkout', '--filter=blob:none', `file://${originDir}`, cloneDir], {env:gitEnv})

  const oid = git(originDir, 'rev-parse', 'HEAD:large.dat')
  const isMissing = () => git(cloneDir, 'rev-list', '--objects', '--missing=print', 'HEAD').includes(`?${oid}`)
  assert.ok(isMissing(), 'fixture clone must start without large blob')

  const plan = runAuto(cloneDir, ['--rev', 'HEAD', '--plan', '--', 'large.dat'])
  assert.ok(plan.errors[0], 'partial-clone --plan must report error')
  assert.ok(isMissing(), 'partial-clone --plan must not lazy-fetch missing blob')

  const body = runAuto(cloneDir, ['--rev', 'HEAD', '--', 'large.dat'])
  assert.ok(body.errors[0], 'partial-clone read must report error')
  assert.ok(isMissing(), 'partial-clone read must not lazy-fetch missing blob')
})

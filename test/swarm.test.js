import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { git, run, workspace, swarm, rex, cleanup, recover } from '../tools.js'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fh-test-'))
  const prev = process.cwd()
  const previousRoot = process.env.FH_CODE_WORKTREES
  process.env.FH_CODE_WORKTREES = join(dir, 'trees')
  process.chdir(dir)
  t.after(async () => {
    process.chdir(prev)
    if (previousRoot) process.env.FH_CODE_WORKTREES = previousRoot
    else delete process.env.FH_CODE_WORKTREES
    await rm(dir, {recursive:true, force:true})
  })
  await git('init','-b','main')
  await writeFile('.gitignore', 'ignored\n')
  await git('add','.gitignore')
  await git('-c','user.email=test@example.org','-c','user.name=Test','commit','-m','init')
}

test('worktrees start at the pinned commit and preserve files and branches', async t => {
  await fixture(t)
  const tree = await workspace.create('tests')
  assert.deepEqual(await workspace.inspect(tree),{head:tree.base,dirty:false})
  for (const file of ['ignored','untracked']) {
    const path = join(tree.cwd,file)
    await writeFile(path,'keep')
    await assert.rejects(workspace.remove(tree),/changes/)
    await rm(path)
  }
  await workspace.remove(tree)
  assert.equal(await git('rev-parse',tree.branch),tree.base)
})

test('invalid waves fail before dispatch', async () => {
  const job = {name:'one',argv:['true']}
  await assert.rejects(swarm([job]),/session/)
  await assert.rejects(swarm([job,job],{session:'test'}),/Duplicate/)
  await assert.rejects(workspace.create('../escape'),/name/)
  await assert.rejects(cleanup({status:'unknown'}),/completed/)
})

test('real Rex isolates workers, captures failures and retains timed-out blocks',
  {skip: !process.env.TEST_REX}, async t => {
    await fixture(t)
    const session = JSON.parse(await run('rex',['new','--shell=none','--json','--','/bin/sleep','90'])).session_id
    const trees = []
    try {
      const [a,b] = await swarm([
        {name:'first',argv:[process.execPath,'-e','console.log(process.cwd())']},
        {name:'second',argv:['/bin/sh','-c','echo bad; exit 7']}
      ],{session})
      trees.push(a.tree,b.tree)
      assert.equal(a.status,'ok',JSON.stringify([a,b]))
      assert.equal(b.code,7,JSON.stringify(b))
      assert.equal(b.status,'failed')
      assert.notEqual(a.tree.cwd,b.tree.cwd)
      assert.equal(await rex.tail(session,a.block),a.tree.cwd)
      assert.equal(await rex.tail(session,b.block),'bad')
      await cleanup(a)
      await cleanup(b)
      const [slow,skipped] = await swarm([
        {name:'slow',argv:['/bin/sleep','2']},
        {name:'later',argv:['/bin/echo','later']}
      ],{session,seconds:1,limit:1,journal:'batch.jsonl'})
      trees.push(slow.tree)
      assert.equal(slow.status,'unknown')
      assert.equal(skipped.status,'skipped')
      const results = await recover('batch.jsonl',5)
      const done = results.find(r=>r.name==='slow')
      assert.equal(done.status,'ok')
      assert.equal(done.block,slow.block)
      await cleanup(done)
      await assert.rejects(swarm([{name:'again',argv:['true']}],
        {session,journal:'batch.jsonl'}),{code:'EEXIST'})
    } finally {
      await run('rex',['kill',session])
      for (const tree of trees) if (tree) await workspace.remove(tree).catch(()=>{})
    }
  })

test('implementation waves reject overlapping ownership before launching', async () => {
  const job = {name:'a',task:'fix',model:'local',files:['a.js'],check:['true']}
  await assert.rejects(swarm([job,{...job,name:'b'}],{session:'test'}),/Overlapping/)
  await assert.rejects(swarm([{...job,files:['../bad']}],{session:'test'}),/relative/)
  await assert.rejects(swarm([{...job,check:[]}],{session:'test'}),/require/)
})

test('Rex checks actual delivery, rejects false success and pauses remaining work',
  {skip: !process.env.TEST_REX},async t=>{
    await fixture(t)
    const session=JSON.parse(await run('rex',['new','--shell=none','--json','--','/bin/sleep','90'])).session_id
    const job=(name,path,command,check=['/bin/test','-f',path])=>({
      name,files:[path],argv:['/bin/sh','-ec',command],check
    })
    const commit='git -c user.email=test@example.org -c user.name=Test commit -qm test'
    try {
      const jobs=['a','b'].map(x=>job(x,x,'echo ok > '+x+' && git add '+x+' && '+commit))
      const good=await swarm(jobs,{session})
      assert.deepEqual(good.map(r=>r.delivery),['verified','verified'],JSON.stringify(good))
      const remaining = (await rex.panes(session)).blocks.map(b=>b.block_id)
      for (const row of good) {
        assert.equal(row.closed,true)
        assert.ok(!remaining.includes(row.block))
        assert.equal((await workspace.inspect(row.tree)).head,row.state.head)
        await cleanup(row)
        assert.equal(await git('rev-parse',row.tree.branch),row.state.head)
      }
      for(const bad of [
        job('none','x','true'),
        job('empty','x',commit+' --allow-empty'),
        job('scope','x','touch y && git add y && '+commit),
        job('broken','x','touch x && git add x && '+commit,['/bin/sh','-c','exit 1'])
      ]) {
        const [row,next]=await swarm([bad,jobs[0]],{session,limit:1})
        assert.equal(row.code,0)
        assert.equal(row.delivery,'rejected')
        const pane = (await rex.panes(session)).blocks.find(b=>b.block_id===row.block)
        assert.match(pane.label,/failed/)
        assert.equal(next.status,'skipped')
        await cleanup(row)
      }
    } finally { await run('rex',['kill',session]) }
})

test('board hides prompt and log text and tolerates a partial write',async t=>{
  const {snapshot}=await import('../board.js')
  await fixture(t)
  await writeFile('board',[
    {name:'a',status:'queued'},
    {name:'b',status:'queued'},
    {name:'a',phase:'checking',status:'unknown',error:'private text'}
  ].map(x=>JSON.stringify(x)).join('\n')+'\n{"name":')
  const rows=snapshot('board')
  assert.deepEqual(rows.map(r=>r.stage),['checking','queued'])
  assert.ok(!JSON.stringify(rows).includes('private'))
})

test('detached coordinator pins the base while the lead advances HEAD', {skip:!process.env.TEST_REX}, async t=>{
  await fixture(t)
  const {launch,receive}=await import('../batch.js')
  const home = process.cwd()
  const session = JSON.parse(await run('rex',['new','--shell=none','--json','--','/bin/sleep','90'])).session_id
  const wave=['first','second'].map(name=>({name,files:[name],check:['/bin/test','-s',name],
    argv:['/bin/sh','-ec','sleep 1; echo ok > '+name+'; git add '+name+
      ' && git -c user.name=Test -c user.email=test@example.org commit -qm delivery']}))
  try {
    const {base,journal}=await launch({wave,session,home})
    await git('-c','user.name=Lead','-c','user.email=lead@example.org','commit','--allow-empty','-m','independent work')
    assert.notEqual(await git('rev-parse','HEAD'),base)
    const rows=await receive(home,10)
    assert.deepEqual(rows.map(r=>r.delivery),['verified','verified'])
    assert.ok(rows.every(r=>r.base===base))
    for(const row of await recover(journal)) await cleanup(row)
  } finally { await run('rex',['kill',session]) }
})

test('launch removes pending pointer when coordinator exits or reports error before ready', async t => {
  await fixture(t)
  const prevHome = process.env.HOME
  const dir=process.cwd()
  process.env.HOME = dir
  t.after(() => { process.env.HOME = prevHome })
  const {launch,pending}=await import('../batch.js')
  const {pathToFileURL}=await import('node:url')
  const wave=[
    {name:'a',files:['a.js'],check:['true'],argv:['true']},
    {name:'b',files:['b.js'],check:['true'],argv:['true']},
  ]
  const exitCoord=join(dir,'exit-coord.js')
  await writeFile(exitCoord,'process.exit(1)\n')
  await assert.rejects(
    launch({wave,session:'fake',home:dir,coordinator:pathToFileURL(exitCoord)}),
    /exited before confirming/
  )
  assert.equal(await pending(dir),undefined)

  const errCoord=join(dir,'err-coord.js')
  await writeFile(errCoord,`process.once('message',()=>process.send({error:'boom'}))\n`)
  await assert.rejects(
    launch({wave,session:'fake',home:dir,coordinator:pathToFileURL(errCoord)}),
    /boom/
  )
  assert.equal(await pending(dir),undefined)
})

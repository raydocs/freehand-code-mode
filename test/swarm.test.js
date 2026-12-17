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
      assert.equal(a.status,'ok',JSON.stringify(a))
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

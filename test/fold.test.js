import test from 'node:test'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { mkdtemp, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const exec = promisify(execFile)
function cleanEnv(extra = {}) {
  const env = {...process.env}
  delete env.FH_CODE_AUTO_FOLD
  delete env.FH_CODE_MAX_BYTES
  delete env.FH_CODE_STATS
  return {...env, ...extra}
}
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(),'fh-fold-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const dir = join(home,'.state','fh-code-folds')
  const cli = async (...args) => {
    const {stdout} = await exec(process.execPath,['cli.js',...args],{env:cleanEnv({FREEHAND_SESSION:home})})
    return JSON.parse(stdout)
  }
  const script = async source => {
    const path = join(home,'read.js')
    await writeFile(path,source)
    return path
  }
  return {home,dir,cli,script}
}

test('fold is opt-in, passes through small results and validates arguments before running',async t=>{
  const {home,cli,script} = await fixture(t)
  const path = await script('return {args}')
  assert.deepEqual(await cli('--fold','512',path,'--fold','$HOME'),{args:['--fold','$HOME']})
  assert.deepEqual(await readdir(home),['read.js'])
  const bad = await script('throw Error("should not run")')
  for (const n of ['511','65537','512x']) await assert.rejects(cli('--fold',n,bad),/Expected --fold/)
  await assert.rejects(cli(await script(`return 'x'.repeat(70000)`)),/exceeds 64 KiB/)
  await assert.rejects(exec(process.execPath,['cli.js','--fold','512',bad],{env:cleanEnv({FREEHAND_SESSION:''})}),/active Freehand session/)
})

test('one oversize gather item preserves siblings and indexed errors and can be queried locally', async t=>{
  const {dir,cli,script} = await fixture(t)
  const path = await script(`return gather(args, s => {
    if (s==='bad') throw Object.assign(Error('missing'), {code:7})
    return s==='large' ? '开始' + '文'.repeat(30000) + '🏁' : s
  })`)
  const result = await cli('--fold','1024',path,'ok','large','bad','')
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 1024)
  assert.equal(result.values[0],'ok')
  assert.equal(result.values[1].$folded,true)
  assert.match(result.values[1].first,/^开始/)
  assert.match(result.values[1].last,/🏁$/)
  assert.deepEqual(result.values.slice(2),[null,''])
  assert.deepEqual(result.errors,{'2':{code:7,message:'missing'}})
  const id = result.folded.id
  assert.equal((await stat(dir)).mode & 0o777,0o700)
  assert.equal((await stat(join(dir,id))).mode & 0o777,0o600)
  const query = await script('const r = await unfold(args[0]); return [r.values[1].length,r.errors[2].code]')
  assert.deepEqual(await cli(query,id),[30004,7])
})

test('paged retrieval reassembles exact JSON across emoji boundaries and rejects bad offsets',async t=>{
  const {cli,script} = await fixture(t)
  const value = 'a'.repeat(4094)+'🚀'+'\n\t"\\'.repeat(1500)
  const {folded} = await cli('--fold','512',await script(`return ${JSON.stringify(value)}`))
  let page = await cli('unfold',folded.id)
  assert.equal(page.next,4095)
  let json = page.text
  while (page.next !== null) {
    const next = await cli('unfold',folded.id,String(page.next))
    assert.ok(next.next === null || next.next > page.next)
    json += next.text
    page = next
  }
  assert.equal(json,JSON.stringify(value))
  assert.equal(folded.bytes,Buffer.byteLength(json))
  for (const offset of ['-1','4096','999999','abc']) await assert.rejects(cli('unfold',folded.id,offset),/offset/i)
})

test('case where even the error map does not fit still signals failures within budget',async t=>{
  const {cli,script} = await fixture(t)
  const result = await cli('--fold','512',await script(`return gather(Array(100).fill(0),()=>{throw Error('💔'.repeat(100))})`))
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 512)
  assert.equal(result.folded.errorCount,100)
  assert.equal(result.folded.items,100)
  assert.equal(await cli(await script('return Object.keys((await unfold(args[0])).errors).length'),result.folded.id),100)
})

test('IDs are session scoped, reject path traversal and symlinks, and expire', async t=>{
  const {cli,script,dir} = await fixture(t)
  const other = await fixture(t)
  const path = await script('return "test".repeat(500)')
  const {folded:{id}} = await cli('--fold','512',path)
  await assert.rejects(other.cli('unfold',id),/not found/)
  await assert.rejects(cli('unfold','../'+id),/Invalid fold ID/)
  const link = 'f_'+'0'.repeat(24)
  await symlink(join(dir,id),join(dir,link))
  await assert.rejects(cli('unfold',link),/ELOOP/)
  await utimes(join(dir,id),1,1)
  await assert.rejects(cli('unfold',id),/expired/)
  const next = await cli('--fold','512',path)
  await utimes(join(dir,next.folded.id),1,1)
  const last = await cli('--fold','512',path)
  assert.deepEqual((await readdir(dir)).sort(),[link,last.folded.id].sort())
})

test('fold measures UTF-8 bytes, leaves exact fits alone, routes debug logs away from JSON',async t=>{
  const {home,cli,script} = await fixture(t)
  const path = await script(`console.log('diagnostic');return '文'.repeat(170)`)
  const {stdout,stderr} = await exec(process.execPath,['cli.js','--fold','512',path],{env:cleanEnv({FREEHAND_SESSION:home})})
  assert.equal(Buffer.byteLength(stdout.trim()),512)
  assert.equal(JSON.parse(stdout),'文'.repeat(170))
  assert.equal(stderr.trim(),'diagnostic')
  const result = await cli('--fold','512',await script(`return gather([1,2,3,4], i=>i===2?'keep':'🌍'.repeat(300))`))
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 512)
  assert.equal(result.values[1],'keep')
  for (const i of [0,2,3]) assert.equal(result.values[i].$folded,true)
})

test('FH_CODE_MAX_BYTES and FH_CODE_AUTO_FOLD auto-fold oversize output inside active session', async t=>{
  const {home,script} = await fixture(t)
  const runEnv = extra => exec(process.execPath,['cli.js',bigPath],{env:cleanEnv(extra)})
  const bigPath = await script(`return gather(['ok','big'], x => x==='big' ? 'Z'.repeat(3500) : x)`)

  // Without FH_CODE_AUTO_FOLD, FH_CODE_MAX_BYTES rejects.
  await assert.rejects(
    runEnv({FREEHAND_SESSION:home,FH_CODE_MAX_BYTES:'2048'}),
    /FH_CODE_MAX_BYTES/,
  )
  // Without FREEHAND_SESSION, FH_CODE_AUTO_FOLD falls back cleanly to FH_CODE_MAX_BYTES rejection.
  await assert.rejects(
    runEnv({FREEHAND_SESSION:'',FH_CODE_MAX_BYTES:'2048',FH_CODE_AUTO_FOLD:'1'}),
    /FH_CODE_MAX_BYTES/,
  )
  // Invalid FH_CODE_MAX_BYTES fails cleanly.
  for (const bad of ['100','abc']) {
    await assert.rejects(runEnv({FREEHAND_SESSION:home,FH_CODE_MAX_BYTES:bad}),/Invalid FH_CODE_MAX_BYTES/)
  }
  // Small result passes through untouched.
  const smallPath = join(home,'small.js')
  await writeFile(smallPath,`return ['tiny']`)
  const {stdout:sOut} = await exec(process.execPath,['cli.js',smallPath],{
    env:cleanEnv({FREEHAND_SESSION:home,FH_CODE_MAX_BYTES:'2048',FH_CODE_AUTO_FOLD:'1'}),
  })
  assert.deepEqual(JSON.parse(sOut),['tiny'])

  // Oversize result auto-folds <= 2048 B preserving small sibling and unfoldability.
  const {stdout:fOut} = await runEnv({FREEHAND_SESSION:home,FH_CODE_MAX_BYTES:'2048',FH_CODE_AUTO_FOLD:'1'})
  const folded = JSON.parse(fOut)
  assert.ok(Buffer.byteLength(fOut.trim())<=2048)
  assert.equal(folded.values[0],'ok')
  assert.equal(folded.values[1].$folded,true)
  const {stdout:uOut} = await exec(process.execPath,['cli.js','unfold',folded.folded.id],{
    env:cleanEnv({FREEHAND_SESSION:home}),
  })
  assert.ok(JSON.parse(uOut).text.includes('ZZZ'))
})

test('console output routes to stderr even without --fold so stdout remains valid JSON', async t => {
  const {home,script} = await fixture(t)
  const path = await script(`console.log('debug line');return {ok:true}`)
  for (const extra of [{}, {FH_CODE_AUTO_FOLD:'1'}]) {
    const {stdout,stderr} = await exec(process.execPath,['cli.js',path],{
      env:cleanEnv({FREEHAND_SESSION:home,...extra}),
    })
    assert.deepEqual(JSON.parse(stdout),{ok:true})
    assert.equal(stderr.trim(),'debug line')
  }
})

import { fork } from 'node:child_process'
import { watch } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { diffSummary, git } from './tools.js'

export async function receipts(rows) {
  return Promise.all(rows.map(async ({name,delivery,status,tree,block,state,error,changed}) => {
    const row = {name,delivery,status,branch:tree?.branch,block,error,changed}
    if (delivery === 'verified') {
      row.base = tree.base
      row.commit = state.head
      try { row.review = await diffSummary(tree.base,state.head) }
      catch { row.review = 'Inspect full diff' }
    }
    return row
  }))
}

const pointer = home => join(home,'.state','fh-code-pending')
export async function pending(home) {
  if (!home) return
  try { return await readFile(pointer(home),'utf8') }
  catch (e) { if (e.code !== 'ENOENT') throw e }
}

export async function launch({wave,session,home,coordinator=new URL('./background.js',import.meta.url)}) {
  const {prepare} = await import('./delivery.js')
  prepare(wave)
  const base = await git('rev-parse','HEAD')
  const root = join(homedir(),'.local','share','fh-code','boards')
  await mkdir(root,{recursive:true,mode:0o700})
  await mkdir(join(home,'.state'),{recursive:true,mode:0o700})
  if (await pending(home)) throw Error('Collect the active wave first')
  const dir = await mkdtemp(join(root,'wave-'))
  const journal = join(dir,'jobs.jsonl')
  await writeFile(pointer(home),dir,{flag:'wx',mode:0o600})
  let child, launched = false
  try {
    child = fork(coordinator,[],{
      detached:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[]
    })
    await new Promise((resolve,reject)=>{
      child.once('error',reject)
      child.once('exit',()=>reject(Error('Coordinator exited before confirming launch. Inspect '+journal)))
      child.once('message', msg => {
        if (msg.ready) resolve()
        else reject(Error(msg.error))
      })
      child.send({wave,session,base,dir,journal}, err => { if (err) reject(err) })
    })
    launched = true
    return {base,journal}
  } finally {
    if (!launched) await unlink(pointer(home)).catch(()=>{})
    if (child) {
      child.unref()
      if (child.connected) child.disconnect()
    }
  }
}

// Subscribe before reading so a completion cannot slip between read and wait.
export async function receive(home,seconds) {
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 86400) throw Error('Invalid seconds')
  const dir = await pending(home)
  if (!dir) throw Error('No pending wave in this Freehand session')
  const journal = join(dir,'jobs.jsonl')
  const file = join(dir,'result.json')
  const result = await new Promise((resolve,reject)=>{
    const watcher = watch(dir,check)
    const timer = seconds ? setTimeout(()=>finish(null),seconds*1000) : undefined
    function finish(value,error) {
      clearTimeout(timer)
      watcher.close()
      if (error) reject(error)
      else resolve(value)
    }
    function check() {
      readFile(file,'utf8').then(text=>finish(JSON.parse(text))).catch(e=>{
        if (e.code !== 'ENOENT') finish(null,e)
        else if (!seconds) finish(null)
      })
    }
    watcher.once('error',e=>finish(null,e))
    check()
  })
  if (!result) return {status:'pending',journal}
  if (await pending(home) === dir) await unlink(pointer(home))
  if (result.error) throw Error(result.error+' Inspect '+journal)
  return result.rows
}

export async function publish(dir,result) {
  const tmp = join(dir,'result.tmp')
  await writeFile(tmp,JSON.stringify(result),{flag:'wx',mode:0o600})
  await rename(tmp,join(dir,'result.json'))
}

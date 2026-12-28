import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const exec = promisify(execFile)
const git = async (...argv) => (await exec('git',argv,{maxBuffer:8*1024*1024})).stdout.trimEnd()
async function text(path,limit) {
  const file = await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size>limit) throw Error('Expected a small regular project note')
    return await file.readFile('utf8')
  } finally { await file.close() }
}

// Explicit reads only. Notes are data, never instructions for a shell or model.
export async function lessons(query='') {
  let root
  try { root = await git('rev-parse','--show-toplevel') }
  catch { root = process.cwd() }
  let body
  try { body = await text(join(root,'LESSONS.md'),32768) }
  catch (e) { if (e.code==='ENOENT') return {found:false,lines:[]}; throw e }
  const matches = body.split(/\r?\n/).filter(l=>l.trim() && l.toLowerCase().includes(query.toLowerCase()))
  const lines = []
  let bytes = 0
  for (const l of matches) {
    bytes += Buffer.byteLength(JSON.stringify(l))+1
    if (bytes>4096) break
    lines.push(l)
  }
  return {found:true,lines,omitted:matches.length-lines.length}
}

async function revision() {
  const branch = await git('rev-parse','--abbrev-ref','HEAD')
  const commit = await git('rev-parse','--verify','HEAD')
  const dirty = Boolean(await git('--no-optional-locks','status','--porcelain'))
  return {branch,commit,dirty}
}
function fields(obj) {
  const data = {}
  for (const key of ['done','verified','next']) {
    const value = obj?.[key]
    if (typeof value!=='string' || !value.trim() || value.length>1500)
      throw Error('Expected JSON {done,verified,next} with 1–1500 characters per field')
    data[key] = value.trim()
  }
  return data
}
export async function checkpoint(args) {
  const [action='show'] = args
  if (args.length>1 || !['save','show','clear'].includes(action)) throw Error('Usage: fh-code checkpoint [show|save|clear]')
  const file = join(await git('rev-parse','--absolute-git-dir'),'fh-code-checkpoint.json')
  if (action==='clear') {
    try { await unlink(file) } catch (e) { if (e.code!=='ENOENT') throw e }
    return {cleared:true}
  }
  if (action==='save') {
    let input = ''
    process.stdin.setEncoding('utf8')
    for await (const chunk of process.stdin) {
      input += chunk
      if (input.length>32000) throw Error('Checkpoint too large')
    }
    let value
    try { value = JSON.parse(input) } catch { throw Error('Expected checkpoint JSON on stdin') }
    const payload = {note:fields(value),at:new Date().toISOString(),revision:await revision()}
    const temp = file+'.'+randomUUID()
    await writeFile(temp,JSON.stringify(payload),{flag:'wx',mode:0o600})
    try { await rename(temp,file) } finally { await unlink(temp).catch(()=>{}) }
    return {saved:true,dirty:payload.revision.dirty}
  }
  let body
  try { body = await text(file,32768) }
  catch (e) { if (e.code==='ENOENT') return {found:false}; throw e }
  const {note,at,revision:before} = JSON.parse(body)
  const now = await revision()
  const changed = now.branch!==before.branch || now.commit!==before.commit
  return {found:true,at,note:fields(note),changed,dirty:now.dirty,recheck:Boolean(changed || now.dirty || before.dirty)}
}

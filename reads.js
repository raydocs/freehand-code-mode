import { open, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { parseArgs } from 'node:util'
import { foldBudget } from './fold.js'
import { meter, budget } from './usage.js'

const maxFile = 8*1024*1024
export function lines(text, start=1, end=Infinity) {
  if (!Number.isSafeInteger(start) || start<1 || (end!==Infinity && !Number.isSafeInteger(end)) || end<start)
    throw Error('Expected a positive, inclusive line range')
  return text.split(/\r?\n/).slice(start-1,end).join('\n')
}
export const head = (s,n=10) => lines(s,1,n)
export function tail(s,n=10) {
  if (!Number.isSafeInteger(n) || n<1) throw Error('Invalid line count')
  return s.replace(/\r?\n$/,'').split(/\r?\n/).slice(-n).join('\n')
}
export function grep(s,match) {
  if (typeof match!=='string' || !match) throw Error('Expected a nonempty literal match')
  return s.split(/\r?\n/).filter(line=>line.includes(match)).join('\n')
}
export async function read(path,options) {
  return readText(path,options)
}
async function readText(path,{range,match,signal}={},batch) {
  signal?.throwIfAborted()
  const file = await open(path,constants.O_RDONLY|constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size>maxFile) throw Error('Expected a regular file up to 8 MiB')
    if (batch) {
      if (batch.remaining<info.size) throw Error('Batch exceeds 32 MiB. Narrow the file list.')
      batch.remaining -= info.size
    }
    const data = await file.readFile(signal ? {signal} : undefined)
    meter.readBytes += data.length
    if (data.includes(0)) throw Error('Expected a text file')
    let text = data.toString('utf8')
    if (range) text = lines(text,...range)
    return match===undefined ? text : grep(text,match)
  } finally { await file.close() }
}
export async function json(path) { return JSON.parse(await read(path)) }

export async function auto(args,gather) {
  const {values,positionals:paths} = parseArgs({args,allowPositionals:true,options:{
    plan:{type:'boolean'},fold:{type:'boolean'},match:{type:'string'},lines:{type:'string'}
  }})
  if (!paths.length || paths.length>128) throw Error('Usage: fh-code auto [--plan] [--fold] [--match TEXT] [--lines A:B] -- FILE... (1–128)')
  const options = {match:values.match}
  if (values.lines!==undefined) {
    if (!/^\d+:\d+$/.test(values.lines)) throw Error('Expected --lines A:B')
    options.range = values.lines.split(':').map(Number)
    lines('',...options.range)
  }
  if (options.match!==undefined) grep('',options.match)
  const policy = await budget()
  const concurrency = paths.length>=3 ? 3 : 1
  if (values.plan) {
    const {values:sizes,errors} = await gather(paths,async p=>(await stat(p)).size)
    const inputBytes = sizes.reduce((n,x)=>n+(x??0),0)
    const large = inputBytes>policy.bytes
    return {plan:true,result:{strategy:large?'filter-first':concurrency===1?'bash':'gather',concurrency,inputBytes,
      budget:policy,foldIfAllowed:large,errors}}
  }
  // No shell interpretation, writes, implicit persistence or repeated commands.
  const bytes = values.fold ? foldBudget(String(policy.bytes)) : null
  const batch = {remaining:32*1024*1024}
  const result = await gather(paths,path=>readText(path,options,batch),concurrency)
  return {result,bytes}
}

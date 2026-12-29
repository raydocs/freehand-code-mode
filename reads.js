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
export function numbered(text, startLine=1) {
  if (!Number.isSafeInteger(startLine) || startLine<1) throw Error('Expected a positive start line')
  if (text==='') return ''
  return text.replace(/\r?\n$/,'').split(/\r?\n/).map((line,i)=>`${startLine+i}: ${line}`).join('\n')
}
export function grep(s,match,{regex=false,context=0,numbered:isNum=false,startLine=1}={}) {
  if (typeof match!=='string' || !match)
    throw Error(regex ? 'Expected a nonempty regex pattern' : 'Expected a nonempty literal match')
  if (!Number.isSafeInteger(context) || context<0 || context>50)
    throw Error('Expected context 0 to 50')
  if (!Number.isSafeInteger(startLine) || startLine<1)
    throw Error('Expected a positive start line')
  const re = regex ? new RegExp(match) : null
  if (s==='') return ''
  if (!regex && context===0 && !isNum)
    return s.split(/\r?\n/).filter(line=>line.includes(match)).join('\n')
  const all = s.replace(/\r?\n$/,'').split(/\r?\n/)
  const hits = []
  for (let i=0;i<all.length;i++) {
    if (re ? re.test(all[i]) : all[i].includes(match)) hits.push(i)
  }
  if (!hits.length) return ''
  const ranges = []
  for (const idx of hits) {
    const lo = Math.max(0,idx-context)
    const hi = Math.min(all.length-1,idx+context)
    const prev = ranges[ranges.length-1]
    if (prev && lo<=prev.hi+1) prev.hi = Math.max(prev.hi,hi)
    else ranges.push({lo,hi})
  }
  const blocks = ranges.map(({lo,hi})=>{
    const out = []
    for (let i=lo;i<=hi;i++) out.push(isNum ? `${startLine+i}: ${all[i]}` : all[i])
    return out.join('\n')
  })
  return blocks.join(context>0 ? '\n--\n' : '\n')
}
export async function read(path,options) {
  return readText(path,options)
}
async function readText(path,{range,match,regex,context=0,numbered:isNum=false,signal}={},batch) {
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
    const startLine = range ? range[0] : 1
    if (range) text = lines(text,...range)
    if (match!==undefined) return grep(text,match,{regex:Boolean(regex),context,numbered:Boolean(isNum),startLine})
    return isNum ? numbered(text,startLine) : text
  } finally { await file.close() }
}
export async function json(path) { return JSON.parse(await read(path)) }

async function parseTarget(raw) {
  const m = /^(.+):(\d+)[-:](?:(\d+))$/.exec(raw)
  if (!m) return {path:raw,range:null}
  const existsAsFile = await stat(raw).then(st=>st.isFile()).catch(()=>false)
  if (existsAsFile) return {path:raw,range:null}
  const start = Number(m[2])
  const end = Number(m[3])
  lines('',start,end)
  return {path:m[1],range:[start,end]}
}

export async function auto(args,gather) {
  const {values,positionals:paths} = parseArgs({args,allowPositionals:true,options:{
    plan:{type:'boolean'},
    fold:{type:'boolean'},
    numbered:{type:'boolean',short:'n'},
    match:{type:'string'},
    regex:{type:'string'},
    context:{type:'string',short:'C'},
    lines:{type:'string'},
  }})
  if (!paths.length || paths.length>128)
    throw Error('Usage: fh-code auto [--plan] [--fold] [-n|--numbered] [--match TEXT | --regex RE] [-C|--context N] [--lines A:B] -- FILE[:A-B]... (1–128)')
  if (values.match!==undefined && values.regex!==undefined)
    throw Error('Use either --match or --regex, not both')
  const useRegex = values.regex!==undefined
  const matchExpr = useRegex ? values.regex : values.match
  let context = 0
  if (values.context!==undefined) {
    if (matchExpr===undefined) throw Error('--context requires --match or --regex')
    if (!/^\d+$/.test(values.context)) throw Error('Expected context 0 to 50')
    context = Number(values.context)
    if (context<0 || context>50) throw Error('Expected context 0 to 50')
  }
  const baseOptions = {
    match:matchExpr,
    regex:useRegex,
    context,
    numbered:Boolean(values.numbered),
  }
  if (values.lines!==undefined) {
    if (!/^\d+:\d+$/.test(values.lines)) throw Error('Expected --lines A:B')
    baseOptions.range = values.lines.split(':').map(Number)
    lines('',...baseOptions.range)
  }
  if (matchExpr!==undefined) grep('',matchExpr,{regex:useRegex,context})
  const targets = await Promise.all(paths.map(parseTarget))
  const policy = await budget()
  const concurrency = targets.length>=3 ? 3 : 1
  if (values.plan) {
    const {values:sizes,errors} = await gather(targets,async t=>(await stat(t.path)).size)
    const inputBytes = sizes.reduce((n,x)=>n+(x??0),0)
    const large = inputBytes>policy.bytes
    return {plan:true,result:{strategy:large?'filter-first':concurrency===1?'bash':'gather',concurrency,inputBytes,
      budget:policy,foldIfAllowed:large,errors}}
  }
  // No shell interpretation, writes, implicit persistence or repeated commands.
  const bytes = values.fold ? foldBudget(String(policy.bytes)) : null
  const batch = {remaining:32*1024*1024}
  const result = await gather(targets,t=>readText(t.path,{...baseOptions,range:t.range??baseOptions.range},batch),concurrency)
  return {result,bytes}
}

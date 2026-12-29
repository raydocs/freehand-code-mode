import { open, readdir, lstat, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { foldBudget } from './fold.js'
import { meter, budget } from './usage.js'

const maxFile = 8*1024*1024
const maxTargets = 128
const skipDirs = new Set(['.git','node_modules','.venv','venv','__pycache__','.next','dist','build'])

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

function sliceLines(text, start, end) {
  lines('', start, end)
  const all = text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/)
  const selected = all.slice(start - 1, end)
  return {
    selected,
    count: selected.length,
    text: selected.join('\n'),
  }
}

export async function read(path,options) {
  return readText(path,options)
}
async function readText(path,{range,ranges,match,regex,context=0,numbered:isNum=false,signal,skipBinary=false}={},batch) {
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
    if (data.includes(0)) {
      if (skipBinary) return ''
      throw Error('Expected a text file')
    }
    const fullText = data.toString('utf8')
    const effRanges = ranges ?? (range ? [range] : null)
    if (!effRanges) {
      if (match!==undefined) return grep(fullText,match,{regex:Boolean(regex),context,numbered:Boolean(isNum),startLine:1})
      return isNum ? numbered(fullText,1) : fullText
    }
    const parts = []
    for (const [start, end] of effRanges) {
      if (match!==undefined) {
        const seg = sliceLines(fullText, start, end)
        // Preserve a real selected blank line (count === 1, text === '') as '\n' so grep matches '^$'.
        const input = seg.count === 1 && seg.text === '' ? '\n' : seg.text
        const hit = grep(input,match,{regex:Boolean(regex),context,numbered:Boolean(isNum),startLine:start})
        if (hit) parts.push(hit)
      } else {
        const segText = lines(fullText, start, end)
        parts.push(isNum ? numbered(segText,start) : segText)
      }
    }
    return parts.join(match!==undefined ? '\n--\n' : '\n...\n')
  } finally { await file.close() }
}
export async function json(path) { return JSON.parse(await read(path)) }

async function parseTarget(raw) {
  const m = /^(.+):(\d+[-:]\d+(?:,\d+[-:]\d+)*)$/.exec(raw)
  if (!m) return {path:raw,ranges:null,label:raw,explicitRange:false}
  const existsAsFile = await stat(raw).then(st=>st.isFile()).catch(()=>false)
  if (existsAsFile) return {path:raw,ranges:null,label:raw,explicitRange:false}
  const ranges = m[2].split(',').map(seg=>{
    const [a,b] = seg.split(/[-:]/).map(Number)
    lines('',a,b)
    return [a,b]
  })
  return {path:m[1],ranges,label:raw,explicitRange:true}
}

async function expandTargets(targets, allowDirs) {
  if (!allowDirs) return targets
  const out = []
  async function walk(dir, rootLabel) {
    const entries = await readdir(dir, {withFileTypes:true})
    entries.sort((a,b)=>a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue
        await walk(full, rootLabel)
        continue
      }
      if (!entry.isFile()) continue
      const st = await stat(full).catch(()=>null)
      if (!st || !st.isFile() || st.size > maxFile) continue
      const rel = relative(rootLabel, full)
      const label = rootLabel === '.' ? rel : join(rootLabel, rel)
      out.push({path:full,ranges:null,label,explicitRange:false,skipBinary:true})
      if (out.length > maxTargets)
        throw Error('Expanded file list exceeds 128 files; narrow the directory or path list')
    }
  }
  for (const t of targets) {
    if (!t.explicitRange) {
      const lst = await lstat(t.path).catch(()=>null)
      if (lst?.isDirectory()) {
        await walk(t.path, t.path)
        continue
      }
    }
    out.push(t)
    if (out.length > maxTargets)
      throw Error('Expanded file list exceeds 128 files; narrow the directory or path list')
  }
  return out
}

function formatText(targets, result, hasMatch) {
  const blocks = []
  for (let i=0; i<targets.length; i++) {
    const label = targets[i].label
    if (Object.hasOwn(result.errors, i)) {
      blocks.push(`==> [ERROR] ${label}: ${result.errors[i].message} <==`)
    } else if (hasMatch && result.values[i] === '') {
      continue
    } else {
      blocks.push(`==> ${label} <==\n${result.values[i]}`)
    }
  }
  if (!blocks.length && hasMatch) return '(no matches)'
  return blocks.join('\n\n')
}

export async function auto(args,gather) {
  const {values,positionals:paths} = parseArgs({args,allowPositionals:true,options:{
    plan:{type:'boolean'},
    fold:{type:'boolean'},
    text:{type:'boolean',short:'t'},
    numbered:{type:'boolean',short:'n'},
    match:{type:'string'},
    regex:{type:'string'},
    context:{type:'string',short:'C'},
    lines:{type:'string'},
  }})
  if (!paths.length || paths.length>maxTargets)
    throw Error('Usage: fh-code auto [--plan] [--fold] [-t|--text] [-n|--numbered] [--match TEXT | --regex RE] [-C|--context N] [--lines A:B] -- FILE[:A-B[,C-D]]...|DIR (1–128)')
  if (values.text && values.plan)
    throw Error('--text cannot be combined with --plan')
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
  const parsed = await Promise.all(paths.map(parseTarget))
  const targets = await expandTargets(parsed, matchExpr!==undefined)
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
  const result = await gather(
    targets,
    t=>readText(t.path,{...baseOptions,ranges:t.ranges??(baseOptions.range?[baseOptions.range]:null),skipBinary:Boolean(t.skipBinary)},batch),
    concurrency,
  )
  if (values.text) {
    return {result:formatText(targets, result, matchExpr!==undefined), bytes, plainText:true}
  }
  return {result,bytes}
}

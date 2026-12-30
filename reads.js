import { open, readdir, lstat, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { execFile } from 'node:child_process'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { foldBudget } from './fold.js'
import { meter, budget } from './usage.js'

const execFileAsync = promisify(execFile)
const maxFile = 8*1024*1024
const maxTargets = 128
const skipDirs = new Set(['.git','node_modules','.venv','venv','__pycache__','.next','dist','build','vendor'])

const outlinePatterns = {
  '.go': /^(?:func|type|const|var)\b/,
  '.py': /^[ \t]{0,4}(?:async\s+def|def|class)\s+[A-Za-z_]/,
  '.js': /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\*?\s+[A-Za-z_$]|class\s+[A-Za-z_$]|(?:const|let|var)\s+[A-Za-z_$][A-Za-z0-9_$]*\s*=)/,
  '.rs': /^[ \t]{0,4}(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+|const\s+)*(?:fn|struct|enum|trait|impl|mod|type)\b/,
  '.swift': /^[ \t]{0,4}(?:(?:public|internal|private|fileprivate|open|final|static|@MainActor)\s+)*(?:struct|class|enum|protocol|actor|extension|func)\b/,
}
outlinePatterns['.mjs'] = outlinePatterns['.js']
outlinePatterns['.cjs'] = outlinePatterns['.js']
outlinePatterns['.jsx'] = outlinePatterns['.js']
outlinePatterns['.ts'] = /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?\s+[A-Za-z_$]|class\s+[A-Za-z_$]|interface\s+[A-Za-z_$]|type\s+[A-Za-z_$]|enum\s+[A-Za-z_$]|namespace\s+[A-Za-z_$]|module\s+(?:[A-Za-z_$]|['"][^'"]+['"])|(?:const|let|var)\s+[A-Za-z_$][A-Za-z0-9_$]*\s*(?:=|:))/
outlinePatterns['.tsx'] = outlinePatterns['.ts']
const fallbackOutline = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:func|def|class|function|struct|enum|interface|trait|impl)\s+[A-Za-z_$]/

export function outline(text, filename = '', startLine = 1) {
  if (!Number.isSafeInteger(startLine) || startLine < 1) throw Error('Expected a positive start line')
  if (text === '') return ''
  const re = outlinePatterns[extname(filename).toLowerCase()] ?? fallbackOutline
  const all = text.replace(/\r?\n$/, '').split(/\r?\n/)
  const out = []
  for (let i = 0; i < all.length; i++) {
    const raw = all[i]
    if (!re.test(raw)) continue
    const indent = /^[ \t]{2,4}/.exec(raw)?.[0] ? '  ' : ''
    out.push(`${startLine + i}: ${indent}${raw.trim().slice(0, 120)}`)
  }
  return out.join('\n')
}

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

function formatBuffer(data, path, {range,ranges,match,regex,context=0,numbered:isNum=false,outline:isOutline=false,skipBinary=false}={}) {
  meter.readBytes += data.length
  if (data.includes(0)) {
    if (skipBinary) return ''
    throw Error('Expected a text file')
  }
  const fullText = data.toString('utf8')
  const effRanges = ranges ?? (range ? [range] : null)
  if (!effRanges) {
    if (isOutline) return outline(fullText, path, 1)
    if (match!==undefined) return grep(fullText,match,{regex:Boolean(regex),context,numbered:Boolean(isNum),startLine:1})
    return isNum ? numbered(fullText,1) : fullText
  }
  const parts = []
  for (const [start, end] of effRanges) {
    if (isOutline) {
      const segText = lines(fullText, start, end)
      const hit = outline(segText, path, start)
      if (hit) parts.push(hit)
    } else if (match!==undefined) {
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
  return parts.join((match!==undefined || isOutline) ? '\n--\n' : '\n...\n')
}

export async function read(path,options) {
  return readText(path,options)
}
async function readText(path,opts={},batch) {
  opts.signal?.throwIfAborted()
  const file = await open(path,constants.O_RDONLY|constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size>maxFile) throw Error('Expected a regular file up to 8 MiB')
    if (batch) {
      if (batch.remaining<info.size) throw Error('Batch exceeds 32 MiB. Narrow the file list.')
      batch.remaining -= info.size
    }
    const data = await file.readFile(opts.signal ? {signal:opts.signal} : undefined)
    return formatBuffer(data, path, opts)
  } finally { await file.close() }
}

const noLazyGitEnv = () => ({...process.env, GIT_NO_LAZY_FETCH: '1'})

async function gitObjectInfo(revSha, gitPath, repoRoot, signal) {
  if (gitPath === '') return {mode: '040000', type: 'tree', oid: revSha, size: 0}
  let stdout
  try {
    const res = await execFileAsync(
      'git',
      ['--no-optional-locks', '--literal-pathspecs', 'ls-tree', '--full-tree', '-l', '-z', revSha, '--', gitPath],
      {cwd: repoRoot, env: noLazyGitEnv(), encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, signal},
    )
    stdout = res.stdout
  } catch (err) {
    if (signal?.aborted) throw err
    return null
  }
  if (!stdout) return null
  let sawChild = false
  for (const entry of stdout.split('\0')) {
    if (!entry) continue
    const tab = entry.indexOf('\t')
    if (tab < 0) continue
    const entryPath = entry.slice(tab + 1)
    if (entryPath === gitPath) {
      const [mode, rawType, oid, sizeStr] = entry.slice(0, tab).trim().split(/\s+/)
      if (rawType === 'tree' || mode === '040000') return {mode, type: 'tree', oid, size: 0}
      if (rawType !== 'blob' || (mode !== '100644' && mode !== '100755')) {
        return {mode, type: 'nonregular', oid, size: 0}
      }
      if (!/^\d+$/.test(sizeStr)) return {mode, type: 'unavailable', oid, size: 0}
      const size = Number(sizeStr)
      if (!Number.isSafeInteger(size) || size < 0) return {mode, type: 'unavailable', oid, size: 0}
      return {mode, type: 'blob', oid, size}
    }
    if (entryPath.startsWith(gitPath + '/')) sawChild = true
  }
  return sawChild ? {mode: '040000', type: 'tree', oid: null, size: 0} : null
}

async function readRevText(gitPath, revSha, revDisplay, repoRoot, opts={}, batch) {
  opts.signal?.throwIfAborted()
  const info = await gitObjectInfo(revSha, gitPath, repoRoot, opts.signal)
  if (!info) throw Error(`Cannot read ${revDisplay}:${gitPath}`)
  if (info.type === 'unavailable') throw Error(`Cannot read ${revDisplay}:${gitPath}: blob not present locally (partial clone)`)
  if (info.type !== 'blob' || info.size > maxFile) throw Error('Expected a regular file up to 8 MiB')
  if (batch) {
    if (batch.remaining < info.size) throw Error('Batch exceeds 32 MiB. Narrow the file list.')
    batch.remaining -= info.size
  }
  let data
  try {
    const res = await execFileAsync('git', ['--no-optional-locks', 'cat-file', '-p', info.oid], {
      cwd: repoRoot,
      encoding: 'buffer',
      maxBuffer: maxFile + 1024,
      signal: opts.signal,
    })
    data = res.stdout
  } catch (err) {
    if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Error('Expected a regular file up to 8 MiB')
    throw Error(`Cannot read ${revDisplay}:${gitPath}`)
  }
  if (data.length > maxFile) throw Error('Expected a regular file up to 8 MiB')
  return formatBuffer(data, gitPath, opts)
}

export async function json(path) { return JSON.parse(await read(path)) }

function validateRev(rev) {
  if (typeof rev !== 'string' || !rev || rev.startsWith('-') || /[\x00\r\n]/.test(rev) || rev.length > 256)
    throw Error('Invalid --rev value')
}

async function resolveGitRoot() {
  const {stdout} = await execFileAsync('git', ['--no-optional-locks', 'rev-parse', '--show-toplevel'], {encoding:'utf8'})
  return stdout.trim()
}

function normalizeGitPath(rawPath, repoRoot) {
  const abs = resolve(process.cwd(), rawPath)
  const rel = relative(repoRoot, abs).replace(/\\/g, '/')
  if (rel.startsWith('..') || isAbsolute(rel)) throw Error(`Path outside Git repository: ${rawPath}`)
  return rel === '.' ? '' : rel.replace(/\/+$/, '')
}

async function revExists(rev, gitPath, repoRoot) {
  const info = await gitObjectInfo(rev, gitPath, repoRoot)
  return Boolean(info && (info.type === 'blob' || info.type === 'unavailable'))
}

async function parseTarget(raw, revSha, repoRoot) {
  const m = /^(.+):(\d+[-:]\d+(?:,\d+[-:]\d+)*)$/s.exec(raw)
  if (!m) {
    const gitPath = revSha ? normalizeGitPath(raw, repoRoot) : null
    return {path:raw,gitPath,ranges:null,label:raw,explicitRange:false}
  }
  const literalExists = revSha
    ? await revExists(revSha, normalizeGitPath(raw, repoRoot), repoRoot)
    : await stat(raw).then(st=>st.isFile()).catch(()=>false)
  if (literalExists) {
    const gitPath = revSha ? normalizeGitPath(raw, repoRoot) : null
    return {path:raw,gitPath,ranges:null,label:raw,explicitRange:false}
  }
  const ranges = m[2].split(',').map(seg=>{
    const [a,b] = seg.split(/[-:]/).map(Number)
    lines('',a,b)
    return [a,b]
  })
  const gitPath = revSha ? normalizeGitPath(m[1], repoRoot) : null
  return {path:m[1],gitPath,ranges,label:raw,explicitRange:true}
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
      out.push({path:full,gitPath:null,ranges:null,label,explicitRange:false,skipBinary:true})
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

async function expandRevTargets(targets, revSha, revDisplay, repoRoot, allowDirs) {
  if (!allowDirs) return targets.map(t => ({...t, label: `${revDisplay}:${t.label}`}))
  const out = []
  for (const t of targets) {
    if (!t.explicitRange) {
      const info = await gitObjectInfo(revSha, t.gitPath, repoRoot)
      if (info?.type === 'tree') {
        const lsArgs = ['--no-optional-locks', '--literal-pathspecs', 'ls-tree', '--full-tree', '-r', '-l', '-z', revSha]
        if (t.gitPath) lsArgs.push('--', t.gitPath)
        const {stdout} = await execFileAsync('git', lsArgs, {cwd: repoRoot, env: noLazyGitEnv(), encoding:'utf8', maxBuffer:8*1024*1024})
        const files = []
        for (const entry of stdout.split('\0')) {
          if (!entry) continue
          const tab = entry.indexOf('\t')
          if (tab < 0) continue
          const [mode, type, , sizeStr] = entry.slice(0, tab).trim().split(/\s+/)
          const filePath = entry.slice(tab + 1)
          if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) continue
          if (/^\d+$/.test(sizeStr)) {
            const size = Number(sizeStr)
            if (!Number.isSafeInteger(size) || size > maxFile) continue
          }
          if (filePath.split('/').some(seg => skipDirs.has(seg))) continue
          files.push(filePath)
        }
        files.sort()
        for (const f of files) {
          out.push({path:f,gitPath:f,ranges:null,label:`${revDisplay}:${f}`,explicitRange:false,skipBinary:true})
          if (out.length > maxTargets)
            throw Error('Expanded file list exceeds 128 files; narrow the directory or path list')
        }
        continue
      }
    }
    out.push({...t, label: `${revDisplay}:${t.label}`})
    if (out.length > maxTargets)
      throw Error('Expanded file list exceeds 128 files; narrow the directory or path list')
  }
  return out
}

function formatText(targets, result, omitEmpty, emptyMsg) {
  const blocks = []
  for (let i=0; i<targets.length; i++) {
    const label = targets[i].label
    if (Object.hasOwn(result.errors, i)) {
      blocks.push(`==> [ERROR] ${label}: ${result.errors[i].message} <==`)
    } else if (omitEmpty && result.values[i] === '') {
      continue
    } else {
      blocks.push(`==> ${label} <==\n${result.values[i]}`)
    }
  }
  if (!blocks.length && omitEmpty) return emptyMsg
  return blocks.join('\n\n')
}

export async function auto(args,gather) {
  const {values,positionals:paths} = parseArgs({args,allowPositionals:true,options:{
    plan:{type:'boolean'},
    fold:{type:'boolean'},
    text:{type:'boolean',short:'t'},
    numbered:{type:'boolean',short:'n'},
    outline:{type:'boolean',short:'o'},
    rev:{type:'string'},
    match:{type:'string'},
    regex:{type:'string'},
    context:{type:'string',short:'C'},
    lines:{type:'string'},
  }})
  if (!paths.length || paths.length>maxTargets)
    throw Error('Usage: fh-code auto [--plan] [--fold] [-t|--text] [-n|--numbered] [-o|--outline] [--rev REF] [--match TEXT | --regex RE] [-C|--context N] [--lines A:B] -- FILE[:A-B[,C-D]]...|DIR (1–128)')
  if (values.text && values.plan)
    throw Error('--text cannot be combined with --plan')
  if (values.match!==undefined && values.regex!==undefined)
    throw Error('Use either --match or --regex, not both')
  const useRegex = values.regex!==undefined
  const matchExpr = useRegex ? values.regex : values.match
  if (values.outline && (values.plan || matchExpr!==undefined))
    throw Error('--outline cannot be combined with --plan, --match, or --regex')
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
    outline:Boolean(values.outline),
  }
  if (values.lines!==undefined) {
    if (!/^\d+:\d+$/.test(values.lines)) throw Error('Expected --lines A:B')
    baseOptions.range = values.lines.split(':').map(Number)
    lines('',...baseOptions.range)
  }
  if (matchExpr!==undefined) grep('',matchExpr,{regex:useRegex,context})
  let revSha = null, revDisplay = null, repoRoot = null
  if (values.rev !== undefined) {
    validateRev(values.rev)
    try {
      const {stdout: revOut} = await execFileAsync('git', ['--no-optional-locks', 'rev-parse', '--verify', '--end-of-options', `${values.rev}^{commit}`], {encoding:'utf8'})
      revSha = revOut.trim()
    } catch {
      throw Error(`Unknown Git revision: ${values.rev}`)
    }
    revDisplay = values.rev
    repoRoot = await resolveGitRoot()
  }
  const parsed = await Promise.all(paths.map(p => parseTarget(p, revSha, repoRoot)))
  const allowDirs = matchExpr!==undefined || Boolean(values.outline)
  const targets = revSha
    ? await expandRevTargets(parsed, revSha, revDisplay, repoRoot, allowDirs)
    : await expandTargets(parsed, allowDirs)
  const policy = await budget()
  const concurrency = targets.length>=3 ? 3 : 1
  if (values.plan) {
    const {values:sizes,errors} = await gather(targets, async t => {
      if (revSha) {
        const info = await gitObjectInfo(revSha, t.gitPath, repoRoot)
        if (!info) throw Error(`Cannot read ${revDisplay}:${t.gitPath}`)
        if (info.type === 'unavailable') throw Error(`Cannot read ${revDisplay}:${t.gitPath}: blob not present locally (partial clone)`)
        if (info.type !== 'blob' || info.size > maxFile) throw Error('Expected a regular file up to 8 MiB')
        return info.size
      }
      return (await stat(t.path)).size
    })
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
    t => {
      const opts = {...baseOptions,ranges:t.ranges??(baseOptions.range?[baseOptions.range]:null),skipBinary:Boolean(t.skipBinary)}
      return revSha ? readRevText(t.gitPath, revSha, revDisplay, repoRoot, opts, batch) : readText(t.path, opts, batch)
    },
    concurrency,
  )
  if (values.text) {
    const omitEmpty = matchExpr!==undefined || Boolean(values.outline)
    const emptyMsg = values.outline ? '(no declarations)' : '(no matches)'
    return {result:formatText(targets, result, omitEmpty, emptyMsg), bytes, plainText:true}
  }
  return {result,bytes}
}

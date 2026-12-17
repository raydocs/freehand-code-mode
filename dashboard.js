import { homedir } from 'node:os'
import { join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'

const root = join(homedir(),'.local','share','fh-code')
const sessions = join(process.env.FREEHAND_HOME || join(homedir(),'.freehand'),'sessions')
const label = 'fh-code · Live'
const valid = /^session:[a-f0-9-]{36}$/
const sessionId = /^\d{8}-\d{6}-[a-f0-9]{6}$/
const clean = s => String(s).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ').trim()
const cached = new Map()
function load(path, parse=JSON.parse) {
  try {
    const {mtimeMs,size} = statSync(path)
    const prev = cached.get(path)
    if (prev?.mtimeMs === mtimeMs && prev.size === size) return prev.data
    const data = parse(readFileSync(path,'utf8'))
    cached.set(path,{mtimeMs,size,data})
    return data
  } catch { return cached.get(path)?.data }
}
function ls(path) {
  try { return readdirSync(path) } catch { return [] }
}
function activity(dir) {
  // Never render command text, arguments, stdout or private reasoning.
  let fd
  try {
    const path = join(dir,'log','journal.jsonl')
    const size = statSync(path).size
    const buf = Buffer.alloc(Math.min(size,32768))
    fd = openSync(path,'r')
    readSync(fd,buf,0,buf.length,size-buf.length)
    for (const line of buf.toString().split('\n').reverse()) {
      if (!line.includes('tool_call')) continue
      try {
        const event = JSON.parse(line)
        if (event.kind !== 'tool_call') continue
        const desc = JSON.parse(event.args).description
        if (typeof desc === 'string') return clean(desc).slice(0,64)
      } catch {}
    }
  } catch {} finally { if (fd !== undefined) closeSync(fd) }
  return ''
}
function elapsed(s) {
  s = Math.floor(s)
  return s >= 3600 ? Math.floor(s/3600)+'h '+Math.floor(s/60)%60+'m' :
    Math.floor(s/60)+'m '+String(s%60).padStart(2,'0')+'s'
}
const count = n => n == null ? '–' : n.toLocaleString('en-US')
function detail(id) {
  if (!sessionId.test(id)) return {}
  const dir = join(sessions,id)
  const m = load(join(dir,'.state','meta.json'))
  if (!m) return {}
  const cfg = load(join(dir,'config.json'))
  return {state:m.status,calls:m.model_calls,tools:m.tool_calls,output:m.output_tokens,
    elapsed:elapsed(m.status==='running' ? Date.now()/1000-m.t0 : m.elapsed_s),
    model:cfg?.model,activity:activity(dir)}
}

export function rowsFor(session, leads=[]) {
  if (!valid.test(session)) throw Error('Expected a full Rex session ID')
  const lead = load(join(root,'views',session+'.json'))?.lead
  const names = new Map(leads.map(entry => entry.split('=',2)))
  if (lead && !names.has(lead)) names.set(lead,'Lead')
  const rows = [...names.keys()].filter(id=>sessionId.test(id)).map(id=>
    ({name:(names.get(id)||'Lead')+' · '+id.slice(-6),...detail(id)}))
  const byDir = new Map()
  for (const id of ls(sessions).filter(id=>sessionId.test(id)).sort().slice(-100)) {
    const cwd = load(join(sessions,id,'config.json'))?.workdir
    if (cwd) byDir.set(cwd,id)
  }
  const jobs = []
  for (const dir of ls(join(root,'boards')).filter(x=>x.startsWith('wave-'))) {
    const path = join(root,'boards',dir,'jobs.jsonl')
    const batch = load(path,text=>{
      const latest = new Map()
      for (const line of text.split('\n').slice(0,-1)) {
        if (!line.includes(session)) continue
        const item = JSON.parse(line)
        if (item.session===session) latest.set(item.name,item)
      }
      return [...latest.values()]
    })
    if (!batch?.length) continue
    for (const item of batch) {
      const state = item.delivery==='verified' ? 'verified' : item.phase ?? item.status
      jobs.push({name:item.files?.length ? basename(item.files[0]) : item.name,
        state,id:byDir.get(item.tree?.cwd),stamp:cached.get(path).mtimeMs,
        commit:item.state?.head?.slice(0,7),wave:dir.slice(-6)})
    }
  }
  jobs.sort((a,b)=>Number(active(b.state))-Number(active(a.state)) || b.stamp-a.stamp)
  for (const job of jobs.filter((j,i)=>i<6 || active(j.state)))
    rows.push({...detail(job.id),...job})
  return rows
}
const active = s => ['running','checking','queued','starting'].includes(s)
function clip(s,limit) {
  let out='', width=0
  for (const ch of clean(s)) {
    width+=ch.codePointAt(0)>0x2fff ? 2 : 1
    if (width>limit-1) return out+'…'
    out+=ch
  }
  return out
}
export function render(rows,{width=96,height=32,color=false}={}) {
  const paint=(c,s)=>color?'\x1b['+c+'m'+s+'\x1b[0m':s
  const lines=[paint('1;36','FH-CODE   /   LIVE')+'     '+rows.filter(r=>active(r.state)).length+' active   ·   '+new Date().toLocaleTimeString('en-GB'),
    '─'.repeat(Math.max(1,Math.min(width-1,94)))]
  const w = Math.min(width-2,94)
  let hidden = 0
  for (const row of rows) {
    const {state='unknown',name,output,calls,tools,elapsed,activity,commit,wave,model}=row
    const live = active(state)
    const ok = ['ok','verified','done'].includes(state)
    const status = (live?'● ':ok?'✓ ':'○ ')+state.toUpperCase()
    const target = clip(name+(commit?'  ·  '+commit:'')+(wave?'  /  '+wave:''),w-15)
    const metrics = [calls!=null ? count(calls)+' calls' : '',tools!=null ? count(tools)+' tools' : '',
      output!=null ? count(output)+' out' : '', elapsed,model].filter(Boolean).join('   ')
    const display = [paint(live?'1;36':ok?'1;32':'1;33',status.padEnd(14))+paint('1',target)]
    if (metrics) display.push('  '+clip(metrics,w-2))
    if (live && activity) display.push(paint('36','  ↳ '+clip(activity,w-5)))
    if (lines.length+display.length>height-3) { hidden++;continue }
    lines.push(...display)
  }
  if (!rows.length) lines.push('Waiting for a Freehand goal or worker wave…')
  if (hidden) lines.push('+'+hidden+' more · enlarge the terminal')
  lines.push(paint('2','─'.repeat(Math.max(1,w))),clip('Session totals · out = output tokens · Ctrl-C closes this view only',w))
  return lines.join('\n')
}

export function dashboard([session=process.env.REX_SESSION,...leads]) {
  const tty=process.stdout.isTTY
  function draw() {
    const frame=render(rowsFor(session,leads),{width:process.stdout.columns,height:process.stdout.rows,color:tty})
    process.stdout.write(tty?'\x1b[H\x1b[2J'+frame:frame+'\n')
  }
  draw()
  if (tty) setInterval(draw,2000)
}

export async function ensureDashboard(session, lead) {
  if (!valid.test(session) || process.env.FH_CODE_DASHBOARD==='0') return
  const {rex,run} = await import('./tools.js')
  const {blocks} = await rex.panes(session)
  if (!blocks?.length) return
  if (sessionId.test(lead)) {
    await mkdir(join(root,'views'),{recursive:true,mode:0o700})
    await writeFile(join(root,'views',session+'.json'),JSON.stringify({lead}),{mode:0o600})
  }
  if (blocks.some(b=>b.label===label)) return
  const cli=fileURLToPath(new URL('./cli.js',import.meta.url))
  const out=JSON.parse(await run('rex',['run','-s',session,'--label',label,'--focus=false',
    '--shell=none','--json','--',process.execPath,cli,'dashboard',session]))
  await run('rex',['window','rename','-s',session,out.window_id,label])
}

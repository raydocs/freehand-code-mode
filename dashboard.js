import { clip, spinner, description } from './live.js'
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
// Cache only display fields from bounded tails, never prompts or tool output.
function tail(path, trace=false) {
  let fd
  try {
    const {mtimeMs,size}=statSync(path)
    const prev=cached.get(path)
    if (prev?.mtimeMs===mtimeMs && prev.size===size) return prev.data
    const buf=Buffer.alloc(Math.min(size,trace?32768:131072))
    fd=openSync(path,'r')
    readSync(fd,buf,0,buf.length,size-buf.length)
    const data=[]
    for (const line of buf.toString().split('\n')) {
      if (!line.startsWith('{')) continue
      try {
        const {ts,kind,args,exit_code,duration_s,killed,turn}=JSON.parse(line)
        if (!Number.isFinite(ts)) continue
        const open=kind==='tool_result' ? data.findLast(e=>e.kind==='tool_call' && e.turn===turn) : null
        if (open) {
          Object.assign(open,{ts,kind,failed:killed || exit_code>0,seconds:duration_s})
        } else data.push({ts,kind,turn,title:kind==='tool_call'?description(args):undefined})
      } catch {}
    }
    cached.set(path,{mtimeMs,size,data})
    return data
  } catch { return [] } finally { if (fd!==undefined) closeSync(fd) }
}
function activity(dir) {
  const log=tail(join(dir,'log','journal.jsonl'))
  const trace=tail(join(sessions,'..','trace',basename(dir),'requests.jsonl'),true)
  const request=trace.findLast(e=>e.kind==='request'||e.kind==='response')
  const last=log.at(-1)
  const model=request?.kind==='request' && request.ts>=(last?.ts??0)
  const tool=!model && last?.kind==='tool_call'
  return {
    updated:Math.max(last?.ts||0,trace.at(-1)?.ts||0),
    start:model ? request.ts : last?.ts,
    phase:model?'模型生成中':tool?last.title:'等待下一步',
    events:log.filter(e=>e.title && e.kind==='tool_result').slice(-12)
  }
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
    cache:m.input_tokens>0 && m.cached_tokens!=null ? Math.round(100*m.cached_tokens/m.input_tokens) : null,
    cost:m.cost_known && Number.isFinite(m.cost_usd) && m.cost_usd>0 ? m.cost_usd : null,
    elapsed:elapsed(m.status==='running' ? Date.now()/1000-m.t0 : m.elapsed_s),
    model:cfg?.model,context:cfg?.context_window && m.last_context_tokens!=null ?
      Math.round(100*m.last_context_tokens/cfg.context_window) : null,...activity(dir)}
}

export function rowsFor(session, leads=[]) {
  if (!valid.test(session)) throw Error('Expected a full Rex session ID')
  const lead = load(join(root,'views',session+'.json'))?.lead
  const names = new Map(leads.map(entry => entry.split('=',2)))
  if (lead && !names.has(lead)) names.set(lead,'Lead')
  const rows = [...names.keys()].filter(id=>sessionId.test(id)).map(id=>
    ({name:(names.get(id)||'Lead'),lead:true,...detail(id)}))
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
const clock = ms => new Date(ms).toTimeString().slice(0,8)
export function render(rows,{width=96,height=32,color=false,now=Date.now(),expanded=false}={}) {
  const w=Math.max(8,Math.min(width-2,118))
  const paint=(c,s)=>color?'\x1b['+c+'m'+s+'\x1b[0m':s
  const dim=s=>paint('2',s)
  const rule=dim('─'.repeat(w))
  const running=rows.filter(r=>active(r.state))
  const done=rows.filter(r=>r.state==='verified')
  const other=rows.filter(r=>!active(r.state) && r.state!=='verified')
  const lines=[paint('1;36','FH-CODE')+'   '+paint('1',clip(running.length+' active   ·   '+clock(now),w-10)),rule]
  const age=ts=>Math.max(0,Math.floor(now/1000-ts))
  const seconds=ts=>age(ts)<60 ? age(ts)+'s' : elapsed(age(ts))
  for (const r of [...running,...other]) {
    const live=active(r.state)
    const stale=live && (!r.updated || age(r.updated)>=90)
    const status=stale?'等待更新':({running:'运行中',idle:'空闲',checking:'验收中',queued:'排队中',starting:'启动中'})[r.state] || (r.state||'unknown').toUpperCase()
    const icon=stale?'◷':live?spinner(now):r.state==='failed'?'×':'○'
    const tone=stale||r.state==='failed'?'1;33':live?'1;36':'2'
    const since=r.updated ? '  ·  '+seconds(r.updated)+' 前更新':''
    const title=clip(r.name+'   '+status+since,w-4)
    lines.push(paint(tone,icon+'  ')+paint(live?'1':'2',title))
    if (live) {
      const phase=stale ? (r.updated?'暂无新事件':'暂无活动记录') :
        (r.start?seconds(r.start)+'  ':'')+(r.phase||'等待下一步')
      lines.push(paint(stale?'33':'36','   '+clip(phase,w-3)))
      const pct=r.context
      const n=Math.max(0,Math.min(10,Math.round(pct/10)))
      const metrics=[pct!=null?'上下文 '+'━'.repeat(n)+'·'.repeat(10-n)+' '+pct+'%':'',
        r.calls!=null?count(r.calls)+' calls':'',r.tools!=null?count(r.tools)+' tools':'',
        r.output!=null?count(r.output)+' out':'',
        w>=86 && r.cache!=null?'cache '+r.cache+'%':'',
        w>=86 && r.cost!=null?'$'+r.cost.toFixed(2):'',
        w>=94?r.model:'',w>=104?r.elapsed:''].filter(Boolean)
      if (metrics.length) lines.push(dim('   '+clip(metrics.join('   '),w-3)))
      if (height>=22) lines.push('')
    }
  }
  if (!rows.length) lines.push(clip('等待 Freehand 任务…',w))
  const footer=[]
  if (done.length) {
    footer.push(paint('32',clip('✓ 已验收 '+done.length+'    '+(expanded?'[w] 收起':'[w] 展开'),w)))
    if (expanded) for (const r of done) footer.push(dim('   '+clip(r.name+'   '+(r.commit||''),w-3)))
  }
  footer.push(dim(clip('q 关闭看板   ·   out 为累计输出 token',w)))
  const events=rows.flatMap(r=>(r.events||[]).map(e=>({...e,source:r.name.split(' · ')[0]})))
    .sort((a,b)=>b.ts-a.ts)
  const room=height-lines.length-footer.length-4
  if (room>0 && events.length) {
    if (lines.at(-1)!=='' && room>3) lines.push('')
    lines.push(paint('1','最近操作')+dim('   '+clip('最新在上',w-12)),rule)
    const limit=height-footer.length-2
    for (const [i,e] of events.slice(0,10).entries()) {
      if (lines.length>=limit) break
      const time=w>=50?clock(e.ts*1000)+'  ':''
      const duration=i===0 && Number.isFinite(e.seconds)?'   '+e.seconds.toFixed(1)+'s':''
      const source=clip(e.source,Math.min(w-16,20))
      const prefix=dim(time)+paint(e.failed?'1;31':'32',e.failed?'×  ':'✓  ')
      if (i===0 && limit-lines.length>1) {
        lines.push(prefix+paint('1;36',source)+dim(duration))
        lines.push('   '+paint('1',clip(e.title,w-3)))
      } else {
        lines.push(prefix+clip(source+'  ·  '+e.title,w-time.length-4))
      }
    }
  }
  lines.push(rule,...footer)
  return lines.slice(0,Math.max(1,height-1)).join('\n')
}

export function dashboard([session=process.env.REX_SESSION,...leads]) {
  const out=process.stdout
  let rows=rowsFor(session,leads), previous=[], expanded=!out.isTTY
  if (!out.isTTY) return out.write(render(rows,{expanded})+'\n')
  let lastRead=Date.now()
  function draw() {
    if (out.writableNeedDrain) return
    const now=Date.now()
    if (now-lastRead>=500) {
      rows=rowsFor(session,leads)
      lastRead=now
    }
    const lines=render(rows,{width:out.columns,height:out.rows,color:true,expanded,now}).split('\n')
    let patch=''
    for (let i=0;i<Math.max(lines.length,previous.length);i++) {
      if (lines[i]!==previous[i]) patch+='\x1b['+(i+1)+';1H'+(lines[i]||'')+'\x1b[K'
    }
    if (patch) out.write(patch)
    previous=lines
  }
  out.write('\x1b[?1049h\x1b[?25l\x1b[2J')
  process.once('exit',()=>out.write('\x1b[?25h\x1b[?1049l'))
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>process.exit())
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true)
    process.stdin.on('data',buf=>{
      const key=buf.toString()
      if (key==='q'||key==='\x03') process.exit()
      if (key==='w') { expanded=!expanded; draw() }
    })
  }
  out.on('resize',()=>{previous=[];out.write('\x1b[2J');draw()})
  draw()
  setInterval(draw,120)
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

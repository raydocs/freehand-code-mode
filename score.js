import { readFile, realpath, stat } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { usage } from './usage.js'

const sum = (rows,k) => rows.every(r=>r[k]!=null) ? rows.reduce((n,r)=>n+r[k],0) : null
const modes = {skill:['A','B','C','D'],workers:['solo','pair']}
const label = s => typeof s==='string' && s.trim().length>0 && s.length<=128
const money = n => n===null ? null : Number(n.toFixed(6))

// Rotate arm order across tasks. A plan is inert until the user supplies independent sessions and grades.
export function plan([mode,...tasks]) {
  const arms = Object.hasOwn(modes,mode) && modes[mode]
  if (!arms || !tasks.length || !tasks.every(label) || new Set(tasks).size!==tasks.length)
    throw Error('Usage: fh-code eval plan skill|workers TASK [TASK...] (unique names)')
  const trials = tasks.flatMap((task,i)=>arms.map((_,j)=>{
    const arm = arms[(i+j)%arms.length]
    return {task,attempt:1,arm,pass:null,wallMs:null,sessions:Array(arm==='pair'?3:1).fill(null)}
  }))
  return {mode,trials}
}

// The caller supplies independent acceptance grades and wall times, never model prices.
// Do not run commands from a study or consume any transcripts.
export async function score(path) {
  const info = path && await stat(path)
  if (!info || !info.isFile() || info.size>2*1024*1024) throw Error('Expected a study JSON file up to 2 MiB')
  const data = JSON.parse(await readFile(path,'utf8'))
  const arms = Object.hasOwn(modes,data?.mode) && modes[data.mode]
  if (!arms || !Array.isArray(data.trials) || !data.trials.length) throw Error('Expected mode skill or workers and nonempty trials')
  const groups = new Map(), sessions = new Set()
  let model
  for (const trial of data.trials) {
    const {task,attempt=1,arm,pass,wallMs,sessions:homes} = trial
    if (!arms.includes(arm) || !label(task) || !Number.isSafeInteger(attempt) || attempt<1 || typeof pass!=='boolean' ||
        !Number.isSafeInteger(wallMs) || wallMs<1 || !Array.isArray(homes) || !homes.every(x=>typeof x==='string' && x.trim()) || homes.length!==(arm==='pair'?3:1))
      throw Error('Invalid trial: require task, arm, pass, positive wallMs and session directories (pair = lead + two workers)')
    const key = JSON.stringify([task,attempt])
    if (!groups.has(key)) groups.set(key,new Map())
    const group = groups.get(key)
    if (group.has(arm)) throw Error('Duplicate trial arm')
    const snapshots = []
    for (const home of homes) {
      const dir = await realpath(resolve(dirname(path),home))
      if (sessions.has(dir)) throw Error('A session cannot count twice')
      sessions.add(dir)
      const snap = await usage(dir)
      if (!label(snap.model) || (model && snap.model!==model)) throw Error('Require a single configured model across all sessions')
      model = snap.model
      snapshots.push(snap)
    }
    const row = {task,attempt,arm,pass,wallMs}
    for (const k of ['input','cached','output','toolCalls','modelCalls','usd']) row[k]=sum(snapshots,k)
    group.set(arm,row)
  }
  if ([...groups.values()].some(g=>g.size!==arms.length)) throw Error('Unpaired study: require every arm for every task/attempt')
  const totals = arms.map(arm=>{
    const rows = [...groups.values()].map(g=>g.get(arm))
    const solved = rows.filter(r=>r.pass).length
    const usd = sum(rows,'usd')
    return {arm,solved,trials:rows.length,wallMs:sum(rows,'wallMs'),modelCalls:sum(rows,'modelCalls'),toolCalls:sum(rows,'toolCalls'),
      input:sum(rows,'input'),cached:sum(rows,'cached'),output:sum(rows,'output'),usd:money(usd),
      usdPerSolve:money(usd===null || !solved ? null : usd/solved)}
  })
  const report = {mode:data.mode,model,pairs:groups.size,totals}
  if (data.mode==='workers') report.comparisons = [...groups.values()].map(group=>{
    const solo = group.get('solo'), pair = group.get('pair')
    const both = solo.pass && pair.pass
    return {task:solo.task,attempt:solo.attempt,soloPass:solo.pass,pairPass:pair.pass,
      savedMs:both?solo.wallMs-pair.wallMs:null,
      extraUsd:money(!both || solo.usd===null || pair.usd===null ? null : pair.usd-solo.usd)}
  })
  return report
}

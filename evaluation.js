import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { plan, score } from './score.js'

const cli = fileURLToPath(new URL('./cli.js',import.meta.url))
const noise = 'unit: ok / 120ms\n'
const full = '0123456789'.repeat(500)
const fixtures = [
  ['Small config',['version=11'],'version=','version=11'],
  ['Three services',[noise.repeat(700),'owner=storage',noise.repeat(700)],'owner=','owner=storage'],
  ['Middle of a log',[noise.repeat(1000)+'ERROR E241\n'+noise.repeat(1000)],'ERROR','ERROR E241'],
  ['Unicode', ['构建完成\n'.repeat(1500)+'状态=通过 🚀\n','ignored','ok'],'状态=','状态=通过 🚀'],
  ['Above 64 KiB',[noise.repeat(4800),'branch=dev','ok'],'branch=','branch=dev'],
  ['Full payload',[full],null,full]
]
const modes = {A:'Direct cat',B:'Batch',C:'Batch + fold',D:'Fold + lesson',G:'Direct grep'}

function trial(cwd,env,arm,[task,bodies,match,expected],paths) {
  let bytes=0,calls=0,restores=0,rereads=0
  const start = performance.now()
  function call(program,args,input,allowLimit=false) {
    const p = spawnSync(program,args,{cwd,env,input,encoding:'utf8',timeout:10000})
    if (p.error) throw p.error
    bytes+=Buffer.byteLength(p.stdout)+Buffer.byteLength(p.stderr)
    calls++
    if (allowLimit && p.status===1 && p.stderr.includes('Result exceeds 64 KiB')) return null
    if (p.status!==0 || p.stderr) throw Error(`Fixture ${task} / ${arm} failed: ${p.stderr.slice(-240)}`)
    return p.stdout
  }
  const run = (args,input,allowLimit) => JSON.parse(call(process.execPath,[cli,...args],input,allowLimit))
  let rows
  if (arm==='G') rows=[match?call('grep',['-h','-F','-e',match,...paths]):call('cat',paths)]
  else if (arm==='A') rows=paths.map(p=>call('cat',[p]))
  else {
    const flags = arm==='B'?[]:['--fold']
    // The only lesson is a human-written rule, not executable code or an answer key.
    if (arm==='D') {
      const notes = run(['lessons','Filter first'])
      if (notes.lines.length!==1) throw Error('Expected the fixture lesson')
      if (match) flags.push('--match',match)
    }
    let answer = run(['auto',...flags,'--',...paths],undefined,true)
    if (!answer && match) {
      rereads++
      answer = run(['auto','--match',match,'--',...paths])
    }
    if (answer?.folded && (!answer.values || answer.values.some(v=>v?.$folded))) {
      restores++
      answer = run(['-',answer.folded.id,match??''],`const r=await unfold(args[0]); return args[1]?{errors:r.errors,values:r.values.map(s=>fh.grep(s,args[1]))}:r`)
    }
    if (answer && !Object.keys(answer.errors).length) rows = answer.values
  }
  const result = match ? rows?.flatMap(s=>s.split('\n').filter(line=>line.includes(match))).join('\n') : rows?.[0]
  return {task,arm,pass:result===expected,bytes,calls,restores,rereads,ms:Math.round(performance.now()-start)}
}

export function demo() {
  const dir = mkdtempSync(join(tmpdir(),'fh-code-demo-'))
  const rows = []
  try {
    // Isolate the fixture from the caller's Freehand session and Git environment.
    const env = {PATH:process.env.PATH,HOME:dir,FREEHAND_SESSION:dir,GIT_CEILING_DIRECTORIES:dir}
    writeFileSync(join(dir,'LESSONS.md'),'- Filter first: if the task gives a literal selector, match before returning.\n')
    for (const fixture of fixtures) {
      const paths = fixture[1].map((body,i)=>{
        const filename = `case-${i}.txt`
        writeFileSync(join(dir,filename),body)
        return filename
      })
      for (const arm of Object.keys(modes)) rows.push(trial(dir,env,arm,fixture,paths))
    }
  } finally { rmSync(dir,{recursive:true,force:true}) }
  const totals = Object.entries(modes).map(([arm,name])=>{
    const batch = rows.filter(r=>r.arm===arm)
    const total = k=>batch.reduce((n,r)=>n+r[k],0)
    const solved = batch.filter(r=>r.pass).length
    return {arm,name,solved,trials:batch.length,calls:total('calls'),bytes:total('bytes'),restores:total('restores'),
      rereads:total('rereads'),ms:total('ms'),bytesPerSolve:solved?Math.round(total('bytes')/solved):null}
  })
  return {mode:'offline',budget:4096,totals,rows}
}

export async function evaluate(args) {
  if (args[0]==='plan') return console.log(JSON.stringify(plan(args.slice(1)),null,2))
  if (args[0]==='sessions') return (await import('./sessions.js')).evalSessions(args.slice(1))
  if (args[0]==='score') {
    if (args.length!==2) throw Error('Usage: fh-code eval score TRIALS.json')
    const result = JSON.stringify(await score(args[1]))
    if (Buffer.byteLength(result)>65536) throw Error('Report over 64 KiB. Split the study by matched tasks.')
    return console.log(result)
  }
  const {values} = parseArgs({args,options:{json:{type:'boolean'},html:{type:'string'}}})
  if (values.html==='') throw Error('Expected a new output filename')
  const result = demo()
  if (values.html) {
    const {render} = await import('./report.js')
    writeFileSync(values.html,render(result),{flag:'wx',mode:0o600})
  }
  if (values.json) console.log(JSON.stringify(result))
  else {
    console.log('Freehand Code Mode  /  Local replay    ·    6 tasks × 4 strategies + grep control    ·    no model calls')
    console.table(result.totals)
    console.log('All stdout + stderr, including lookups and retries. Scripted tasks, not model tokens or API costs.')
    if (values.html) console.log('Report:',values.html)
  }
  if (result.rows.some(r=>!r.pass)) process.exitCode=1
}

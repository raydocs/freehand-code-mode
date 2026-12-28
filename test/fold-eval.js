// Paired local CLI tasks. Score answers, including follow-ups and failed calls, not just compression.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const tasks = [
  ['small', `({status:'ok'})`, r=>r.status, 'ok'],
  ['noisy sibling', `gather(['log','title'], k=>k==='log'?'notice\\n'.repeat(3500):'fixed')`, r=>r.values[1], 'fixed'],
  ['partial failure', `gather([0,1], i=>{ if (i) throw Error('missing'); return '文'.repeat(15000) })`, r=>r.errors[1].message, 'missing'],
  ['middle lookup', `({rows:Array.from({length:3000},(_,i)=>({line:i+1}))})`, r=>r.rows?.[1555].line, 1556],
  ['entire body needed', `('ok'.repeat(2048))`, r=>typeof r==='string'?r:undefined, 'ok'.repeat(2048)],
  ['over 64 KiB', `gather([0,1], i=>i?{code:17}:'x'.repeat(90000))`, r=>r.values[1].code, 17]
]
const home = mkdtempSync(join(tmpdir(),'fh-fold-eval-'))
const env = {...process.env,FREEHAND_SESSION:home}
const modes = ['strict','fold','prefilter']
const rows = []
try {
  for (const [name,source,select,expected] of tasks) {
    for (const mode of modes) {
      let bytes = 0, calls = 0
      const call = (args,input) => {
        const p = spawnSync(process.execPath,['cli.js',...args],{env,input,encoding:'utf8',timeout:5000})
        if (p.error) throw p.error
        bytes += Buffer.byteLength(p.stdout) + Buffer.byteLength(p.stderr)
        calls++
        if (p.status === 1 && mode==='strict' && p.stderr.includes('Result exceeds 64 KiB')) return undefined
        if (p.status !== 0 || p.stderr) throw Error(`${name} ${mode}: ${p.status} ${p.stderr}`)
        return JSON.parse(p.stdout)
      }
      const program = mode==='prefilter' ? `return (${select})(await ${source})` : `return ${source}`
      const output = call(mode==='fold'?['--fold','1024','-']:['-'],program)
      let answer = output === undefined || mode==='prefilter' ? output : select(output)
      if (answer === undefined && output?.folded) {
        answer = call(['-',output.folded.id],`return (${select})(await unfold(args[0]))`)
      }
      rows.push({name,mode,calls,bytes,pass:isDeepStrictEqual(answer,expected)})
    }
  }
  const paired = tasks.map(([name])=>name).filter(name=>rows.every(r=>r.name!==name || r.pass))
  console.table(modes.map(mode=>{
    const results = rows.filter(r=>r.mode===mode)
    const sum = (key,subset=results) => subset.reduce((n,r)=>n+r[key],0)
    const solved = results.filter(r=>r.pass).length
    return {mode,solved:`${solved}/${tasks.length}`,calls:sum('calls'),bytes:sum('bytes'),
      bytesPerSolve:solved?Math.round(sum('bytes')/solved):null,
      pairedBytes:sum('bytes',results.filter(r=>paired.includes(r.name)))}
  }))
  console.log(`Paired: ${paired.length} tasks passed in all modes. Includes stdout, stderr and follow-ups. No token or price estimate.`)
  for (const r of rows.filter(r=>!r.pass)) {
    console.log('Unsolved:',r.mode,r.name)
    if (r.mode!=='strict' || r.name!=='over 64 KiB') process.exitCode=1
  }
} finally { rmSync(home,{recursive:true,force:true}) }

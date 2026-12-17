export const clean = s => String(s).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ').trim()
export const spinner = ms => '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[Math.floor(ms/120)%10]
export function clip(s,limit) {
  let out='', width=0
  for (const ch of clean(s)) {
    width+=ch.codePointAt(0)>0x2fff ? 2 : 1
    if (width>limit-1) return out+'…'
    out+=ch
  }
  return out
}
export function description(args) {
  try {
    const data = typeof args==='string' ? JSON.parse(args) : args
    if (typeof data?.description==='string') return clean(data.description).slice(0,160)
  } catch {}
  return '执行工具'
}

// Only the terminal gets ephemeral frames. Pipes get one line per action.
export function progress(stream) {
  let phase, start, updated, last, timer, chars
  const clear=()=>{
    clearInterval(timer)
    if (stream.isTTY && phase) stream.write('\r\x1b[K')
    phase=null
  }
  const tick=()=>{
    const now=Date.now(), seconds=Math.floor((now-start)/1000)
    const waiting=now-updated>=90000
    const label=waiting ? '等待更新' : phase
    const line=clip((waiting?'○':spinner(now))+' '+seconds+'s  '+label,(stream.columns||80)-1)
    if (line!==last && !stream.writableNeedDrain) stream.write('\r\x1b[36m'+line+'\x1b[0m\x1b[K')
    last=line
  }
  function event(e) {
    if (phase && (e?.type==='text' || e?.type==='reasoning')) {
      updated=Date.now()
      if (e.type==='text' && typeof e.delta==='string') chars+=Array.from(e.delta).length
      phase=chars ? '输出中 · '+chars+' 字符' : '模型生成中'
      return
    }
    const next=e?.type==='tool_start' ? description(e.args) :
      ({model_call:'等待模型',tool_end:'整理结果',retry:'重试中',compaction_start:'压缩上下文'})[e?.type]
    if (typeof next!=='string') return
    clear()
    if (e.type==='tool_start') stream.write('  ↳ '+next+'\n')
    if (!stream.isTTY) return
    phase=e.type==='tool_start'?'工具运行中':next
    chars=0
    start=updated=Date.now()
    last=null
    tick()
    timer=setInterval(tick,120).unref()
  }
  return {event,clear}
}

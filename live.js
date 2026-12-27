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
function summarizeCommand(command) {
  const lines = String(command).split(/\r?\n/)
  let line = lines.find(l => {
    const t = l.trim()
    return t && !t.startsWith('#')
  }) || ''
  line = line.replace(/\s*<<-?\s*(?:'[^']*'|"[^"]*"|\S+).*$/, '').trim()
  line = line.replace(/^cd\s+(?:'[^']*'|"[^"]*"|\S+)\s*(?:&&|;)\s*/, '').trim()
  line = line
    .replace(/\b(Bearer|Basic)\s+[^\s'"]+/gi, '$1 ***')
    .replace(/(\b[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASS(?:WORD)?|AUTH|COOKIE)[A-Z0-9_]*)=('[^']*'|"[^"]*"|\S+)/gi, '$1=***')
    .replace(/(--(?:token|api-key|password|secret|auth)[=\s]+)('[^']*'|"[^"]*"|\S+)/gi, '$1***')
    .replace(/(-H\s+)(?:'((?:Authorization|X-Api-Key|Cookie)\s*:\s*)[^']*'|"((?:Authorization|X-Api-Key|Cookie)\s*:\s*)[^"]*"|((?:Authorization|X-Api-Key|Cookie)\s*:\s*)\S+)/gi,
      (_, p, h1, h2, h3) => h1 ? `${p}'${h1}***'` : h2 ? `${p}"${h2}***"` : `${p}${h3}***`)
  return clean(line).slice(0, 120)
}
export function description(args) {
  try {
    const data = typeof args==='string' ? JSON.parse(args) : args
    if (typeof data?.description==='string') {
      const text = clean(data.description).slice(0,160)
      if (text) return text
    }
    if (typeof data?.command==='string') {
      const text = summarizeCommand(data.command)
      if (text) return text
    }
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
      ({model_call:'等待模型',tool_end:'整理结果',retry:'重试中',compaction_start:'压缩上下文',context_edit:'精简上下文',transport_fallback:'切换传输'})[e?.type]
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

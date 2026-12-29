import { constants } from 'node:fs'
import { open, readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { parseArgs } from 'node:util'

const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const avg = (rows, key) => {
  const vals = rows.map(r => r[key]).filter(v => typeof v === 'number' && Number.isFinite(v))
  if (!vals.length) return null
  return Number((vals.reduce((n, v) => n + v, 0) / vals.length).toFixed(key === 'usd' ? 4 : 1))
}

const fhCodeExecRe = /(?:^|[;\n|&]\s*|\(\s*|\b(?:env|exec|time|command|nohup)\s+)(?:\S*\/)?fh-code(?:\s|$)/
const fhCodeProbeRe = /\b(?:command\s+-v|which)\s+fh-code\b/
const fileMentionRe = /\b[A-Za-z0-9_./-]+\.(?:go|py|js|mjs|cjs|ts|tsx|rs|swift|md|sql|sh)\b/g

function classifyCommand(cmd, counts, fhSub, seenFiles, fileCounters) {
  if (!cmd) return
  if (fhCodeExecRe.test(cmd)) {
    counts.fhCode++
    const m = /fh-code\s+(?:--fold\s+\S+\s+)?([A-Za-z0-9_-]+)/.exec(cmd)
    if (m) {
      const sub = m[1]
      if (sub === 'auto') fhSub.auto++
      else if (sub === 'check') fhSub.check++
      else if (sub === 'compact') fhSub.compact++
      else if (sub === '-' || sub === '-e' || sub === '--eval' || sub === 'e' || sub === 'eval') fhSub.evalOrStdin++
      else fhSub.other++
    }
  } else if (fhCodeProbeRe.test(cmd)) {
    fhSub.probe++
  }
  if (cmd.includes('sed -n') || cmd.includes('nl -ba') || cmd.includes('cat ')) counts.sliceRead++
  if (cmd.includes('rg ')) counts.rg++
  if (cmd.includes('review-test')) counts.reviewTest++
  if (cmd.includes('git diff')) counts.gitDiff++

  for (const m of cmd.matchAll(fileMentionRe)) {
    const base = basename(m[0])
    fileCounters.touches++
    if (seenFiles.has(base)) fileCounters.repeats++
    else seenFiles.add(base)
  }
}

async function readMetrics(path) {
  const out = {calls: 0, readBytes: 0, rawBytes: 0, returnedBytes: 0, savedBytes: 0, folds: 0, restores: 0, ms: 0}
  let handle
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) || info.nlink !== 1) return out
    const raw = await handle.readFile('utf8')
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const row = JSON.parse(line)
        out.calls += Number(row.calls) || 0
        out.readBytes += Number(row.readBytes) || 0
        out.rawBytes += Number(row.rawBytes) || 0
        out.returnedBytes += Number(row.returnedBytes) || 0
        out.folds += Number(row.folds) || 0
        out.restores += Number(row.restores) || 0
        out.ms += Number(row.ms) || 0
      } catch {
        // Ignore partial trailing lines from active sessions.
      }
    }
  } catch {
    return out
  } finally {
    await handle?.close().catch(() => {})
  }
  out.savedBytes = Math.max(0, out.rawBytes - out.returnedBytes)
  return out
}

async function readJournal(path) {
  const commands = {fhCode: 0, sliceRead: 0, rg: 0, reviewTest: 0, gitDiff: 0}
  const fhSubcommands = {auto: 0, evalOrStdin: 0, check: 0, compact: 0, probe: 0, other: 0}
  const seenFiles = new Set()
  const fileCounters = {touches: 0, repeats: 0}
  let bashChars = 0
  let bashDurationS = 0
  let truncated40k = 0
  let nonZeroExits = 0
  let timeouts = 0
  let transcriptReverts = 0
  const raw = await readFile(path, 'utf8').catch(() => '')
  if (!raw) {
    return {commands, fhSubcommands, fileCounters, bashChars, bashDurationS, truncated40k, nonZeroExits, timeouts, transcriptReverts}
  }
  for (const line of raw.split('\n')) {
    if (!line.includes('"tool_call"') && !line.includes('"tool_result"') && !line.includes('"transcript_revert"')) continue
    try {
      const ev = JSON.parse(line)
      if (ev.kind === 'transcript_revert') {
        transcriptReverts++
      } else if (ev.kind === 'tool_call' && ev.tool === 'bash') {
        const args = typeof ev.args === 'string' ? JSON.parse(ev.args) : (ev.args ?? {})
        classifyCommand(String(args.command ?? ''), commands, fhSubcommands, seenFiles, fileCounters)
      } else if (ev.kind === 'tool_result' && ev.tool === 'bash') {
        const chars = Number(ev.chars) || 0
        bashChars += chars
        bashDurationS += Number(ev.duration_s) || 0
        if (chars > 40000) truncated40k++
        if (ev.exit_code != null && Number(ev.exit_code) !== 0) nonZeroExits++
        if (ev.killed === true) timeouts++
      }
    } catch {
      // Ignore malformed/partial journal lines.
    }
  }
  // Discard seenFiles immediately so no filenames escape this function.
  seenFiles.clear()
  return {
    commands,
    fhSubcommands,
    fileCounters,
    bashChars,
    bashDurationS: Number(bashDurationS.toFixed(1)),
    truncated40k,
    nonZeroExits,
    timeouts,
    transcriptReverts,
  }
}

function summarizeCohort(rows) {
  const totalFhSavedBytes = rows.reduce((n, r) => n + r.fhMetrics.savedBytes, 0)
  const totalFhCalls = rows.reduce((n, r) => n + Math.max(r.commands.fhCode, r.fhMetrics.calls), 0)
  const commands = {fhCode: 0, sliceRead: 0, rg: 0, reviewTest: 0, gitDiff: 0}
  const fhSubcommands = {auto: 0, evalOrStdin: 0, check: 0, compact: 0, probe: 0, other: 0}
  let truncated40k = 0, nonZeroExits = 0, timeouts = 0, transcriptEdits = 0, transcriptReverts = 0
  let fileTouches = 0, repeatFileTouches = 0
  for (const r of rows) {
    for (const k of Object.keys(commands)) commands[k] += r.commands[k]
    for (const k of Object.keys(fhSubcommands)) fhSubcommands[k] += r.fhSubcommands[k]
    truncated40k += r.truncated40k
    nonZeroExits += r.nonZeroExits
    timeouts += r.timeouts
    transcriptEdits += r.transcriptEdits
    transcriptReverts += r.transcriptReverts
    fileTouches += r.fileTouches
    repeatFileTouches += r.repeatFileTouches
  }
  const rereadPct = fileTouches > 0 ? Number((repeatFileTouches * 100 / fileTouches).toFixed(1)) : 0
  return {
    sessions: rows.length,
    avgModelCalls: avg(rows, 'modelCalls'),
    avgBashCalls: avg(rows, 'bashCalls'),
    avgFhCodeCalls: avg(rows, 'fhCodeCalls'),
    avgBashChars: avg(rows, 'bashChars'),
    avgLastContextTokens: avg(rows, 'lastContextTokens'),
    avgInputTokens: avg(rows, 'inputTokens'),
    avgUsd: avg(rows, 'usd'),
    totalFhCalls,
    totalFhSavedBytes,
    truncated40k,
    nonZeroExits,
    timeouts,
    transcriptEdits,
    transcriptReverts,
    fileTouches,
    repeatFileTouches,
    rereadPct,
    commands,
    fhSubcommands,
  }
}

export async function evalSessions(args) {
  const {values} = parseArgs({args, options:{
    home: {type:'string'},
    limit: {type:'string'},
    all: {type:'boolean'},
    json: {type:'boolean'},
  }})
  const home = values.home ?? process.env.FREEHAND_HOME ?? join(homedir(), '.freehand')
  const rawLimit = values.limit ?? '20'
  if (!values.all && (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 5000))
    throw Error('Expected --limit 1 to 5000 (or --all)')
  const limit = Number(rawLimit)
  const sessionsDir = join(home, 'sessions')
  const entries = await readdir(sessionsDir, {withFileTypes:true}).catch(() => [])
  const allIds = entries.filter(e => e.isDirectory()).map(e => e.name).sort()
  const ids = values.all ? allIds : allIds.slice(-limit)
  const rows = []
  for (const id of ids) {
    const dir = join(sessionsDir, id)
    const meta = await readJson(join(dir, '.state', 'meta.json')).catch(() => null)
    const modelCalls = Number(meta?.model_calls) || 0
    if (!modelCalls) continue
    const cfg = await readJson(join(dir, 'config.json')).catch(() => ({}))
    const fhMetrics = await readMetrics(join(dir, '.state', 'fh-code-metrics.jsonl'))
    const journal = await readJournal(join(dir, 'log', 'journal.jsonl'))
    const fhCodeCalls = Math.max(journal.commands.fhCode, fhMetrics.calls)
    rows.push({
      id,
      model: typeof cfg?.model === 'string' ? cfg.model : null,
      status: typeof meta?.status === 'string' ? meta.status : null,
      modelCalls,
      bashCalls: Number(meta?.bash_calls) || 0,
      fhCodeCalls,
      bashChars: journal.bashChars,
      bashDurationS: journal.bashDurationS,
      truncated40k: journal.truncated40k,
      nonZeroExits: journal.nonZeroExits,
      timeouts: journal.timeouts,
      transcriptEdits: Number(meta?.transcript_edits) || 0,
      transcriptReverts: journal.transcriptReverts,
      fileTouches: journal.fileCounters.touches,
      repeatFileTouches: journal.fileCounters.repeats,
      lastContextTokens: Number(meta?.last_context_tokens) || 0,
      inputTokens: Number(meta?.input_tokens) || 0,
      cachedTokens: Number(meta?.cached_tokens) || 0,
      outputTokens: Number(meta?.output_tokens) || 0,
      usd: meta?.cost_known === true && Number.isFinite(meta?.cost_usd) ? Number(meta.cost_usd.toFixed(4)) : null,
      fhMetrics,
      commands: journal.commands,
      fhSubcommands: journal.fhSubcommands,
    })
  }
  const withFhCode = rows.filter(r => r.fhCodeCalls > 0)
  const bashOnly = rows.filter(r => r.fhCodeCalls === 0)
  const result = {
    scanned: ids.length,
    sessions: rows,
    cohorts: {
      all: summarizeCohort(rows),
      withFhCode: summarizeCohort(withFhCode),
      bashOnly: summarizeCohort(bashOnly),
    },
  }
  if (values.json) return console.log(JSON.stringify(result))
  console.log(`Freehand sessions telemetry (${rows.length} active of ${ids.length} scanned)`)
  console.table(rows.slice(-20).map(r => ({
    session: r.id,
    model: r.model ?? '-',
    calls: r.modelCalls,
    bash: r.bashCalls,
    fhCode: r.fhCodeCalls,
    trunc40k: r.truncated40k,
    txEdits: r.transcriptEdits,
    lastCtx: r.lastContextTokens,
    savedB: r.fhMetrics.savedBytes,
    usd: r.usd ?? '-',
  })))
  console.table([
    {cohort: 'all', ...flatCohort(result.cohorts.all)},
    {cohort: 'withFhCode', ...flatCohort(result.cohorts.withFhCode)},
    {cohort: 'bashOnly', ...flatCohort(result.cohorts.bashOnly)},
  ])
}

function flatCohort(c) {
  return {
    sessions: c.sessions,
    avgCalls: c.avgModelCalls ?? '-',
    avgBash: c.avgBashCalls ?? '-',
    avgFh: c.avgFhCodeCalls ?? '-',
    rereadPct: c.rereadPct,
    trunc40k: c.truncated40k,
    txEdits: c.transcriptEdits,
    txReverts: c.transcriptReverts,
    avgCtx: c.avgLastContextTokens ?? '-',
    avgUsd: c.avgUsd ?? '-',
    fhSavedB: c.totalFhSavedBytes,
  }
}

import { watch, readFileSync } from 'node:fs'

// Read only complete records. The next append can finish a partial line.
export function snapshot(path) {
  const lines = readFileSync(path, 'utf8').split('\n')
  lines.pop()
  const jobs = new Map()
  for (const line of lines) {
    const {name,phase,status,files,delivery,code} = JSON.parse(line)
    jobs.set(name, {name,stage:phase ?? status,files,delivery,code})
  }
  return [...jobs.values()]
}

export function board([path, option, ...extra]) {
  if (!path || extra.length || (option && option !== '--follow'))
    throw Error('Usage: fh-code board JOURNAL [--follow]')
  const last = new Map()
  const watcher = option ? watch(path, update) : null
  function update() {
    try {
      const rows = snapshot(path)
      for (const row of rows) {
        const line = JSON.stringify(row)
        if (last.get(row.name) !== line) console.log(line)
        last.set(row.name, line)
      }
      if (rows.length && rows.every(r => !['queued','starting','running','checking'].includes(r.stage)))
        watcher?.close()
    } catch (error) {
      watcher?.close()
      console.error(error.message)
      process.exitCode = 1
    }
  }
  update()
}

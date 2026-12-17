// Mechanical index for choosing what to review. Never a substitute for a diff.
export async function summarize(git, base, head) {
  const resolve = rev => git('rev-parse', '--verify', '--end-of-options', rev + '^{commit}')
  const [from,to] = await Promise.all([resolve(base), resolve(head)])
  const diff = (...flags) => git('diff','--no-ext-diff','--no-textconv','--no-renames',
    ...flags,from,to,'--')
  const stats = (await diff('--numstat','-z')).split('\0').filter(Boolean)
  let size = 0
  const files = stats.slice(0,12).map(line => {
    const [added,removed,...path] = line.split('\t')
    size += Number(added) + Number(removed)
    return {file:path.join('\t').slice(0,180),delta:'+'+added+' -'+removed}
  })
  const result = {files}
  if (stats.length > files.length) result.moreFiles = stats.length - files.length
  if (files.length === 0 || result.moreFiles) return result
  if (!(size <= 2000)) return result
  let idx = -1
  for (const line of (await diff('-U0')).split('\n')) {
    if (line.startsWith('diff --git ')) idx++
    const file = files[idx]
    if (!file || file.sample?.length >= 4) continue
    const match = line.match(/^([+-])\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:class|function|def|func|interface|type|struct|enum|fn)\s+([\w$]+)/)
    const test = line.match(/^([+-])\s*(?:it|test)\(['"]([^'"]+)/)
    const label = test ? test[1]+test[2].slice(0,64) : match ? match[1]+match[2].slice(0,48) : null
    if (label && !file.sample?.includes(label)) (file.sample ??= []).push(label)
  }
  return result
}

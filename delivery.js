import { model1214, profile1214 } from './nexus.js'
import { fileURLToPath } from 'node:url'
import { posix } from 'node:path'

export function prepare(jobs) {
  const owners = new Set()
  return jobs.map(job => {
    const {files, check, task, model, maxCalls = 12, maxOutput = 16000} = job
    if (job.profile!==undefined && (job.profile!==profile1214 || model!==model1214 || task===undefined))
      throw Error('Invalid worker profile or model')
    if (task === undefined && files === undefined && check === undefined) return job
    if (!Array.isArray(files) || !files.length || !Array.isArray(check) || !check[0] ||
        !check.every(s => typeof s === 'string' && !s.includes('\0')))
      throw Error('Implementation jobs require files and a check argv')
    for (const path of files) {
      if (typeof path !== 'string' || !path || path.startsWith('/') || path.endsWith('/') ||
          path.split('/').some(p => ['.','..','.git'].includes(p)) || posix.normalize(path) !== path ||
          /[\x00-\x1f]/.test(path)) throw Error('Use exact relative file paths')
      const key = path.normalize().toLowerCase()
      if (owners.has(key)) throw Error('Overlapping assignment: ' + path)
      owners.add(key)
    }
    if (task === undefined) return job
    if (job.argv || typeof task !== 'string' || !task.trim() || typeof model !== 'string' ||
        !model.trim() || ![maxCalls,maxOutput].every(v => Number.isSafeInteger(v) && v > 0))
      throw Error('Provide a task, model and positive worker budgets')
    if (job.effort !== undefined && job.effort !== '' && !/^(low|medium|high|xhigh|max|persistent)$/.test(job.effort))
      throw Error('Invalid worker effort')
    const prompt = [task, 'Edit and commit only: ' + JSON.stringify(files),
      'Acceptance: ' + JSON.stringify(check),
      'No push or delegation. Stop if blocked. Keep the report short.',
      'Target under ' + maxCalls + ' model calls and ' + maxOutput + ' output tokens.'].join('\n')
    return {...job, argv:[process.execPath, fileURLToPath(new URL('./worker.js', import.meta.url)),
      model, String(maxCalls), String(maxOutput), prompt, job.effort ?? '', ...(job.profile?[job.profile]:[])]}
  })
}

export async function verifyDelivery(row, job, run) {
  const {cwd, base} = row.tree
  const git = (...args) => run('git', args, {cwd})
  const head = row.state.head
  if (base === head) throw Error('No commit')
  await git('merge-base','--is-ancestor',base,head)
  const paths = (await git('diff','--no-renames','--name-only','-z',base,head)).split('\0').filter(Boolean)
  if (!paths.length) throw Error('Empty diff')
  if (paths.some(p => !job.files.includes(p))) throw Error('Out-of-scope diff')
  await git('diff','--check',base,head)
  const clean = async () => {
    if (await git('status','--porcelain','-z') || await git('rev-parse','HEAD') !== head)
      throw Error('Unexpected working tree changes')
  }
  await clean()
  await run(job.check[0], job.check.slice(1), {cwd})
  await clean()
  return paths
}

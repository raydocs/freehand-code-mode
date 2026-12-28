// fh-code examples/triage.js owners.json jobs-1.json [jobs-2.json ...]
// Input: a service -> owner object and arrays of {service,id,status,...} jobs.
if (args.length<2) throw Error('Expected owners.json and at least one jobs file')
const owners = await fh.json(args[0])
if (!owners || Array.isArray(owners) || typeof owners!=='object') throw Error('Expected a service to owner map')
const {values,errors} = await gather(args.slice(1),async path=>{
  const jobs = await fh.json(path)
  if (!Array.isArray(jobs)) throw Error('Expected an array of jobs')
  const failed = []
  for (const job of jobs) {
    if (!job || !['string','number'].includes(typeof job.id) || typeof job.service!=='string' || typeof job.status!=='string')
      throw Error('Expected jobs with id, service and status')
    if (job.status==='failed') failed.push({service:job.service,id:job.id})
  }
  return failed
})
const seen = new Map()
for (const group of values) for (const {service,id} of group??[]) {
  const owner = Object.hasOwn(owners,service) && typeof owners[service]==='string' ? owners[service] : '(unassigned)'
  if (!seen.has(owner)) seen.set(owner,new Map())
  seen.get(owner).set(JSON.stringify([service,id]),{service,id})
}
const byOwner = [...seen].map(([owner,jobs])=>({owner,count:jobs.size,sample:[...jobs.values()].slice(0,3)}))
return {complete:!Object.keys(errors).length,failed:byOwner.reduce((n,g)=>n+g.count,0),byOwner,errors}

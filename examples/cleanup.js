// Explicitly select the successful, clean jobs to retire.
const [journal, ...names] = args
if (!names.length) throw Error('Specify the job names to clean up')
const rows = await recover(journal)
const branches = []
for (const row of rows) {
  if (names.includes(row.name) && row.status === 'ok' && !row.state?.dirty)
    branches.push(await cleanup(row))
}
return {retainedBranches: branches}

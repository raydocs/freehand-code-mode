// Run from this project's checkout. Pass an existing Rex session ID and
// a new journal path outside the repository.
const [session, journal] = args
if (!journal) throw Error('Usage: fh-code examples/swarm.js SESSION JOURNAL')
const jobs = ['cli.js','tools.js'].map(file => ({
  name: file.split('.')[0],
  argv: [process.execPath, '--check', file]
}))
return swarm(jobs, {session, journal, limit:2, seconds:30})

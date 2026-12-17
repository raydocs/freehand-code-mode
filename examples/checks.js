return mapLimit(args, 3, async file => {
  await run('node', ['--check', '--', file])
  return file
})

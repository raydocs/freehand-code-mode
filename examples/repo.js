const [branch, changes, history] = await Promise.all([
  git('branch', '--show-current'),
  git('status', '--porcelain=v1', '-z'),
  git('log', '-3', '--format=%h %s')
])
return { branch, dirty: Boolean(changes), recent: history.split('\n') }

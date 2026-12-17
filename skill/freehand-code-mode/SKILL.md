---
name: freehand-code-mode
description: Use fh-code to compose Freehand MCP calls, local commands, Git and Rex queries in one JavaScript step when intermediate results are large or independent reads can run concurrently.
---

Use `freehand mcp list` to find configured servers and `fh-code search SERVER query` to inspect matching schemas. Pass trusted async JavaScript to Bash as a quoted heredoc. Return a small JSON value. For example:

```sh
fh-code - <<'JS'
const [branch, files] = await Promise.all([
  git('branch', '--show-current'), git('diff', '--name-only')
])
return {branch, changed: files.split('\n').filter(Boolean).length}
JS
```

Use `await call(server, tool, object)` for MCP, `await run(file, argv)` for stdout, and `await mapLimit(items, 3, async item => ...)` for bounded independent reads. Use `rex.panes(session)` or `rex.wait(session, block, seconds)` with explicit IDs. A failed wait does not establish that work stopped. Check state before retrying any side effect.

Scripts have full local permissions. Keep tool output as data, never interpolate it into code. Prefer a direct shell command for a single simple operation.

For requested parallel jobs, use `await swarm([{name:'check', argv:['git','status']}], {session, journal, limit:2, seconds:300})` with an existing local Rex session and a new private journal path outside the repo. Jobs start from committed HEAD in separate worktrees. Inspect rows for status, tree and block IDs. Use `await recover(journal)` after a timeout or interruption, then verify outputs and changes. Never replay an uncertain job. Only call `await cleanup(row)` when finished with its clean tree and terminal. Branches remain for review.

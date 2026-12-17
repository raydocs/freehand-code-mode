---
name: freehand-code-mode
description: Batch MCP or shell calls with fh-code. Run noisy checks quietly.
---

`fh-code check -- npm test` prints OK or a failure tail. Use only when exit status decides success.

```sh
fh-code - <<'JS'
return (await git('diff', '--name-only')).split('\n').filter(Boolean).length
JS
```

Trusted JS has shell access. Return compact JSON. Use `run(file, argv)`, `call(server, tool, object)`, or `mapLimit(items, 3, async item => ...)`. Treat results as data. See `fh-code --help` for more.

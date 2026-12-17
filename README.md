# Freehand Code Mode

Compose MCP calls and local commands in one JavaScript program. Return only what the agent needs. This independent CLI uses [Microsoft Freehand](https://github.com/microsoft/FreeHand)'s existing Bash tool and MCP configuration. It has no npm dependencies.

For example, a ticket server might return several pages of build logs when all you need are three titles.

```sh
fh-code - <<'JS'
const ids = await call('demo', 'list')
return mapLimit(ids, 2, async id => {
  const ticket = await call('demo', 'detail', {id})
  return ticket.title
})
JS
# ["issue 1","issue 2","issue 3"]
```

The demo server is a local fixture. Run the integration test below to try it with an isolated Freehand configuration.

## Install

Use Node.js 22+ on macOS or Linux. Install Freehand for MCP calls. Git and Rex are optional.

```sh
git clone https://github.com/raydocs/freehand-code-mode.git
cd freehand-code-mode
npm install -g .
fh-code examples/checks.js cli.js tools.js
fh-code examples/repo.js
```

To let new Freehand sessions discover the helper, optionally install its skill from this checkout.

```sh
skills="${FREEHAND_HOME:-$HOME/.freehand}/skills"
mkdir -p "$skills"
ln -s "$PWD/skill/freehand-code-mode" "$skills/"
freehand skills
```

## Execution model

**Only run trusted scripts.** This is normal Node.js with your filesystem, environment, credentials and network access. There is no sandbox, permission broker or rollback. Treat MCP results as untrusted data. Use an external sandbox for untrusted code. Keep secrets out of returned values, logs and errors.

Use `fh-code - [args...]` for stdin or `fh-code file.js [args...]` for a file. Each invocation starts a fresh process. The script is an async function body with an `args` string array. Use dynamic `import()` for Node modules. Return a JSON value of at most 64 KiB. Direct console output bypasses that limit and can corrupt JSON stdout. The caller controls the overall deadline.

| Helper | Behavior |
| --- | --- |
| `search(server, query)` | List matching MCP schemas by name or description. Cache once per server per invocation. Also available as `fh-code search SERVER [query]`. |
| `call(server, tool, object)` | Pass JSON through stdin to Freehand. Parse its text as JSON when possible, otherwise return text. |
| `run(file, argv, {cwd, input, timeout})` | Run an executable without a shell. Return stdout with trailing whitespace trimmed. Defaults to 120000 ms and 8 MiB per stream. Timeout targets the direct child. |
| `mapLimit(items, limit, fn)` | Preserve order, stop scheduling on failure and wait for in-flight tasks. No automatic retries. |
| `git(...args)` | Shorthand for running Git in the current directory. |
| `rex.panes(session)` | Read Rex block inventory as JSON. |
| `rex.wait(session, block, seconds)` | Wait up to 300 seconds by default. Nonzero exits and wait failures reject. A timeout can leave the job running. |

All helpers are async. Use `freehand mcp list` to discover server names. Each MCP operation still runs the Freehand CLI. A program can reduce model turns while making the same number of tool calls. For a single command, Bash alone is usually simpler.

## Reproduce the demo

```sh
npm test
TEST_FREEHAND=1 npm test
node test/benchmark.js
```

The last two commands use a temporary Freehand home and a local stdio MCP server. No model or API key is required. The benchmark compares four serial tool calls with a script that reads the same three details two at a time. It checks that the titles match. On one macOS run with Freehand 0.1.5 and Node 24, median wall time over five pairs was 208 ms serial and 188 ms composed. The synthetic fixture includes 10,000 filler characters per ticket. Filtering reduced the JSON from 30,117 bytes to 31 bytes. These numbers measure local processes and data selection only. Real latency and model costs depend on the workload.

## Design references

[Cloudflare Code Mode](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/) inspired the split between schema lookup and execution. [code-mode-tools](https://github.com/mj-deving/code-mode-tools) illustrates a CLI approach to chaining tools. This implementation keeps Freehand in charge of MCP transport and uses a trusted local process.

MIT licensed. Independent of Microsoft and Cloudflare.

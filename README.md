# Freehand Code Mode

Compose MCP calls and local commands in one JavaScript program. Return only what the agent needs. This independent CLI uses [Microsoft Freehand](https://github.com/microsoft/FreeHand)'s existing Bash tool and MCP configuration. It has no npm dependencies.

[中文指南](README.zh-CN.md) · [Interactive replay](docs/index.html) · [Study protocol](docs/studies.md)

**Try it without an account.** From a checkout on macOS or Linux with Node 22+, run:

```sh
node cli.js demo --html replay.html
node cli.js examples/triage.js examples/owners.json examples/jobs-a.json examples/jobs-b.json
```

Open `replay.html` in a browser. The first command runs six local tasks five ways, checks exact answers, and counts every retry and lookup. The second joins three files and deduplicates failed jobs by service and ID, grouped by owner. Neither needs a model, a server or an API key.

[![Offline comparison including a literal grep control](docs/preview.png)](docs/index.html)

**Know the literal? Use grep.** It wins on output size for these fixtures. Code Mode is for combining, transforming and revisiting results. This is a scripted CLI comparison, not a model or cost benchmark. `fh-code demo --json` prints machine-readable measurements. HTML export never overwrites an existing file.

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

Freehand 0.2.0 automatically discovers shared skills in `~/.agents/skills/` (`~/.freehand/skills/` takes precedence). To expose the helper to new Freehand sessions from this checkout:

```sh
mkdir -p "$HOME/.agents/skills"
ln -s "$PWD/skill/freehand-code-mode" "$HOME/.agents/skills/"
freehand skills
```

For an older Freehand release (or an isolated `FREEHAND_HOME`), link into `${FREEHAND_HOME:-$HOME/.freehand}/skills/` instead.

## Read, measure, resume

```sh
fh-code auto --plan -- cli.js tools.js fold.js
fh-code auto -n -- cli.js:1-40 reads.js:1-30
fh-code auto --regex 'export ' -C 1 -- tools.js fold.js reads.js
fh-code auto --match 'export' --lines 1:80 -- tools.js fold.js reads.js
fh-code budget
fh-code stats on
fh-code stats --today
fh-code lessons filter
fh-code checkpoint
```

- `auto --plan` checks file sizes without reading contents. For simple tasks prefer Bash. `auto` uses direct file reads (one or two serially, three or more with concurrency three) and the same `{values, errors}` contract as gather. Up to 128 regular text files, 8 MiB each and 32 MiB total. `--lines` is inclusive and 1-based; per-file `FILE[:A-B[,C-D]]` slices override `--lines` (unless the literal filename exists). `-n` / `--numbered` prefixes line numbers; `-o` / `--outline` extracts structural declarations with line numbers (Go/Python/JS/TS/Rust/Swift + fallback); `--rev REF` reads directly from local Git objects for a commit instead of the working tree (without lazy-fetching missing blobs in partial clones); `-t` / `--text` emits readable `==> label <==` blocks instead of JSON (omitting empty files under `--match` / `--regex` / `--outline`). `--match` is literal and `--regex` is a regular expression; with either (or `--outline`), directory/tree paths expand recursively (skipping `.git`, `node_modules`, `vendor`, symlinks, files >8 MiB, and binaries, capped at 128 files). `-C` / `--context N` (0–50) adds surrounding lines. It never executes file contents. `auto --fold` explicitly enables adaptive folding; without `--fold`, no snapshot is saved unless `FH_CODE_AUTO_FOLD=1` triggers folding inside an active `FREEHAND_SESSION`.
- `fh-code compact [--dry-run] [--keep-last N] [--min-chars N]` atomically shrinks old bulky `function_call_output` / `tool_result` bodies in `$FREEHAND_SESSION/transcript.json` without ever touching `call_id`, `tool_use_id`, `reasoning`, or `encrypted_content` items (raw logs stay in `log/outputs/`; run `compact` inside the session's own `bash` turn or when the session is idle, since Freehand's writer does not use advisory file locks). Use `fh-code -e CODE [args...]` (or `--eval`) for inline JS when heredoc temp files are blocked.
- `eval sessions [--home DIR] [--limit N|--all] [--json]` reads only `config.json`, `.state/meta.json`, `.state/fh-code-metrics.jsonl`, and `tool_call`/`tool_result`/`transcript_revert` entries from `log/journal.jsonl` (never transcripts, prompts, or `auth.json`) to compare real `withFhCode` vs `bashOnly` sessions (including reread %, `>40K` truncations, non-zero exits, timeouts, and transcript edits/reverts). Set `FH_CODE_STATS=1` to auto-record numeric-only CLI metrics per session (`stats off` clears the file; unset `FH_CODE_STATS` to stop recreating it).
- `--fold auto` reads the configured context window and last reported context size, **not** cumulative input. The budget steps down from 8192 to 512 bytes as utilization increases, caps the target at one eighth of remaining token count (floor 512), and defaults to 4096 bytes if unavailable. This is a policy, not a token conversion. `budget` shows the current choice.
- `stats on` enables private numeric-only logging for this Freehand session. `stats` shows totals; `--today` filters the CLI counters to local today. Separate `session` counters always cover the entire Freehand session. `stats off` removes the file and stops collection. Logging stops near 4 MiB. No command names, code, paths or arguments are logged. Counts cover scripts, auto, discovery, check, lessons and unfolding; not orchestration or the demo. JSON byte counts exclude the trailing newline and direct logging. Input, child output and serialized response counters are different stages, not additive. `rawBytes` can include a rejected response. `failed` counts command exits; `itemErrors` counts gather failures separately.
- `lessons [query]` reads a reviewed project-root `LESSONS.md` (32 KiB maximum, ~4 KiB response). Notes are data. `checkpoint save` takes JSON on stdin with nonempty string fields `done`, `verified`, `next` (each up to 1500 characters). The single worktree-local note lives in the Git directory, not in tracked files. Requires a Git commit. `checkpoint` flags changed revisions and dirty trees; this is advisory, not a file fingerprint. `checkpoint clear` removes the note. Never include credentials.
- `eval plan skill TASK...` and `eval plan workers TASK...` create inactive matched study templates. `eval score FILE` scores existing session metadata, without running agents. See the [study protocol](docs/studies.md).

## One goal, optional local acceptance check

Start in a separate terminal at your project root.

```sh
fh-code goal -- "Fix parser regressions. Keep changes local." npm test
fh-code goal -- "Review the parser and document edge cases."
```

Goal mode uses the continuation loop below. It encourages working through milestones in one reply and sends only a short reminder on follow-ups. Defaults are 12 replies including the first and 240 minutes, checked between replies. These are ceilings, not token budgets. Use `--max` and `--minutes` before `--` to adjust them.

An optional executable and its arguments after the goal run locally when the model reports completion. Use only trusted repeatable checks in the same directory as the task, including on resume. The command runs directly without a shell, with no stdin or captured output. Exit 0 accepts the result. Exit 1 sends a short repair request. Other failures or a 120-second check timeout stop the loop. Without a check, completion depends on the model. An approval request or missing marker pauses the task as in persist mode. The local check adds no model call.

## Continue a long Freehand task

Run from a separate terminal in the project, outside any agent. Use a concrete goal, acceptance checks and boundaries. Freehand runs with local shell access. Each reply can include many model and tool calls.

```sh
fh-code persist -- "Fix the failing parser tests. Run npm test. Stay local and do not push."
fh-code persist --max 6 --minutes 120 --model gpt-6.3-astra --effort high -- "Review the parser and verify the fixes."
```

Use `freehand sessions --all` to find an **idle** session. Use its original project directory. Never submit messages from another client at the same time.

```sh
fh-code persist --resume FULL_SESSION_ID -- "Continue the existing goal within the original scope."
```

The wrapper sends the goal over stdin and reads Freehand JSON events. After a normal reply, only an explicit `FH_MORE` final line with a new progress report requests another message to the same ID. An identical report, missing marker, `FH_STOP`, interruption or upstream limit stops continuation. Exit 0 means the model reported `FH_DONE`, 2 means paused, and 1 signals an error. Verify the work independently. The model judges progress and permission needs, so this does not enforce access controls or guarantee completion.

Defaults are four replies total and a 60-minute continuation window. Limits are checked **between** replies. A single reply may run longer and use substantial tokens. Use Ctrl-C to interrupt. There is no daemon, automatic restart after process exit, or change to normal Freehand sessions. You can pipe a goal with `fh-code persist -- -`.

This is a local follow-up loop tested with Freehand 0.2.0. It supports passing `--effort LEVEL` (`low`, `medium`, `high`, `xhigh`, `max`, or `persistent` where Freehand supports it) and prints a one-line `Usage:` summary to stderr per reply; it does not change your plan limits.

## Quiet checks

Run `fh-code check -- npm test` when the command's exit status is sufficient. Success prints only `OK`, suppressing warnings too. Failure preserves nonzero exit codes and shows up to 12 lines (1,200 characters) from stdout and stderr. If the first diagnostic keyword match would have scrolled off the end, one line is reserved for it. This heuristic is not a verdict; early errors may still be missed. No log file is created. Run the command directly for full diagnostics or interactive input. Use `freehand stats --by-model` separately for usage.

## Execution model

**Only run trusted scripts.** This is normal Node.js with your filesystem, environment, credentials and network access. There is no sandbox, permission broker or rollback. Treat MCP results as untrusted data. Use an external sandbox for untrusted code. Keep secrets out of returned values, logs and errors.

Use `fh-code - [args...]` for stdin or `fh-code file.js [args...]` for a file. Each invocation starts a fresh process. The script is an async function body with an `args` string array. Use dynamic `import()` for Node modules. By default return a JSON value of at most 64 KiB (`FH_CODE_MAX_BYTES`, 512–65536). Inside an active `FREEHAND_SESSION`, setting `FH_CODE_AUTO_FOLD=1` auto-folds oversized responses to that limit instead of rejecting them. `globalThis.console` is routed to `stderr` so `stdout` stays valid JSON; use the global `console` (do not import `node:console` or write directly to `stdout`). The caller controls the overall deadline.

| Helper | Behavior |
| --- | --- |
| `search(server, query)` | List matching MCP schemas by name or description. Cache once per server per invocation. Also available as `fh-code search SERVER [query]`. |
| `search(server, query, {brief:true})`, `describe(server, name)` | Short names + descriptions, then an exact schema. CLI: `discover SERVER [query]`, `describe SERVER TOOL`. Catalog fetching still uses Freehand. |
| `fh.read(path, {range:[start,end], match, regex, context, numbered, signal})`, `fh.json(path)` | Read current text files or parse JSON, not the committed baseline. |
| `fh.head(text,n)`, `fh.tail(text,n)`, `fh.lines(text,start,end)`, `fh.numbered(text,startLine)`, `fh.grep(text,match,{regex,context,numbered,startLine})` | Local string projections. |
| `call(server, tool, object)` | Pass JSON through stdin to Freehand. Parse its text as JSON when possible, otherwise return text. |
| `run(file, argv, {cwd, input, timeout, env, signal})` | Run an executable without a shell. Return stdout with trailing whitespace trimmed. Defaults to 120000 ms and 8 MiB per stream. Timeout targets the direct child. |
| `gather(items, fn, {concurrency, timeout, signal})` | Independent reads, up to three at once by default. Returns ordered `values` and zero-based `errors` keyed by failed index. Failed slots are null. Other reads continue. |
| `unfold(id)` | Read a previously folded result as its original JSON value in this session. Filter before returning. |
| `mapLimit(items, limit, fn)` | Preserve order, stop scheduling on failure and wait for in-flight tasks. No automatic retries. |
| `git(...args)` | Shorthand for running Git in the current directory. |
| `rex.panes(session)` | Read Rex block inventory as JSON. |
| `rex.wait(session, block, seconds)` | Wait up to 300 seconds by default. Nonzero exits and wait failures reject. A timeout can leave the job running. |

I/O helpers are async; the string projections are synchronous. Use `freehand mcp list` to discover server names. Each MCP operation still runs the Freehand CLI. A program can reduce model turns while making the same number of tool calls. For a single command, Bash alone is usually simpler.

### Independent reads in one turn

```sh
fh-code - README.md package.json missing.txt <<'JS'
const {readFile} = await import('node:fs/promises')
return gather(args, async path =>
  (await readFile(path,'utf8')).split('\n')[0].slice(0,120))
JS
```

Check `errors` even when the script exits successfully. A missing file produces an indexed diagnostic while the other first lines remain available. Follow up only on unresolved items. Keep the callback read-only and filter inside it. Error excerpts may contain private data. Use `mapLimit` when a failure should stop new work.

### Optional result folding

Filter inside each task first. If the final size is hard to predict, use `fh-code --fold BYTES <file.js|-> [args...]` (also works with `search`) inside a Freehand session. The budget is 512–65536 **UTF-8 bytes of JSON**, excluding the final newline. Small results are unchanged and create no file. This does not compact chat history, change child process limits, or make non-JSON values serializable. Global `console` goes to stderr; do not import `node:console` or write directly to stdout.

```sh
fh-code --fold 1024 - <<'JS'
return gather(['title','body'], name => name === 'title' ? 'Issue 7' : 'detail '.repeat(3000))
JS
# Replace ID with folded.id from the response. No need to re-run the original work.
fh-code - ID <<'JS'
const result = await unfold(args[0])
return {excerpt:result.values[1].slice(500,600),errors:result.errors}
JS
```

Oversized results get a `folded` note with an ID and original byte count. For a `gather` result, inspect `folded.errorCount` and `errors` first. Largest values are replaced by `{$folded:true,bytes:…}` markers with previews when space allows. If even the array or errors cannot fit, they can be omitted: **missing is not empty**. Retrieve the original with `await unfold(id)` before drawing conclusions. For manual inspection, `fh-code unfold ID [OFFSET]` returns `{text,next}` pages of the serialized JSON. Pass `next` back unchanged until it is null.

**Only fold non-sensitive results.** This opt-in feature writes the entire serialized result in plaintext to `$FREEHAND_SESSION/.state/fh-code-folds` (private directory, files mode 0600). Each result is limited to 16 MiB, with a best-effort 64 MiB session storage limit. IDs expire after one hour. Expired files are removed when accessed or on the next save, not by a background service; files can remain on disk until then. Snapshots do not track later changes to the worktree. Normal invocations do not store results.

## Automatic orchestration

`fh-code goal` starts at high effort. The model can finish directly, hand a short plan to low effort, or use a pair of workers in a live Rex session. There is no separate routing model. Start from a committed project checkout.

```sh
fh-code goal --model gpt-6.3-astra --effort xhigh -- "Fix both regressions. Keep changes local." npm test
fh-code goal --solo -- "Explain the parser design."
```

- `FH_EXEC` switches the next reply to low effort (when the lead effort is neither `low` nor `persistent`). `FH_REVIEW` or a low-effort completion returns to the lead effort (`high` by default) for review before acceptance. Each handoff uses the same Freehand ID and counts toward the reply cap. The switch happens between CLI replies. No automatic effort switching in plain `freehand`, `persist`, or `goal --solo`.
- If the inherited `REX_SESSION` resolves, the model can call `dispatch([{task, files, check}, ...], sharedNotes)` for 2–4 independent implementation jobs (at most 2 concurrent workers at a time). Each job accepts optional `maxCalls`, `maxOutput`, and `effort` overrides (defaulting to `low` effort, 12 calls, and 16,000 output tokens). If unavailable, the lead continues without this helper. To target a specific local session use `--swarm FULL_SESSION_ID` from `rex ls --json`. A bad explicit ID fails early. Use `--solo` to omit delegation guidance and request solo work. These prompts do not sandbox shell access.
- Each wave starts fresh workers (defaulting to low effort) using the lead model name on the Rex host's configured Freehand provider. The lead gets compact branch receipts for review. Parallel runs cost extra quota and require a compatible provider and Git configuration. Avoid them on small or coupled tasks. The model decides whether to delegate. `pair(...)` remains limited to exactly two jobs.

### Overlap work with a worker pair

In a Rex-backed goal, run this inside Freehand with `fh-code -`. Use two independent jobs and a brief optional shared contract (up to 1,200 characters). Shared notes are copied to both prompts. Use them for interface decisions that save repeated exploration. They do not share model memory.

```js
const jobs = ['parser', 'formatter'].map(name => ({
  task: 'Fix the failing ' + name + ' regression. No pushes.',
  files: ['src/' + name + '.js'],
  check: ['node', '--test', 'test/' + name + '.test.js']
}))
return dispatch(jobs, 'Keep the existing parse/format signatures. No new dependencies.')
```

Dispatch returns a pinned base and journal path after the local coordinator initializes. Do unrelated work in the original checkout, then run `return collect()` in a later `fh-code -` invocation from the same Freehand session. The wait uses filesystem events, with a default of 600 seconds. Give the outer Bash command a longer timeout. Use `collect(0)` for one immediate check. A pending result leaves the wave active. Avoid repeated polling. If no other work is available, `return pair(jobs, sharedNotes)` waits directly.

Only one uncollected background pair is allowed per session. A pending receipt prevents an automatic goal from reporting success. Detached jobs may outlive the lead, including after Ctrl-C. Do not repeat an uncertain launch. If the lead stops, resume the same session. Check the board and Rex before recovery. The private session file `.state/fh-code-pending` points to the directory containing `jobs.jsonl` and, on completion, `result.json`. If the coordinator is lost, use `recover(journal)` and review the original branches. After manually resolving every job, move the stale pointer aside.

A verified receipt includes the base, exact commit and a compact review index. Use `return diffSummary(base, commit)` to index a committed diff yourself. It lists up to 12 files with line counts and, on small text diffs, sampled declarations or test names. For sensitive logic inspect the actual diff. Check for conflicts with work done since the pinned base, integrate reviewed changes and rerun combined tests.

For direct control use a script like the following with `fh-code - "$REX_SESSION"` in a repository that has these files and tests. Each task uses the configured Freehand provider. Model names alone do not switch providers.

```js
const jobs = ['parser', 'formatter'].map(name => ({
  name, model: 'gpt-6.3-astra',
  task: 'Fix the existing failing regression in ' + name + '. No pushes.',
  files: ['src/' + name + '.js'],
  check: ['node', '--test', 'test/' + name + '.test.js'],
  maxCalls: 12, maxOutput: 16000
}))
const rows = await swarm(jobs, {session: args[0], limit: 2, seconds: 600})
return rows.map(({name, status, delivery, tree, error}) =>
  ({name, status, delivery, branch:tree?.branch, error}))
```

- `task` starts a fresh Freehand CLI with a focused brief. Default targets per worker are 12 model calls and 16,000 generated tokens. The wrapper requests interruption when a new call starts over budget, using Freehand 0.2.0 events and local counters, and still captures the final `result` usage emitted on interruption. Requests in flight can exceed these soft limits. Input tokens, wall time and charges are not capped. Usage appears in the worker terminal on exit.
- For other CLIs use `argv` instead of `task` and set limits in that CLI. Adding both `files` and `check` opts into the same delivery checks. Plain commands retain exit-code semantics.
- Exact file assignments must be disjoint. A verified delivery requires a nonempty committed diff from the pinned base, allowed paths, clean Git status (excluding ignored files), `git diff --check` and a passing check command. These checks inspect the final diff. They do not sandbox the worker or guarantee correctness. Use trusted checks. They execute in the worker tree under your account.
- A rejection pauses queued dispatches. Running jobs continue. A timed-out job recovered after exit 0 remains unverified. Review diffs and run integrated tests before accepting changes. The scheduler does not retry, merge, or run commands from a recovery journal.

### Live Rex dashboard

In a local Rex session, an automatic goal opens a background tab called **fh-code · Live**. The tab is reused across waves. Worker window titles include their first assigned file. The view samples local session metadata, request traces and tool journals about twice a second. It shows the current step, elapsed time, context use and recent tool descriptions. Check marks in the timeline indicate tool exits, not task acceptance. After 90 seconds without an event the spinner changes to a waiting indicator. Logs alone cannot distinguish a long request from a crashed process. Press `w` to see verified commits. Goals and workers also print tool descriptions as they start, with a transient timer on interactive terminals. Monitoring makes no model calls. Descriptions and filenames can contain project information. Only share a dashboard with people who may see it.

```sh
fh-code dashboard "$REX_SESSION"
```

Use Ctrl-C to close just the view. A non-interactive invocation prints one snapshot. Custom journal paths can be viewed separately with `fh-code board`. For an automatic dashboard use the default local Freehand and fh-code directories on the same machine as Rex.

Once a checked worker has exited successfully, passed delivery checks and saved its receipt, fh-code closes its own Rex block. Git branches, worktrees, Freehand session history and journal files stay available. Terminal scrollback disappears with the block. Failed or uncertain jobs remain visible for diagnosis. Commands without delivery checks keep their original window behavior.

- `FH_CODE_KEEP_WORKERS=1` keeps successful worker terminals open.
- `FH_CODE_DASHBOARD=0` disables automatic dashboard creation.

### Local board

```sh
fh-code board /path/to/jobs.jsonl --follow
```

A wave with a Freehand task automatically creates a private journal under `~/.local/share/fh-code/boards/` unless you specify `journal`. The swarm command prints the path to stderr. For a known location, pass an unused absolute path in the options. Plain argv jobs require an explicit journal to enable the board.

The board shows names, assigned paths, stages, exit codes and delivery statuses. It reads recorded state and listens for filesystem events. It sends no prompts and does not call models. Remove `--follow` for a snapshot. If the coordinator exits unexpectedly the last recorded stage can be stale. Stop the viewer with Ctrl-C and use recovery to check Rex. Keep journals private as they can include local errors.

The design borrows separate briefs and visible handoffs from [Antigravity Swarm](https://antigravity.google/docs/swarm/). This board is read-only. Local checks screen submissions before lead review. There is no resident monitor agent or messaging loop.

## Parallel jobs with Rex

Use a **local** Rex server on the same filesystem. The example starts two syntax checks on separate branches at the same commit. It makes no model calls. Pick an existing session from `rex ls --json` and run from this checkout.

```sh
journal="$(mktemp -d)/checks.jsonl"
fh-code examples/swarm.js "$REX_SESSION" "$journal"
fh-code examples/recover.js "$journal"
# After reviewing both results
fh-code examples/cleanup.js "$journal" cli tools
```

For real workers substitute a noninteractive command in each job. For example, `{name:'review', argv:['freehand','-p','Review HEAD for regressions. Do not edit files.']}` uses your configured account and can consume credits. Choose executables available to the Rex server and use absolute paths if needed. Command arguments may be visible to other processes. Never put secrets in them.

| Helper | Behavior |
| --- | --- |
| `rex.spawn(session, name, argv, cwd)` | Start a command directly in a retained background terminal. Return its block ID. |
| `rex.tail(session, block, lines)` | Return the last lines of terminal text. Defaults to 20. |
| `workspace.create(name, base)` | Create a new branch and worktree from a committed revision. Defaults to HEAD. |
| `workspace.inspect(tree)` | Report HEAD and whether any changes, untracked or ignored files exist. |
| `workspace.remove(tree)` | Remove a clean tree and retain its branch. Check for live workers first. |
| `swarm(jobs, options)` | Set an explicit session. Defaults to two concurrent jobs per batch, 300 seconds per wait and a shared HEAD snapshot. |
| `recover(journal, seconds)` | Read the latest record per job and recheck unknown blocks without rerunning commands. Defaults to a one-second wait. |
| `cleanup(row)` | Remove a clean tree. If the block is still open, verify exit and close it. Retain the branch. |

Read each returned status. A completed batch can include failed commands. Exit zero yields `ok`, other confirmed exits yield `failed`. A wait timeout or uncertain launch yields `unknown`. Setup and inspection errors yield `error`. Uncertainty or infrastructure errors pause new dispatches, marking pending jobs `skipped`. Already running jobs continue. Review changes and test them before merging. No automatic retries, merges or branch deletion.

Set `journal` to a fresh file path to record progress. The file is created exclusively with mode 0600. It contains local paths, IDs, statuses and possible error text. Use only trusted journals. A crash before the block ID is saved needs manual inspection with `rex.panes(session)`. Recovery returns a snapshot and does not update the file or recreate lost terminals. Use `git worktree list` to locate retained trees under `~/.local/share/fh-code/trees` or your chosen `FH_CODE_WORKTREES` directory. Worktrees share Git history and host permissions. Uncommitted files from your original checkout are excluded.

Run `TEST_REX=1 TEST_FREEHAND=1 npm test` to include both integrations. The Rex test creates and retires a dedicated local session.

## Reproduce the demo

```sh
npm test
TEST_FREEHAND=1 npm test
node test/benchmark.js
node test/fold-eval.js
```

`TEST_FREEHAND=1 npm test` and `node test/benchmark.js` use a temporary Freehand home and a local stdio MCP server. No model or API key is required. The benchmark compares four serial tool calls with a script that reads the same three details two at a time. It checks that the titles match. On one macOS run with Freehand 0.1.5 and Node 24, median wall time over five pairs was 208 ms serial and 188 ms composed. The synthetic fixture includes 10,000 filler characters per ticket. Filtering reduced the JSON from 30,117 bytes to 31 bytes. These numbers measure local processes and data selection only. Real latency and model costs depend on the workload.

`node test/fold-eval.js` compares strict output, a 1,024-byte fold budget and up-front filtering on six deterministic local tasks. It checks exact answers and counts stdout + stderr, including failed calls and follow-up lookups. `pairedBytes` compares only tasks all modes solved. These figures measure CLI output, not tokens, model cost or real agent success. The method is inspired by [g-harness-evals' paired context folding study](https://github.com/garrytan/g-harness-evals/blob/a54c6b433a1b58408486f31ea9c12fd55de5db33/docs/benchmarks/2026-11-30-context-folding/report.md); this smaller test exercises individual return values, not an agent's transcript.

## Design references

[Cloudflare Code Mode](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/) inspired the split between schema lookup and execution. [code-mode-tools](https://github.com/mj-deving/code-mode-tools) illustrates a CLI approach to chaining tools. This implementation keeps Freehand in charge of MCP transport and uses a trusted local process.

MIT licensed. Independent of Microsoft and Cloudflare.

## Per-turn routing (optional)

Use `fh-code route -- "Write unit tests for the date parser"` for a free local preview. In a fresh terminal, `fh-code hybrid` runs a foreground text loop using Astra as lead; `fh-code hybrid --lead opus` selects Opus 5.6. Set up the macOS Nexus Keychain entry below before routing to DeepSeek. Only one provider is chosen for each user turn, with separate Freehand histories in a shared working directory. Each turn can incur multiple model calls and may modify files. Use only in trusted projects. No change to your default `freehand` command. See [method, controls and measurements](docs/hybrid.md).

## Optional: keep your lead, delegate one job to DeepSeek 1214

On your own Mac run `fh-code nexus setup` **outside** Freehand in an interactive Rex terminal. Enter a fresh Nexus API key only at the hidden macOS prompt. It creates or updates a dedicated Keychain item (`freehand-code-mode.nexus-1214`, account `nexus`). `fh-code nexus status` checks only whether that item exists. The worker may prompt for Keychain access. No default provider or model is changed.

Start `freehand` as usual with the lead you prefer. Only on explicit authorization to spend Nexus quota and share the relevant task/code, the lead can run `return deepseek({task, files, check})` in an `fh-code` script. This starts **one** local Rex implementation worker, with the same exact paths, check argv, committed-HEAD baseline, trusted-project requirement and post-hoc delivery checks as `pair`. Optional `maxCalls` and `maxOutput` are soft budgets. Use a timeout above 600 seconds for the outer command. No automatic integration. The returned commit needs independent review. The helper pins `deepseek-v4p1-flash-1214` through Fireworks Chat Completions, never `auto`, with no model fallback. The general `pair`, `dispatch` and `goal` helpers are unchanged; they are not this specialist. Do not include secrets in task text. This is a worktree, not a sandbox.

# AGENTS.md — freehand-code-mode

Lightweight companion CLI (`fh-code`) built on Microsoft Freehand's existing Bash tool and MCP configuration. Keep it minimal, sharp, and dependency-free.

## Invariants
- Zero npm runtime dependencies (`package.json` must not add `dependencies`).
- Node.js 22+ ESM only.
- Pure JSON on `stdout` for script execution (`fh-code <file|->`), `auto`, `unfold`, `search`, `discover`, and `describe`. Route user `console` output to `stderr`.
- Preserve exact nonzero exit codes for wrapped commands (`check`, `run`) and worker failures.
- Preserve session scoping (`FREEHAND_SESSION`), symlink rejection (`O_NOFOLLOW`), and private modes (`0700` dirs, `0600` files) under `.state/`.
- Resist framework bloat: add features only with a clear use case and narrow regression tests.

## Verification commands
```sh
npm test
TEST_FREEHAND=1 npm test
node cli.js demo --json > /dev/null
git diff --check
```

Run `TEST_REX=1 npm test` only when changing Rex/swarm orchestration (`batch.js`, `dashboard.js`, `delivery.js`, `worker.js`, `tools.js` swarm path) in a local Rex environment.

## Review policy
- High-risk paths: `cli.js`, `fold.js`, `batch.js`, `delivery.js`, `persist.js`, `nexus.js` (stdout, session, process, and delivery boundaries). Major orchestration/security diffs get independent `freehand-review` (`gpt-6.3-astra`, `high` or `xhigh` with `--new`).
- Routine bugfix/docs diffs: `freehand-review` (`gpt-6.3-astra`, `high`). High-risk or final sign-off diffs use `gpt-6.3-astra` at `xhigh` with `--new`.
- Max 2 review rounds per diff; open P2/P3 findings after round 2 are documented as residual risk.
- Never loosen: zero deps, JSON stdout purity, session scoping, symlink checks, or existing tests.

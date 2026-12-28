# How to compare a skill or a worker pair

`fh-code demo` is a deterministic **CLI replay**, not an agent benchmark. It measures the bytes that come back from prewritten strategies on local fixtures, with single-run times including process startup. The four arms plus a literal grep control must return exact answers. Read `evaluation.js` for every fixture and projection. Its lesson arm follows a scripted selector rule; it does not show that a model learned or chose it. No Freehand installation, remote service or model is needed.

For a **real agent comparison**, use the following separate, bring-your-own-session workflow. The scorer has no ability to run models or execute instructions in a study file.

## 1. Freeze the comparison before collecting results

```sh
fh-code eval plan skill parse-log repair-typo > skill.json
fh-code eval plan workers parse-log repair-typo > workers.json
```

Plans rotate arm order across tasks. Use independent worktrees of the same baseline, the same task text, model, effort, environment, permissions, timeout and acceptance checks. Review the installed agent instructions: inherited global instructions may leak a skill into the control. For an isolated comparison use separate disposable profiles. Do not change your usual permissions. Use fresh sessions, not resumed or unrelated ones. Decide the task set and repeats in advance. For repeats use unique positive `attempt` numbers and include every arm for every attempt. Record any setup differences externally.

| Arm | Allowed intervention |
| --- | --- |
| A | Plain Freehand, no Code Mode skill or instructions. Normal shell tools allowed. |
| B | Enable CLI and batch-read guidance only; no fold or lessons. |
| C | Same as B plus opt-in folding of non-sensitive results. |
| D | Same as C plus the same reviewed, task-independent LESSONS.md across trials. |
| solo | One lead. |
| pair | Same lead with two authorized workers, using non-overlapping tasks. Include integration, review and final checks. |

The CLI does not set up these interventions or start the runs. Get approval and a spending limit before any live experiments. Keep answers out of lessons. For workers, test both independent work and work that requires coordination.

## 2. Record observations

Each trial has `task`, `attempt`, `arm`, `pass`, `wallMs` and `sessions`. Fill **all** placeholders. `pass` is a boolean graded by the same independent checks; a crash or timeout is a failure. `wallMs` is positive integer elapsed time for the entire trial, not a sum of parallel durations. `sessions` contains one Freehand session directory (for `pair`: lead, first worker, second worker). Paths are relative to the manifest directory or absolute. Example row:

```json
{"task":"repair-typo","attempt":1,"arm":"pair","pass":true,"wallMs":42800,"sessions":["lead","worker-1","worker-2"]}
```

Keep manifests, raw sessions and user data private. Only the model label and numeric counters in `config.json` and `.state/meta.json` are used for scoring. No transcript is required. If a trial has no usable session at all, document the missing observation and report the study as incomplete instead of silently substituting a new run.

## 3. Score and interpret

```sh
fh-code eval score skill.json
fh-code eval score workers.json
```

- Missing arms, duplicated arm/task/attempt, reused session paths and mixed configured models are rejected. The scorer cannot verify the actual provider route, effort, worktree baseline, grading or skill activation. Those are experimental controls, not inferred facts.
- `input`, `cached`, `output`, `modelCalls`, `toolCalls` and `usd` are cumulative per arm. Do not add cached to input. Unknown counters remain `null`. `usdPerSolve` divides all known spend including failures by the solved count; it is null if any cost is unknown or nothing passed.
- `savedMs` = solo wall time minus pair wall time, and `extraUsd` = pair cost minus solo cost. Both are reported only for pairs where both succeeded. A positive `savedMs` means the pair was faster. Pair cost includes the lead and both workers. Compare solve rates before inspecting speed; do not extrapolate from one task.
- Output is local JSON. No pricing estimates are inferred from CLI bytes. No significance or causality is implied.

Method inspiration: [g-harness-evals](https://github.com/garrytan/g-harness-evals). This tool is independent and does not run their benchmark suite.

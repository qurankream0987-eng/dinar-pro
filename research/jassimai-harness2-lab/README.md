# JassimAI Harness Lab

An isolated research workspace. It asks one question: **can Google Research's Harness² make
JassimAI measurably better?** It answers with numbers from a real run, and it changes nothing in
the product.

- Production code is imported and read. It is never edited.
- No database, no model provider, no network, no secret, no cost.
- Runs are deterministic: the same case gives the same answer on every run.
- The workspace is a separate git branch and a separate worktree. Deleting it removes the lab.

## What is here

| path | what it is |
|---|---|
| `docs/01-harness2-research.md` | what the official Harness² source code actually does |
| `docs/02-jassimai-architecture-map.md` | the JassimAI execution system, with implementation status |
| `docs/03-feasibility-and-security.md` | compatibility, sandbox, data and secret boundaries |
| `docs/04-benchmark.md` | the JassimAI dataset, its categories, its gaps |
| `docs/05-experiment-report.md` | the round, the numbers, the cost, the reproducibility |
| `docs/06-adoption-recommendation.md` | ADOPT / ADAPT / RESEARCH FURTHER / REJECT, with evidence |
| `docs/07-handoff.md` | branch, commits, commands, what Claude should review |
| `benchmark/cases/v1/` | the versioned cases, in JSON Lines |
| `harness/base/` | the baseline harness: the eight components, six files |
| `harness/candidates/round1-*/` | the harnesses the round produced |
| `lab/` | executor, scorer, evaluator, Harness² adapter and editors |
| `runs/` | results. Regenerate them; do not edit them |
| `compat/fcntl.py` | a documented Windows stand-in for one POSIX module |
| `vendor/harness2/` | the official source, at commit `6868817`, git-ignored |

## Run it

```sh
# 1. one-time setup (installs Python 3.12 through uv, clones the pinned Harness², checks Node)
sh scripts/lab-env.sh

# 2. the benchmark on the baseline harness
node lab/evaluate.mjs --harness base --split dev   --out runs/eval-base-dev.json
node lab/evaluate.mjs --harness base --split holdout --out runs/eval-base-holdout.json

# 3. one Harness² round (Propose-Probe-Compose) with scripted editors
sh scripts/lab-env.sh --round /c/Users/<you>/AppData/Local/Temp/jlab1

# 4. compare, and apply the hard rejection gate
node lab/compare.mjs --dir runs --prefix round1 --out runs/compare-round1.md
```

`scripts/lab-env.sh --round <short path>` exists because the reflection step nests directories
deeply enough to pass the Windows 260-character path limit. On Linux and macOS any path works.

## Boundaries

- The lab never starts the JassimAI server, never opens a database, never calls a model.
- `harness2` is not a dependency of `artifacts/**` or of the workspace `package.json`.
- No file outside `research/jassimai-harness2-lab/` is written by any command here.
- The branch `research/jassimai-harness2-lab` is never merged and never deployed.

## Remove it

```sh
git worktree remove harness-lab --force      # from the dinar-v1 checkout
git branch -D research/jassimai-harness2-lab
```

Nothing else in the repository refers to this directory.

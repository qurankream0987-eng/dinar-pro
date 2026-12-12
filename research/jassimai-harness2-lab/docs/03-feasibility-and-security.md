# Deliverable 3 and 7 — Feasibility, environment, and security

## 1. Compatibility result

Harness² runs on this machine, and the way it does is worth recording, because four of its
assumptions are POSIX-and-two-substrates assumptions.

| # | finding | where | severity | what the lab does |
|---|---|---|---|---|
| 1 | `fcntl` is imported by the summary writer; the module does not exist on Windows | `core/schedule.py:311` | **blocking** — every task failed with `ModuleNotFoundError: No module named 'fcntl'` | `compat/fcntl.py`, a no-op advisory lock, first on `PYTHONPATH`. Correct only for one writer, which this lab is. |
| 2 | `read_tree` keys keep the OS separator, so every proposed edit read back as "no change" and an adapter validator saw a harness missing its own script | `core/tree.py:140` | **silent wrong result** — the loop completed with three identical harnesses | one-line fix, recorded in `vendor-patches/0001-tree-keys-windows.patch`, applied by `scripts/lab-env.sh` |
| 3 | directory nesting passes the Windows 260-character limit | `core/selection.py::reflect_adoption` | **blocking** at the reflection step (`WinError 206`) | run the round from a short output path (`scripts/lab-env.sh --round <short path>`) |
| 4 | the proposal-prompt surface is a closed set of names | `core/prompts.py::_st()` | **blocking** for a third substrate (`ValueError: no prompt surface for 'jassim'`) | the lab passes `name="opencode"` as a key and documents it (`lab/surface.py`). No OpenCode process runs. |

Install path that works, with no `[render]` extra because this lab renders no documents:

```sh
uv python install 3.12                                   # 3.12.13, 20.8 MB, ~44 s
uv venv --python 3.12 vendor/harness2/.venv
uv pip install -e vendor/harness2                        # harness2 0.1.0, 16 s
```

Python 3.12 was absent on this machine (a broken 3.11 stub); `uv` supplied it. Node 26 runs the
executor with native TypeScript type-stripping, so the production modules are imported without a
build step.

## 2. What was executed, and what was not

Executed:

- the official `harness2.core.recursion` loop, end to end, on five JassimAI cases;
- the official `harness2.cli.demo` (after finding 1 was fixed);
- the real JassimAI modules `ads-conversation-intent.ts`, `conversational-campaign.ts`,
  `task-session.ts`, `ads-campaign-turn.ts`, `context-compressor.ts`;
- the benchmark: 48 cases, two splits, four harnesses, twice for determinism.

Not executed, and why:

- **any model call.** No provider key exists here, and spending money needs the owner's approval.
  The editors are scripted. This is the single largest limitation of the experiment.
- **the JassimAI application.** No server, no database, no browser. The lab calls modules, not the app.
- **Gemma 4 or OpenRouter.** No code path names Gemma; nothing was verified.
- **the PDF catalog import (Category E).** Needs the import worker, object storage and a database.
  Its six cases are in the dataset marked `runnable: false` and are excluded from every score.

## 3. Isolation

| boundary | enforcement |
|---|---|
| production application | the branch is `research/jassimai-harness2-lab`, a separate worktree; no file under `artifacts/**` or `lib/**` is modified (`git status` before the commit shows only `research/…`) |
| dependency graph | `harness2` is in no `package.json`; it is a Python package in a git-ignored `vendor/` |
| database | no connection string is read. `lab/engine.mjs` calls pure modules; nothing opens a socket |
| network | no request is made at run time. `scripts/lab-env.sh` clones the pinned commit **once**, at setup |
| secrets | none is read. `config.scrub_env()` is not relevant here because no model subprocess runs |
| real user data | none. Every fixture is synthetic and labelled: `lab-listing-1` ("حقيبة جلد صناعية"), `camp-store-1`, `camp-1` |
| prices | the seven owner-approved rows from `seed-dev-ad-catalog.ts` are copied as data. No price is written anywhere else |
| branch writes | the lab pushes one research branch and nothing else |
| deployment | none exists; no Dockerfile, no `railway`, no `replit` reference in this directory |
| permissions model | untouched: the lab passes the actor the server would build, and the production gates decide |

## 4. Unresolved risks

1. **The editors are not models.** A scripted editor cannot discover an edit nobody wrote. The
   round demonstrates the machinery, the dataset, the gate and the measurement; it does not
   demonstrate what a model editor would propose.
2. **The harness is a lab layer.** A candidate `scripts/resolve.py` is not wired into production.
   Adopting its lesson means editing `ads-conversation-intent.ts` and its tests — a product change
   with its own review.
3. **The `fcntl` shim removes a lock.** If anyone runs two rounds against one runs root on Windows,
   the summary can be corrupted. The contract is one writer.
4. **`vendor/harness2` is a working tree, not a submodule.** It is git-ignored; the commit and the
   one-line patch are recorded, so it is reproducible, but it is not pinned by the repository.
5. **The gate is mine, not Google's.** `lab/compare.mjs` encodes JassimAI's hard criteria. It is a
   policy layer and needs owner sign-off before it means anything.
6. **Windows path length** remains a trap for any long run; the short output path is a workaround,
   not a fix.

## 5. Security conclusion

The official defaults (unrestricted network, Codex sandbox disabled, approvals bypassed) were
**not** used: no executor of that kind is started. The lab runs one Python process that shells to
Node, on synthetic data, with no credentials on the machine's environment for it to inherit. The
one external action is a `git clone` at setup time.

Verdict: **safe for isolated research, not safe to run against production data or with a model key
until the owner approves the spend and the key handling.**

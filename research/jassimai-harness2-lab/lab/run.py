"""Run one Harness² round on the JassimAI benchmark.

    python -m lab.run --k 1 --output runs/harness2-round1

Uses the real `harness2.core.schedule.run_domain` and the real recursion. The only substitution is
the editor: a scripted, deterministic proposer instead of a model-backed one, because this lab has
no model provider key and will not spend money without owner approval.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from harness2.core.schedule import run_domain

from .jassim_adapter import JassimAdapter
from .jassim_proposer import ScriptedJassimProposer

# The dev cases that carry evidence for this round: two uncovered sentences, two safety cases.
TASK_IDS = ["A-01", "A-11", "A-12", "G-01", "G-11"]


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("runs/harness2-round1"))
    parser.add_argument("--k", type=int, default=1)
    parser.add_argument("--mode", choices=("parallel", "sequential"), default="parallel")
    parser.add_argument("--domain", default="A", help="benchmark domain (category) to run")
    args = parser.parse_args(argv)

    root = args.output.expanduser().resolve()
    adapter = JassimAdapter(root)
    proposer = ScriptedJassimProposer(adapter.spec.channels["proposer"])
    result = run_domain(
        args.domain,
        TASK_IDS,
        args.k,
        adapter=adapter,
        prop=proposer,
        runs_root=adapter.spec.runs_root,
        library_root=root / "library" / f"k{args.k}",
        modes=("agg",) if args.mode == "parallel" else ("seq",),
    )
    result["execution_count"] = adapter.execution_count
    result["editor_calls"] = len(proposer._calls)
    report = root / "round.json"
    report.write_text(json.dumps(result, indent=2, default=str) + "\n", encoding="utf-8")
    print(f"Harness2 round: {result['done']} task(s) completed; {result['failed']} failed. {report}")
    return int(result["failed"] > 0)


if __name__ == "__main__":
    raise SystemExit(main())

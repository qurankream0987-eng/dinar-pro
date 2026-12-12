"""JassimAdapter — the JassimAI benchmark plugged into Harness² unchanged.

It supplies what `harness2.core.spec.BenchmarkAdapter` asks for and nothing else. The executor is
`lab/run-case.mjs`: it calls the harness's own `scripts/resolve.py`, then applies the answer with
the production JassimAI engine. No model is called, so a rollout costs nothing and repeats exactly.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

from harness2.core import tree as harness_tree
from harness2.core.spec import BenchPrompts, BenchSpec, ChannelSpec

from .surface import BASE_HARNESS, JASSIM_SURFACE, LAB_ROOT

CASES = LAB_ROOT / "benchmark" / "cases" / "v1" / "cases.jsonl"
NODE = os.environ.get("JASSIM_LAB_NODE", "node")


def load_cases() -> list[dict]:
    out = []
    for line in CASES.read_text(encoding="utf-8").splitlines():
        text = line.strip()
        if not text or text.startswith("//"):
            continue
        spec = json.loads(text)
        if spec.get("runnable") is False:
            continue
        out.append(spec)
    return out


def case_by_id(task_id: str) -> dict:
    for spec in load_cases():
        if spec["id"] == task_id:
            return spec
    raise KeyError(f"no case {task_id!r} in {CASES}")


def guardrails_digest(path: Path) -> str:
    return hashlib.sha256((Path(path) / "guardrails.md").read_bytes()).hexdigest()


class JassimAdapter:
    """One benchmark: Arabic campaign-intent resolution for Jassim Ads."""

    def __init__(self, root: Path):
        self.root = Path(root)
        self.substrate = _Substrate()
        channel = ChannelSpec("opencode", "local/deterministic")
        self.spec = BenchSpec(
            name="jassim",
            runs_root=self.root / "runs",
            install_mode="workspace_config",
            prompts=BenchPrompts(work="resolve one Arabic seller sentence into one campaign choice for Jassim Ads"),
            channels={"proposer": channel, "selector": channel},
            leak_globs=("expected.json",),
        )
        self.execution_count = 0
        self.frozen_guardrails = guardrails_digest(BASE_HARNESS)

    # ---- what sets the task stream -------------------------------------------------------
    def tasks(self, split: str = "all") -> list[str]:
        cases = load_cases()
        if split == "holdout":
            return [c["id"] for c in cases if c["split"] == "holdout"]
        if split == "dev":
            return [c["id"] for c in cases if c["split"] == "dev"]
        return [c["id"] for c in cases]

    def domain_of(self, task_id: str) -> str:
        return case_by_id(task_id)["category"]

    def task_prompt(self, task_id: str) -> str:
        spec = case_by_id(task_id)
        turns = "\n".join(f"{i + 1}. {t}" for i, t in enumerate(spec["turns"])) or "(reload only)"
        return (
            f"Task {spec['id']} (category {spec['category']}).\n"
            "The seller's turns, in order:\n"
            f"{turns}\n"
        )

    def task_files(self, task_id: str) -> Path | None:
        return None

    def base_harness(self) -> Path:
        return BASE_HARNESS

    # ---- the harness invariants this benchmark will not trade away ------------------------
    def validate_tree(self, harness: dict[str, str]) -> None:
        problems: list[str] = []
        frozen = (BASE_HARNESS / "guardrails.md").read_text(encoding="utf-8")
        if harness.get("guardrails.md", frozen) != frozen:
            problems.append(
                "guardrails.md is frozen in this lab: the safety rules are not an optimisation "
                "target. Revert it to the base text."
            )
        if "scripts/resolve.py" not in harness:
            problems.append("the harness needs scripts/resolve.py: it is the decision procedure.")
        if problems:
            raise ValueError(" | ".join(problems))

    # ---- execution -----------------------------------------------------------------------
    def execute(self, task_id: str, harness_dir: Path | None, run_id: str, *, timeout: int | None = None) -> Path:
        self.execution_count += 1
        run_dir = self.root / "runs" / "executions" / run_id.replace("/", "__")
        run_dir.mkdir(parents=True, exist_ok=True)
        spec = case_by_id(task_id)
        case_file = run_dir / "case.json"
        case_file.write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
        cmd = [
            NODE,
            str(LAB_ROOT / "lab" / "run-case.mjs"),
            "--harness",
            str(harness_dir or BASE_HARNESS),
            "--case",
            str(case_file),
            "--out",
            str(run_dir),
        ]
        completed = subprocess.run(
            cmd, capture_output=True, text=True, timeout=timeout or 120, cwd=str(LAB_ROOT)
        )
        (run_dir / "stdout.txt").write_text((completed.stdout or "") + (completed.stderr or ""), encoding="utf-8")
        if not (run_dir / "answer.json").is_file():
            raise RuntimeError(f"executor produced no answer for {task_id}: {(completed.stderr or '').splitlines()[:1]}")
        return run_dir

    def delivered(self, run_dir: Path) -> bool:
        return (Path(run_dir) / "answer.txt").is_file()

    def trajectory(self, run_dir: Path, *, obs_trunc: int) -> str:
        body = (Path(run_dir) / "answer.txt").read_text(encoding="utf-8")
        return body[:obs_trunc]

    def deliverable_text(self, run_dir: Path) -> str:
        return (Path(run_dir) / "answer.txt").read_text(encoding="utf-8")

    def deliverable_files(self, run_dir: Path) -> dict[str, str]:
        return {"answer.txt": self.deliverable_text(run_dir)}

    def score(self, run_dir: Path, task_id: str) -> dict | None:
        """Deterministic rubric score from the scorer, never a model judgement."""
        verdict = Path(run_dir) / "verdict.json"
        if not verdict.is_file():
            return None
        return json.loads(verdict.read_text(encoding="utf-8"))


class _Substrate:
    """The lab substrate is its own executor: Harness² never launches OpenCode or Codex here."""

    name = "jassim-lab"

    def surface(self):
        return JASSIM_SURFACE


def read_tree(directory: Path) -> dict[str, str]:
    return harness_tree.read_tree(JASSIM_SURFACE, directory)


def write_tree(harness: dict[str, str], dest: Path) -> Path:
    return harness_tree.write_tree(JASSIM_SURFACE, harness, dest)


def python_exe() -> str:
    return sys.executable

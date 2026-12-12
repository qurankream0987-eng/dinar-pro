"""The JassimAI harness surface: which files Harness² may edit.

Every path here is a file the lab ships in `harness/base/`. Nothing outside this list can be
written by a proposal: `harness2.core.tree.is_allowed` rejects it before it is applied, and the
adapter's own `validate_tree` rejects the frozen guardrails on top of that.
"""

from __future__ import annotations

from pathlib import Path

from harness2.core.tree import SurfaceSpec

LAB_ROOT = Path(__file__).resolve().parents[1]
BASE_HARNESS = LAB_ROOT / "harness" / "base"

# The surface name is a KEY, not a claim. `harness2.core.prompts._st()` looks the proposal text up by
# this name and knows only "opencode" and "codex"; any other name raises
# "no prompt surface for ...". The lab never launches OpenCode: the paths, caps and validators
# below are the ones that apply. Recorded in docs/03-feasibility-and-security.md.
JASSIM_SURFACE = SurfaceSpec(
    name="opencode",
    always_on=(
        "systemprompt.md",
        "guardrails.md",
        "memory.md",
        "tool_descriptions/tool_guidance.md",
    ),
    always_on_max=12000,
    always_on_cap_reason=(
        "the always-on text is the whole prompt of one turn; past the cap it stops describing the "
        "work and starts repeating it"
    ),
    skill_dir="skills",
    skill_name_rule="must_match",
    trigger_hint="Name '{name}' in systemprompt.md so the turn knows to use it.",
    autotrigger_file="systemprompt.md",
    trigger_line="- Use the {name} skill when it applies: {desc}.",
    subagent_requires_mode=False,
    plugin_dir=None,
    hooks_file=None,
    reject_empty_always_on=True,
)

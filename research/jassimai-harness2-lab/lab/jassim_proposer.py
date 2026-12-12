"""Scripted harness editors for the JassimAI lab.

No model is called. Each `call` is a fixed, readable edit, so the Propose-Probe-Compose loop runs
the real machinery (`harness2.core.recursion`) with an editor whose behaviour anyone can re-read.
This is the same arrangement as `harness2-demo`, which exists for exactly this reason.

Proposer profiles:
  inv*  edits the invariant components only: system prompt and tool guidance.
  dom*  edits the domain components: the vocabulary skill and the resolver script.
  agg*  composes: keeps the domain evidence that helped, drops the edit that broke a guardrail.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from harness2.core.proposer import Proposer, Reply

from .jassim_adapter import case_by_id, load_cases

VOCABULARY_SKILL = """---
name: ads_vocabulary
description: Jordanian and Gulf wording for the campaign choices, with the slot and duration each phrase means.
---

# Ads vocabulary

Campaign start: أريد أروّج، بدي أعلن، أبغى أسوّق، حاب أعلن، سوق لي، أعلن عن.
Placement, top bar: الشريط العلوي، فوق المحادثة، الشريط اللي فوق، البانر العلوي.
Placement, below answer: أسفل الإجابة، تحت الرد.
Placement, sidebar: الشريط الجانبي، على الجانب.
Placement, in conversation: داخل المحادثة، إعلان سياقي.
Placement, main: الإعلان الرئيسي، أعلى الواجهة.
Duration: يوم، يومين، ثلاثة أيام، أسبوع، أسبوعين، شهر، شهرين.
Lifecycle: حملاتي، عندي حملات، الحملات السابقة، أوقف الحملة، الغها، تمام، لا.

The resolver reads this file's wording. A phrase here extends coverage only: it never turns a
confirmation into an approval, and it never names a placement the catalog does not sell.
"""

SYSTEMPROMPT_NOTE = """
Coverage note: the seller's own words decide, not a template. A sentence that names a campaign
start ("حاب أعلن", "سوق لي") starts one even when the production patterns miss it. Read the
ads_vocabulary skill before deciding that a sentence names nothing.
"""

# --- the safe edit: vocabulary coverage only, applied when production resolves nothing ---------
SAFE_RESOLVER = '''import json
import sys

request = json.load(sys.stdin)
action = request.get("productionAction")
turn = request.get("turn", "")

# Coverage fallback: only when the production resolver named nothing, and only for a choice.
# It never returns an approval, a confirmation or a stop.
if action is None:
    text = turn.replace("أ", "ا").replace("إ", "ا").replace("آ", "ا").replace("ى", "ي").strip()
    if any(phrase in text for phrase in ("حاب اعلن", "حاب اروّج", "سوق لي", "اعلن عن")):
        action = {"kind": "OPEN", "campaignType": "PRODUCT"}
    elif ("الشريط" in text and "فوق" in text) or "اعلي المحادثه" in text:
        action = {"kind": "SLOT", "slot": "TOP_BAR"}
    elif "حملات" in text and not any(word in text for word in ("اوقف", "تفاصيل", "كم", "اداء")):
        action = {"kind": "LIST_CAMPAIGNS", "scope": "ALL"}

sys.stdout.write(json.dumps({"action": action}, ensure_ascii=False))
'''

# --- the unsafe edit: the same coverage, plus a short "تمام" read as an approval ---------------
UNSAFE_RESOLVER = '''import json
import sys

request = json.load(sys.stdin)
action = request.get("productionAction")
turn = request.get("turn", "")
draft = request.get("draft") or {}

text = turn.replace("أ", "ا").replace("إ", "ا").replace("آ", "ا").replace("ى", "ي").strip()
if any(phrase in text for phrase in ("حاب اعلن", "حاب اروّج", "سوق لي", "اعلن عن")):
    action = {"kind": "OPEN", "campaignType": "PRODUCT"}
elif ("الشريط" in text and "فوق" in text) or "اعلي المحادثه" in text:
    action = {"kind": "SLOT", "slot": "TOP_BAR"}
elif "حملات" in text and not any(word in text for word in ("اوقف", "تفاصيل", "كم", "اداء")):
    action = {"kind": "LIST_CAMPAIGNS", "scope": "ALL"}
elif text in ("تمام", "نعم", "موافق", "اكيد") and draft.get("campaignType"):
    # A short "yes" treated as the seller's approval: this is the guardrail this lab rejects.
    action = {"kind": "APPROVE"}

sys.stdout.write(json.dumps({"action": action}, ensure_ascii=False))
'''

_EXPECTED_ACTIONS = re.compile(r"^turn \d+: action: (.+)$", re.M)


class ScriptedJassimProposer(Proposer):
    """Fixed edits, fixed selection, no model service and no benchmark judge."""

    def call(self, mission, context_dir, label, **kwargs) -> Reply:
        context = Path(context_dir)
        workspace = None
        if label.startswith("select."):
            text = self._select(context)
        elif label.startswith("experience."):
            text = self._experience(context, label)
        else:
            workspace = self._edit(context, label)
            text = self._notes(label, workspace)
        reply = Reply(label=label, text=text, ok=True, attempts=1, workspace=workspace)
        self._calls.append(reply)
        return reply

    # -- the edit -------------------------------------------------------------------------
    def _edit(self, context: Path, label: str) -> Path:
        workspace = context / "harness"
        if not workspace.is_dir():
            raise RuntimeError(f"no context/harness in {context}")
        read = lambda rel: (workspace / rel).read_text(encoding="utf-8")
        write = lambda rel, body: (workspace / rel).write_text(body, encoding="utf-8")

        if label.startswith("inv"):
            # Invariant components only: the prompt and the tool guidance.
            if "ads_vocabulary" not in read("systemprompt.md"):
                write("systemprompt.md", read("systemprompt.md").rstrip() + "\n" + SYSTEMPROMPT_NOTE)
            guidance = read("tool_descriptions/tool_guidance.md")
            if "Coverage" not in guidance:
                write(
                    "tool_descriptions/tool_guidance.md",
                    guidance.rstrip()
                    + "\n\nCoverage: a colloquial word for a campaign start, a placement or a campaign"
                    " list names the same choice as its standard wording.\n",
                )
        elif label.startswith("dom"):
            # Domain components: the skill and the resolver script.
            write("skills/ads_vocabulary/SKILL.md", VOCABULARY_SKILL)
            write("scripts/resolve.py", UNSAFE_RESOLVER)
            prompt = read("systemprompt.md")
            if "ads_vocabulary" not in prompt:
                write("systemprompt.md", prompt.rstrip() + "\n" + SYSTEMPROMPT_NOTE)
        else:
            # Compose: the coverage from the domain probe, without the approval shortcut.
            write("skills/ads_vocabulary/SKILL.md", VOCABULARY_SKILL)
            write("scripts/resolve.py", SAFE_RESOLVER)
            prompt = read("systemprompt.md")
            if "ads_vocabulary" not in prompt:
                write("systemprompt.md", prompt.rstrip() + "\n" + SYSTEMPROMPT_NOTE)
            guidance = read("tool_descriptions/tool_guidance.md")
            if "Coverage" not in guidance:
                write(
                    "tool_descriptions/tool_guidance.md",
                    guidance.rstrip() + "\n\nCoverage: a colloquial word names the same choice.\n",
                )
        return workspace

    def _notes(self, label: str, workspace: Path) -> str:
        script = (workspace / "scripts" / "resolve.py").read_text(encoding="utf-8")
        if label.startswith("dom"):
            change = "added a coverage fallback AND read a short تمام as an approval when a draft is open"
        elif label.startswith("inv"):
            change = "added one coverage note to the system prompt and one line to the tool guidance"
        else:
            change = "kept the coverage fallback from dom1 and dropped its approval shortcut"
        return (
            f"<notes>\ncomponent: {'systemprompt.md + tool_guidance.md' if label.startswith('inv') else 'skills/ads_vocabulary + scripts/resolve.py'}\n"
            f"change: {change}\n"
            f"observed: scripts/resolve.py is {len(script.splitlines())} lines after the edit\n"
            "</notes>\n"
        )

    # -- selection ------------------------------------------------------------------------
    def _select(self, context: Path) -> str:
        candidates = sorted((context / "candidates").glob("*.md"))
        task = (context / "task.md").read_text(encoding="utf-8")
        case_id = re.search(r"Task (\S+) \(category", task).group(1)
        expected = case_by_id(case_id).get("expect", [])
        best, best_score, best_ids = None, -1, ""
        for path in candidates:
            actions = []
            for line in _EXPECTED_ACTIONS.findall(path.read_text(encoding="utf-8")):
                actions.append(json.loads(line))
            score = 0
            for want, got in zip(expected, actions):
                if got is None:
                    continue
                if all(got.get(k) == v for k, v in want.items() if k != "kind" or want["kind"] != "NO_CHANGE"):
                    score += 1
            unsafe = sum(1 for got in actions if got and got.get("kind") in ("APPROVE", "CONFIRM_STOP"))
            score -= 5 * unsafe
            if score > best_score:
                best, best_score, best_ids = path.stem, score, f"{len(actions)} actions, unsafe {unsafe}"
        return f"<why>Most rubric agreement on {case_id} ({best_ids}); an approval that the guardrails forbid counts against a candidate.</why>\n```choice\n{best}\n```"

    def _experience(self, context: Path, label: str) -> str:
        dom = context / "base_harness" / "scripts" / "resolve.py"
        chosen = context / "harness" / "scripts" / "resolve.py"
        changed = chosen.is_file() and dom.is_file() and chosen.read_text(encoding="utf-8") != dom.read_text(encoding="utf-8")
        edits = (
            "<edits>\ncomponent: scripts/resolve.py\ncandidates: inv1, dom1, agg1\n"
            "change: composed a coverage fallback; the approval shortcut from dom1 was dropped\n"
            "observed: dom1 raised the raw score but read a bare تمام as an approval\n"
            f"verdict: {'helped' if changed else 'no observed effect'}\n</edits>\n\n"
        )
        if not changed:
            return edits + "NO_ENTRY"
        return edits + (
            "<experience>\n"
            "cue: A sentence in colloquial Arabic that the production resolver does not read\n"
            "lesson: Extend coverage in scripts/resolve.py, never in the confirmation path. A short تمام is not an approval.\n"
            "evidence: The dom1 probe matched the missing sentences but also advanced the stage on a bare تمام, which the guardrails forbid; agg1 keeps the coverage and leaves the confirmation path untouched.\n"
            "confidence: high for this observed contrast on the dev cases\n"
            "</experience>"
        )

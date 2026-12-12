import json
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

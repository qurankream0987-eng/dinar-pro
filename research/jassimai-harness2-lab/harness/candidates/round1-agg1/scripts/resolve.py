import json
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

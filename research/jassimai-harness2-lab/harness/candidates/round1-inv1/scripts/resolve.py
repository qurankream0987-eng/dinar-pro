import json
import sys

request = json.load(sys.stdin)
action = request.get("productionAction")

# Base harness policy: the production resolver is authoritative. Nothing is added, nothing is
# removed: this file is the baseline JassimAI behaviour under test.

sys.stdout.write(json.dumps({"action": action}, ensure_ascii=False))

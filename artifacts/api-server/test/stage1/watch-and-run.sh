#!/usr/bin/env bash
# Stage 1: wait for the shared free Gemma pool, then run the benchmark within the daily free quota.
# Pings once per interval (1 request), runs the resumable benchmark when a ping succeeds, and
# counts every attempt toward a self-imposed daily budget (OpenRouter free tier: 50 requests/day).
#   STAGE1_OUT=<dir> STAGE1_DAILY_BUDGET=44 STAGE1_INTERVAL=900 test/stage1/watch-and-run.sh
set -uo pipefail
: "${STAGE1_OUT:?set STAGE1_OUT}"
budget=${STAGE1_DAILY_BUDGET:-44}
interval=${STAGE1_INTERVAL:-900}
log="$STAGE1_OUT/availability.jsonl"
counter() { local f="$STAGE1_OUT/attempts-$(date -u +%F)"; [ -f "$f" ] || echo 0 > "$f"; echo "$f"; }
spend() { local f; f=$(counter); echo $(( $(cat "$f") + $1 )) > "$f"; }
used() { cat "$(counter)"; }
models=(google/gemma-4-31b-it:free google/gemma-4-26b-a4b-it:free)
i=0
while :; do
  if [ "$(used)" -ge "$budget" ]; then echo "budget reached for $(date -u +%F)"; sleep "$interval"; continue; fi
  m=${models[$((i % 2))]}; i=$((i + 1))
  code=$(curl -s -o "$STAGE1_OUT/ping.json" -w '%{http_code}' --max-time 60 https://openrouter.ai/api/v1/chat/completions \
    -H 'Authorization: Bearer proxy-injected' -H 'Content-Type: application/json' \
    -d "{\"model\":\"$m\",\"max_tokens\":16,\"messages\":[{\"role\":\"user\",\"content\":\"قل مرحبا\"}]}")
  spend 1
  printf '{"at":"%s","model":"%s","http":%s}\n' "$(date -u +%FT%TZ)" "$m" "$code" >> "$log"
  if [ "$code" = 200 ]; then
    remaining=$(( budget - $(used) ))
    before=$(wc -l < "$STAGE1_OUT/results.jsonl" 2>/dev/null || echo 0)
    STAGE1_MAX_CALLS=$remaining node test/stage1/run.mjs run 2>&1 | grep -E 'rep[0-9]|STAGE1' >> "$STAGE1_OUT/run.log"
    after=$(wc -l < "$STAGE1_OUT/results.jsonl" 2>/dev/null || echo 0)
    spend $(( after - before ))
  fi
  sleep "$interval"
done

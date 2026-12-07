#!/bin/bash
# B-04: reproducible full-suite runner for Linux hosts (root containers included).
#
#   DINAR_LOCAL_PG=postgres://user@127.0.0.1:55432 test/isolation/run-full-suite.sh [outdir] [suite ...]
#
# - Every suite runs through local-suite.sh: its own fresh, randomly named, loopback-only database,
#   a clean environment (env -i) and the outbound-network guard. Nothing reaches Production.
# - Refuses to start when the shell looks like a deployed environment (Railway or a production label).
# - Suites listed in full-suite-skips.tsv are NOT run; each is reported as SKIPPED with its reason.
# - Per-suite guard switches (BDINAR_*_TEST_DATABASE / *_ACCEPTANCE) are set to "development",
#   which only unlocks the suite's own disposable-database guard.
# - Output: <outdir>/<suite>.log and <outdir>/summary.tsv (suite, status, pass, fail, exit).
#   Status is PASSED, FAILED, SKIPPED, or NOT_RUN (no TAP result, e.g. a crash before tests).
# Optional: DINAR_FULL_PARALLEL (default 2), DINAR_CHROMIUM (Playwright browser path).
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
API=$(cd "$HERE/../.." && pwd)
: "${DINAR_LOCAL_PG:?set DINAR_LOCAL_PG to a loopback PostgreSQL server URL without a database}"

# Production guard: never run from a deployed shell.
if [ -n "${RAILWAY_ENVIRONMENT:-}${RAILWAY_PROJECT_ID:-}${RAILWAY_SERVICE_ID:-}" ]; then
  echo "FULL_SUITE: refusing to run inside a Railway environment" >&2; exit 96; fi
case "$(printf %s "${DINAR_DEPLOYMENT_ENV:-}${NODE_ENV:-}" | tr A-Z a-z)" in
  *production*) echo "FULL_SUITE: refusing to run with a production label" >&2; exit 96 ;; esac
case "${DATABASE_URL:-}" in ""|*127.0.0.1*|*localhost*) ;;
  *) echo "FULL_SUITE: DATABASE_URL points to a non-loopback host; unset it" >&2; exit 96 ;; esac

OUT=${1:-"$API/.full-suite-$(date +%Y%m%d-%H%M%S)"}; [ $# -gt 0 ] && shift
mkdir -p "$OUT"
SKIPS="$HERE/full-suite-skips.tsv"
cd "$API"
if [ $# -gt 0 ]; then SUITES="$*"; else SUITES=$(ls test/*.test.ts | sed 's#^test/##; s#\.test\.ts$##' | sort); fi

run_one() {
  suite=$1
  reason=$(awk -F'\t' -v s="$suite" '$1==s {print $2}' "$SKIPS" 2>/dev/null)
  if [ -n "$reason" ]; then printf '%s\tSKIPPED\t-\t-\t-\t%s\n' "$suite" "$reason" > "$OUT/$suite.row"; return; fi
  flags="BDINAR_TEST_DATABASE=development BDINAR_PROMOTIONS_ENABLED=true"
  for f in $( { grep -oE 'requireSafeReplitDevelopmentDatabase\("[A-Z0-9_]+"' "test/$suite.test.ts" | grep -oE 'BDINAR_[A-Z0-9_]+';
               grep -oE 'process\.env\.(BDINAR_[A-Z0-9_]+_ACCEPTANCE|BDINAR_[A-Z0-9_]+_TEST_DATABASE)\b' "test/$suite.test.ts" | grep -oE 'BDINAR_[A-Z0-9_]+'; } | sort -u); do
    flags="$flags $f=development"; done
  # shellcheck disable=SC2086
  DINAR_CHROMIUM=${DINAR_CHROMIUM:-} DINAR_LOCAL_PG=$DINAR_LOCAL_PG "$HERE/local-suite.sh" "$suite.test" $flags > "$OUT/$suite.log" 2>&1
  code=$?
  pass=$(grep -E '^# pass ' "$OUT/$suite.log" | tail -1 | awk '{print $3}')
  fail=$(grep -E '^# fail ' "$OUT/$suite.log" | tail -1 | awk '{print $3}')
  if [ -z "$pass" ]; then status=NOT_RUN; elif [ "$code" = 0 ] && [ "${fail:-0}" = 0 ]; then status=PASSED; else status=FAILED; fi
  printf '%s\t%s\t%s\t%s\t%s\t\n' "$suite" "$status" "${pass:--}" "${fail:--}" "$code" > "$OUT/$suite.row"
}
export -f run_one; export OUT SKIPS HERE DINAR_LOCAL_PG
printf '%s\n' $SUITES | xargs -P "${DINAR_FULL_PARALLEL:-2}" -I{} bash -c 'run_one {}'

{ printf 'suite\tstatus\tpass\tfail\texit\tskip_reason\n'; cat "$OUT"/*.row; } > "$OUT/summary.tsv"
rm -f "$OUT"/*.row
for s in PASSED FAILED SKIPPED NOT_RUN; do printf '%s=%s ' "$s" "$(awk -F'\t' -v s=$s '$2==s' "$OUT/summary.tsv" | wc -l)"; done; echo
echo "FULL_SUITE summary: $OUT/summary.tsv"
awk -F'\t' '$2=="FAILED"||$2=="NOT_RUN"' "$OUT/summary.tsv" | grep -q . && exit 1 || exit 0

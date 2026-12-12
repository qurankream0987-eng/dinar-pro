#!/bin/sh
# Build the isolated lab: pinned Harness² source, Python 3.12, one portability fix, then optionally
# one round. Nothing outside this directory is written.
#
#   sh scripts/lab-env.sh
#   sh scripts/lab-env.sh --round /c/Users/<you>/AppData/Local/Temp/jlab1
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
VENDOR="$ROOT/vendor/harness2"
PIN=6868817518876de8fd170c6a8354daca273b6191
ROUND=""

while [ $# -gt 0 ]; do
  case "$1" in
    --round) ROUND="$2"; shift 2 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

command -v node >/dev/null 2>&1 || { echo "node 22 or newer is required" >&2; exit 1; }
command -v uv >/dev/null 2>&1 || { echo "uv is required: https://docs.astral.sh/uv/" >&2; exit 1; }
command -v git >/dev/null 2>&1 || { echo "git is required" >&2; exit 1; }

cd "$ROOT"

if [ ! -d "$VENDOR/.git" ]; then
  echo "cloning harness2 (once, setup only)"
  git clone https://github.com/google-research/harness2.git "$VENDOR"
fi
git -C "$VENDOR" fetch --quiet origin || true
git -C "$VENDOR" checkout --quiet "$PIN"
echo "harness2 at $(git -C "$VENDOR" rev-parse --short HEAD)"

# Patch 0001 (see vendor-patches/): read_tree keys must be POSIX-normalised, or a Windows separator
# makes every proposal read back as "no change". No behaviour change on Linux or macOS.
TREE="$VENDOR/harness2/core/tree.py"
if ! grep -q 'rel = p.relative_to(d).as_posix()' "$TREE"; then
  sed -i 's|rel = str(p.relative_to(d))|rel = p.relative_to(d).as_posix()|' "$TREE"
  echo "applied patch 0001"
fi

uv python install 3.12
uv venv --python 3.12 "$VENDOR/.venv" >/dev/null
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) ACTIVATE="$VENDOR/.venv/Scripts/activate"; SEP=";" ;;
  *) ACTIVATE="$VENDOR/.venv/bin/activate"; SEP=":" ;;
esac
# shellcheck disable=SC1090
. "$ACTIVATE"
uv pip install -e "$VENDOR" >/dev/null
export PYTHONPATH="compat${SEP}vendor/harness2${SEP}."

echo "lab ready: $(python --version 2>&1), $(node --version)"

if [ -n "$ROUND" ]; then
  python -m lab.run --k 1 --mode parallel --output "$ROUND"
else
  echo "next: PYTHONPATH=\"compat${SEP}vendor/harness2${SEP}.\" python -m lab.run --k 1 --mode parallel --output <short-path>"
fi

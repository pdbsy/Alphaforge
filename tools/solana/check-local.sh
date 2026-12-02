#!/bin/bash
# CI entry for a disposable, full-history Apple Silicon checkout with the approved host tools.
set -euo pipefail
cd "$(dirname "$0")/../.."
npm_options=(--ignore-scripts --no-audit --no-fund)
case "$#" in
  0) ;;
  2) [[ "$1" == --offline-inputs ]] || { echo "Expected --offline-inputs DIRECTORY" >&2; exit 2; }
     npm_options+=(--offline) ;;
  *) echo "Usage: bash tools/solana/check-local.sh [--offline-inputs DIRECTORY]" >&2; exit 2 ;;
esac
if [[ "$(git rev-parse --is-shallow-repository)" != false || -n "$(git status --porcelain)" ]]; then
  echo "Use a clean, full-history checkout for source-bound release verification." >&2
  exit 1
fi
git log -1 --format='Source %H%nTree %T'
python3.12 -I tools/solana/prepare.py "$@"
npm ci "${npm_options[@]}"
npm run test:solana:local
if [[ -n "$(git status --porcelain)" ]]; then
  echo "Verification changed checkout files." >&2
  exit 1
fi

#!/bin/sh
set -eu
framework=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
source_dir=$(CDPATH= cd -- "${OPENCODE_SOURCE:-$framework/..}" && pwd)
export OPENCODE_SOURCE="$source_dir"
# TUI의 Solid JSX 프리로드는 해당 패키지의 bunfig.toml에서 읽는다.
cd "$source_dir/packages/tui"
case "${1:-all}" in
  all) shift "$(( $# > 0 ? 1 : 0 ))"; status=0; for target in tui web desktop; do "$framework/test.sh" "$target" "$@" || status=1; done; exit "$status" ;;
  tui) exec bun "$framework/run.ts" "$@" ;;
  *) exec node --experimental-strip-types "$framework/run.ts" "$@" ;;
esac

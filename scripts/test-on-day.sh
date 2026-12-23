#!/usr/bin/env bash
# Run tests as if it were another day and time zone, to find tests (and behaviour) that break on
# a later day: month and year ends, Day 0, a clock change.
#   scripts/test-on-day.sh 2026-12-31T23:30:00 Europe/London -- pnpm -s test:unit
#   scripts/test-on-day.sh 2027-03-28T00:30:00 Europe/London -- pnpm exec vitest run path/to.test.ts
# The time is local to the zone given. Every Node process the run starts gets the shifted clock
# (test/clock-shift.mjs through NODE_OPTIONS), browser pages get it (test/clock-shift-pages.ts)
# and so does the shell's date (test/clock-shift-bin/date), to the second. Git, Python, /bin/date
# called by its path and the like keep real time. Not for Windows (no shell date shim there).
# So a shifted run has failures of its own that are not Pompom's (the year-end lane's triage,
# private run notes): a file's real ctime or mtime against the shifted Date.now()
# (opened-file saves, sweeps, "changed in the last day"), a certificate made on the shifted day and
# checked by OpenSSL on the real one, Python and git stamps (cloud runner ledgers), and a branch's
# own .test-day marker in the release export check. Judge them by those causes, not as new.
set -euo pipefail
if [[ $# -lt 4 || $3 != "--" ]]; then
  echo "usage: $0 <local ISO time> <time zone> -- <command...>" >&2
  exit 2
fi
day=$1 zone=$2
shift 3
here=$(cd "$(dirname "$0")/.." && pwd)
export TZ=$zone
export POMPOM_TEST_NOW=$day
# One shifted timeline for Node, the browsers' pages and the shell's `date`.
POMPOM_TEST_NOW_AT=$(node -p 'Date.now()')
export POMPOM_TEST_NOW_AT
POMPOM_TEST_OFFSET_S=$(node -p "Math.round((new Date(process.argv[1]).getTime() - $POMPOM_TEST_NOW_AT) / 1000)" "$day")
export POMPOM_TEST_OFFSET_S
export NODE_OPTIONS="${NODE_OPTIONS:-} --import=$here/test/clock-shift.mjs"
export PATH="$here/test/clock-shift-bin:$PATH"
# Through env, so a command may start with VAR=value (as the suite's stages do).
exec env "$@"

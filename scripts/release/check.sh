#!/bin/sh
# pnpm release:check: the workflows and the shared setup action checked before any change to them
# is committed (docs/release-workflow.md). actionlint (with shellcheck, if installed, on every
# run: block), zizmor's auditor persona (online when gh is signed in, so it can also check that
# each pinned commit belongs to its action and has no known flaw), shellcheck on the release's own
# shell script, then the tests that the release workflow keeps its rules and that the tag check,
# the private strings scan and the taking of each target's bundle work.
#
#   brew install actionlint zizmor shellcheck
set -eu
cd "$(dirname "$0")/../.."
for tool in actionlint zizmor; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "$tool is missing: brew install $tool"
    exit 1
  }
done
command -v shellcheck >/dev/null 2>&1 || echo "shellcheck is missing, so actionlint does not check the run: blocks (brew install shellcheck)."

echo "actionlint"
actionlint

token=${GH_TOKEN:-$(gh auth token 2>/dev/null || true)}
if [ -n "$token" ]; then
  echo "zizmor"
  GH_TOKEN=$token zizmor --persona auditor .github/workflows .github/actions
else
  echo "zizmor (offline: gh is not signed in, so pinned commits are not looked up)"
  zizmor --offline --persona auditor .github/workflows .github/actions
fi

if command -v shellcheck >/dev/null 2>&1; then
  echo "shellcheck"
  shellcheck scripts/release/take-bundle.sh
fi

pnpm exec vitest run test/release-workflow.test.ts test/release-tag.test.ts \
  test/release-private-strings.test.ts test/release-take-bundle.test.ts \
  test/release-draft-guard.test.ts test/friends-macho.test.ts

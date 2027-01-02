#!/usr/bin/env bash
# Append a night's `bsp-count` lines (scripts/corpus/bspCount.mjs, the verb
# fuzzer's soak) as one comment on the open `bsp-nightly` issue, opening it
# the first night. The morning scoreboard reads the lines from the comments.
#   log-on-issue.sh <source> <file holding the lines>
# Needs GH_TOKEN with issues: write, GITHUB_REPOSITORY, and RUN_URL.
set -euo pipefail
source="$1"
lines=$(grep -E '^bsp-count(-total)? ' "$2" || true)
if [ -z "$lines" ]; then
  lines="bsp-count-total {\"source\":\"$source\",\"sha\":\"$GITHUB_SHA\",\"missing\":true}"
fi
body="BSP engine count, $source, commit ${GITHUB_SHA:0:7}"$'\n\n```\n'"$lines"$'\n```\n\n'"Run: $RUN_URL"
gh label create bsp-nightly --repo "$GITHUB_REPOSITORY" --color C5DEF5 \
  --description "The nightly count of Booleans the BSP engine answered (one comment per run)" 2>/dev/null || true
issue=$(gh issue list --repo "$GITHUB_REPOSITORY" --label bsp-nightly --state open --json number --jq '.[0].number // empty')
if [ -n "$issue" ]; then
  gh issue comment "$issue" --repo "$GITHUB_REPOSITORY" --body "$body"
else
  gh issue create --repo "$GITHUB_REPOSITORY" --label bsp-nightly \
    --title "Nightly BSP engine count" --body "$body"
fi

#!/usr/bin/env bash
# Pull-based deploy: run every few minutes by quantara-deploy.timer on the server (see DEPLOY.md).
# When origin/main moves and its CI passed, back up the database, rebuild, check health,
# and roll back to the previous commit if the new one doesn't come up.
set -uo pipefail
ROOT=${ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}
# git checkout below rewrites this file; bash reads scripts as it runs, so run from a copy
if [ -z "${FROM_COPY:-}" ]; then
  controller=$(cd "$(dirname "$0")" && pwd) || exit 1
  scratch=$(mktemp -d) || exit 1
  trap 'rm -rf "$scratch"' EXIT
  cp -- "$0" "$controller/check_ci.py" "$scratch/" || exit 1
  ROOT="$ROOT" BRANCH="${BRANCH:-}" FROM_COPY=1 CHECK_CI="$scratch/check_ci.py" bash "$scratch/$(basename "$0")"
  exit $?
fi
cd "$ROOT" || exit 1
BRANCH=${BRANCH:-main}   # override only to test a branch by hand
DC=(docker compose -f backend/docker-compose.yml -f backend/docker-compose.prod.yml)
state=$(git rev-parse --absolute-git-dir) || exit 1
skip="$state/quantara-deploy.skip"
ci_notice="$state/quantara-deploy-ci-notice"
exec 9>"$state/quantara-deploy.lock"; flock -n 9 || exit 0   # one deploy at a time

log() { echo "$(date '+%F %T') $*"; }
env_get() { grep -E "^$1=" backend/.env | tail -1 | cut -d= -f2-; }
notify() {  # one line to the Slack webhook, if configured
  local hook; hook=$(env_get SLACK_WEBHOOK_URL)
  [ -n "$hook" ] && curl -fsS -m 10 -H 'Content-type: application/json' \
    --data "$(python3 -c 'import json,sys; print(json.dumps({"text": sys.argv[1]}))' "$1")" "$hook" >/dev/null
}

check_ci=${CHECK_CI:?controller validator is required}
REPO=$(curl -fsS -m 20 "https://api.github.com/repositories/1159879100" |
  python3 "$check_ci" repository) ||
  { log "GitHub repository identity unavailable, retrying next run"; exit 0; }
canonical="https://github.com/${REPO,,}.git"
origin=$(git remote get-url origin) || exit 1
if [ "${origin,,}" != "${canonical,,}" ] && [ "${origin,,}" != "${canonical%.git}" ]; then
  log "Origin does not match the verified Quantara repository; operator review required"
  exit 1
fi
git check-ref-format "refs/heads/$BRANCH" || { log "invalid branch"; exit 1; }
git fetch -q --no-tags origin "refs/heads/$BRANCH" || { log "fetch failed"; exit 1; }
old=$(git rev-parse --verify HEAD) || exit 1
new=$(git rev-parse --verify 'FETCH_HEAD^{commit}') || exit 1
[ "$old" = "$new" ] && exit 0
[ -f "$skip" ] && [ "$(cat "$skip")" = "$new" ] && exit 0  # already refused

# The main commit may be a merge/rebase; allow the precisely associated PR head.
# Fail closed on missing, incomplete, or untrusted CI results.
ci_sha=$(curl -fsS -m 20 "https://api.github.com/repos/$REPO/commits/$new/pulls" |
  python3 "$check_ci" pr-head "$new" "$REPO" "$BRANCH") ||
  { log "GitHub PR lookup failed, retrying next run"; exit 0; }
ci_sha=${ci_sha:-$new}
ci=$(curl -fsS -m 20 "https://api.github.com/repos/$REPO/commits/$ci_sha/check-runs?per_page=100&filter=latest" |
  python3 "$check_ci" checks "$ci_sha") ||
  { log "GitHub checks unavailable, retrying next run"; exit 0; }
[ "$ci" = "pending" ] && { log "${new:0:7}: waiting for required CI checks"; exit 0; }
if [ "$ci" = "failed" ]; then
  log "${new:0:7}: CI failed, not deploying"
  if [ ! -f "$ci_notice" ] || [ "$(cat "$ci_notice")" != "$new" ]; then
    echo "$new" > "$ci_notice"
    notify "Quantara: not deploying ${new:0:7}, its CI failed"
  fi
  exit 0
fi
[ "$ci" = "ok" ] || { log "Unexpected check status, not deploying"; exit 0; }

# The target's release script is read from an exact CI-approved Git tree, not the live worktree.
release=$(mktemp) || exit 1
trap 'rm -f "$release"' EXIT
git show "$new:backend/deploy/release.sh" > "$release" || exit 1
bash "$release" "$ROOT" "$old" "$new"
result=$?
if [ "$result" -eq 0 ]; then
  log "deployed ${new:0:7}"
  notify "Quantara deployed ${new:0:7}"
elif [ "$result" -eq 3 ]; then
  printf '%s\n' "$new" > "$skip"
  notify "Quantara: release ${new:0:7} held; inspect deployment logs before retrying"
fi
exit "$result"

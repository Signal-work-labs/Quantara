#!/usr/bin/env bash
# Pull-based deploy: run every few minutes by quantara-deploy.timer on the server (see DEPLOY.md).
# When origin/main moves and its CI passed, back up the database, rebuild, check health,
# and roll back to the previous commit if the new one doesn't come up.
set -uo pipefail
ROOT=${ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}
# git checkout below rewrites this file; bash reads scripts as it runs, so run from a copy
if [ -z "${FROM_COPY:-}" ]; then
  script_copy=$(mktemp) || exit 1
  trap 'rm -f "$script_copy"' EXIT
  cp -- "$0" "$script_copy" || exit 1
  ROOT="$ROOT" BRANCH="${BRANCH:-}" FROM_COPY=1 bash "$script_copy"
  exit $?
fi
cd "$ROOT" || exit 1
REPO=de-ansh/Quantara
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

git fetch -q origin "$BRANCH" || { log "fetch failed"; exit 1; }
old=$(git rev-parse HEAD); new=$(git rev-parse "origin/$BRANCH")
[ "$old" = "$new" ] && exit 0
[ -f "$skip" ] && [ "$(cat "$skip")" = "$new" ] && exit 0  # already refused

# The main commit may be a merge/rebase; allow the precisely associated PR head.
# Fail closed on missing, incomplete, or untrusted CI results.
check_ci=backend/deploy/check_ci.py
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

subject=$(git log -1 --format=%s "$new")
log "deploying ${old:0:7} -> ${new:0:7}: $subject"
"${DC[@]}" exec -T postgres pg_dump -Fc -U quantara quantara \
  > "backend/backups/quantara-$(date -u +%Y%m%d-%H%M%S)-predeploy.dump" || { log "backup failed, not deploying"; exit 1; }

healthy() {  # backend container healthy and the site answering through Caddy
  local domain; domain=$(env_get DOMAIN)
  for _ in $(seq 40); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' quantara-backend 2>/dev/null)" = healthy ] &&
      curl -fsS -m 10 -o /dev/null "https://$domain/" && return 0
    sleep 6
  done
  return 1
}

if git checkout -q -B main "$new" && "${DC[@]}" up -d --build --remove-orphans && sleep 15 && healthy; then
  log "deployed ${new:0:7}"; notify "Quantara deployed ${new:0:7}: $subject"
  docker image prune -f >/dev/null
  exit 0
fi

# shortcut: rollback restores the code only; a migration the new commit applied stays applied
# (the predeploy dump above is there if the schema needs restoring by hand)
log "${new:0:7} failed health check, rolling back to ${old:0:7}"
git checkout -q -B main "$old" && "${DC[@]}" up -d --build --remove-orphans
echo "$new" > "$skip"
notify "Quantara: deploy of ${new:0:7} failed its health check, rolled back to ${old:0:7}"
exit 1

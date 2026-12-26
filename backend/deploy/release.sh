#!/usr/bin/env bash
# Invoked under the deployment lock, only after exact-revision CI approval.
set -eu -o pipefail
umask 077
root=$1 old=$2 new=$3
cd "$root"
hold() { printf 'Release held: %s\n' "$*" >&2; exit 3; }
[[ "$(git rev-parse HEAD)" == "$old" ]] || hold "checkout moved"
git diff --quiet HEAD -- || hold "tracked checkout is dirty"
git merge-base --is-ancestor "$old" "$new" || hold "target does not advance the deployed revision"
git diff --quiet "$old" "$new" -- backend/docker-compose.yml backend/docker-compose.prod.yml backend/Caddyfile backend/sites || hold "infrastructure changes need a separate reviewed rollout"

cd backend
compose=(docker compose --env-file "$root/backend/.env" -f "$root/backend/docker-compose.yml" -f "$root/backend/docker-compose.prod.yml")
domain=$(grep -E '^DOMAIN=' .env | tail -1 | cut -d= -f2-)
[[ "$domain" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]] || hold "invalid public smoke-test domain"
scratch=$(mktemp -d)
backup_tmp=""
trap 'rm -rf "$scratch"; if [ -n "$backup_tmp" ]; then rm -f "$backup_tmp"; fi' EXIT
schema() {
  "${compose[@]}" exec -T postgres psql -U quantara -d quantara -XAt -v ON_ERROR_STOP=1 \
    -c 'SELECT version_num FROM alembic_version ORDER BY version_num'
}
app_ok() {
  [[ "$(docker inspect -f '{{.State.Health.Status}}' quantara-backend)" == healthy ]] &&
    curl -fsS -m 8 "https://$domain/" | grep -qi '<html' &&
    [[ "$(curl -sS -m 8 -o /dev/null -w '%{http_code}' "https://$domain/api/v1/watchlist/")" == 401 ]]
}
wait_app() {
  for _ in $(seq 1 36); do
    app_ok && return 0
    sleep 5
  done
  return 1
}
demand_image() {
  [[ "$(docker inspect -f '{{.Image}}' "$1")" == "$(docker image inspect -f '{{.Id}}' "$2")" ]]
}
# Snapshot only healthy images and pin the actual IDs, never mutable compose build names.
app_ok || hold "current frontend/API pair is not healthy; no known-good rollback"
before=$(schema) || hold "cannot verify live schema revision"
[[ "$before" =~ ^[a-zA-Z0-9_]+$ ]] || hold "expected exactly one deployed schema head"
for service in backend frontend; do
  image=$(docker inspect -f '{{.Image}}' "quantara-$service")
  docker tag "$image" "quantara-rollback-$service:$old"
done
for service in backend frontend; do
  demand_image "quantara-$service" "quantara-rollback-$service:$old" || hold "running image moved"
done

# Archive exact tracked files; no secrets, local edits, or untracked files in candidate build contexts.
mkdir "$scratch/tree"
# From the root (in backend/ it packs only backend/), with umask 022: under 077 the files land 0600 in the image,
# unreadable to its non-root user
(umask 022; git -C "$root" archive "$new" | tar -xf - -C "$scratch/tree")
cat > "$scratch/build.yml" <<BUILD
services:
  backend:
    image: quantara-release-backend:$new
    build: "$scratch/tree/backend"
  frontend:
    image: quantara-release-frontend:$new
    build:
      context: "$scratch/tree/frontend"
      args:
        VITE_API_BASE_URL: /api/v1
        PUBLIC_SITE_URL: https://$domain
BUILD
# Build from inside the scratch dir: Compose's bake builder refuses contexts outside the working directory
(cd "$scratch" && docker compose -f build.yml build backend frontend) || hold "candidate build failed"
backend="quantara-release-backend:$new"
frontend="quantara-release-frontend:$new"
docker run --rm --network none --entrypoint sh "$backend" -ec \
  'test "$(id -u)" -ne 0
    SECRET_KEY=preflight-only-value-00000000000000 OPENAI_API_KEY=not-used
    export SECRET_KEY OPENAI_API_KEY
    export DATABASE_URL=postgresql+asyncpg://unused:unused@127.0.0.1:1/unused REDIS_URL=redis://127.0.0.1:1/0
    exec /app/.venv/bin/python -c "from app.main import app; assert any(r.path == \"/health\" for r in app.routes)"' || hold "backend image runtime smoke failed"
docker run --rm --network none --entrypoint sh "$frontend" -ec \
  'nginx -t && test -s /usr/share/nginx/html/index.html && grep -q "user  nginx;" /etc/nginx/nginx.conf && grep -Fq "/api/v1" /usr/share/nginx/html/assets/*.js' ||
  hold "frontend runtime or same-origin build contract failed"
candidate=$(docker run --rm --network none --entrypoint /app/.venv/bin/alembic "$backend" heads) ||
  hold "candidate schema head check failed"
[[ "$candidate" == "$before (head)" ]] || hold "schema-changing release requires separate reviewed migration"

mkdir -p backups
backup="backups/quantara-$(date -u +%Y%m%d-%H%M%S)-${old:0:7}-predeploy.dump"
backup_tmp=$(mktemp "backups/.predeploy.XXXXXX.partial")
"${compose[@]}" exec -T postgres pg_dump -Fc -U quantara quantara > "$backup_tmp" || hold "backup failed"
test -s "$backup_tmp" || hold "backup empty"
"${compose[@]}" exec -T postgres pg_restore --list < "$backup_tmp" >/dev/null || hold "backup is unreadable"
mv "$backup_tmp" "$backup"
backup_tmp=""
[[ "$(schema)" == "$before" ]] || hold "schema moved during preflight"
app_ok || hold "known-good release became unhealthy"
for service in backend frontend; do
  demand_image "quantara-$service" "quantara-rollback-$service:$old" || hold "running image moved"
done

apply_pair() {
  cat > "$scratch/override.yml" <<OVERRIDE
services:
  backend:
    image: quantara-$1-backend:$2
  frontend:
    image: quantara-$1-frontend:$2
OVERRIDE
  "${compose[@]}" -f "$scratch/override.yml" up -d --force-recreate --no-deps --no-build --pull never backend frontend
}
[[ "$(git rev-parse HEAD)" == "$old" ]] && git diff --quiet HEAD -- || hold "checkout changed during preflight"
if apply_pair release "$new" && wait_app &&
  demand_image quantara-backend "$backend" && demand_image quantara-frontend "$frontend" &&
  [[ "$(schema)" == "$before" ]] && git checkout --quiet --detach "$new"; then
  printf 'Healthy release %s; backup %s\n' "$new" "$backup"
  exit 0
fi

printf 'Replacement failed; evaluating exact-image rollback\n' >&2
[[ "$(schema)" == "$before" ]] || hold "schema compatibility unverified: no automatic rollback or restore"
if apply_pair rollback "$old" && wait_app &&
  demand_image quantara-backend "quantara-rollback-backend:$old" &&
  demand_image quantara-frontend "quantara-rollback-frontend:$old"; then
  hold "old image pair restored and healthy"
fi
hold "rollback attempted but did not verify healthy; operator intervention required"

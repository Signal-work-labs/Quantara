#!/usr/bin/env bash
# Scan a freshly-built ARM64 candidate image without giving the scanner Docker's socket.
set -euo pipefail

if [[ $# != 1 || ( "$1" != backend && "$1" != frontend ) ]]; then
  echo "Usage: $0 backend|frontend" >&2
  exit 2
fi
cd "$(git rev-parse --show-toplevel)"
service="$1"
scan_dir=$(mktemp -d)
trap 'rm -rf -- "$scan_dir"' EXIT
image="quantara-ci:${service}"
scanner="quantara-ci:trivy"
if [[ "$service" == frontend ]]; then
  docker build --pull --platform linux/arm64 --build-arg VITE_API_BASE_URL=/api/v1 --tag "$image" frontend
else
  docker build --pull --platform linux/arm64 --tag "$image" backend
fi
docker image save --output "$scan_dir/image.tar" "$image"
docker build --pull --tag "$scanner" .github/security
docker run --rm --cap-drop=ALL --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" --env HOME=/tmp \
  --mount "type=bind,source=$scan_dir,target=/input,readonly" \
  "$scanner" image --cache-dir /tmp/trivy-cache --input /input/image.tar --scanners vuln \
  --severity HIGH,CRITICAL --exit-code 1 --exit-on-eol 1 --timeout 10m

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
  # Exercise the actual image, musl-native packages and non-root uv startup
  # without access to the network, real credentials, or persistent services.
  docker run --rm -i --network none --entrypoint sh \
    --env SECRET_KEY=preflight-only-value-00000000000000 \
    --env OPENAI_API_KEY=not-used \
    --env DATABASE_URL=postgresql+asyncpg://unused:unused@127.0.0.1:1/unused \
    --env REDIS_URL=redis://127.0.0.1:1/0 --env ENABLE_BACKGROUND_TASKS=false \
    "$image" -ec 'curl --version >/dev/null; exec uv run --no-sync python -' <<'PYTHON'
import asyncio
import os
import sqlite3
from pathlib import Path
from zoneinfo import ZoneInfo

import asyncpg
import bcrypt
import curl_cffi
import httpx
import numpy as np
import pandas as pd
import tiktoken
from lxml import etree

from app.main import app

assert (os.getuid(), os.getgid()) == (10001, 10001)
assert Path.home() == Path("/home/quantara") and Path.home().is_dir()
assert int(np.array([1, 2, 3]).sum()) == 6
assert int(pd.Series([1, 2, 3]).sum()) == 6
assert etree.fromstring(b"<quantara/>").tag == "quantara"
assert asyncpg.__version__
assert tiktoken.__file__
handle = curl_cffi.Curl()
handle.close()
assert bcrypt.checkpw(b"synthetic", bcrypt.hashpw(b"synthetic", bcrypt.gensalt(rounds=4)))
assert ZoneInfo("Asia/Kolkata").key == "Asia/Kolkata"
with sqlite3.connect(":memory:") as conn:
    assert conn.execute("select 42").fetchone() == (42,)

async def health():
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://localhost"
    ) as client:
        result = await client.get("/health")
        assert result.status_code == 200 and result.json()["status"] == "healthy"

asyncio.run(health())
print("ARM64 candidate native libraries, UID/GID and in-process health passed")
PYTHON
fi
docker image save --output "$scan_dir/image.tar" "$image"
docker build --pull --tag "$scanner" .github/security
docker run --rm --cap-drop=ALL --security-opt no-new-privileges \
  --user "$(id -u):$(id -g)" --env HOME=/tmp \
  --mount "type=bind,source=$scan_dir,target=/input,readonly" \
  "$scanner" image --cache-dir /tmp/trivy-cache --input /input/image.tar --scanners vuln \
  --severity HIGH,CRITICAL --exit-code 1 --exit-on-eol 1 --timeout 10m

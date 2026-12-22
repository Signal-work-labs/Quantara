#!/usr/bin/env python3
"""Fail-closed interpretation of GitHub check runs for a deployment candidate."""

import json
import re
import sys

REQUIRED = frozenset({"backend", "frontend", "backend-dependencies", "frontend-dependencies", "secrets"})
SHA = re.compile(r"[0-9a-f]{40}")


REPOSITORY_ID = 1159879100
REPOSITORY_NAMES = frozenset({"de-ansh/quantara", "signal-work-labs/quantara"})


def repository_identity(payload: object) -> str:
    """Return GitHub's canonical name only for Quantara's fixed repository ID and approved owners."""
    if not isinstance(payload, dict) or payload.get("id") != REPOSITORY_ID:
        return ""
    full_name = payload.get("full_name")
    return full_name if isinstance(full_name, str) and full_name.lower() in REPOSITORY_NAMES else ""


def merged_pr_head(payload: object, commit: str, repository: str, branch: str) -> str:
    """Use only a PR merged into this repo/branch as precisely this commit."""
    if repository.lower() not in REPOSITORY_NAMES or not SHA.fullmatch(commit) or not isinstance(payload, list):
        return ""
    heads = set()
    for pr in payload:
        if not isinstance(pr, dict):
            continue
        base, head_info = pr.get("base"), pr.get("head")
        if not isinstance(base, dict) or not isinstance(head_info, dict):
            continue
        head = head_info.get("sha")
        if (
            pr.get("merged_at")
            and pr.get("merge_commit_sha") == commit
            and base.get("ref") == branch
            and repository_identity(base.get("repo"))
            and isinstance(head, str)
            and SHA.fullmatch(head)
        ):
            heads.add(head)
    return heads.pop() if len(heads) == 1 else ""


def check_status(payload: object, commit: str) -> str:
    """Use the newest run of every expected job. No results never means success."""
    if not isinstance(payload, dict) or not SHA.fullmatch(commit):
        return "pending"
    runs = payload.get("check_runs")
    if not isinstance(runs, list) or payload.get("total_count") != len(runs):
        return "pending"

    latest: dict[str, dict] = {}
    for run in runs:
        if not isinstance(run, dict):
            return "pending"
        name = run.get("name")
        if (
            name not in REQUIRED
            or run.get("head_sha") != commit
            or (run.get("app") or {}).get("slug") != "github-actions"
            or not isinstance(run.get("id"), int)
        ):
            continue
        if name not in latest or run["id"] > latest[name]["id"]:
            latest[name] = run

    if REQUIRED != latest.keys() or any(r.get("status") != "completed" for r in latest.values()):
        return "pending"
    if any(r.get("conclusion") != "success" for r in latest.values()):
        return "failed"
    return "ok"


if __name__ == "__main__":
    mode, *params = sys.argv[1:]
    if mode == "repository" and not params:
        repository = repository_identity(json.load(sys.stdin))
        if not repository:
            raise SystemExit("GitHub repository identity could not be verified")
        print(repository)
        raise SystemExit(0)
    commit, *args = params
    if mode == "pr-head" and len(args) == 2:
        print(merged_pr_head(json.load(sys.stdin), commit, *args))
    elif mode == "checks" and not args:
        print(check_status(json.load(sys.stdin), commit))
    else:
        raise SystemExit("Invalid deploy CI check arguments")

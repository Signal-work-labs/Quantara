"""Check the release gate against synthetic GitHub API responses."""

from deploy.check_ci import (
    REPOSITORY_ID,
    REQUIRED,
    check_status,
    merged_pr_head,
    repository_identity,
)

COMMIT = "a" * 40
OTHER_COMMIT = "b" * 40
REPO = "de-ansh/Quantara"


def check(name, *, job_id=1, status="completed", conclusion="success", commit=COMMIT, app="github-actions"):
    return {
        "name": name,
        "id": job_id,
        "status": status,
        "conclusion": conclusion,
        "head_sha": commit,
        "app": {"slug": app},
    }


def payload(runs):
    return {"total_count": len(runs), "check_runs": runs}


def test_empty_incomplete_or_partial_list_cannot_pass():
    assert check_status({}, COMMIT) == "pending"
    assert check_status(payload([]), COMMIT) == "pending"
    assert check_status(payload([check("backend")]), COMMIT) == "pending"
    complete = [check(name) for name in REQUIRED]
    assert check_status({**payload(complete), "total_count": 101}, COMMIT) == "pending"


def test_all_expected_checks_must_succeed():
    complete = [check(name) for name in REQUIRED]
    assert check_status(payload(complete), COMMIT) == "ok"
    skipped = [*complete, check("secrets", conclusion="skipped", job_id=2)]
    assert check_status(payload(skipped), COMMIT) == "failed"
    rerunning = [*complete, check("secrets", status="queued", job_id=2)]
    assert check_status(payload(rerunning), COMMIT) == "pending"


def test_checks_must_be_on_candidate_and_from_github_actions():
    others = [check(name) for name in REQUIRED if name != "secrets"]
    assert check_status(payload([*others, check("secrets", commit=OTHER_COMMIT)]), COMMIT) == "pending"
    assert check_status(payload([*others, check("secrets", app="unused-other-app")]), COMMIT) == "pending"


def test_pr_head_selected_only_for_exact_merge_and_destination():
    pr = {
        "merged_at": "2026-12-17T08:04:08Z",
        "merge_commit_sha": COMMIT,
        "base": {"ref": "main", "repo": {"full_name": REPO, "id": REPOSITORY_ID}},
        "head": {"sha": OTHER_COMMIT},
    }
    assert merged_pr_head([pr], COMMIT, REPO, "main") == OTHER_COMMIT
    assert merged_pr_head([{**pr, "merged_at": None}], COMMIT, REPO, "main") == ""
    assert merged_pr_head([pr], OTHER_COMMIT, REPO, "main") == ""
    assert merged_pr_head([pr], COMMIT, "example/other", "main") == ""
    assert merged_pr_head([pr], COMMIT, REPO, "test") == ""

def test_canonical_name_requires_fixed_repository_id_and_approved_owner():
    destination = "Signal-work-labs/Quantara"
    assert repository_identity({"id": REPOSITORY_ID, "full_name": REPO}) == REPO
    assert repository_identity({"id": REPOSITORY_ID, "full_name": destination}) == destination
    assert repository_identity({"id": REPOSITORY_ID + 1, "full_name": destination}) == ""
    assert repository_identity({"id": REPOSITORY_ID, "full_name": "other/Quantara"}) == ""
    assert repository_identity({"id": str(REPOSITORY_ID), "full_name": destination}) == ""
    assert repository_identity({}) == ""


def test_pretransfer_merge_metadata_works_only_for_the_same_repository():
    destination = "Signal-work-labs/Quantara"
    details = {"merged_at": "2026-12-17T08:04:08Z", "merge_commit_sha": COMMIT, "head": {"sha": OTHER_COMMIT}}
    for slug in (REPO, destination):
        base = {"ref": "main", "repo": {"id": REPOSITORY_ID, "full_name": slug}}
        assert merged_pr_head([{**details, "base": base}], COMMIT, destination, "main") == OTHER_COMMIT
        base["repo"]["id"] = REPOSITORY_ID + 1
        assert merged_pr_head([{**details, "base": base}], COMMIT, destination, "main") == ""

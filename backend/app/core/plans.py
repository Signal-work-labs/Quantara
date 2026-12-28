"""Feature flags by plan: what each plan unlocks. Change a feature's plan here, and nowhere else."""

from fastapi import HTTPException, status

PLANS: dict[str, frozenset[str]] = {
    "free": frozenset(),
    "premium": frozenset({"kosh", "mcp", "email_alerts"}),  # Kosh chat, MCP/API tokens, email alerts and digests
}
PREMIUM_ONLY = "This is a premium feature. Ask the person who invited you to upgrade your account."


def plan_features(plan: str | None) -> frozenset[str]:
    return PLANS.get(plan or "free", frozenset())


def require_feature(user: dict, feature: str) -> None:
    if feature not in user["features"]:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=PREMIUM_ONLY)

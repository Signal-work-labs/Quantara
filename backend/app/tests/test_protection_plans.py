"""Plan options, insurer ranking, family plan, calculators and catalogue give exactly ShieldIQ's output.
fixtures/protection_shieldiq_plans.json is ShieldIQ's own output for the eight households in protection_shieldiq.json.
The health-insurer ranking deliberately differs (ShieldIQ scored claims paid and rejected, the same claims twice); it
is pinned by hand-worked scores below instead."""

import json
from pathlib import Path

import pytest

from app.services import protection_plans as plans
from app.services.protection import (
    ProtectionProfile,
    build_strategy,
    calculate_hlv,
    income_to_replace,
    plan_health_cover,
)
from app.tests.test_protection import CASES, same, snake

GOLDEN = snake(json.loads((Path(__file__).parent / "fixtures" / "protection_shieldiq_plans.json").read_text()))


@pytest.mark.parametrize("name", sorted(CASES))
def test_options_ranking_and_family_match_shieldiq(name):
    profile = ProtectionProfile(**snake(CASES[name]["profile"]))
    s = build_strategy(profile)
    want = GOLDEN["households"][name]
    same(plans.options_for(profile, s), want["options"], "options")
    ranking = plans.rank_insurers(profile, s)
    same(ranking["life"], want["ranking"]["life"], "life ranking")
    same(ranking["adjustments"], want["ranking"]["adjustments"], "adjustments")
    same(plans.plan_family(profile, s), want["family"], "family")


def test_catalogue_and_compare_match_shieldiq():
    same(plans.catalog(), GOLDEN["catalog"], "catalog")
    same(plans.compare(["TL-BASIC", "HL-COMPREHENSIVE", "ci-rider"]), GOLDEN["compare"], "compare")


def test_calculators_match_shieldiq():
    for case in GOLDEN["hlv"]:
        i = case["input"]
        got = calculate_hlv(i["income"], i["years"], i["inflation"], i.get("existing_cover", 0),
                            income_to_replace(i["income"], i.get("spouse_income", 0), i.get("monthly_expenses", 0) * 12))
        same(got, case["result"], "hlv")
    for case in GOLDEN["risk"]:
        same(plans.simulate_risk(**case["input"]), case["result"], f"risk {case['input']['scenario']}")
    for case in GOLDEN["health"]:
        i = case["input"]
        same(plan_health_cover(i["adults"], i["children"], i["city_tier"], i["existing_cover"], i["risks"], i["eldest_age"], i["employer_cover"]),
             case["result"], "health")


@pytest.mark.asyncio
async def test_plan_family_catalogue_calculator_and_snapshot_endpoints(client):
    base = "/api/v1/protection"
    for path in ("/options", "/family", "/catalog", "/snapshots"):
        assert (await client.get(base + path)).status_code in (401, 403)
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    h = {"Authorization": f"Bearer {login.json()['access_token']}"}

    assert (await client.get(base + "/options", headers=h)).status_code == 409  # nothing saved yet
    assert (await client.post(base + "/snapshots", headers=h, json={"name": "x"})).status_code == 409
    name = "family_one_income_home_loan"
    await client.put(base, headers=h, json=snake(CASES[name]["profile"]))

    options = (await client.get(base + "/options", headers=h)).json()
    assert [t["recommended_id"] for t in options["types"]] == [t["recommended_id"] for t in GOLDEN["households"][name]["options"]]
    assert options["insurers"]["life"][0]["insurer"] == GOLDEN["households"][name]["ranking"]["life"][0]["insurer"]
    assert options["insurers"]["source"]["publisher"] == "IRDAI" and len(options["insurers"]["general_health"]) == 14
    family = (await client.get(base + "/family", headers=h)).json()
    assert family["total_annual_premium"] == GOLDEN["households"][name]["family"]["total_annual_premium"]

    assert len((await client.get(base + "/catalog", headers=h)).json()) == 16
    assert (await client.get(base + "/catalog/tl-basic", headers=h)).json()["title"] == "Pure Level Term"
    assert (await client.get(base + "/catalog/nope", headers=h)).status_code == 404
    assert (await client.post(base + "/compare", headers=h, json={"ids": ["TL-BASIC", "TL-ROP"]})).json()["compared_count"] == 2

    life = (await client.post(base + "/calculators/life", headers=h, json={"income": 1800000, "years": 28, "inflation": 6})).json()
    assert life == pytest.approx(GOLDEN["hlv"][0]["result"])
    risk = GOLDEN["risk"][1]
    assert (await client.post(base + "/calculators/risk", headers=h, json=risk["input"])).json()["shortfall_amount"] == risk["result"]["shortfall_amount"]
    assert (await client.post(base + "/calculators/health", headers=h, json={"adults": 0, "children": 0, "city_tier": "Tier 1 (Metro)"})).status_code == 422

    snap = (await client.post(base + "/snapshots", headers=h, json={"name": "Before buying term"})).json()
    assert snap["score"] == snake(CASES[name]["result"])["score"] and snap["name"] == "Before buying term"
    assert [x["id"] for x in (await client.get(base + "/snapshots", headers=h)).json()] == [snap["id"]]
    assert (await client.delete(f"{base}/snapshots/{snap['id']}", headers=h)).status_code == 204
    assert (await client.delete(f"{base}/snapshots/{snap['id']}", headers=h)).status_code == 404


def test_health_insurers_scored_once_per_claim_outcome():
    """Worked by hand from the IRDAI records: rejected (weight 35, 15%->3%), still open (15, 10%->1%),
    complaints (25, 60->15 per 10,000 policies), solvency (15, 1.5->2.0)."""
    s = build_strategy(profile := ProtectionProfile(**snake(CASES["single_no_dependents"]["profile"])))
    ranking = plans.rank_insurers(profile, s)
    assert ranking["adjustments"] == []
    assert [m["id"] for m in ranking["measures"]["health"]] == ["claimsRejected", "claimsOpen", "complaints", "solvency"]
    got = {r["insurer"]: r["score"] for r in ranking["health"]}
    # Aditya Birla: rejected 4.07% -> 0.911, open 1.63% -> 0.930, complaints 52.8 -> 0.160, solvency 1.84 -> 0.68,
    # so (31.9 + 14.0 + 4.0 + 10.2) out of 90 = 66.7
    rec = {r["insurer"]: r for r in plans.data()["health"]}["Aditya Birla Health"]
    clamp = lambda v, lo, hi: min(1, max(0, (v - lo) / (hi - lo)))  # noqa: E731
    t = rec["three_year"]
    want = (35 * clamp(t["repudiated_pct"], 15, 3) + 15 * clamp(100 - t["paid_pct"] - t["repudiated_pct"], 10, 1)
            + 25 * clamp(t["complaints_per10k_policies"], 60, 15) + 15 * clamp(rec["solvency_ratio"], 1.5, 2.0))
    assert got["Aditya Birla Health"] == round(want / 90 * 100) == 67
    assert list(got) == ["Niva Bupa", "Aditya Birla Health", "Care Health", "ManipalCigna", "Star Health"]
    assert got == {"Niva Bupa": 75, "Aditya Birla Health": 67, "Care Health": 63, "ManipalCigna": 55, "Star Health": 46}

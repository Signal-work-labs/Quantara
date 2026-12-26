"""Buying the cover: plan options priced for the household, insurers ranked on IRDAI claim records, what each
family member should hold, a "what if" stress test, and the plan-type catalogue.

Ported from ShieldIQ (plans.service.ts, insurer-ranking.ts, family.service.ts, policy.service.ts and
simulateRiskScenario); app/tests/test_protection_plans.py checks every output against ShieldIQ's own. Plan types and
insurer records live in app/data/insurance.json.
"""

import json
import re
from functools import cache
from pathlib import Path
from typing import Any, Literal

from app.services.protection import (
    ASSUMPTIONS,
    STRUCTURE,
    ProtectionProfile,
    build_strategy,
    calculate_hlv,
    health_rate_per_lakh,
    household_of,
    inr,
    is_tobacco,
    jround,
    medical_loading,
    plan_health_cover,
    round_up_to,
    suggested_cover,
    term_rate_per_lakh,
)

HIGH_RISK_JOB = re.compile(r"driver|construction|field|police|army|defen[cs]e|pilot|factory|delivery|mining|electrician|rider", re.I)
TYPE_LABELS = {"term_life": "Term Life", "health": "Health", "critical_illness": "Critical Illness", "personal_accident": "Personal Accident"}


@cache
def data() -> dict[str, Any]:
    out: dict[str, Any] = json.loads((Path(__file__).parent.parent / "data" / "insurance.json").read_text())
    return out


def critical_illness_rate_per_lakh(age: int, tobacco: bool) -> float:
    base = 300 if age < 30 else 500 if age < 40 else 1100 if age < 50 else 2500
    return base * 1.5 if tobacco else base


def personal_accident_rate_per_lakh(high_risk_occupation: bool) -> float:
    return 110 if high_risk_occupation else 60  # driven by occupation risk rather than age


def _high_risk(p: ProtectionProfile) -> bool:
    return bool(HIGH_RISK_JOB.search(p.occupation)) or any(re.search(r"hobb|travel", r, re.I) for r in p.lifestyle_risks)


def _round100(n: float) -> float:
    return jround(n, 100)


def options_for(p: ProtectionProfile, s: dict[str, Any]) -> list[dict[str, Any]]:
    """All four cover types, each with four ways to buy it quoted for this household and one rule-based pick."""
    tobacco, high_risk = is_tobacco(p.lifestyle_risks), _high_risk(p)

    def quote(product: dict[str, Any], cover: float, premium: float, note: str | None = None) -> dict[str, Any]:
        annual = _round100(premium)
        rest = {k: v for k, v in product.items() if k not in ("multiplier", "pricing")}
        return {**rest, "cover": cover, "annual_premium": annual, "monthly_premium": jround(annual / 12), "note": note, "recommended": False}

    def products(kind: str) -> list[dict[str, Any]]:
        return [x for x in data()["products"] if x["type"] == kind]

    def pick(options: list[dict[str, Any]], chosen: str | None) -> None:
        for o in options:
            o["recommended"] = o["id"] == chosen

    # Term life: sized to the gap (a ₹25L minimum shows a meaningful quote when there is no gap)
    term_cover = round_up_to(s["life"]["gap"], 500000) if s["life"]["gap"] > 0 else 2500000
    loading = medical_loading(p)
    term_rate = term_rate_per_lakh(p.age, tobacco) * loading
    term = [quote(x, term_cover, term_cover / 100000 * term_rate * x["multiplier"]) for x in products("term_life")]
    term_pick = s["picks"]["term_id"]  # the strategy's pick, so affordability and options agree
    pick(term, term_pick)

    # Health: each structure closes the same recommended cover differently
    rate = health_rate_per_lakh(p.age, p.city_tier)
    target, base, existing = s["health"]["recommended_cover"], s["health"]["base_policy"], p.existing_health_cover
    gap_cover = max(500000, round_up_to(s["health"]["gap"], 500000))
    health = []
    for x in products("health"):
        if x["pricing"] == "base_topup":
            top_up = max(0, target - base)
            health.append(quote(x, target, base / 100000 * rate + top_up / 100000 * rate * STRUCTURE["super_top_up_share"],
                                f"{inr(base)} base + {inr(top_up)} super top-up" if top_up > 0 else "Your recommended cover fits in the base policy alone"))
        elif x["pricing"] == "topup_only":
            health.append(quote(x, gap_cover, gap_cover / 100000 * rate * STRUCTURE["super_top_up_share"],
                                f"Deductible {inr(existing)} (your current cover)" if existing >= 300000 else "Needs a personal base policy of at least ₹3L first"))
        else:
            health.append(quote(x, target, target / 100000 * rate * x["multiplier"]))
    health_pick = s["picks"]["health_id"]
    health_reason = (
        "Your current health cover meets the recommended amount. These are upgrade options." if health_pick is None
        else f"You already hold {inr(existing)}. A super top-up above it closes the {inr(s['health']['gap'])} gap for the lowest premium." if health_pick == "HL-TOPUP-ONLY"
        else f"A {inr(base)} base policy plus a super top-up reaches {inr(target)} far more cheaply than one large policy." if health_pick == "HL-BASE-TOPUP"
        else "Metro hospital room rents often exceed 1% caps; a no-cap policy avoids proportionate deductions." if health_pick == "HL-COMPREHENSIVE"
        else "A single floater covers your family simply at this cover level.")
    pick(health, health_pick)

    # Critical illness and accident: quote the gap left after cover held; with no gap, the full suggestion
    ci_cover = s["critical_illness"]["gap"] or s["critical_illness"]["recommended"]
    ci_rate = critical_illness_rate_per_lakh(p.age, tobacco) * loading
    ci = [quote(x, ci_cover, ci_cover / 100000 * ci_rate * x["multiplier"]) for x in products("critical_illness")]
    ci_pick = "CI-LUMPSUM" if next(o for o in ci if o["id"] == "CI-LUMPSUM")["annual_premium"] <= p.income * 0.03 else "CI-RIDER"
    pick(ci, ci_pick)
    pa_cover = s["personal_accident"]["gap"] or s["personal_accident"]["recommended"]
    pa_rate = personal_accident_rate_per_lakh(high_risk)
    pa = [quote(x, pa_cover, pa_cover / 100000 * pa_rate * x["multiplier"]) for x in products("personal_accident")]
    pa_pick = "PA-INCOME" if high_risk else "PA-BASIC"
    pick(pa, pa_pick)

    def held(c: dict[str, float]) -> str:
        return "" if c["existing"] == 0 else f"; you hold {inr(c['existing'])}, so quotes cover the {inr(c['gap'])} gap" if c["gap"] > 0 \
            else f"; your {inr(c['existing'])} already meets it, quotes shown for reference"

    employer_ci = "Critical Illness" in p.employer_benefits
    employer_pa = "Accident Cover" in p.employer_benefits
    ph = s["parents_health"]
    return [
        {"type": "term_life", "label": TYPE_LABELS["term_life"], "cover": term_cover,
         "cover_rationale": f"Sized to your {inr(s['life']['gap'])} life cover gap." if s["life"]["gap"] > 0 else "You have no life cover gap; quotes shown for an optional ₹25L buffer.",
         "options": term, "recommended_id": term_pick,
         "recommendation_reason": "Your existing life cover meets your need." if s["life"]["gap"] == 0
         else "Accident and waiver-of-premium riders cost about 15% more and keep your family covered if illness stops you paying premiums. Your budget allows it." if term_pick == "TL-RIDERS"
         else "Plain level term gives the most cover per rupee and keeps you within your premium budget."},
        {"type": "health", "label": TYPE_LABELS["health"], "cover": target,
         "cover_rationale": f"Recommended family cover for {p.city_tier}." + (f" Your parents need their own senior policy of about {inr(ph['recommended_cover'])} on top of this." if ph else ""),
         "options": health, "recommended_id": health_pick, "recommendation_reason": health_reason},
        {"type": "critical_illness", "label": TYPE_LABELS["critical_illness"], "cover": ci_cover,
         "cover_rationale": f"About {ASSUMPTIONS['critical_illness_income_multiple']:g} years of income ({inr(s['critical_illness']['recommended'])}), to cover treatment and time off work"
                            f"{held(s['critical_illness'])}{'. Employer CI ends with your job, so it is not counted' if employer_ci else ''}.",
         "options": ci, "recommended_id": ci_pick,
         "recommendation_reason": "A standalone lump-sum plan covers the widest range of illnesses and stays with you regardless of your term plan, at under 3% of your income."
         if ci_pick == "CI-LUMPSUM" else "Standalone CI would cost over 3% of your income, so a rider on your term plan gives core protection for less."},
        {"type": "personal_accident", "label": TYPE_LABELS["personal_accident"], "cover": pa_cover,
         "cover_rationale": f"About {ASSUMPTIONS['personal_accident_income_multiple']:g} years of income ({inr(s['personal_accident']['recommended'])})"
                            f"{held(s['personal_accident'])}{'. Employer accident cover ends with your job, so it is not counted' if employer_pa else ''}.",
         "options": pa, "recommended_id": pa_pick,
         "recommendation_reason": "Your occupation or lifestyle carries higher accident risk, so weekly income during temporary disability is worth the extra cost."
         if pa_pick == "PA-INCOME" else "Basic accident cover is inexpensive and pays out where term life does not: permanent disability."},
    ]


# ---- Insurers ranked on IRDAI claim and service records. Each measure is scored 0-100 on a fixed scale (0 at worst,
# 100 at best, clamped), so a 0.2-point gap between two strong insurers stays small.
SOLVENCY_FLOOR, SOLVENCY_SAFE = 1.5, 2.0  # IRDAI minimum; past 2.0 spare capital doesn't make claims likelier to be paid
LARGE_COVER = 10000000  # ₹1 Cr: big claims are the ones most often investigated and refused
Measure = tuple[str, float, Any, float, float]  # id, weight, value(record), worst, best


def _offices(adj: list[str]) -> list[Measure]:
    # Outside metros a nearby branch helps with paperwork and claims; in metros every insurer is reachable
    return [("offices", 10, lambda r: r["offices"], 50, 500)] if "smallerCity" in adj else []


def _life_measures(adj: list[str]) -> list[Measure]:
    return [
        ("claimValuePaid", 40 if "largeCover" in adj else 30, lambda r: r["three_year"]["paid_by_amount_pct"], 90, 99),
        ("claimsPaid", 10, lambda r: r["three_year"]["paid_by_number_pct"], 97, 99.5),
        ("paidWithin30Days", 20, lambda r: r["three_year"]["settled_within30_days_pct"], 85, 100),
        ("complaints", 20, lambda r: r["three_year"]["complaints_per10k_policies"], 20, 3),
        ("solvency", 15, lambda r: r["solvency_ratio"], SOLVENCY_FLOOR, SOLVENCY_SAFE),
        *_offices(adj),
    ]


def _open_pct(r: dict[str, Any]) -> float:
    return round(max(0.0, 100 - float(r["three_year"]["paid_pct"]) - float(r["three_year"]["repudiated_pct"])), 2)


def _health_measures(adj: list[str]) -> list[Measure]:
    # Paid, rejected and still-open claims add up to 100%, so "paid" isn't scored too: it would count every
    # rejection twice. Rejections say whether they pay; claims still open at year end say how slowly.
    return [
        # Senior members and people with pre-existing conditions face more rejections
        ("claimsRejected", 45 if "parents" in adj or "conditions" in adj else 35, lambda r: r["three_year"]["repudiated_pct"], 15, 3),
        ("claimsOpen", 15, _open_pct, 10, 1),
        ("complaints", 25, lambda r: r["three_year"]["complaints_per10k_policies"], 60, 15),
        ("solvency", 15, lambda r: r["solvency_ratio"], SOLVENCY_FLOOR, SOLVENCY_SAFE),
        *_offices(adj),
    ]


def _rank(records: list[dict[str, Any]], measures: list[Measure]) -> list[dict[str, Any]]:
    total = sum(m[1] for m in measures)
    out = []
    for r in records:
        parts = [{"id": mid, "value": value(r), "s": min(1, max(0, (value(r) - worst) / (best - worst))), "weight": w}
                 for mid, w, value, worst, best in measures]
        strengths = sorted((x for x in parts if x["s"] >= 0.8), key=lambda x: -x["weight"] * x["s"])[:2]
        weakest = min(parts, key=lambda x: x["s"])
        out.append({**r, "score": jround(sum(x["weight"] * x["s"] for x in parts) / total * 100),
                    "strengths": [{"id": x["id"], "value": x["value"]} for x in strengths],
                    "watch_out": {"id": weakest["id"], "value": weakest["value"]} if weakest["s"] < 0.5 else None})
    out.sort(key=lambda r: (-r["score"], r["insurer"]))
    return [{**r, "rank": i + 1} for i, r in enumerate(out)]


def rank_insurers(p: ProtectionProfile, s: dict[str, Any]) -> dict[str, Any]:
    """Insurers ranked on IRDAI claim and service records, weighted for this household. Same input, same order."""
    adj = [a for a, on in (("largeCover", s["life"]["total_need"] >= LARGE_COVER), ("parents", bool(s["parents_health"])),
                           ("conditions", bool(p.health_conditions)), ("smallerCity", p.city_tier != "Tier 1 (Metro)")) if on]
    life, health = _life_measures(adj), _health_measures(adj)
    def spec(ms: list[Measure]) -> list[dict[str, Any]]:  # the scales, so the page can explain the score
        return [{"id": m, "weight": w, "worst": lo, "best": hi} for m, w, _, lo, hi in ms]
    return {"life": _rank(data()["life"], life), "health": _rank(data()["health"], health), "adjustments": adj,
            "measures": {"life": spec(life), "health": spec(health)}}


# ---- What each person in the household should hold
HOMEMAKER_COVER = {"young_children": 5000000, "otherwise": 2500000}  # insurers commonly allow ₹25-50L
MIN_TERM = 2500000
SENIOR_LOOK_FOR = [
    {"feature": "Co-pay of 20% or less", "why": "Most senior plans have a co-pay; above 20% the family pays too much of each bill."},
    {"feature": "Pre-existing disease wait of 1-2 years", "why": "Parents usually have conditions like BP or diabetes; a 3-year wait leaves them uncovered for those."},
    {"feature": "No disease-wise sub-limits (cataract, knee replacement)", "why": "These are the most common senior surgeries and are often capped far below cost."},
    {"feature": "Room rent: single private room", "why": "Senior hospital stays are longer, so room caps cost more."},
]


def _premium(cover: float, rate: float) -> float:
    return _round100(cover / 100000 * rate)


def _floater_look_for(p: ProtectionProfile, youngest: int | None, spouse_age: int) -> list[dict[str, str]]:
    out = []
    if p.city_tier == "Tier 1 (Metro)":
        out.append({"feature": 'No room-rent cap (or "single private room")', "why": "Metro room rents often exceed a 1%-of-cover cap, and a capped room cuts the whole bill proportionately."})
    if p.health_conditions:
        out.append({"feature": "Pre-existing disease wait of 1-2 years, or a wait-reduction add-on", "why": "Your conditions are only covered after this wait; the standard is up to 3 years."})
    if p.marital_status == "Married" and min(p.age, spouse_age) < 35:
        out.append({"feature": "Maternity and newborn cover, if you plan a child", "why": "Maternity has a 2-4 year wait, so it must be bought well before a pregnancy."})
    if youngest is not None and youngest < 5:
        out.append({"feature": "Newborn and vaccination cover", "why": "Young children claim most often for routine care and infections."})
    out.append({"feature": "Restoration (sum insured refilled after a claim)", "why": "One large claim shouldn't leave the rest of the family uncovered for the year."})
    out.append({"feature": "No co-pay", "why": "A co-pay makes you pay a share of every claim; it is avoidable below 60."})
    return out


def plan_family(p: ProtectionProfile, s: dict[str, Any]) -> dict[str, Any]:
    """What each person in the household should hold, how to buy it, and what it costs."""
    home = household_of(p)
    married = p.marital_status == "Married"
    spouse_age = p.spouse_age or p.age
    loading, tobacco, high_risk = medical_loading(p), is_tobacco(p.lifestyle_risks), _high_risk(p)
    members: list[dict[str, Any]] = [{"id": "you", "role": "you", "age": p.age, "age_assumed": False, "earning": p.income > 0, "not_needed": [], "notes": []}]
    policies: list[dict[str, Any]] = []

    def add(**x: Any) -> None:
        buy = x["cover"] > x["existing"]
        policies.append({**x, "status": "buy" if buy else "covered", "annual_premium": x["annual_premium"] if buy else 0})

    # You: the household strategy already sizes these
    if s["life"]["total_need"] == 0:
        members[0]["not_needed"].append({"type": "term_life", "reason": "Nobody depends on your income and you have no loans, so there is nothing for term cover to replace yet."})
    else:
        add(id="you-term", type="term_life", buy_as="own_policy", covers=["you"], cover=max(s["life"]["total_need"], p.existing_life_cover),
            existing=p.existing_life_cover, annual_premium=s["picks"]["term_premium"], priority="essential", in_strategy=True, look_for=[],
            reason=f"Replaces your income, clears {inr(s['life']['liabilities'])} of loans and funds education if you die.")
    add(id="you-ci", type="critical_illness", buy_as="own_policy", covers=["you"], cover=s["critical_illness"]["recommended"],
        existing=s["critical_illness"]["existing"], annual_premium=_premium(s["critical_illness"]["gap"], critical_illness_rate_per_lakh(p.age, tobacco) * loading),
        priority="recommended", in_strategy=False, look_for=[],
        reason="A lump sum if a serious illness stops you working; health insurance only pays the hospital.")
    add(id="you-pa", type="personal_accident", buy_as="own_policy", covers=["you"], cover=s["personal_accident"]["recommended"],
        existing=s["personal_accident"]["existing"], annual_premium=_premium(s["personal_accident"]["gap"], personal_accident_rate_per_lakh(high_risk)),
        priority="essential" if high_risk else "recommended", in_strategy=False, look_for=[],
        reason="Pays if an accident disables you, which term insurance does not.")

    # Spouse
    if married:
        earning = p.spouse_income > 0
        members.append({"id": "spouse", "role": "spouse", "age": spouse_age, "age_assumed": not p.spouse_age, "earning": earning,
                        "not_needed": [] if earning else [
                            {"type": "critical_illness", "reason": "No income to replace; the family health policy pays their treatment."},
                            {"type": "personal_accident", "reason": "No income to replace. Optional if you want a payout for disability costs."}],
                        "notes": [] if p.spouse_age else ["Age not given, so your age is used. Add it in your profile for accurate premiums."]})
        young_children = any(a is None or a < 18 for a in home["children"])
        if earning:
            hlv = calculate_hlv(p.spouse_income, max(1, int(ASSUMPTIONS["retirement_age"]) - spouse_age), ASSUMPTIONS["salary_growth"],
                                annual_contribution=p.spouse_income * ASSUMPTIONS["income_contribution_share"])["recommended_cover"]
            cover = max(MIN_TERM, round_up_to(hlv, 500000))
            add(id="spouse-term", type="term_life", buy_as="own_policy", covers=["spouse"], cover=cover, existing=0,
                annual_premium=_premium(cover, term_rate_per_lakh(spouse_age, False)),
                priority="essential" if home["count"] > 0 or p.home_loan > 0 else "recommended", in_strategy=False, look_for=[],
                reason=f"Your partner's {inr(p.spouse_income)} a year supports the household; this replaces it until 60. Their income is not counted in your own cover.")
            ci = suggested_cover("critical_illness", p.spouse_income)
            add(id="spouse-ci", type="critical_illness", buy_as="own_policy", covers=["spouse"], cover=ci, existing=0,
                annual_premium=_premium(ci, critical_illness_rate_per_lakh(spouse_age, False)), priority="recommended", in_strategy=False,
                look_for=[], reason="Replaces their income if a serious illness stops them working.")
            pa = suggested_cover("personal_accident", p.spouse_income)
            add(id="spouse-pa", type="personal_accident", buy_as="own_policy", covers=["spouse"], cover=pa, existing=0,
                annual_premium=_premium(pa, personal_accident_rate_per_lakh(False)), priority="optional", in_strategy=False,
                look_for=[], reason="Pays if an accident disables them.")
        else:
            cover = min(HOMEMAKER_COVER["young_children" if young_children else "otherwise"], max(MIN_TERM, round_up_to(s["life"]["total_need"] / 2, 500000)))
            add(id="spouse-term", type="term_life", buy_as="own_policy", covers=["spouse"], cover=cover, existing=0,
                annual_premium=_premium(cover, term_rate_per_lakh(spouse_age, False)), priority="recommended" if young_children else "optional",
                in_strategy=False, look_for=[],
                reason="Childcare and running the home would cost money to replace if your partner died. Insurers offer homemaker cover, often up to half your own cover."
                if young_children else "Optional: without young children, a homemaker's cover mainly pays final costs and gives you time to adjust.")

    # Children and siblings
    for i, age in enumerate(home["children"]):
        notes = []
        if age is not None and age < 1:
            notes.append("Add them to the family policy within the window your plan allows (day 1 with newborn cover, otherwise from 91 days).")
        if age is not None and 18 <= age < 25:
            notes.append("Most family policies cover children only until 25; plan their own policy before then.")
        members.append({"id": f"child-{i + 1}", "role": "child", "age": age, "age_assumed": False, "earning": False, "notes": notes,
                        "not_needed": [{"type": "term_life", "reason": "Children have no income to replace; their education is funded inside your own term cover."}]})
    for i, age in enumerate(home["siblings"]):
        members.append({"id": f"sibling-{i + 1}", "role": "sibling", "age": age, "age_assumed": False, "earning": False,
                        "not_needed": [{"type": "term_life", "reason": "No income to replace; their education is funded inside your own term cover."}],
                        "notes": ["Most family floaters don't accept siblings, so they need their own policy."]})

    # Health: one floater for you, your spouse and children under 25 (the strategy's own figures)
    floater = ["you", *(["spouse"] if married else []), *[m["id"] for m in members if m["role"] == "child" and (m["age"] is None or m["age"] < 25)]]
    ages = sorted(a for a in home["children"] if a is not None)
    picks, health = s["picks"], s["health"]
    add(id="family-health", type="health", buy_as="family_floater" if len(floater) > 1 else "own_policy", covers=floater,
        cover=max(health["recommended_cover"], p.existing_health_cover), existing=p.existing_health_cover, annual_premium=picks["health_premium"],
        priority="essential", in_strategy=True, look_for=_floater_look_for(p, ages[0] if ages else None, spouse_age),
        reason=(f"One shared policy for {len(floater)} people is cheaper than separate ones; sized for a {len(floater)}-member family in your city."
                if len(floater) > 1 else "Hospital bills in your city, sized for one person.")
        + (f" The premium is for the cheapest route: a {inr(health['gap'])} super top-up above the {inr(p.existing_health_cover)} you already hold."
           if picks["health_id"] == "HL-TOPUP-ONLY"
           else f" The premium assumes a {inr(health['base_policy'])} base policy plus a super top-up, cheaper than one large policy."
           if picks["health_id"] == "HL-BASE-TOPUP" else ""))

    # Children over 25 and siblings: individual health policies at their own age
    metro = p.city_tier == "Tier 1 (Metro)"
    for m in [x for x in members if (x["role"] == "child" and x["age"] is not None and x["age"] >= 25) or x["role"] == "sibling"]:
        age = m["age"] if m["age"] is not None else 25
        cover = plan_health_cover(1, 0, p.city_tier, 0, [], age)["recommended_cover"]
        add(id=f"{m['id']}-health", type="health", buy_as="own_policy", covers=[m["id"]], cover=cover, existing=0,
            annual_premium=_premium(cover, health_rate_per_lakh(age, p.city_tier)), priority="essential", in_strategy=False,
            look_for=[*([{"feature": "No room-rent cap", "why": "Metro room rents often exceed capped amounts."}] if metro else []),
                      {"feature": "No co-pay", "why": "Avoidable for younger members."}],
            reason="Over 25, so no longer on the family policy." if m["role"] == "child" else "Not eligible for your family policy with most insurers.")

    # Parents: the strategy's senior policy, with the shared-vs-separate trade-off spelled out
    for i, age in enumerate(home["parents"]):
        members.append({"id": f"parent-{i + 1}", "role": "parent", "age": age, "age_assumed": False, "earning": False, "notes": [],
                        "not_needed": [{"type": "term_life", "reason": "Term cover is for replacing an earner's income; at their age it is also very costly."}]})
    if s["parents_health"]:
        ph = s["parents_health"]
        parent_ids = [m["id"] for m in members if m["role"] == "parent"]
        look_for = list(SENIOR_LOOK_FOR)
        if len(parent_ids) > 1:
            each = plan_health_cover(1, 0, p.city_tier, 0, [], ph["eldest_age"])["recommended_cover"]
            look_for.insert(0, {
                "feature": f"Two individual policies of about {inr(each)} each" if ph["eldest_age"] >= 70 else "One senior floater for both, or individual policies",
                "why": "Over 70, one parent's large claim can use up a shared policy and leave the other uncovered." if ph["eldest_age"] >= 70
                else f"A shared policy is cheaper; individual ones (about {inr(each)} each) stop one parent's claim using up the other's cover."})
        add(id="parents-health", type="health", buy_as="senior_policy", covers=parent_ids, cover=max(ph["recommended_cover"], ph["existing"]),
            existing=ph["existing"], annual_premium=ph["estimated_annual_premium"], priority="essential", in_strategy=True, look_for=look_for,
            reason=f"A separate senior policy, sized for {'a parent' if len(parent_ids) == 1 else f'{len(parent_ids)} parents'} up to age {ph['eldest_age']}; "
                   "parents can't stay on most family policies and their claims would use up yours. Premiums for parents qualify for a higher tax deduction (Section 80D).")

    to_buy = [x for x in policies if x["status"] == "buy"]
    total = sum(x["annual_premium"] for x in to_buy)
    income = p.income + p.spouse_income
    return {"members": members, "policies": policies, "total_annual_premium": total,
            "additional_annual_premium": sum(x["annual_premium"] for x in to_buy if not x["in_strategy"]),
            "share_of_household_income": jround(total / income * 1000) / 10 if income > 0 else 0}


def simulate_risk(scenario: Literal["death", "illness", "disability"], cost: float, years: int, inflation: float,
                  existing_cover: float = 0, age: int = 35, income: float = 0, monthly_expenses: float = 0) -> dict[str, Any]:
    """Stress test: an event's total cost, how much existing cover absorbs, and how long the payout keeps the household going."""
    medical = (inflation + ASSUMPTIONS["medical_inflation_premium"]) / 100
    treatment = cost if scenario == "death" else sum(cost / years * (1 + medical) ** t for t in range(years))  # inflates through recovery
    treatment = jround(treatment)
    # Income lost: all of it for death or disability over the working life left, half during an illness's recovery
    left = max(0, int(ASSUMPTIONS["retirement_age"]) - age)
    lost_years = min(years, left) if scenario == "illness" else left
    share = 0.5 if scenario == "illness" else 1 if scenario == "disability" else ASSUMPTIONS["income_contribution_share"]
    earning_loss = jround(calculate_hlv(income, max(1, lost_years), inflation, annual_contribution=income * share)["capital_requirement"]) if income > 0 else 0
    impact = treatment + earning_loss
    shortfall = max(0, impact - existing_cover)
    adequacy = jround(min(1, existing_cover / impact) * 100) if impact > 0 else 100
    # Health insurance only pays hospital bills, so in an illness nothing is left over for living costs
    leftover = 0 if scenario == "illness" else max(0, existing_cover - treatment)
    years_funded = jround(leftover / (monthly_expenses * 12) * 10) / 10 if monthly_expenses > 0 else 0
    severity = "LOW" if adequacy >= 90 else "MEDIUM" if adequacy >= 60 else "HIGH" if adequacy >= 30 else "CRITICAL"
    recommendation = (
        "Existing cover absorbs this scenario. Review annually and after major life events." if shortfall == 0
        else f"Add critical illness cover of about {inr(shortfall)} or a super top-up health policy to close the treatment and income gap." if scenario == "illness"
        else f"Add a permanent disability rider or income-protection cover of about {inr(shortfall)}." if scenario == "disability"
        else f"Increase pure term life cover by about {inr(shortfall)}.")
    return {"depletion_age": jround(age + years_funded), "years_funded": years_funded, "shortfall_amount": shortfall,
            "treatment_cost_total": treatment, "earning_capacity_loss": earning_loss, "total_financial_impact": impact,
            "adequacy_index": adequacy, "risk_severity": severity, "recommendation": recommendation}


# ---- The plan-type catalogue, priced for a reference household (signed-in users get their own prices from options_for)
CATEGORY = {"term_life": "Life", "health": "Health", "critical_illness": "Critical Illness", "personal_accident": "Personal Accident"}
REFERENCE_PROFILE = ProtectionProfile(age=35, income=2000000, dependents=2, marital_status="Married", occupation="Salaried professional",
                                      city_tier="Tier 1 (Metro)", home_loan=3000000, monthly_expenses=70000)


@cache
def catalog() -> list[dict[str, Any]]:
    quoted = {o["id"]: o for t in options_for(REFERENCE_PROFILE, build_strategy(REFERENCE_PROFILE)) for o in t["options"]}
    return [{"id": x["id"], "title": x["name"], "provider": x["insurer"], "category": CATEGORY[x["type"]],
             "coverage_amount": quoted[x["id"]]["cover"], "monthly_premium": quoted[x["id"]]["monthly_premium"], "status": "Available",
             "features": x["features"], "exclusions": x["exclusions"], "clarity_score": x["clarity_score"], "structure": x["structure"],
             "waiting_period": x["waiting_period"], "best_for": x["best_for"]} for x in data()["products"]]


def compare(ids: list[str]) -> dict[str, Any]:
    wanted = {i.lower() for i in ids}
    items = [x for x in catalog() if x["id"].lower() in wanted] or catalog()
    best = items[0]
    for x in items:
        if x["clarity_score"] > best["clarity_score"]:
            best = x
    return {"compared_count": len(items), "policies": items,
            "recommendation": f"{best['title']} states its benefits and exclusions most plainly (clarity {best['clarity_score']}/100) of the policies compared."
            if len(items) > 1 else "Select multiple policies for detailed clause comparison."}

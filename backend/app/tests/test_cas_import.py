"""Mutual funds from a CAMS/KFintech consolidated account statement."""

import pytest

from app.core.clock import utcnow
from app.models.mutual_fund import MutualFund
from app.services import cas_import
from app.services.cas_import import CasError, holdings

# casparser's dict output, trimmed to what the import reads (names made up)
CAS = {"folios": [
    {"folio": "1/1", "amc": "Example AMC", "schemes": [
        {"scheme": "Example Flexi Cap Fund - Direct Growth", "isin": "INF000A01AA1", "close": "100.000",
         "valuation": {"cost": "10000.00", "value": "13000", "nav": "130"}},
        {"scheme": "Example Liquid Fund - Direct Growth", "isin": "INF000A01BB2", "close": "0.000",
         "valuation": {"cost": "0", "value": "0", "nav": "10"}},  # fully redeemed: left out
    ]},
    {"folio": "2/1", "amc": "Example AMC", "schemes": [
        {"scheme": "Example Flexi Cap Fund - Direct Growth", "isin": "INF000A01AA1", "close": "50.000",
         "valuation": {"cost": "8000.00", "value": "6500", "nav": "130"}},  # same fund, second folio
        {"scheme": "Example Gold Fund - Direct Growth", "isin": "INF000A01CC3", "close": "20.000",
         "valuation": {"cost": None, "value": "400", "nav": "20"}},  # a summary statement has no cost
    ]},
]}


def test_holdings_add_up_folios_and_skip_redeemed_schemes():
    rows = {r["isin"]: r for r in holdings(CAS)}
    assert set(rows) == {"INF000A01AA1", "INF000A01CC3"}
    assert rows["INF000A01AA1"]["units"] == 150.0 and rows["INF000A01AA1"]["cost_basis"] == 120.0  # 18,000 / 150
    assert rows["INF000A01CC3"]["cost_basis"] == 0.0


def test_oversized_files_are_refused_before_parsing():
    with pytest.raises(CasError, match="over 10 MB"):
        cas_import.read_cas(b"x" * (cas_import.MAX_BYTES + 1), "pw")


@pytest.mark.asyncio
async def test_cas_endpoint_matches_schemes_and_explains_the_rest(client, db_session, monkeypatch):
    db_session.add(MutualFund(scheme_code=120001, name="Example Flexi Cap Fund - Direct Plan - Growth",
                              isin="INF000A01AA1", nav=130.0, nav_date=utcnow().date()))
    await db_session.commit()
    seen = {}

    def fake_read(data, password):
        seen["password"] = password
        if password == "wrong":
            raise CasError("Wrong password.")
        return CAS

    monkeypatch.setattr(cas_import, "read_cas", fake_read)
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    files = {"file": ("cas.pdf", b"%PDF-1.7 example", "application/pdf")}

    resp = await client.post("/api/v1/portfolio/funds/cas", headers=headers, files=files, data={"password": "ABCDE1234F"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["funds"] == [{"scheme_code": 120001, "name": "Example Flexi Cap Fund - Direct Plan - Growth", "units": 150.0, "cost_basis": 120.0}]
    assert len(body["skipped"]) == 1 and "Example Gold Fund" in body["skipped"][0]
    assert seen["password"] == "ABCDE1234F"

    bad = await client.post("/api/v1/portfolio/funds/cas", headers=headers, files=files, data={"password": "wrong"})
    assert bad.status_code == 422 and bad.json()["detail"] == "Wrong password."


def _tx(day, kind, amount, units, nav, balance):
    return {"date": day, "description": kind.title(), "amount": amount, "units": units, "nav": nav, "balance": balance,
            "type": kind, "dividend_rate": None}


def _scheme(name, isin, kind, transactions, close, nav, opening="0"):
    return {"scheme": name, "advisor": None, "rta_code": "X1", "rta": "CAMS", "type": kind, "isin": isin, "amfi": "100001",
            "nominees": [], "open": opening, "close": close, "close_calculated": close, "transactions": transactions,
            "valuation": {"date": "2026-12-15", "nav": nav, "cost": None, "value": str(float(close) * float(nav))}}


def _detailed(*schemes):
    return {"statement_period": {"from_": "01-Jan-2020", "to": "15-Dec-2026"}, "cas_type": "DETAILED", "file_type": "CAMS",
            "investor_info": {"name": "Example", "email": "example@example.com", "address": "", "mobile": ""}, "parse_warnings": [],
            "folios": [{"folio": "1/1", "amc": "Example AMC", "name": None, "PAN": None, "KYC": None, "PANKYC": None, "schemes": list(schemes)}]}


DETAILED = _detailed(
    _scheme("Example Flexi Cap Fund - Direct Growth", "INF000A01AA1", "EQUITY", [
        _tx("2023-01-10", "PURCHASE", "10000", "100", "100", "100"),
        _tx("2026-03-01", "PURCHASE", "5000", "40", "125", "140"),
        _tx("2026-06-01", "REDEMPTION", "-7500", "-50", "150", "90"),
        _tx("2026-09-01", "REDEMPTION", "-5600", "-40", "140", "50"),  # still from the 2023 lot: first in, first out
    ], "50", "160"),
    _scheme("Example Bond Fund - Direct Growth", "INF000A01BB2", "DEBT", [
        _tx("2024-01-10", "PURCHASE", "10000", "1000", "10", "1000"),
        _tx("2026-07-01", "REDEMPTION", "-6000", "-500", "12", "500"),  # bought after March 2023: short-term however long held
    ], "500", "12"),
)


def test_fund_gains_match_first_in_first_out_and_the_debt_fund_rule():
    rows = {r["isin"]: r for r in cas_import.fund_gains(DETAILED)["rows"]}
    assert rows["INF000A01AA1"] == {"fy": "2026-27", "fund": "Example Flexi Cap Fund - Direct Growth [1/1]", "isin": "INF000A01AA1",
                                    "equity": True, "short_term": 0.0, "long_term": 4100.0}  # 50 x 50 + 40 x 40
    assert rows["INF000A01BB2"]["equity"] is False and rows["INF000A01BB2"]["short_term"] == 1000.0


def test_fund_gains_need_every_transaction_since_the_first_purchase():
    with pytest.raises(CasError, match="no transactions"):
        cas_import.fund_gains(CAS)  # a summary statement
    late = _detailed(_scheme("Example Fund", "INF000A01CC3", "EQUITY", [_tx("2026-06-01", "REDEMPTION", "-100", "-1", "100", "9")], "9", "100", opening="10"))
    with pytest.raises(CasError, match="starts after your first purchase"):
        cas_import.fund_gains(late)


@pytest.mark.asyncio
async def test_fund_gains_endpoint(client, monkeypatch):
    monkeypatch.setattr(cas_import, "read_cas", lambda data, password: CAS if password == "summary" else DETAILED)
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    files = {"file": ("cas.pdf", b"%PDF-1.7 example", "application/pdf")}
    ok = await client.post("/api/v1/tax/fund-gains", headers=headers, files=files, data={"password": "pw"})
    assert ok.status_code == 200 and len(ok.json()["rows"]) == 2 and ok.json()["errors"] == []
    bad = await client.post("/api/v1/tax/fund-gains", headers=headers, files=files, data={"password": "summary"})
    assert bad.status_code == 422 and "detailed CAS" in bad.json()["detail"]
    assert (await client.post("/api/v1/tax/fund-gains", files=files, data={"password": "pw"})).status_code in (401, 403)

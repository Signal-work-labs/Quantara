from datetime import date, datetime
from unittest.mock import AsyncMock, Mock

import pytest
from pydantic import ValidationError

from app.models.mutual_fund import MutualFund
from app.models.stock import Stock
from app.providers.stock_fundamentals import EquityBatch, FileFundamentalsProvider
from app.services import mutual_funds, sourced_fundamentals
from app.services.stock_call import data_call

TODAY = date(2026, 12, 15)


def observation(value, as_of="2026-09-30", basis="consolidated"):
    return {"value": value, "as_of": as_of, "source": "Test filing",
            "source_url": "https://example.com/filing", "basis": basis}


def batch(metrics):
    return {"version": 1, "rows": [{"ticker": "DEMO.NS", "metrics": metrics}]}


def test_stock_trace_excludes_stale_missing_and_legacy_values():
    stock = Stock(ticker="DEMO.NS", roce_pct=99, sourced_fundamentals={
        "roe_pct": observation(24),
        "revenue_growth_pct": observation(20),
        "profit_margin_pct": observation(19),
        "pe_ratio": observation(10, "2026-12-01", "market"),
        "debt_to_equity": observation(0.3),
    })
    call = data_call(stock, sourced=True, today=TODAY, signal_score=90)
    inputs = {i.label: i for i in call.inputs}
    assert call.score == 68 and call.metrics_used == 4
    assert inputs["Price / earnings"].state == "stale"
    assert inputs["Return on capital employed"].state == "missing"
    roe = inputs["Return on equity"]
    assert (roe.points, roe.source_url, roe.as_of) == (8, "https://example.com/filing", date(2026, 9, 30))
    assert call.adjustments == []


@pytest.mark.parametrize("metrics", [
    {"price": observation(5)},
    {"roe_pct": observation("NaN")},
    {"roe_pct": observation(15), "roce_pct": observation(10, basis="standalone")},
    {"pe_ratio": observation(14)},
    {"roe_pct": {**observation(15), "source_url": "javascript:alert(1)"}},
])
def test_invalid_inputs_rejected(metrics):
    with pytest.raises(ValidationError):
        EquityBatch.model_validate(batch(metrics))


@pytest.mark.asyncio
async def test_sync_preserves_data_on_bad_file_future_date_or_rollback(tmp_path, monkeypatch):
    import json

    monkeypatch.setattr(sourced_fundamentals, "utcnow", lambda: datetime(2026, 12, 15))
    stock = Stock(ticker="DEMO.NS", pe_ratio=20)
    db = AsyncMock()
    db.scalars.return_value = Mock(**{"all.return_value": [stock]})
    path = tmp_path / "approved.json"
    provider = FileFundamentalsProvider(path)

    def save(metrics):
        path.write_text(json.dumps(batch(metrics)))

    save({"roe_pct": observation(22)})
    assert await sourced_fundamentals.refresh_sourced_fundamentals(db, provider) == 1
    assert stock.pe_ratio == 20
    original = stock.sourced_fundamentals
    assert await sourced_fundamentals.refresh_sourced_fundamentals(db, provider) == 0
    for contents in (
        "{not json}",
        json.dumps(batch({"roe_pct": observation(1, "2027-01-01")})),
        json.dumps(batch({"roe_pct": observation(1, "2026-06-30")})),
    ):
        path.write_text(contents)
        assert await sourced_fundamentals.refresh_sourced_fundamentals(db, provider) == 0
        assert stock.sourced_fundamentals == original
    save({"roce_pct": observation(19)})
    assert await sourced_fundamentals.refresh_sourced_fundamentals(db, provider) == 1
    assert list(stock.sourced_fundamentals) == ["roce_pct"]


@pytest.mark.asyncio
async def test_file_nav_preserves_newer_and_rejects_nonfinite(tmp_path, monkeypatch):
    monkeypatch.setattr(mutual_funds, "utcnow", lambda: datetime(2026, 12, 15))
    fund = MutualFund(scheme_code=200001, name="Demo Direct Growth", nav=22,
                      nav_date=TODAY, prev_nav=21)
    db = AsyncMock()
    db.scalar.return_value = None
    db.execute.return_value = Mock(**{"scalars.return_value": [fund]})
    path = tmp_path / "approved.txt"
    provider = mutual_funds.FileNavProvider(path)
    header = "Scheme Code;ISIN Div Payout;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date\n"
    for nav, day in (("20.1", "14-Dec-2026"), ("NaN", "15-Dec-2026"), ("30", "16-Dec-2026")):
        path.write_text(header + f"200001;-;-;Demo;Direct;Growth;{nav};{day}\n")
        assert await mutual_funds.refresh_funds(db, provider=provider) == 0
        assert (fund.nav, fund.prev_nav, fund.nav_date) == (22, 21, TODAY)
    path.write_text(header + "200001;-;-;Demo;Direct;Growth;22.5;15-Dec-2026\n")
    assert await mutual_funds.refresh_funds(db, provider=provider) == 1
    assert (fund.nav, fund.prev_nav) == (22.5, 21)


@pytest.mark.asyncio
async def test_file_nav_skips_future_dated_lines_and_keeps_the_rest(tmp_path, monkeypatch):
    monkeypatch.setattr(mutual_funds, "utcnow", lambda: datetime(2026, 12, 15))
    held = MutualFund(scheme_code=200001, name="Demo Direct Growth", nav=22, nav_date=TODAY, prev_nav=21)
    liquid = MutualFund(scheme_code=200002, name="Demo Liquid", nav=1000, nav_date=TODAY, prev_nav=999)
    db = AsyncMock()
    db.scalar.return_value = None
    db.execute.return_value = Mock(**{"scalars.return_value": [held, liquid]})
    path = tmp_path / "approved.txt"
    path.write_text("Scheme Code;ISIN Div Payout;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date\n"
                    "200001;-;-;Demo;Direct;Growth;22.5;15-Dec-2026\n"
                    "200002;-;-;Demo Liquid;Direct;Growth;1001;17-Dec-2026\n")
    assert await mutual_funds.refresh_funds(db, provider=mutual_funds.FileNavProvider(path)) == 1
    assert (held.nav, held.prev_nav) == (22.5, 21)  # same NAV date: the earlier day stays prev_nav
    assert (liquid.nav, liquid.nav_date) == (1000, TODAY)  # the line dated ahead is skipped, not stored


async def test_stock_export_drives_screener_and_verdict(client, db_session, monkeypatch, tmp_path):
    import json

    from app.core.clock import utcnow
    from app.core.config import settings

    path = tmp_path / "approved.json"
    today = utcnow().date().isoformat()
    path.write_text(json.dumps(batch({
        "roe_pct": observation(24, today),
        "revenue_growth_pct": observation(20, today),
        "profit_margin_pct": observation(19, today),
        "pe_ratio": observation(10, "2020-01-01", "market"),
        "debt_to_equity": observation(0.3, today),
    })))
    monkeypatch.setattr(settings, "stock_fundamentals_file", str(path))
    db_session.add(Stock(ticker="DEMO.NS", name="Demo", roe_pct=4, pe_ratio=3,
                         risk_score=42, research_score=95, price=100, price_updated_at=utcnow()))
    await db_session.commit()
    assert await sourced_fundamentals.refresh_sourced_fundamentals(db_session) == 1

    auth = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {auth.json()['access_token']}"}
    result = await client.get("/api/v1/stocks/search?roe_min=20&sort=-roe", headers=headers)
    assert result.status_code == 200, result.text
    result_stock = result.json()["stocks"][0]
    assert result_stock["ticker"] == "DEMO.NS"
    assert result_stock["roe_pct"] == 24 and result_stock["pe"] is None
    result = await client.get("/api/v1/stocks/search?pe_max=20", headers=headers)
    assert result.json()["stocks"] == []
    result = await client.get("/api/v1/recommendations/DEMO.NS/verdict", headers=headers)
    assert result.status_code == 200, result.text
    score = result.json()
    assert score["basis"] == "data" and score["sourced"] and score["final_score"] == 68
    assert any(i["state"] == "stale" for i in score["inputs"])
    health = await client.get("/api/v1/market/data-health", headers=headers)
    assert health.json()["stock_export_enabled"] is True

"""Real PostgreSQL row policies and actual HTTP request sessions, with fictional accounts."""

import json
import re
from datetime import date

import httpx
import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core import database
from app.core.config import settings
from app.core.request_scope import RequestSession, bind_request_user
from app.core.security import get_password_hash
from app.main import app
from app.models.event_reminder import EventReminder
from app.models.mutual_fund import MutualFund
from app.models.other_asset import OtherAsset
from app.models.portfolio import (
    Portfolio,
    PortfolioFund,
    PortfolioPosition,
    PortfolioTrade,
    PortfolioValue,
)
from app.models.price_alert import PriceAlert
from app.models.recommendation import Recommendation
from app.models.research_journal import ResearchJournal
from app.models.saved_screen import SavedScreen
from app.models.shared_chat import SharedChat
from app.models.stock import Stock
from app.models.user import User
from app.models.watchlist import WatchlistItem
from app.tests.conftest import TEST_DATABASE_URL


def _install(conn):
    # Project alembic/ is not a Python package, so load the revision via Alembic.
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    with Operations.context(MigrationContext.configure(conn)):
        scripts.get_revision("20261227_0052").module.upgrade()
    for revision in ("20261227_0053", "20270101_0057"):
        for statement in scripts.get_revision(revision).module.POLICY:  # tables come from models
            conn.exec_driver_sql(statement)


@pytest.fixture
async def scoped_sessions(db_session, client, monkeypatch):
    # The normal fixture gives us a disposable schema + test user. HTTP calls
    # must exercise get_db itself, not the normal shared privileged override.
    conn = await db_session.connection()
    await conn.run_sync(_install)
    await db_session.commit()
    engine = create_async_engine(TEST_DATABASE_URL, pool_size=1, max_overflow=0)
    factory = async_sessionmaker(
        engine,
        class_=AsyncSession,
        sync_session_class=RequestSession,
        expire_on_commit=False,
        autoflush=False,
    )
    monkeypatch.setattr(database, "RequestSessionLocal", factory)
    app.dependency_overrides.pop(database.get_db)
    try:
        yield factory
    finally:
        await engine.dispose()


async def _seed(db):
    first = (await db.execute(select(User).where(User.email == "test@quantara.com"))).scalar_one()
    second = User(email="second@example.com", hashed_password=get_password_hash("password"))
    stock = Stock(ticker="TEST", name="Synthetic Stock")
    fund = MutualFund(scheme_code=987654, name="Synthetic Fund", nav=10, nav_date=date.today())
    db.add_all([second, stock, fund])
    await db.flush()
    for user, label in ((first, "alpha"), (second, "beta")):
        p = Portfolio(user_id=user.id, name=f"{label}-portfolio")
        db.add(p)
        await db.flush()
        db.add_all(
            [
                PortfolioPosition(
                    portfolio_id=p.id, ticker=stock.ticker, shares=1, cost_basis=10, weight=1
                ),
                PortfolioFund(portfolio_id=p.id, scheme_code=fund.scheme_code, units=1),
                PortfolioTrade(
                    portfolio_id=p.id,
                    symbol=stock.ticker,
                    day=date.today(),
                    side="buy",
                    quantity=1,
                    price=10,
                ),
                PortfolioValue(
                    portfolio_id=p.id,
                    day=date.today(),
                    currency="INR",
                    market_value=10,
                    cost_value=10,
                ),
                OtherAsset(
                    user_id=user.id,
                    kind="cash",
                    name=f"{label}-asset",
                    amount=100,
                    as_of=date.today(),
                ),
                SavedScreen(user_id=user.id, name=f"{label}-screen", filters={}),
                ResearchJournal(user_id=user.id, ticker="TEST", revisions=[{
                    "title": f"{label}-journal", "thesis": "Synthetic thesis", "decision": "researching",
                    "recorded_at": "2026-12-30T12:00:00", "version": 1,
                }]),
                WatchlistItem(user_id=user.id, ticker=stock.ticker),
                PriceAlert(
                    user_id=user.id, ticker=stock.ticker, direction="above", target_price=12
                ),
                EventReminder(
                    user_id=user.id, ticker=stock.ticker, kind="results", event_date=date.today(), label=label
                ),
                Recommendation(
                    user_id=user.id,
                    ticker=stock.ticker,
                    final_score=1,
                    research_score=1,
                    signal_score=1,
                    risk_alignment_score=1,
                    macro_fit_score=1,
                    explanation_text=label,
                    reasoning_metadata={},
                ),
                SharedChat(user_id=user.id, token=f"{label}-private", messages=[]),
                SharedChat(user_id=user.id, token=f"{label}-shared", messages=[], listed=True),
            ]
        )
    await db.commit()
    return first.id, second.id


@pytest.mark.asyncio
async def test_database_enforces_ownership_even_without_application_filters(
    scoped_sessions, db_session
):
    first, second = await _seed(db_session)
    models = (Portfolio, OtherAsset, SavedScreen, WatchlistItem, PriceAlert, EventReminder, Recommendation, ResearchJournal)
    children = (PortfolioPosition, PortfolioFund, PortfolioTrade, PortfolioValue)
    covered = {m.__tablename__ for m in (*models, *children, SharedChat)}
    # Future account/portfolio-owned tables require explicit classification.
    owned_tables = {
        table.name
        for table in database.Base.metadata.tables.values()
        if any(fk.column.table.name in {"users", "portfolios"} for fk in table.foreign_keys)
    }
    assert owned_tables == covered | {"api_tokens", "audit_logs"}

    async with scoped_sessions() as db:
        # Before authentication there is no visible private or shared data.
        assert (
            await db.execute(text("SELECT current_user"))
        ).scalar_one() == "quantara_api_request"
        for model in (*models, *children, SharedChat):
            active = await db.execute(
                text("SELECT row_security_active(to_regclass(:table))"),
                {"table": model.__tablename__},
            )
            assert active.scalar_one() is True
            assert not (await db.execute(select(model))).scalars().all()
        await bind_request_user(db, first)
        for model in models:
            rows = (await db.execute(select(model))).scalars().all()
            assert [row.user_id for row in rows] == [first]
            table = model.__tablename__
            deleted = await db.execute(
                text(f"DELETE FROM {table} WHERE user_id = :other"), {"other": second}
            )
            assert deleted.rowcount == 0
            with pytest.raises(DBAPIError) as exc:
                await db.execute(text(f"UPDATE {table} SET user_id = :other"), {"other": second})
            assert getattr(exc.value.orig, "sqlstate", None) == "42501"
            await db.rollback()
        p = (await db.execute(select(Portfolio))).scalar_one()
        p_id = p.id
        for model in children:
            rows = (await db.execute(select(model))).scalars().all()
            assert [row.portfolio_id for row in rows] == [p.id]
        assert set((await db.execute(select(SharedChat.token))).scalars()) == {
            "alpha-private",
            "alpha-shared",
            "beta-shared",
        }
        # A missing ownership WHERE clause may affect your rows only.
        res = await db.execute(text("UPDATE portfolios SET description = 'own only'"))
        assert res.rowcount == 1
        res = await db.execute(text("DELETE FROM shared_chats WHERE token = 'beta-shared'"))
        assert res.rowcount == 0
        await db.commit()
        assert (await db.execute(select(Portfolio.user_id))).scalar_one() == first
        # WITH CHECK rejects attempts to insert for a different verified account.
        db.add(Portfolio(user_id=second, name="forbidden"))
        with pytest.raises(DBAPIError) as exc:
            await db.commit()
        assert getattr(exc.value.orig, "sqlstate", None) == "42501"
        await db.rollback()
        assert (await db.execute(select(Portfolio.user_id))).scalar_one() == first
        db.add(ResearchJournal(user_id=second, ticker="TEST", revisions=[]))
        with pytest.raises(DBAPIError) as exc:
            await db.commit()
        assert getattr(exc.value.orig, "sqlstate", None) == "42501"
        await db.rollback()
        with pytest.raises(RuntimeError, match="switch identity"):
            await bind_request_user(db, second)
    # Same single-connection pool, but a fresh request cannot inherit either identity.
    async with scoped_sessions() as db:
        assert not (await db.execute(select(Portfolio))).scalars().all()
        await bind_request_user(db, second)
        row = (await db.execute(select(Portfolio))).scalar_one()
        assert row.user_id == second and row.description is None
        # No child can be reassigned to an invisible parent.
        for model in children:
            table = model.__tablename__
            res = await db.execute(
                text(f"DELETE FROM {table} WHERE portfolio_id = :id"), {"id": p_id}
            )
            assert res.rowcount == 0
            with pytest.raises(DBAPIError) as exc:
                await db.execute(text(f"UPDATE {table} SET portfolio_id = :id"), {"id": p_id})
            assert getattr(exc.value.orig, "sqlstate", None) == "42501"
            await db.rollback()
    # The same pool must also reset the effective role for scheduled jobs.
    async with AsyncSession(scoped_sessions.kw["bind"]) as worker:
        assert (await worker.execute(text("SELECT current_user = session_user"))).scalar_one()
        assert (
            await worker.execute(
                text("SELECT NULLIF(current_setting('quantara.request_user_id', true), '') IS NULL")
            )
        ).scalar_one()
        assert set((await worker.execute(select(Portfolio.user_id))).scalars()) == {first, second}


async def _request(client, method, path, status, **kwargs):
    response = await client.request(method, path, **kwargs)
    assert response.status_code == status, (method, path, response.status_code, response.text)
    assert response.headers["cache-control"] == "no-store"
    return response


@pytest.mark.asyncio
async def test_real_http_sessions_and_mcp_are_isolated(scoped_sessions, db_session, monkeypatch):
    await _seed(db_session)
    monkeypatch.setattr(settings, "environment", "production")
    transport = httpx.ASGITransport(app=app)
    async with (
        httpx.AsyncClient(transport=transport, base_url="https://test") as a,
        httpx.AsyncClient(transport=transport, base_url="https://test") as b,
    ):

        async def login(c, email):
            result = await _request(
                c, "POST", "/api/v1/auth/login", 200, json={"email": email, "password": "password"}
            )
            return {"Authorization": f"Bearer {result.json()['access_token']}"}

        ah = await login(a, "test@quantara.com")
        bh = await login(b, "second@example.com")
        # Test creation through the entry point, including a commit and refresh.
        p = (
            await _request(
                a,
                "POST",
                "/api/v1/portfolio/",
                201,
                headers=ah,
                json={"name": "alpha-new", "positions": []},
            )
        ).json()
        for path in (
            f"/api/v1/portfolio/{p['id']}",
            f"/api/v1/portfolio/{p['id']}/balance",
            f"/api/v1/portfolio/{p['id']}/performance",
            f"/api/v1/portfolio/{p['id']}/trades",
        ):
            await _request(b, "GET", path, 404, headers=bh)
        await _request(
            b, "PUT", f"/api/v1/portfolio/{p['id']}", 404, headers=bh, json={"name": "wrong"}
        )
        await _request(b, "DELETE", f"/api/v1/portfolio/{p['id']}", 404, headers=bh)
        await _request(b, "GET", "/api/v1/users/me", 401, headers=ah)
        await _request(b, "GET", "/api/v1/chat/shared/alpha-private", 404, headers=bh)
        await _request(b, "GET", "/api/v1/chat/shared/alpha-shared", 200, headers=bh)
        assert {
            x["name"]
            for x in (await _request(b, "GET", "/api/v1/assets/", 200, headers=bh)).json()["assets"]
        } == {"beta-asset"}
        assert {
            x["name"]
            for x in (await _request(b, "GET", "/api/v1/screens/", 200, headers=bh)).json()
        } == {"beta-screen"}
        second_export = (
            await _request(b, "GET", "/api/v1/users/me/export", 200, headers=bh)
        ).json()
        assert {x["name"] for x in second_export["portfolios"]} == {"beta-portfolio"}
        await _request(a, "POST", "/api/v1/auth/refresh", 200)
        exported = (await _request(a, "GET", "/api/v1/users/me/export", 200, headers=ah)).json()
        assert {x["name"] for x in exported["portfolios"]} == {"alpha-portfolio", "alpha-new"}
        token = (
            await _request(
                a,
                "POST",
                "/api/v1/mcp/tokens",
                201,
                headers=ah,
                json={"name": "Synthetic MCP", "password": "password"},
            )
        ).json()["token"]
        listed = (await _request(a, "GET", "/api/v1/mcp/tokens", 200, headers=ah)).json()
        assert len(listed) == 1 and "token" not in listed[0]
        assert (await _request(b, "GET", "/api/v1/mcp/tokens", 200, headers=bh)).json() == []
        await _request(b, "DELETE", f"/api/v1/mcp/tokens/{listed[0]['id']}", 404, headers=bh)
        await _request(
            a, "GET", "/api/v1/users/me", 401, headers={"Authorization": f"Bearer {token}"}
        )
        rpc = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": "my_holdings", "arguments": {}},
        }
        # MCP commits the last-used timestamp before it runs the tool.
        response = await _request(
            a, "POST", "/api/v1/mcp", 200, headers={"Authorization": f"Bearer {token}"}, json=rpc
        )
        holdings = json.loads(response.json()["result"]["content"][0]["text"])
        assert {pf["name"] for pf in holdings["portfolios"]} == {"alpha-portfolio", "alpha-new"}
        await _request(a, "DELETE", f"/api/v1/mcp/tokens/{listed[0]['id']}", 204, headers=ah)
        await _request(
            a, "POST", "/api/v1/mcp", 401, headers={"Authorization": f"Bearer {token}"}, json=rpc
        )
        await _request(a, "POST", "/api/v1/auth/logout", 204)
        await _request(a, "GET", "/api/v1/users/me", 401, headers=ah)
        await _request(b, "GET", "/api/v1/users/me", 200, headers=bh)
        await _request(
            b, "DELETE", "/api/v1/users/me", 204, headers=bh, json={"password": "password"}
        )
        # Account deletion must not remove another user's data.
        ah = await login(a, "test@quantara.com")
        await _request(a, "GET", f"/api/v1/portfolio/{p['id']}", 200, headers=ah)


@pytest.mark.asyncio
async def test_all_bearer_operations_require_authentication(scoped_sessions):
    # Derive from the actual API schema so new protected routes are included.
    # Any newly exposed operation needs an explicit review, not merely a falling
    # count of authenticated endpoints. These routes use a separate auth protocol
    # (refresh cookie, passkey, OAuth or MCP token) or are deliberately public.
    non_bearer = {
        ("GET", "/"),
        ("GET", "/health"),
        ("POST", "/api/v1/auth/login"),
        ("POST", "/api/v1/auth/register"),
        ("POST", "/api/v1/auth/demo"),  # the read-only demo account; 404 unless DEMO_EMAIL is set
        ("POST", "/api/v1/auth/refresh"),
        ("POST", "/api/v1/auth/forgot-password"),
        ("POST", "/api/v1/auth/request-access"),
        ("POST", "/api/v1/auth/reset-password"),
        ("POST", "/api/v1/auth/logout"),
        ("POST", "/api/v1/auth/passkeys/login/options"),
        ("POST", "/api/v1/auth/passkeys/login/verify"),
        ("POST", "/api/v1/auth/passkeys/unlock/options"),
        ("POST", "/api/v1/auth/passkeys/unlock/verify"),
        ("GET", "/api/v1/auth/google/enabled"),
        ("GET", "/api/v1/auth/google/start"),
        ("GET", "/api/v1/auth/google/callback"),
        ("POST", "/api/v1/auth/google/verify"),
        ("POST", "/api/v1/mcp"),
        ("POST", "/api/v1/oauth/register"),
        ("POST", "/api/v1/oauth/token"),
    }
    observed_non_bearer = set()
    count = 0
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as anon:
        for path, operations in app.openapi()["paths"].items():
            for method, operation in operations.items():
                if method not in {
                    "get",
                    "post",
                    "put",
                    "patch",
                    "delete",
                    "head",
                    "options",
                    "trace",
                }:
                    continue
                if not any("HTTPBearer" in s for s in operation.get("security", [])):
                    observed_non_bearer.add((method.upper(), path))
                    assert (method.upper(), path) in non_bearer, (
                        f"Unaudited non-bearer operation: {method} {path}"
                    )
                    continue
                response = await anon.request(method.upper(), re.sub(r"\{[^}]+\}", "1", path))
                assert response.status_code in (401, 403), (method, path, response.status_code)
                assert response.headers["cache-control"] == "no-store"
                count += 1
    assert count >= 135
    assert observed_non_bearer == non_bearer


@pytest.mark.asyncio
async def test_authentication_fails_closed_if_production_session_is_unscoped(
    db_session, monkeypatch
):
    monkeypatch.setattr(settings, "environment", "production")
    with pytest.raises(RuntimeError, match="requires a scoped database session"):
        await bind_request_user(db_session, 1)


@pytest.mark.asyncio
async def test_private_journal_workflow_and_export(scoped_sessions, db_session, monkeypatch):
    first, second = await _seed(db_session)
    monkeypatch.setattr(settings, "environment", "production")
    transport = httpx.ASGITransport(app=app)
    async with (
        httpx.AsyncClient(transport=transport, base_url="https://test") as a,
        httpx.AsyncClient(transport=transport, base_url="https://test") as b,
    ):
        async def login(c, email):
            result = await _request(c, "POST", "/api/v1/auth/login", 200, json={"email": email, "password": "password"})
            return {"Authorization": f"Bearer {result.json()['access_token']}"}

        ah = await login(a, "test@quantara.com")
        bh = await login(b, "second@example.com")
        path = "/api/v1/journal/"
        payload = {
            "title": "Test valuation", "ticker": "test.ns", "thesis": "Initial hypothesis",
            "decision": "watching", "evidence": "Synthetic filing, operating cash flow 100",
            "evidence_as_of": "2026-12-30", "risks": "Weak margins", "review_on": "2027-01-15",
        }
        # Explicit owner from token, no writable owner or client-provided history.
        await _request(a, "POST", path, 422, headers=ah, json={**payload, "user_id": second})
        await _request(a, "POST", path, 422, headers=ah, json={**payload, "revisions": []})
        await _request(a, "POST", path, 422, headers=ah, json={**payload, "evidence_as_of": None})
        await _request(a, "POST", path, 422, headers=ah, json={**payload, "evidence_as_of": "2099-01-01"})
        await _request(a, "POST", path, 422, headers=ah, json={**payload, "thesis": " "})
        await _request(a, "POST", path, 422, headers=ah, json={**payload, "ticker": "../other"})
        entry = (await _request(a, "POST", path, 201, headers=ah, json=payload)).json()
        eid = entry["id"]
        direct = f"{path}{eid}"
        assert entry["ticker"] == "TEST.NS" and entry["version"] == 1
        from app.api.v1 import journal
        monkeypatch.setattr(journal, "MAX_ENTRIES", 2)
        await _request(a, "POST", path, 409, headers=ah, json=payload)
        assert "user_id" not in entry and entry["revisions"][0]["thesis"] == payload["thesis"]
        assert {x["title"] for x in (await _request(b, "GET", path, 200, headers=bh)).json()} == {"beta-journal"}
        assert all("revisions" not in x for x in (await _request(a, "GET", path, 200, headers=ah)).json())
        await _request(b, "GET", direct, 404, headers=bh)
        revision = {k: v for k, v in payload.items() if k != "ticker"}
        revision.update(expected_version=1, thesis="Updated hypothesis", reason="New fictional evidence")
        await _request(b, "POST", f"{direct}/revisions", 404, headers=bh, json=revision)
        await _request(b, "DELETE", f"{direct}?expected_version=1", 404, headers=bh)
        newer = (await _request(a, "POST", f"{direct}/revisions", 200, headers=ah, json=revision)).json()
        assert newer["version"] == 2 and len(newer["revisions"]) == 2
        assert newer["revisions"][0] == entry["revisions"][0]
        assert newer["revisions"][1]["thesis"] == revision["thesis"]
        summary = next(x for x in (await _request(a, "GET", path, 200, headers=ah)).json() if x["id"] == eid)
        assert summary["version"] == 2 and "revisions" not in summary
        monkeypatch.setattr(journal, "MAX_REVISIONS", 2)
        await _request(a, "POST", f"{direct}/revisions", 409, headers=ah, json={**revision, "expected_version": 2})
        await _request(a, "POST", f"{direct}/revisions", 409, headers=ah, json=revision)
        await _request(a, "DELETE", f"{direct}?expected_version=1", 409, headers=ah)
        assert (await _request(a, "GET", direct, 200, headers=ah)).json() == newer
        export_a = (await _request(a, "GET", "/api/v1/users/me/export", 200, headers=ah)).json()
        export_b = (await _request(b, "GET", "/api/v1/users/me/export", 200, headers=bh)).json()
        assert newer in export_a["research_journal"]
        assert {x["title"] for x in export_b["research_journal"]} == {"beta-journal"}
        # Demo accounts share a login; the journal is not exposed even to that account.
        monkeypatch.setattr(settings, "demo_email", "second@example.com")
        await _request(b, "GET", path, 403, headers=bh)
        assert (await _request(b, "GET", "/api/v1/users/me/export", 200, headers=bh)).json()["research_journal"] == []
        monkeypatch.setattr(settings, "demo_email", "")
        await _request(a, "DELETE", f"{direct}?expected_version=2", 204, headers=ah)
        await _request(a, "GET", direct, 404, headers=ah)
        await _request(b, "DELETE", "/api/v1/users/me", 204, headers=bh, json={"password": "password"})
        assert (await db_session.execute(select(func.count()).select_from(ResearchJournal).where(ResearchJournal.user_id == second))).scalar_one() == 0
        assert (await db_session.execute(select(func.count()).select_from(ResearchJournal).where(ResearchJournal.user_id == first))).scalar_one() == 1

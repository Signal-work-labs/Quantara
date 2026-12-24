"""Stored earnings-call summaries: one paid summary per transcript, and the segment history built from them."""

from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select, update

from app.core.clock import utcnow
from app.models.concall_summary import ConcallRecord
from app.services import concalls, filing_watch


def _summary(quarter: str, revenue: str = "Rs 100 Cr", kpis: list | None = None) -> dict:
    return {"quarter": quarter, "tone": "Neutral", "summary": "s", "guidance": "", "highlights": [], "concerns": [],
            "segments": [{"name": "Cables", "revenue": revenue, "growth": "+10% YoY", "margin": ""}] if revenue else [],
            "kpis": kpis or []}


async def _age(db, url: str, days: int) -> None:
    await db.execute(update(ConcallRecord).where(ConcallRecord.pdf_url == url).values(created_at=utcnow() - timedelta(days=days)))
    await db.commit()


@pytest.mark.asyncio
async def test_history_is_newest_first_one_row_per_quarter(db_session):
    await concalls.store_summary(db_session, "ACME.NS", "https://x.test/q1.pdf", _summary("Q1 FY27", "Rs 90 Cr"))
    await _age(db_session, "https://x.test/q1.pdf", 90)
    await concalls.store_summary(db_session, "ACME.NS", "https://x.test/q2-old.pdf", _summary("Q2 FY27", "Rs 99 Cr"))
    await _age(db_session, "https://x.test/q2-old.pdf", 2)
    await concalls.store_summary(db_session, "ACME.NS", "https://x.test/q2.pdf", _summary("Q2 FY27", "Rs 100 Cr"))
    await concalls.store_summary(db_session, "ACME.NS", "https://x.test/q2.pdf", _summary("Q2 FY27", "changed"))  # kept as is
    await concalls.store_summary(db_session, "ACME.NS", "https://x.test/none.pdf", _summary("Q3 FY27", revenue=""))  # no figures
    await concalls.store_summary(db_session, "OTHER.NS", "https://x.test/o.pdf", _summary("Q2 FY27"))

    history = await concalls.segment_history(db_session, "ACME.NS")
    assert [(h["quarter"], h["segments"][0]["revenue"]) for h in history] == [("Q2 FY27", "Rs 100 Cr"), ("Q1 FY27", "Rs 90 Cr")]
    assert len((await db_session.execute(select(ConcallRecord).where(ConcallRecord.ticker == "ACME.NS"))).scalars().all()) == 4


@pytest.mark.asyncio
async def test_new_transcript_is_summarised_once_for_every_holder(db_session, monkeypatch):
    calls = 0

    async def llm(text):
        nonlocal calls
        calls += 1
        return _summary("Q3 FY27")

    monkeypatch.setattr(concalls, "summarize_transcript", llm)
    await filing_watch.keep_summary(db_session, ["ACME.NS", "ACME.BO"], "https://x.test/q3.pdf", "text")
    await filing_watch.keep_summary(db_session, ["ACME.NS"], "https://x.test/q3.pdf", "text")
    assert calls == 1
    assert (await concalls.stored_summary(db_session, "ACME.BO", "https://x.test/q3.pdf"))["quarter"] == "Q3 FY27"

    async def down(text):
        raise RuntimeError("The AI summary is unavailable right now")

    monkeypatch.setattr(concalls, "summarize_transcript", down)
    await filing_watch.keep_summary(db_session, ["ACME.NS"], "https://x.test/q4.pdf", "text")  # logged, not raised
    assert await concalls.stored_summary(db_session, "ACME.NS", "https://x.test/q4.pdf") is None


@pytest.mark.asyncio
async def test_endpoint_needs_sign_in_and_returns_history(client: AsyncClient, db_session):
    await concalls.store_summary(db_session, "ACME.NS", "https://x.test/q1.pdf",
                                 _summary("Q1 FY27", kpis=[{"name": "Order book", "value": "Rs 1,200 Cr", "change": ""}]))
    assert (await client.get("/api/v1/market/segments/ACME.NS")).status_code in (401, 403)
    login = await client.post("/api/v1/auth/login", json={"email": "test@quantara.com", "password": "password"})
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    rows = (await client.get("/api/v1/market/segments/acme.ns", headers=headers)).json()
    assert rows[0]["quarter"] == "Q1 FY27" and rows[0]["kpis"][0]["name"] == "Order book"
    assert (await client.get("/api/v1/market/segments/bad ticker!", headers=headers)).status_code == 422

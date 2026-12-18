import asyncio
import json
from unittest.mock import MagicMock, patch

import pytest
from sqlalchemy import select

from app.core.clock import utcnow
from app.models.signal import Signal as DBSignal
from app.models.stock import Stock
from app.services.signal_engine import (
    Signal,
    SignalEngine,
    SignalType,
    run_periodic_signal_processing,
    save_signal_to_db,
)


@pytest.fixture
def sample_signal():
    return Signal(
        ticker="AAPL",
        signal_type=SignalType.INSIDER_BUYING,
        strength=80.0,
        confidence=90.0,
        timestamp=utcnow(),
        metadata={"num_insiders": 3, "net_buying": 1000000.0},
    )


@pytest.mark.asyncio
async def test_save_signal_to_db(db_session, sample_signal):
    # Ensure stock is clean/exists
    # 1. Run save helper
    await save_signal_to_db(db_session, sample_signal)

    # 2. Verify signal saved
    stmt = select(DBSignal).where(DBSignal.ticker == "AAPL")
    result = await db_session.execute(stmt)
    sig = result.scalar_one_or_none()
    assert sig is not None
    assert sig.signal_type == "insider_buying"
    assert sig.strength == 80.0
    assert sig.data["num_insiders"] == 3

    # 3. Verify stock was automatically created as foreign key dependency
    stmt_stock = select(Stock).where(Stock.ticker == "AAPL")
    res_stock = await db_session.execute(stmt_stock)
    stock = res_stock.scalar_one_or_none()
    assert stock is not None
    assert stock.ticker == "AAPL"


def test_detect_sentiment_spike():
    engine = SignalEngine()
    spike = engine.detect_sentiment_spike("NVDA", current_sentiment=0.75, baseline_sentiment=0.10,
                                          mention_volume=8, baseline_volume=2.0)
    assert spike is not None and spike.signal_type == SignalType.SENTIMENT_SPIKE
    assert spike.metadata["sentiment_change"] == pytest.approx(0.65)
    assert spike.strength == pytest.approx(65 + 30)  # 8 headlines vs 2/day caps the volume part

    # Tone barely moved, too few headlines, or no more than the stock's usual count: no spike
    assert engine.detect_sentiment_spike("NVDA", 0.25, 0.15, mention_volume=8, baseline_volume=2.0) is None
    assert engine.detect_sentiment_spike("NVDA", 0.80, 0.10, mention_volume=2, baseline_volume=0.0) is None
    assert engine.detect_sentiment_spike("NVDA", 0.80, 0.10, mention_volume=8, baseline_volume=5.0) is None


async def test_sentiment_metrics_need_a_week_of_remembered_headlines():
    from redis.asyncio import Redis

    from app.core.config import settings
    from app.services.signal_engine import DAY

    redis = Redis.from_url(settings.redis_url, decode_responses=True)
    await redis.delete("news:TEST.SENT", "news-since:TEST.SENT")
    now = 1_800_000_000.0
    feed: list[dict] = []

    class Yahoo:
        async def get_stock_news(self, ticker):
            return feed

    engine = SignalEngine()
    try:
        feed[:] = [{"title": f"Quiet update {i}", "provider_publish_time": now - (i + 2) * DAY} for i in range(7)]
        assert await engine.fetch_sentiment_metrics("TEST.SENT", Yahoo(), redis, now=now) is None  # no baseline yet

        later = now + 8 * DAY
        feed[:] = [{"title": f"Shares surge to record profit {i}", "provider_publish_time": later - i * 3600}
                   for i in range(5)] + [{"title": f"Weak demand, shares fall {i}", "provider_publish_time": later - (i + 2) * DAY}
                                         for i in range(3)]
        m = await engine.fetch_sentiment_metrics("TEST.SENT", Yahoo(), redis, now=later)
        assert m is not None
        assert m["mention_volume"] == 5 and m["current_sentiment"] == 1.0
        assert m["baseline_volume"] == pytest.approx(3 / 7)  # the quiet week is older than 8 days by now
        assert m["baseline_sentiment"] == -1.0
        assert engine.detect_sentiment_spike("TEST.SENT", m["current_sentiment"], m["baseline_sentiment"],
                                             m["mention_volume"], m["baseline_volume"]) is not None
    finally:
        await redis.delete("news:TEST.SENT", "news-since:TEST.SENT")
        await redis.aclose()


def test_detect_institutional_buying():
    engine = SignalEngine()

    # Valid institutional buying: >= 2.0% change and >= 3 institutions
    sig = engine.detect_institutional_buying(
        ticker="MSFT",
        institutional_ownership_change=4.2,
        num_institutions_buying=5,
    )
    assert sig is not None
    assert sig.signal_type == SignalType.INSTITUTIONAL_BUYING
    assert sig.ticker == "MSFT"
    assert sig.metadata["ownership_change_pct"] == 4.2
    assert sig.metadata["num_institutions"] == 5

    # Rejection: low ownership change (< 2.0%)
    sig_low_change = engine.detect_institutional_buying(
        ticker="MSFT",
        institutional_ownership_change=1.2,
        num_institutions_buying=5,
    )
    assert sig_low_change is None

    # Rejection: few institutions (< 3)
    sig_few_inst = engine.detect_institutional_buying(
        ticker="MSFT",
        institutional_ownership_change=5.0,
        num_institutions_buying=2,
    )
    assert sig_few_inst is None


def test_compute_financial_sentiment():
    from app.services.signal_engine import compute_financial_sentiment

    # Positive headline
    pos_score = compute_financial_sentiment(["NVIDIA surges to record profit with dividend upgrade"])
    assert pos_score > 0.4

    # Negative headline
    neg_score = compute_financial_sentiment(["Intel drops on revenue miss and investigation lawsuit"])
    assert neg_score < -0.4

    # Empty
    assert compute_financial_sentiment([]) == 0.0


@pytest.mark.asyncio
@patch("asyncio.sleep")
@patch("app.providers.sec.SECProvider.fetch_insider_transactions")
@patch("app.providers.sec.SECProvider.fetch_company_facts")
@patch("app.providers.yahoo.YahooFinanceProvider.get_stock_news")
@patch("app.providers.yahoo.YahooFinanceProvider.get_institutional_ownership")
async def test_run_periodic_signal_processing(
    mock_inst_ownership, mock_news, mock_facts, mock_txs, mock_sleep, db_session
):
    from redis.asyncio import Redis

    from app.core.config import settings

    redis = Redis.from_url(settings.redis_url)
    async for key in redis.scan_iter("news*"):  # remembered headlines from an earlier run would make a baseline
        await redis.delete(key)
    await redis.aclose()

    # Setup mocks
    mock_txs.return_value = [
        {
            "reporting_owner": "Tim Cook",
            "transaction_date": "2023-10-01",
            "transaction_type": "P",
            "shares": 10000.0,
            "price_per_share": 150.0,
            "acquired_disposed": "A",
            "classification": "Buy",
        },
        {
            "reporting_owner": "Luca Maestri",
            "transaction_date": "2023-10-02",
            "transaction_type": "P",
            "shares": 5000.0,
            "price_per_share": 150.0,
            "acquired_disposed": "A",
            "classification": "Buy",
        },
    ]
    mock_facts.return_value = {
        "facts": {
            "us-gaap": {
                "EarningsPerShareBasic": {
                    "units": {
                        "USD/shares": [
                            {"val": 1.5, "form": "10-Q", "end": "2023-09-30", "filed": "2023-10-15"}
                        ]
                    }
                }
            }
        }
    }
    mock_news.return_value = [
        {"title": "Apple surges on record profit and bullish guidance"},
        {"title": "Strong growth beats estimates as Apple expands partnership"},
        {"title": "Dividend upgrade and record revenue rally shares"},
        {"title": "Apple outperformance continues with strong innovation"},
    ]
    mock_inst_ownership.return_value = {
        "ownership_pct": 65.0,
        "ownership_change_pct": 3.8,
        "num_institutions": 1500,
        "num_institutions_buying": 8,
    }

    # Force periodic task to raise CancelledError after first execution
    mock_sleep.side_effect = asyncio.CancelledError()

    # Patch database session maker to return our test db_session
    mock_session_local = MagicMock()
    mock_session_local.return_value.__aenter__.return_value = db_session

    with patch("app.core.database.AsyncSessionLocal", mock_session_local):
        try:
            await run_periodic_signal_processing(interval_seconds=1)
        except asyncio.CancelledError:
            pass

    # Verify the signal types with real inputs were generated and stored in db
    stmt = select(DBSignal)
    result = await db_session.execute(stmt)
    signals = result.scalars().all()

    assert len(signals) >= 3
    types = [s.signal_type for s in signals]
    assert "insider_buying" in types
    # No consensus EPS estimates are available, so no earnings surprise is invented from filings
    assert "earnings_surprise" not in types
    assert "sentiment_spike" not in types  # a first pass has no week of headlines to compare against
    assert "institutional_buying" in types


async def test_signal_pass_runs_in_only_one_worker(monkeypatch):
    """A worker skips the pass while another holds the Postgres advisory lock."""
    from sqlalchemy import text

    from app.core.database import AsyncSessionLocal
    from app.services import signal_engine

    runs: list[int] = []

    async def _fake_pass(sec, yahoo, engine):
        runs.append(1)

    monkeypatch.setattr(signal_engine, "_run_signal_pass", _fake_pass)
    # Private key, so a running app's real signal pass can't block or skew this test
    monkeypatch.setattr(signal_engine, "SIGNAL_PASS_LOCK_ID", 7_301_999)
    lock = {"k": signal_engine.SIGNAL_PASS_LOCK_ID}

    async with AsyncSessionLocal() as other_worker:
        await other_worker.execute(text("SELECT pg_advisory_lock(:k)"), lock)
        assert await signal_engine.run_signal_pass_if_leader(None, None, None) is False
        await other_worker.execute(text("SELECT pg_advisory_unlock(:k)"), lock)

    assert await signal_engine.run_signal_pass_if_leader(None, None, None) is True
    assert runs == [1]


@pytest.mark.asyncio
async def test_notify_slack_is_noop_unset_and_never_raises(monkeypatch):
    from app.services import notify

    calls = []

    class Boom:
        def __init__(self, **kw): ...
        async def __aenter__(self): return self
        async def __aexit__(self, *a): ...
        async def post(self, url, json):
            calls.append(json)
            raise RuntimeError("network down")

    monkeypatch.setattr(notify.httpx, "AsyncClient", Boom)
    monkeypatch.setattr(notify.settings, "slack_bot_token", None)
    monkeypatch.setattr(notify.settings, "slack_webhook_url", None)
    assert await notify.notify_slack("hi") is False
    assert calls == []

    monkeypatch.setattr(notify.settings, "slack_webhook_url", "https://hooks.slack.test/x")
    assert await notify.notify_slack("hi") is False  # logged, not raised
    assert calls == [{"text": "hi"}]


@pytest.mark.asyncio
async def test_notify_slack_prefers_bot_dms_to_linked_users(monkeypatch):
    import httpx

    from app.services import notify

    posts = []

    def slack(request: httpx.Request) -> httpx.Response:
        posts.append((str(request.url), request.headers["authorization"], json.loads(request.content)))
        return httpx.Response(200, json={"ok": request.url.host == "slack.com"})

    real = httpx.AsyncClient
    monkeypatch.setattr(notify.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(slack), **kw))
    monkeypatch.setattr(notify.settings, "slack_webhook_url", "https://hooks.slack.test/x")
    monkeypatch.setattr(notify.settings, "slack_bot_token", "xoxb-test")
    monkeypatch.setattr(notify.settings, "slack_users", "U1:8,U2:9")
    assert await notify.notify_slack("hi") is True
    assert [(p[0], p[1], p[2]["channel"]) for p in posts] == [
        ("https://slack.com/api/chat.postMessage", "Bearer xoxb-test", "U1"),
        ("https://slack.com/api/chat.postMessage", "Bearer xoxb-test", "U2"),
    ]


@pytest.mark.asyncio
async def test_notify_slack_to_one_user_dms_only_them_and_never_the_webhook(monkeypatch):
    import httpx

    from app.services import notify

    channels = []

    def slack(request: httpx.Request) -> httpx.Response:
        channels.append(json.loads(request.content).get("channel", str(request.url)))
        return httpx.Response(200, json={"ok": True})

    real = httpx.AsyncClient
    monkeypatch.setattr(notify.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(slack), **kw))
    monkeypatch.setattr(notify.settings, "slack_webhook_url", "https://hooks.slack.test/x")
    monkeypatch.setattr(notify.settings, "slack_bot_token", "xoxb-test")
    monkeypatch.setattr(notify.settings, "slack_users", "U1:8,U2:9,U3:8")
    assert await notify.notify_slack("hi", user_id=8) is True
    assert channels == ["U1", "U3"]
    assert await notify.notify_slack("hi", user_id=5) is False  # not linked: no webhook fallback
    assert channels == ["U1", "U3"]


def test_signal_score_uses_direction_not_just_strength():
    from app.services.recommendation_engine import signal_score

    assert signal_score([]) == 50  # no signals: neutral
    assert signal_score([(40.0, {"net_buying": 1e6})]) == 70  # insider buying is bullish
    assert signal_score([(40.0, {"sentiment_change": -0.4})]) == 30  # a negative sentiment spike is bearish
    assert signal_score([(22.0, {"surprise_pct": 11.1})]) == 61  # a beat, not "weak at 22"


@pytest.mark.asyncio
async def test_news_comes_from_yahoo_rss(monkeypatch):
    import httpx

    from app.providers.yahoo import NEWS_RSS, YahooFinanceProvider

    feed = """<rss><channel><item><title>Acme &amp; Co wins order</title><link>https://example.com/a</link>
<pubDate>Mon, 14 Dec 2026 14:00:00 +0000</pubDate></item><item><title></title></item></channel></rss>"""

    def handle(request: httpx.Request) -> httpx.Response:
        assert str(request.url).startswith(NEWS_RSS) and request.url.params["s"] == "ACME.NS"
        return httpx.Response(200, text=feed)

    real = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handle), **kw))
    assert await YahooFinanceProvider().get_stock_news("ACME.NS") == [
        {"title": "Acme & Co wins order", "publisher": "Yahoo Finance", "link": "https://example.com/a",
         "provider_publish_time": 1797256800}]  # 14 Dec 2026 14:00 UTC

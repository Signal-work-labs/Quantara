"""When NSE trades: 9:15 to 15:30 IST on weekdays that aren't NSE trading holidays. The holidays come from NSE's
own list (nse_market.refresh_holidays, daily); until it has loaded, every weekday counts as a trading day."""

from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")

_holidays: frozenset[date] = frozenset()


def set_holidays(days: set[date]) -> None:
    global _holidays
    _holidays = frozenset(days)


def trading_day(day: date) -> bool:
    return day.weekday() < 5 and day not in _holidays


def nse_open(now: datetime | None = None) -> bool:
    ist = (now or datetime.now(UTC)).astimezone(IST)
    minutes = ist.hour * 60 + ist.minute
    return trading_day(ist.date()) and 9 * 60 + 15 <= minutes <= 15 * 60 + 30


def market_session(now: datetime | None = None) -> tuple[str, date]:
    """NSE's state now (open, pre_open, closed, holiday or weekend) and the date of the latest session that has begun."""
    ist = (now or datetime.now(UTC)).astimezone(IST)
    today = ist.date()
    if nse_open(now):
        return "open", today
    if trading_day(today) and ist.hour * 60 + ist.minute > 15 * 60 + 30:
        return "closed", today
    last = today - timedelta(days=1)
    while not trading_day(last):
        last -= timedelta(days=1)
    state = "pre_open" if trading_day(today) else "weekend" if today.weekday() >= 5 else "holiday"
    return state, last


def nse_traded_today(now: datetime | None = None) -> bool:
    """Whether today's session has begun (and maybe ended): from 9:15 IST on a weekday until midnight."""
    ist = (now or datetime.now(UTC)).astimezone(IST)
    return trading_day(ist.date()) and ist.hour * 60 + ist.minute >= 9 * 60 + 15

def quote_cutoffs(now: datetime) -> tuple[datetime, datetime]:
    """Oldest eligible trading timestamp for India and other markets, in naive UTC."""
    now = now.replace(tzinfo=UTC) if now.tzinfo is None else now.astimezone(UTC)
    ist = now.astimezone(IST)
    if nse_open(now):
        india = max(ist - timedelta(minutes=30), datetime.combine(ist.date(), time(9, 15), IST))
    else:
        india = _session_close(now)
    # Until an exchange calendar is wired for other markets, prefer unranked over stale.
    return india.astimezone(UTC).replace(tzinfo=None), now.replace(tzinfo=None) - timedelta(hours=24)


def _session_close(now: datetime) -> datetime:
    """15:00 IST of the latest NSE session that has finished (or is still open, outside market hours)."""
    ist = now.astimezone(IST)
    session = ist.date()
    if nse_open(now) or ist.time() < time(9, 15) or not trading_day(session):
        session -= timedelta(days=1)
    while not trading_day(session):
        session -= timedelta(days=1)
    return datetime.combine(session, time(15, 0), IST)


def last_close_cutoff(now: datetime) -> datetime:
    """Oldest Indian quote a screen still ranks, in naive UTC: the last finished session's close.

    Mid-session, only stocks someone watches get live quotes, so a screen holding out for those would shrink to them.
    """
    now = now.replace(tzinfo=UTC) if now.tzinfo is None else now.astimezone(UTC)
    return _session_close(now).astimezone(UTC).replace(tzinfo=None)


def quote_fresh(ticker: str, observed: datetime | None, now: datetime) -> bool:
    if observed is None:
        return False
    def naive_utc(stamp: datetime) -> datetime:
        return stamp.astimezone(UTC).replace(tzinfo=None) if stamp.tzinfo else stamp

    india, other = quote_cutoffs(now)
    return (india if ticker.endswith((".NS", ".BO")) else other) <= naive_utc(observed) <= naive_utc(now)

"""When NSE trades: Monday to Friday, 9:15 to 15:30 IST. Exchange holidays aren't known here, so on a holiday the
fast refresh simply finds no new trades."""

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")


def nse_open(now: datetime | None = None) -> bool:
    ist = (now or datetime.now(UTC)).astimezone(IST)
    minutes = ist.hour * 60 + ist.minute
    return ist.weekday() < 5 and 9 * 60 + 15 <= minutes <= 15 * 60 + 30


def nse_traded_today(now: datetime | None = None) -> bool:
    """Whether today's session has begun (and maybe ended): from 9:15 IST on a weekday until midnight."""
    ist = (now or datetime.now(UTC)).astimezone(IST)
    return ist.weekday() < 5 and ist.hour * 60 + ist.minute >= 9 * 60 + 15

def quote_cutoffs(now: datetime) -> tuple[datetime, datetime]:
    """Oldest eligible trading timestamp for India and other markets, in naive UTC."""
    now = now.replace(tzinfo=UTC) if now.tzinfo is None else now.astimezone(UTC)
    ist = now.astimezone(IST)
    if nse_open(now):
        india = max(ist - timedelta(minutes=30), datetime.combine(ist.date(), time(9, 15), IST))
    else:
        session = ist.date()
        if ist.time() < time(9, 15) or ist.weekday() >= 5:
            session -= timedelta(days=1)
        while session.weekday() >= 5:
            session -= timedelta(days=1)
        india = datetime.combine(session, time(15, 0), IST)
    # Until an exchange calendar is wired for other markets, prefer unranked over stale.
    return india.astimezone(UTC).replace(tzinfo=None), now.replace(tzinfo=None) - timedelta(hours=24)


def quote_fresh(ticker: str, observed: datetime | None, now: datetime) -> bool:
    if observed is None:
        return False
    def naive_utc(stamp: datetime) -> datetime:
        return stamp.astimezone(UTC).replace(tzinfo=None) if stamp.tzinfo else stamp

    india, other = quote_cutoffs(now)
    return (india if ticker.endswith((".NS", ".BO")) else other) <= naive_utc(observed) <= naive_utc(now)

"""Saved screener filters."""

from datetime import datetime

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select

from app.core.clock import utcnow
from app.core.dependencies import CurrentUser, DBSession
from app.models.saved_screen import SavedScreen
from app.models.stock import Stock

router = APIRouter()

MAX_SCREENS = 50


class ScreenIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    filters: dict[str, str] = Field(max_length=30)
    sort: str = Field(default="", max_length=40)
    # The stocks the screen shows now (its first page), followed forward from today's prices
    tickers: list[str] = Field(default=[], max_length=50)


class ScreenOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    filters: dict[str, str]
    sort: str
    created_at: datetime
    tracking_since: datetime | None = None


class TrackedStock(BaseModel):
    ticker: str
    name: str | None
    price_then: float
    price_now: float
    return_pct: float


class ScreenPerformance(BaseModel):
    since: datetime
    stocks: list[TrackedStock]  # best first; stocks with no current price are left out
    average_return_pct: float | None  # equal weight
    nifty_return_pct: float | None  # None when the index level isn't known for either end


async def _nifty() -> float | None:
    """The Nifty 50's latest level, or None when Yahoo didn't answer (the stored fallback isn't a real level)."""
    from app.api.v1.market import _FALLBACK_QUOTES, _get_quotes

    level = (await _get_quotes()).get("^NSEI")
    return level[0] if level and level != _FALLBACK_QUOTES["^NSEI"] else None


async def _baseline(db: DBSession, tickers: list[str]) -> dict | None:
    wanted = {t.strip().upper() for t in tickers if t.strip()}
    rows = (await db.execute(select(Stock.ticker, Stock.price).where(Stock.ticker.in_(wanted), Stock.price > 0))).all() if wanted else []
    if not rows:
        return None
    return {"since": utcnow().isoformat(), "nifty": await _nifty(), "prices": {t: float(p) for t, p in rows}}


@router.get("/", response_model=list[ScreenOut])
async def list_screens(current_user: CurrentUser, db: DBSession) -> list[SavedScreen]:
    query = select(SavedScreen).where(SavedScreen.user_id == int(current_user["id"])).order_by(SavedScreen.name)
    return list((await db.execute(query)).scalars().all())


@router.post("/", response_model=ScreenOut)
async def save_screen(body: ScreenIn, current_user: CurrentUser, db: DBSession) -> SavedScreen:
    """Save under a name; saving the same name again replaces it."""
    user_id = int(current_user["id"])
    name = body.name.strip()
    if not name:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Give the screen a name")
    screen = (
        await db.execute(select(SavedScreen).where(SavedScreen.user_id == user_id, SavedScreen.name == name))
    ).scalar_one_or_none()
    if screen is None:
        count = (await db.execute(select(func.count()).where(SavedScreen.user_id == user_id))).scalar_one()
        if count >= MAX_SCREENS:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=f"You can save up to {MAX_SCREENS} screens")
        screen = SavedScreen(user_id=user_id, name=name, filters=body.filters, sort=body.sort)
        db.add(screen)
    else:
        screen.filters, screen.sort = body.filters, body.sort
    screen.tracking = await _baseline(db, body.tickers)  # saving again starts the record afresh
    await db.commit()
    await db.refresh(screen)
    return screen


@router.get("/{screen_id}/performance", response_model=ScreenPerformance)
async def screen_performance(screen_id: int, current_user: CurrentUser, db: DBSession) -> ScreenPerformance:
    """How the stocks the screen showed when it was saved have done since, against the Nifty 50."""
    screen = await db.get(SavedScreen, screen_id)
    if screen is None or screen.user_id != int(current_user["id"]):
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Screen not found")
    if not screen.tracking:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="This screen wasn't tracked: save it again to start")
    then: dict[str, float] = screen.tracking["prices"]
    now = {t: (n, p) for t, n, p in (await db.execute(
        select(Stock.ticker, Stock.name, Stock.price).where(Stock.ticker.in_(then), Stock.price > 0))).all()}
    stocks = sorted((TrackedStock(ticker=t, name=now[t][0], price_then=then[t], price_now=float(now[t][1]),
                                  return_pct=round((float(now[t][1]) / then[t] - 1) * 100, 2)) for t in then if t in now),
                    key=lambda s: -s.return_pct)
    nifty_then, nifty_now = screen.tracking.get("nifty"), await _nifty()
    return ScreenPerformance(
        since=datetime.fromisoformat(screen.tracking["since"]), stocks=stocks,
        average_return_pct=round(sum(s.return_pct for s in stocks) / len(stocks), 2) if stocks else None,
        nifty_return_pct=round((nifty_now / nifty_then - 1) * 100, 2) if nifty_then and nifty_now else None,
    )


@router.delete("/{screen_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_screen(screen_id: int, current_user: CurrentUser, db: DBSession) -> None:
    screen = await db.get(SavedScreen, screen_id)
    if screen is None or screen.user_id != int(current_user["id"]):
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Screen not found")
    await db.delete(screen)
    await db.commit()

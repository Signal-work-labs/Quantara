"""Savings outside the portfolios, entered by hand: FDs, PPF and EPF grow at their rate until they mature; gold
follows the gold price (a gold ETF's) since the day it was entered; cash stays as entered."""

from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.core.dependencies import CurrentUser, DBSession
from app.models.other_asset import OtherAsset
from app.services.portfolio_history import daily_closes

router = APIRouter()

MAX_ASSETS = 50
CLASS = {"fd": "debt", "ppf": "debt", "epf": "debt", "gold": "gold", "cash": "cash"}
GROWS = ("fd", "ppf", "epf")
GOLD = "GOLDBEES.NS"  # the biggest gold ETF: its price moves with gold's in rupees
Closes = dict[date, float]


class AssetIn(BaseModel):
    kind: Literal["fd", "ppf", "epf", "gold", "cash"]
    name: str = Field(..., min_length=1, max_length=100)
    amount: float = Field(..., ge=0, le=1e11)
    as_of: date
    rate_pct: float | None = Field(None, ge=0, le=20, description="interest a year; FDs, PPF and EPF only")
    matures_on: date | None = Field(None, description="FDs, PPF and EPF: interest stops here; reminders a week before")


class AssetOut(AssetIn):
    id: int
    asset_class: str = Field(..., description="debt, gold or cash")
    value: float = Field(..., description="today's value: grown at its rate since as_of, or with the gold price")
    tracks_gold: bool = Field(False, description="gold valued at today's gold price; false: no price for as_of")


class AssetsOut(BaseModel):
    assets: list[AssetOut]
    total: float
    by_class: dict[str, float]


def close_on(closes: Closes, day: date) -> float | None:
    """The last close on or before `day`, if it's within a week (none for a day before the history starts)."""
    return next((c for d, c in sorted(closes.items(), reverse=True) if d <= day and day - d <= timedelta(days=7)), None)


def value_on(a: AssetIn | OtherAsset, today: date, gold: Closes | None = None) -> tuple[float, bool]:
    """Today's value, and whether gold follows the gold price."""
    if a.kind == "gold":
        then, now = close_on(gold or {}, a.as_of), close_on(gold or {}, today)
        return (round(a.amount * now / then, 2), True) if then and now else (a.amount, False)
    if not a.rate_pct or a.kind not in GROWS:
        return a.amount, False
    end = min(today, a.matures_on) if a.matures_on else today
    years = max(0, (end - a.as_of).days) / 365.25
    return round(float(a.amount * (1 + a.rate_pct / 100) ** years), 2), False


def _out(a: OtherAsset, today: date, gold: Closes | None) -> AssetOut:
    value, tracks = value_on(a, today, gold)
    return AssetOut(id=a.id, kind=a.kind, name=a.name, amount=a.amount, as_of=a.as_of,  # type: ignore[arg-type]
                    rate_pct=a.rate_pct, matures_on=a.matures_on, asset_class=CLASS[a.kind], value=value,
                    tracks_gold=tracks)


async def gold_closes(assets: list[OtherAsset]) -> Closes | None:
    golds = [a.as_of for a in assets if a.kind == "gold"]
    return await daily_closes(GOLD, min(golds)) if golds else None


def _check(body: AssetIn) -> None:
    if body.as_of > date.today():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="The balance date can't be in the future")
    if body.matures_on and (body.kind not in GROWS or body.matures_on < body.as_of):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail="Only FDs, PPF and EPF mature, and not before their balance date")


@router.get("/", response_model=AssetsOut)
async def list_assets(current_user: CurrentUser, db: DBSession) -> AssetsOut:
    rows = (await db.execute(select(OtherAsset).where(OtherAsset.user_id == int(current_user["id"]))
                             .order_by(OtherAsset.kind, OtherAsset.name))).scalars().all()
    gold = await gold_closes(list(rows))
    assets = [_out(a, date.today(), gold) for a in rows]
    by_class: dict[str, float] = {}
    for a in assets:
        by_class[a.asset_class] = by_class.get(a.asset_class, 0) + a.value
    return AssetsOut(assets=assets, total=sum(by_class.values()), by_class=by_class)


@router.post("/", response_model=AssetOut, status_code=status.HTTP_201_CREATED)
async def add_asset(body: AssetIn, current_user: CurrentUser, db: DBSession) -> AssetOut:
    _check(body)
    user_id = int(current_user["id"])
    if (await db.scalar(select(func.count()).where(OtherAsset.user_id == user_id)) or 0) >= MAX_ASSETS:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=f"You can add at most {MAX_ASSETS}")
    asset = OtherAsset(user_id=user_id, **body.model_dump())
    db.add(asset)
    await db.commit()
    await db.refresh(asset)
    return _out(asset, date.today(), await gold_closes([asset]))


async def _own(db: DBSession, asset_id: int, user_id: int) -> OtherAsset:
    asset = await db.get(OtherAsset, asset_id)
    if not asset or asset.user_id != user_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Not found")
    return asset


@router.put("/{asset_id}", response_model=AssetOut)
async def update_asset(asset_id: int, body: AssetIn, current_user: CurrentUser, db: DBSession) -> AssetOut:
    _check(body)
    asset = await _own(db, asset_id, int(current_user["id"]))
    for k, v in body.model_dump().items():
        setattr(asset, k, v)
    await db.commit()
    await db.refresh(asset)
    return _out(asset, date.today(), await gold_closes([asset]))


@router.delete("/{asset_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_asset(asset_id: int, current_user: CurrentUser, db: DBSession) -> None:
    await db.delete(await _own(db, asset_id, int(current_user["id"])))
    await db.commit()

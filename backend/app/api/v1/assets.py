"""Savings outside the portfolios, entered by hand: FDs, PPF and EPF grow at their rate; gold and cash stay as entered."""

from datetime import date
from typing import Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.core.dependencies import CurrentUser, DBSession
from app.models.other_asset import OtherAsset

router = APIRouter()

MAX_ASSETS = 50
CLASS = {"fd": "debt", "ppf": "debt", "epf": "debt", "gold": "gold", "cash": "cash"}


class AssetIn(BaseModel):
    kind: Literal["fd", "ppf", "epf", "gold", "cash"]
    name: str = Field(..., min_length=1, max_length=100)
    amount: float = Field(..., ge=0, le=1e11)
    as_of: date
    rate_pct: float | None = Field(None, ge=0, le=20, description="interest a year; FDs, PPF and EPF only")


class AssetOut(AssetIn):
    id: int
    asset_class: str = Field(..., description="debt, gold or cash")
    value: float = Field(..., description="today's value: the amount grown at its rate since as_of")


class AssetsOut(BaseModel):
    assets: list[AssetOut]
    total: float
    by_class: dict[str, float]


def value_on(a: AssetIn | OtherAsset, today: date) -> float:
    if not a.rate_pct or a.kind not in ("fd", "ppf", "epf"):
        return a.amount
    years = max(0, (today - a.as_of).days) / 365.25
    return round(float(a.amount * (1 + a.rate_pct / 100) ** years), 2)


def _out(a: OtherAsset, today: date) -> AssetOut:
    return AssetOut(id=a.id, kind=a.kind, name=a.name, amount=a.amount, as_of=a.as_of,  # type: ignore[arg-type]
                    rate_pct=a.rate_pct, asset_class=CLASS[a.kind], value=value_on(a, today))


def _check(body: AssetIn) -> None:
    if body.as_of > date.today():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="The balance date can't be in the future")


@router.get("/", response_model=AssetsOut)
async def list_assets(current_user: CurrentUser, db: DBSession) -> AssetsOut:
    rows = (await db.execute(select(OtherAsset).where(OtherAsset.user_id == int(current_user["id"]))
                             .order_by(OtherAsset.kind, OtherAsset.name))).scalars().all()
    assets = [_out(a, date.today()) for a in rows]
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
    return _out(asset, date.today())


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
    return _out(asset, date.today())


@router.delete("/{asset_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_asset(asset_id: int, current_user: CurrentUser, db: DBSession) -> None:
    await db.delete(await _own(db, asset_id, int(current_user["id"])))
    await db.commit()

"""Normalized, provider-neutral stock research inputs. No outbound requests."""
from datetime import date
from pathlib import Path
from typing import Literal, Protocol

from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, HttpUrl, model_validator

METRICS = {
    "roe_pct": "Return on equity",
    "roce_pct": "Return on capital employed",
    "revenue_cagr_3y_pct": "3-year revenue growth",
    "profit_cagr_3y_pct": "3-year profit growth",
    "revenue_growth_pct": "Revenue growth",
    "profit_margin_pct": "Profit margin",
    "debt_to_equity": "Debt / equity",
    "pe_ratio": "Price / earnings",
    "return_1y_pct": "1-year price return",
    "promoter_change_pp": "Promoter stake change",
    "dividend_yield_pct": "Dividend yield",
}
MARKET_METRICS = {"pe_ratio", "return_1y_pct", "dividend_yield_pct"}
MAX_FILE_BYTES = 8_000_000


class Observation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    value: FiniteFloat
    as_of: date
    source: str = Field(min_length=1, max_length=100, pattern=r"\S")
    source_url: HttpUrl
    # Filing metrics use one consistent accounting basis per stock.
    basis: Literal["consolidated", "standalone", "market", "ownership"]


class EquityRow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticker: str = Field(pattern=r"^[A-Z0-9&_-]{1,17}\.(NS|BO)$")
    metrics: dict[str, Observation] = Field(min_length=1, max_length=len(METRICS))

    @model_validator(mode="after")
    def check_metrics(self) -> "EquityRow":
        bases = set()
        for key, value in self.metrics.items():
            if key not in METRICS:
                raise ValueError("unknown scoring metric")
            if key in MARKET_METRICS:
                if value.basis != "market":
                    raise ValueError("market metric needs market basis")
            elif key == "promoter_change_pp":
                if value.basis != "ownership":
                    raise ValueError("promoter change needs ownership basis")
            else:
                if value.basis not in {"consolidated", "standalone"}:
                    raise ValueError("filing metric needs an accounting basis")
                bases.add(value.basis)
        if len(bases) > 1:
            raise ValueError("mixed consolidated and standalone figures")
        return self


class EquityBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: Literal[1]
    rows: list[EquityRow] = Field(min_length=1, max_length=6000)

    @model_validator(mode="after")
    def check_unique(self) -> "EquityBatch":
        if len({row.ticker for row in self.rows}) != len(self.rows):
            raise ValueError("duplicate ticker")
        return self


class StockFundamentalsProvider(Protocol):
    def load(self) -> EquityBatch: ...


def read_bounded(path: Path) -> bytes:
    with path.open("rb") as handle:
        raw = handle.read(MAX_FILE_BYTES + 1)
    if len(raw) > MAX_FILE_BYTES:
        raise ValueError("data export exceeds size limit")
    return raw


class FileFundamentalsProvider:
    def __init__(self, path: Path) -> None:
        self.path = path

    def load(self) -> EquityBatch:
        return EquityBatch.model_validate_json(read_bounded(self.path))

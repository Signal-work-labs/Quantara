"""Quarterly results keep cash, cash from operations and capital spending from the half-year and year-end filings

Revision ID: 20270101_0056
Revises: 20261229_0055
Create Date: 2027-01-01 15:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20270101_0056'
down_revision: str | None = '20261229_0055'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COLUMNS = ("cash", "operating_cash_flow", "capex")


def upgrade() -> None:
    # Nullable, no default: the results job fills them as it fetches each half-year filing again
    for name in COLUMNS:
        op.add_column("quarterly_results", sa.Column(name, sa.Float(), nullable=True))


def downgrade() -> None:
    for name in COLUMNS:
        op.drop_column("quarterly_results", name)

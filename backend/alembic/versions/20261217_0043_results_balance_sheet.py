"""Quarterly results: shareholders' profit, PBT, finance costs and the half-yearly balance sheet

Revision ID: 20261217_0043
Revises: 20261217_0042
Create Date: 2026-12-17 14:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261217_0043'
down_revision: str | None = '20261217_0042'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COLUMNS = ("owners_profit", "pbt", "finance_costs", "equity", "owners_equity", "borrowings", "assets", "current_liabilities")


def upgrade() -> None:
    for name in COLUMNS:
        op.add_column("quarterly_results", sa.Column(name, sa.Float(), nullable=True))


def downgrade() -> None:
    for name in COLUMNS:
        op.drop_column("quarterly_results", name)

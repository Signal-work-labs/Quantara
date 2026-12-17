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

# Column -> comment, matching the model
COLUMNS = {
    "owners_profit": "Profit attributable to shareholders", "pbt": "Profit before tax", "finance_costs": None,
    "equity": "Total equity, minorities included", "owners_equity": None, "borrowings": None, "assets": None,
    "current_liabilities": None,
}


def upgrade() -> None:
    for name, comment in COLUMNS.items():
        op.add_column("quarterly_results", sa.Column(name, sa.Float(), nullable=True, comment=comment))


def downgrade() -> None:
    for name in COLUMNS:
        op.drop_column("quarterly_results", name)

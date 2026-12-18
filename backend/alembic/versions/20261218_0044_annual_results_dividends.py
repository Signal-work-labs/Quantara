"""Annual results (the base of 3-year growth) and each NSE stock's dividends over the last year

Revision ID: 20261218_0044
Revises: 20261217_0043
Create Date: 2026-12-18 12:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261218_0044'
down_revision: str | None = '20261217_0043'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "annual_results",
        sa.Column("ticker", sa.String(20), primary_key=True),
        sa.Column("year_end", sa.Date(), primary_key=True),
        sa.Column("consolidated", sa.Boolean(), primary_key=True),
        sa.Column("revenue", sa.Float(), nullable=True, comment="null: looked for, not filed"),
        sa.Column("profit", sa.Float(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.add_column("stocks", sa.Column("dividend_ps_ttm", sa.Float(), nullable=True,
                                      comment="NSE: rupees a share gone ex in the last year"))


def downgrade() -> None:
    op.drop_column("stocks", "dividend_ps_ttm")
    op.drop_table("annual_results")

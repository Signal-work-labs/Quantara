"""Each quarter's EPS from NSE's older results filings, for P/E history

Revision ID: 20261218_0045
Revises: 20261218_0044
Create Date: 2026-12-18 14:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261218_0045'
down_revision: str | None = '20261218_0044'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "quarterly_eps",
        sa.Column("ticker", sa.String(20), primary_key=True),
        sa.Column("quarter_end", sa.Date(), primary_key=True),
        sa.Column("consolidated", sa.Boolean(), primary_key=True),
        sa.Column("eps", sa.Float(), nullable=True, comment="null: the filing has no EPS"),
    )


def downgrade() -> None:
    op.drop_table("quarterly_eps")

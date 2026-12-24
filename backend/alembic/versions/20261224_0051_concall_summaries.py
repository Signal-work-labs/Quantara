"""Stored earnings-call summaries, for segment and KPI history

Revision ID: 20261224_0051
Revises: 20261224_0050
Create Date: 2026-12-24 09:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261224_0051'
down_revision: str | None = '20261224_0050'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "concall_summaries",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("ticker", sa.String(20), nullable=False),
        sa.Column("pdf_url", sa.String(1000), nullable=False),
        sa.Column("quarter", sa.String(20), nullable=False, comment='As the call named it, e.g. "Q2 FY27"'),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("ticker", "pdf_url"),
    )
    op.create_index("ix_concall_summaries_ticker", "concall_summaries", ["ticker"])
    op.create_index("ix_concall_summaries_created_at", "concall_summaries", ["created_at"])


def downgrade() -> None:
    op.drop_table("concall_summaries")

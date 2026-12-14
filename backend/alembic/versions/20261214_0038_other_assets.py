"""Savings outside the portfolios (FDs, PPF, EPF, gold, cash), entered by hand

Revision ID: 20261214_0038
Revises: 20261212_0037
Create Date: 2026-12-14 12:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261214_0038'
down_revision: str | None = '20261212_0037'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "other_assets",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("kind", sa.String(8), nullable=False, comment="fd | ppf | epf | gold | cash"),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("amount", sa.Float(), nullable=False, comment="Balance on as_of"),
        sa.Column("as_of", sa.Date(), nullable=False),
        sa.Column("rate_pct", sa.Float(), nullable=True, comment="Interest a year, compounded yearly"),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_other_assets_user_id", "other_assets", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_other_assets_user_id", table_name="other_assets")
    op.drop_table("other_assets")

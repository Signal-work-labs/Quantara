"""Maturity date for FDs, PPF and EPF entered by hand

Revision ID: 20261216_0040
Revises: 20261215_passkeys
Create Date: 2026-12-16 12:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261216_0040'
down_revision: str | None = '20261215_passkeys'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("other_assets", sa.Column("matures_on", sa.Date(), nullable=True,
                                            comment="Interest stops; reminded a week before"))


def downgrade() -> None:
    op.drop_column("other_assets", "matures_on")

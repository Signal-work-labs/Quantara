"""Savings goals beyond retirement (house, education, car...)

Revision ID: 20261217_0041
Revises: 20261216_0040
Create Date: 2026-12-17 12:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261217_0041'
down_revision: str | None = '20261216_0040'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("goals", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "goals")

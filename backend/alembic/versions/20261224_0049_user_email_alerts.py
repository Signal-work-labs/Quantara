"""Per-user opt-in for alerts and digests by email

Revision ID: 20261224_0049
Revises: 20261222_0048
Create Date: 2026-12-24 07:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261224_0049'
down_revision: str | None = '20261222_0048'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("email_alerts", sa.Boolean(), server_default=sa.false(), nullable=False))


def downgrade() -> None:
    op.drop_column("users", "email_alerts")

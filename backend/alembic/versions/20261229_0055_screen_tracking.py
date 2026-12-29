"""Saved screens remember what they showed when saved, to follow it forward

Revision ID: 20261229_0055
Revises: 20261228_0054
Create Date: 2026-12-29 18:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261229_0055'
down_revision: str | None = '20261228_0054'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Nullable, no default: existing screens stay untracked until saved again; row security already covers the table
    op.add_column("saved_screens", sa.Column("tracking", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("saved_screens", "tracking")

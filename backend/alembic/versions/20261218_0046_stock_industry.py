"""Each stock's industry (Yahoo's, finer than sector), for peer comparisons

Revision ID: 20261218_0046
Revises: 20261218_0045
Create Date: 2026-12-18 17:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261218_0046'
down_revision: str | None = '20261218_0045'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("stocks", sa.Column("industry", sa.String(100), nullable=True, comment="Yahoo's industry, finer than sector: peers"))


def downgrade() -> None:
    op.drop_column("stocks", "industry")

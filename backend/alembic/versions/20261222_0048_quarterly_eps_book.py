"""Book value and share count beside each older-API quarter's EPS, for P/B history

Revision ID: 20261222_0048
Revises: 20261222_0047
Create Date: 2026-12-22 11:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261222_0048'
down_revision: str | None = '20261222_0047'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("quarterly_eps", sa.Column("book", sa.Float(), nullable=True,
                  comment="Shareholders' equity, rupees: half-year and year ends"))
    op.add_column("quarterly_eps", sa.Column("shares", sa.Float(), nullable=True,
                  comment="Paid-up capital over face value"))
    op.add_column("quarterly_eps", sa.Column("book_read", sa.Boolean(), server_default=sa.false(), nullable=False))
    # Only March and September filings carry a balance sheet, so only those are read again
    op.execute("update quarterly_eps set book_read = true where extract(month from quarter_end) not in (3, 9)")


def downgrade() -> None:
    for name in ("book_read", "shares", "book"):
        op.drop_column("quarterly_eps", name)

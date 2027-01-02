"""Verdict snapshots say what the verdict was based on: the AI research report, or the numbers alone.

Revision ID: 20270102_0058
Revises: 20270101_0057
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "20270102_0058"
down_revision: str | None = "20270101_0057"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

COMMENT = "ai: from the research report; data: numbers only"


def upgrade() -> None:
    op.add_column("verdict_snapshots", sa.Column("basis", sa.String(4), nullable=False, server_default="ai", comment=COMMENT))
    op.drop_constraint("uq_verdict_snapshot_day", "verdict_snapshots", type_="unique")
    op.create_unique_constraint("uq_verdict_snapshot_day", "verdict_snapshots", ["day", "ticker", "risk_level", "basis"])


def downgrade() -> None:
    op.execute("DELETE FROM verdict_snapshots WHERE basis <> 'ai'")
    op.drop_constraint("uq_verdict_snapshot_day", "verdict_snapshots", type_="unique")
    op.create_unique_constraint("uq_verdict_snapshot_day", "verdict_snapshots", ["day", "ticker", "risk_level"])
    op.drop_column("verdict_snapshots", "basis")

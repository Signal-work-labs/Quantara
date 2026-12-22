"""The parts of each daily verdict's score, so a verdict change can say what moved it

Revision ID: 20261222_0047
Revises: 20261218_0046
Create Date: 2026-12-22 07:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261222_0047'
down_revision: str | None = '20261218_0046'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PARTS = ("research_score", "signal_score", "risk_alignment_score", "macro_fit_score")


def upgrade() -> None:
    for name in PARTS:  # empty on snapshots taken before this
        op.add_column("verdict_snapshots", sa.Column(name, sa.Float(), nullable=True))


def downgrade() -> None:
    for name in PARTS:
        op.drop_column("verdict_snapshots", name)

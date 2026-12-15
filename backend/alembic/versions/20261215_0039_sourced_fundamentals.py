"""Source and effective date for each imported stock-scoring input."""

import sqlalchemy as sa

from alembic import op

revision = "20261215_0039"
down_revision = "20261214_0038"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("stocks", sa.Column("sourced_fundamentals", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("stocks", "sourced_fundamentals")

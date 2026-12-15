"""Store the actual NAV date used to compute fund returns."""

import sqlalchemy as sa

from alembic import op

revision = "20261215_0040"
down_revision = "20261215_0039"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("mutual_funds", sa.Column("returns_as_of", sa.Date(), nullable=True))


def downgrade() -> None:
    op.drop_column("mutual_funds", "returns_as_of")

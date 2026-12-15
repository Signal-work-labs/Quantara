"""Store account-scoped public passkey credentials."""

import sqlalchemy as sa

from alembic import op

revision = "20261215_passkeys"
down_revision = "20261215_0039"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("passkeys", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "passkeys")

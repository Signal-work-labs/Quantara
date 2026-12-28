"""Plans (free | premium) on users, and access requests from the Request access page

Revision ID: 20261228_0054
Revises: 20261227_0053
Create Date: 2026-12-28 12:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261228_0054'
down_revision: str | None = '20261227_0053'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("plan", sa.String(20), nullable=False, server_default="free"))
    # Everyone already here keeps what they had: Kosh, MCP tokens and email alerts
    op.execute("UPDATE users SET plan = 'premium'")
    # No user_id: not owned by an account, so no row policy; only /admin reads it
    op.create_table(
        "access_requests",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("email", sa.String(255), nullable=False),
        sa.Column("note", sa.String(500), nullable=False, server_default=""),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending",
                  comment="pending | approved | declined"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("decided_at", sa.DateTime(), nullable=True),
    )
    op.create_index("ix_access_requests_email", "access_requests", ["email"])


def downgrade() -> None:
    op.drop_table("access_requests")
    op.drop_column("users", "plan")

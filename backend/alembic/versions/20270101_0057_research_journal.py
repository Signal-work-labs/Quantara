"""Private research decision journal with owner-only request RLS.

Revision ID: 20270101_0057
Revises: 20270101_0056
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "20270101_0057"
down_revision: str | None = "20270101_0056"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OWNER = "user_id = NULLIF(current_setting('quantara.request_user_id', true), '')::integer"
POLICY = (
    "ALTER TABLE public.research_journals ENABLE ROW LEVEL SECURITY",
    f"CREATE POLICY request_owner ON public.research_journals FOR ALL TO quantara_api_request USING ({OWNER}) WITH CHECK ({OWNER})",
)


def upgrade() -> None:
    op.create_table(
        "research_journals",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("ticker", sa.String(40)),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("revisions", sa.JSON(), nullable=False),
    )
    op.create_index("ix_research_journals_user_id", "research_journals", ["user_id"])
    for statement in POLICY:
        op.execute(statement)


def downgrade() -> None:
    # Destructive to journal content; take/export a verified backup before downgrade.
    op.drop_table("research_journals")

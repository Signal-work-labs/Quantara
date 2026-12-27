"""Event reminders from the Events page

Revision ID: 20261227_0053
Revises: 20261227_0052
Create Date: 2026-12-27 12:00:00

"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = '20261227_0053'
down_revision: str | None = '20261227_0052'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


OWNER = "user_id = NULLIF(current_setting('quantara.request_user_id', true), '')::integer"
# Owner-only for API requests, like price_alerts (20261227_0052); test_request_rls applies these too
POLICY = (
    "ALTER TABLE public.event_reminders ENABLE ROW LEVEL SECURITY",
    f"CREATE POLICY request_owner ON public.event_reminders FOR ALL TO quantara_api_request USING ({OWNER}) WITH CHECK ({OWNER})",
)


def upgrade() -> None:
    op.create_table(
        "event_reminders",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("ticker", sa.String(40), nullable=False, comment="Stock ticker, or the NSE symbol for an IPO"),
        sa.Column("kind", sa.String(20), nullable=False, comment="results | corporate_action | ipo"),
        sa.Column("event_date", sa.Date(), nullable=False),
        sa.Column("label", sa.String(200), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("sent_at", sa.DateTime(), nullable=True),
        sa.UniqueConstraint("user_id", "ticker", "kind", "event_date"),
    )
    op.create_index("ix_event_reminders_user_id", "event_reminders", ["user_id"])
    op.create_index("ix_event_reminders_event_date", "event_reminders", ["event_date"])
    for statement in POLICY:
        op.execute(statement)


def downgrade() -> None:
    op.drop_table("event_reminders")

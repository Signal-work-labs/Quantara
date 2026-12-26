"""Protect ownership-scoped tables even when an HTTP query omits its owner filter.

Revision ID: 20261227_0052
Revises: 20261224_0051
"""

from collections.abc import Sequence

from alembic import op

revision: str = "20261227_0052"
down_revision: str | None = "20261224_0051"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ROLE = "quantara_api_request"
OWNER_TABLES = (
    "portfolios",
    "other_assets",
    "saved_screens",
    "watchlist_items",
    "price_alerts",
    "recommendations",
)
CHILD_TABLES = ("portfolio_positions", "portfolio_funds", "portfolio_trades", "portfolio_values")
ACTOR = "NULLIF(current_setting('quantara.request_user_id', true), '')::integer"


def upgrade() -> None:
    # PostgreSQL roles are cluster-wide (CI uses separate app/test databases).
    # Never reuse a privileged role or silently change an existing role's attributes.
    op.execute(f"""
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{ROLE}') THEN
                CREATE ROLE {ROLE} NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS
                    NOCREATEDB NOCREATEROLE NOREPLICATION;
            END IF;
            IF EXISTS (
                SELECT 1 FROM pg_roles r WHERE r.rolname = '{ROLE}'
                AND (r.rolsuper OR r.rolbypassrls OR r.rolcanlogin OR r.rolinherit
                    OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication
                    OR EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid)
                    OR EXISTS (SELECT 1 FROM pg_class c WHERE c.relowner = r.oid))
            ) THEN
                RAISE EXCEPTION 'Unsafe existing Quantara request role';
            END IF;
        END $$;
    """)
    op.execute(f"GRANT {ROLE} TO CURRENT_USER")
    op.execute(f"GRANT USAGE ON SCHEMA public TO {ROLE}")
    # Existing API operations also read/write shared market data and authenticate against
    # users/API tokens. Those tables are not covered by these ownership policies.
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {ROLE}")
    op.execute(f"""
        DO $$
        BEGIN
            IF to_regclass('public.alembic_version') IS NOT NULL THEN
                REVOKE ALL ON public.alembic_version FROM {ROLE};
            END IF;
        END $$;
    """)
    op.execute(f"GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO {ROLE}")
    op.execute(
        f"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {ROLE}"
    )
    op.execute(
        f"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO {ROLE}"
    )

    for table in OWNER_TABLES:
        _owner_policy(table, f"user_id = {ACTOR}")
    for table in CHILD_TABLES:
        _owner_policy(
            table,
            f"EXISTS (SELECT 1 FROM public.portfolios p WHERE p.id = {table}.portfolio_id AND p.user_id = {ACTOR})",
        )

    # Deliberately shared chats remain readable by signed-in users, never anonymous.
    # The owner policy is the only policy that permits writes.
    _owner_policy("shared_chats", f"user_id = {ACTOR}")
    op.execute(f"""
        CREATE POLICY request_shared_read ON public.shared_chats FOR SELECT TO {ROLE}
        USING (listed AND {ACTOR} IS NOT NULL)
    """)


def _owner_policy(table: str, predicate: str) -> None:
    op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY request_owner ON public.{table} FOR ALL TO {ROLE} USING ({predicate}) WITH CHECK ({predicate})"
    )


def downgrade() -> None:
    op.execute("DROP POLICY request_shared_read ON public.shared_chats")
    for table in (*OWNER_TABLES, *CHILD_TABLES, "shared_chats"):
        op.execute(f"DROP POLICY request_owner ON public.{table}")
        op.execute(f"ALTER TABLE public.{table} DISABLE ROW LEVEL SECURITY")
    op.execute(
        f"ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM {ROLE}"
    )
    op.execute(
        f"ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE USAGE, SELECT ON SEQUENCES FROM {ROLE}"
    )
    op.execute(f"REVOKE SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public FROM {ROLE}")
    op.execute(f"REVOKE USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public FROM {ROLE}")
    op.execute(f"REVOKE USAGE ON SCHEMA public FROM {ROLE}")
    # Keep the cluster-wide NOLOGIN role/membership: another database may still use it.

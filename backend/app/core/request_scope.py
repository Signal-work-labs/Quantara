"""Transaction-local database identity for HTTP requests.

This is defense in depth against missed ownership filters, not a boundary
against arbitrary SQL execution with the underlying service credential.
"""

from sqlalchemy import event, text
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session, SessionTransaction

from app.core.config import settings

ACTOR = "quantara.request_user_id"
SET_ACTOR = text("SELECT set_config('quantara.request_user_id', :actor, true)")


class RequestSession(Session):
    """Only HTTP dependencies use this role; scheduled jobs retain their own sessions."""


@event.listens_for(RequestSession, "after_begin")
def _scope_transaction(
    session: RequestSession, transaction: SessionTransaction, connection: Connection
) -> None:
    if transaction.nested:
        return
    # SET LOCAL is reset on commit/rollback, including when the pooled connection
    # is reused. Reapply the verified actor on every subsequent transaction.
    connection.exec_driver_sql("SET LOCAL ROLE quantara_api_request")
    connection.execute(SET_ACTOR, {"actor": session.info.get(ACTOR, "")})


async def bind_request_user(db: AsyncSession, user_id: int) -> None:
    """Bind only after verified authentication; never accept an ID from request data."""
    if not isinstance(db.sync_session, RequestSession):
        # Existing test fixtures use an unscoped owner session. Never accept an
        # accidentally unscoped authentication dependency in production.
        if settings.is_production:
            raise RuntimeError("Authentication requires a scoped database session")
        return
    actor = str(user_id)
    previous = db.info.get(ACTOR)
    if previous is not None and previous != actor:
        raise RuntimeError("Cannot switch identity within a request")
    db.info[ACTOR] = actor
    await db.execute(SET_ACTOR, {"actor": actor})

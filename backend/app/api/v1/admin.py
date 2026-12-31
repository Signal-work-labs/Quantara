"""Admin page: approve or decline access requests (approving emails an invite link), add someone directly, and set
each user's plan."""

from datetime import datetime
from typing import Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, EmailStr
from sqlalchemy import select

from app.api.v1.audit import create_audit_log
from app.core.clock import utcnow
from app.core.config import settings
from app.core.dependencies import AdminUser, DBSession, RedisClient
from app.models.access_request import AccessRequest
from app.models.user import User
from app.services.invites import DEFAULT_DAYS, create_invite
from app.services.notify import send_email

router = APIRouter()


class AccessRequestOut(BaseModel):
    id: int
    email: str
    note: str
    created_at: datetime


class Approved(BaseModel):
    link: str
    emailed: bool


class AddAccess(BaseModel):
    email: EmailStr


class UserRow(BaseModel):
    id: int
    email: str
    plan: str
    is_active: bool
    created_at: datetime


class PlanUpdate(BaseModel):
    plan: Literal["free", "premium"]


async def _pending(db: DBSession, request_id: int) -> AccessRequest:
    row = await db.get(AccessRequest, request_id)
    if row is None or row.status != "pending":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No pending request with that id")
    return row


@router.get("/requests", response_model=list[AccessRequestOut])
async def list_requests(admin: AdminUser, db: DBSession) -> list[AccessRequest]:
    rows = await db.execute(select(AccessRequest).where(AccessRequest.status == "pending").order_by(AccessRequest.id))
    return list(rows.scalars())


@router.post("/requests/{request_id}/approve", response_model=Approved)
async def approve_request(request_id: int, admin: AdminUser, db: DBSession, redis: RedisClient) -> Approved:
    return await _approve(await _pending(db, request_id), admin, db, redis)


@router.post("/access", response_model=Approved)
async def add_access(body: AddAccess, admin: AdminUser, db: DBSession, redis: RedisClient) -> Approved:
    """Let someone in without waiting for them to ask: approves their pending request, or records a new one."""
    email = body.email.lower()
    if await db.scalar(select(User.id).where(User.email == email)) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="That address already has an account")
    row = await db.scalar(select(AccessRequest).where(AccessRequest.email == email, AccessRequest.status == "pending"))
    if row is None:
        row = AccessRequest(email=email, note="Added by an admin", status="pending")
        db.add(row)
        await db.flush()
    return await _approve(row, admin, db, redis)


async def _approve(row: AccessRequest, admin: AdminUser, db: DBSession, redis: RedisClient) -> Approved:
    code = await create_invite(redis, note=row.email)
    link = f"{settings.frontend_url.rstrip('/')}/register?invite={code}"
    row.status, row.decided_at = "approved", utcnow()
    await db.commit()
    emailed = await send_email(
        row.email, "Your Quantara invite",
        f"Your request to join Quantara was approved.\n\nCreate your account with this link. It works once, "
        f"for {DEFAULT_DAYS} days:\n{link}\n\nOr choose Sign in with Google on the sign-in page, with this address.\n",
    )
    await create_audit_log(db, user_id=int(admin["id"]), action="approve_access", entity="access_request",
                           entity_id=str(row.id), data={"emailed": emailed})
    return Approved(link=link, emailed=emailed)


@router.post("/requests/{request_id}/decline", status_code=status.HTTP_204_NO_CONTENT)
async def decline_request(request_id: int, admin: AdminUser, db: DBSession) -> None:
    row = await _pending(db, request_id)
    row.status, row.decided_at = "declined", utcnow()
    await db.commit()
    await create_audit_log(db, user_id=int(admin["id"]), action="decline_access", entity="access_request",
                           entity_id=str(row.id))


@router.get("/users", response_model=list[UserRow])
async def list_users(admin: AdminUser, db: DBSession) -> list[User]:
    return list((await db.execute(select(User).order_by(User.id))).scalars())


@router.put("/users/{user_id}/plan", response_model=UserRow)
async def set_plan(user_id: int, body: PlanUpdate, admin: AdminUser, db: DBSession) -> User:
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    user.plan = body.plan
    await db.commit()
    await db.refresh(user)
    await create_audit_log(db, user_id=int(admin["id"]), action="set_plan", entity="user",
                           entity_id=str(user.id), data={"plan": body.plan})
    return user

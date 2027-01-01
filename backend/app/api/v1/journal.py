"""Personal research decisions: record evidence, revisit, and preserve earlier reasoning."""

from datetime import date, datetime
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy import func, select

from app.core.clock import utcnow
from app.core.dependencies import CurrentUser, DBSession
from app.models.research_journal import ResearchJournal
from app.models.user import User

router = APIRouter()
MAX_ENTRIES = 100
MAX_REVISIONS = 24

Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
RequiredNotes = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
Notes = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]
Decision = Literal["researching", "watching", "conviction_changed", "no_action", "closed"]


class Snapshot(BaseModel):
    """All contents are user-entered, not retrieved or scored by Quantara."""

    model_config = ConfigDict(extra="forbid")
    title: Title
    thesis: RequiredNotes
    decision: Decision
    evidence: Notes = ""
    evidence_as_of: date | None = None
    risks: Notes = ""
    review_on: date | None = None

    @model_validator(mode="after")
    def dated_evidence(self) -> "Snapshot":
        if bool(self.evidence) != (self.evidence_as_of is not None):
            raise ValueError("Evidence notes and their as-of date must be supplied together")
        return self


class SnapshotInput(Snapshot):
    @model_validator(mode="after")
    def evidence_not_future(self) -> "SnapshotInput":
        if self.evidence_as_of is not None and self.evidence_as_of > datetime.now(ZoneInfo("Asia/Kolkata")).date():
            raise ValueError("Evidence cannot be dated in the future")
        return self


class JournalCreate(SnapshotInput):
    ticker: Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9&.\-^=]{1,40}$")] | None = None


class JournalRevise(SnapshotInput):
    expected_version: int = Field(ge=1, le=MAX_REVISIONS)
    reason: RequiredNotes


class JournalSnapshot(Snapshot):
    version: int
    recorded_at: datetime
    reason: Notes = ""


class JournalSummary(BaseModel):
    id: int
    ticker: str | None
    created_at: datetime
    updated_at: datetime
    title: str
    decision: Decision
    review_on: date | None
    version: int


class JournalDetail(JournalSummary):
    revisions: list[JournalSnapshot]


def _owner(current_user: CurrentUser) -> int:
    # The shared demo login must not expose private writing, even if seeded.
    if current_user.get("is_demo"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Research journal requires a personal account")
    return int(current_user["id"])


def _summary(row: ResearchJournal) -> JournalSummary:
    latest = JournalSnapshot.model_validate(row.revisions[-1])
    return JournalSummary(
        id=row.id, ticker=row.ticker, created_at=row.created_at, updated_at=row.updated_at,
        title=latest.title, decision=latest.decision, review_on=latest.review_on,
        version=latest.version,
    )


def journal_detail(row: ResearchJournal) -> JournalDetail:
    return JournalDetail(
        **_summary(row).model_dump(),
        revisions=[JournalSnapshot.model_validate(r) for r in row.revisions],
    )


def _snapshot(request: Snapshot, version: int, now: datetime, reason: str = "") -> dict:
    values = Snapshot.model_validate(request.model_dump(include=set(Snapshot.model_fields))).model_dump()
    return JournalSnapshot(**values, version=version, recorded_at=now, reason=reason).model_dump(mode="json")


async def _find(db: DBSession, owner: int, entry_id: int, *, lock: bool = False) -> ResearchJournal:
    stmt = select(ResearchJournal).where(ResearchJournal.id == entry_id, ResearchJournal.user_id == owner)
    if lock:
        stmt = stmt.with_for_update()
    row = (await db.execute(stmt)).scalar_one_or_none()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Journal entry not found")
    return row


def _check_version(row: ResearchJournal, expected: int) -> None:
    if len(row.revisions) != expected:
        raise HTTPException(status.HTTP_409_CONFLICT, "Entry changed elsewhere. Reopen it before saving.")


@router.get("/", response_model=list[JournalSummary])
async def list_journals(current_user: CurrentUser, db: DBSession) -> list[JournalSummary]:
    # Only the latest snapshot is needed for the list; don't load every prior thesis.
    rows = (await db.execute(select(
        ResearchJournal.id, ResearchJournal.ticker, ResearchJournal.created_at, ResearchJournal.updated_at,
        ResearchJournal.revisions[-1].label("latest"),
    ).where(ResearchJournal.user_id == _owner(current_user))
        .order_by(ResearchJournal.updated_at.desc(), ResearchJournal.id.desc()))).all()
    results = []
    for row in rows:
        latest = JournalSnapshot.model_validate(row.latest)
        results.append(JournalSummary(
            id=row.id, ticker=row.ticker, created_at=row.created_at, updated_at=row.updated_at,
            title=latest.title, decision=latest.decision, review_on=latest.review_on, version=latest.version,
        ))
    return results


@router.get("/{entry_id}", response_model=JournalDetail)
async def get_journal(entry_id: int, current_user: CurrentUser, db: DBSession) -> JournalDetail:
    return journal_detail(await _find(db, _owner(current_user), entry_id))


@router.post("/", response_model=JournalDetail, status_code=status.HTTP_201_CREATED)
async def create_journal(body: JournalCreate, current_user: CurrentUser, db: DBSession) -> JournalDetail:
    owner = _owner(current_user)
    # Serialize the entry limit per account, including concurrent requests.
    await db.execute(select(User.id).where(User.id == owner).with_for_update())
    count = (await db.execute(select(func.count()).select_from(ResearchJournal)
        .where(ResearchJournal.user_id == owner))).scalar_one()
    if count >= MAX_ENTRIES:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Journal limit is {MAX_ENTRIES} entries; export and remove old entries first")
    now = utcnow()
    row = ResearchJournal(
        user_id=owner, ticker=body.ticker.upper() if body.ticker else None, created_at=now,
        updated_at=now, revisions=[_snapshot(body, 1, now)],
    )
    db.add(row)
    await db.commit()
    return journal_detail(row)


@router.post("/{entry_id}/revisions", response_model=JournalDetail)
async def revise_journal(entry_id: int, body: JournalRevise, current_user: CurrentUser, db: DBSession) -> JournalDetail:
    row = await _find(db, _owner(current_user), entry_id, lock=True)
    _check_version(row, body.expected_version)
    if len(row.revisions) >= MAX_REVISIONS:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Entry has {MAX_REVISIONS} snapshots; start a new entry to preserve this history")
    now = utcnow()
    row.revisions = [*row.revisions, _snapshot(body, body.expected_version + 1, now, body.reason)]
    row.updated_at = now
    await db.commit()
    return journal_detail(row)


@router.delete("/{entry_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_journal(
    entry_id: int, current_user: CurrentUser, db: DBSession,
    expected_version: Annotated[int, Query(ge=1, le=MAX_REVISIONS)],
) -> None:
    row = await _find(db, _owner(current_user), entry_id, lock=True)
    _check_version(row, expected_version)
    await db.delete(row)
    await db.commit()

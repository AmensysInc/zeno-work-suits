"""The public side of meeting guest links: no sign-in needed.

A guest's request is identified by its id plus the secret key handed out when
they asked to join, sent in the X-Guest-Key header (never in the URL, so it
stays out of server logs).
"""

from typing import Annotated
from fastapi import APIRouter, Header, Response
from app.api.deps import DB
from app.schemas.meeting import GuestAsk, GuestCheck, GuestMeetingOut, GuestTicket
from app.services import guests

router = APIRouter(prefix="/guest", tags=["Meeting guests"])
Key = Annotated[str, Header(alias="X-Guest-Key")]


@router.get("/meetings/{code}", response_model=GuestMeetingOut)
def meeting(code: str, db: DB):
    return guests.info(db, code)


@router.post("/meetings/{code}/requests", response_model=GuestTicket, status_code=201)
def ask(code: str, data: GuestAsk, db: DB):
    return guests.ask(db, code, data.name)


@router.get("/requests/{id}", response_model=GuestCheck)
def check(id: int, db: DB, key: Key = ""):
    return guests.check(db, id, key)


@router.delete("/requests/{id}", status_code=204)
def cancel(id: int, db: DB, key: Key = ""):
    guests.cancel(db, id, key)
    return Response(status_code=204)

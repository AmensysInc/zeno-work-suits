"""Guest links: people outside the company join a meeting's call, like Meet or Zoom.

The organizer (or an admin) turns on a public link, /join/<code>. Anyone with
the link can ask to join by giving a name; they wait in the lobby until the
organizer or an admin admits or denies them. Only admitted guests get a call
token. Every date of a repeating meeting shares one link, and the link opens
whichever date is current or next.
"""

import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import select, update

from app.models import Meeting, MeetingGuest, Notification
from app.services import calls, meetings
from app.services.access import is_admin

# The lobby opens with the Join button: 15 minutes before the start.
OPENS_BEFORE = timedelta(minutes=15)
# Meetings run over; guests may still come in for a while after the end.
CLOSES_AFTER = timedelta(hours=2)
# A waiting guest's page checks in every few seconds; one that stops is gone.
PRESENT_FOR = timedelta(seconds=45)
MAX_WAITING = 20


def _now():
    return datetime.now(timezone.utc)


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def _state(meeting, now=None) -> str:
    now = now or _now()
    if now < _utc(meeting.starts_at) - OPENS_BEFORE:
        return "EARLY"
    if now > _utc(meeting.ends_at) + CLOSES_AFTER:
        return "ENDED"
    return "OPEN"


def _present(guest, now=None) -> bool:
    return _utc(guest.last_seen_at) > (now or _now()) - PRESENT_FOR


# --- Organizer side -----------------------------------------------------------


def _series(db, meeting):
    if not meeting.series_id:
        return [meeting]
    return db.scalars(select(Meeting).where(Meeting.series_id == meeting.series_id)).all()


def _host(db, actor, id) -> Meeting:
    """The organizer or an admin: they share the link and admit guests."""
    meeting = meetings.visible(db, actor, id)
    if meeting.organizer_id != actor.id and not is_admin(actor):
        raise HTTPException(403, "Only the organizer or an admin can manage guests")
    return meeting


def turn_on(db, actor, id, renew=False):
    """Creates the guest link (for the whole series), or a new one with renew."""
    meeting = _host(db, actor, id)
    old = meeting.guest_code
    if old and not renew:
        return meetings.visible(db, actor, id)
    code = secrets.token_urlsafe(12)
    for m in _series(db, meeting):
        if m.guest_code == old or m.id == meeting.id:
            m.guest_code = code
    db.commit()
    return meetings.visible(db, actor, id)


def turn_off(db, actor, id):
    """Turns the link off; anyone still waiting is turned away."""
    meeting = _host(db, actor, id)
    old = meeting.guest_code
    linked = [m for m in _series(db, meeting) if old and m.guest_code == old] or [meeting]
    ids = [m.id for m in linked]
    for m in linked:
        m.guest_code = None
    db.execute(
        update(MeetingGuest)
        .where(MeetingGuest.meeting_id.in_(ids), MeetingGuest.status == "PENDING")
        .values(status="DENIED", decided_by_id=actor.id, decided_at=_now())
    )
    db.commit()
    return meetings.visible(db, actor, id)


def lobby(db, actor, id):
    """Guests waiting right now, then the ones let in, oldest first."""
    _host(db, actor, id)
    now = _now()
    rows = db.scalars(
        select(MeetingGuest)
        .where(MeetingGuest.meeting_id == id, MeetingGuest.status.in_(("PENDING", "ADMITTED")))
        .order_by(MeetingGuest.id)
    ).all()
    return [g for g in rows if g.status == "ADMITTED" or _present(g, now)]


def _guest(db, meeting_id, guest_id) -> MeetingGuest:
    guest = db.get(MeetingGuest, guest_id)
    if not guest or guest.meeting_id != meeting_id:
        raise HTTPException(404, "Guest not found")
    return guest


def admit(db, actor, id, guest_id):
    _host(db, actor, id)
    guest = _guest(db, id, guest_id)
    if guest.status not in ("PENDING", "ADMITTED"):
        raise HTTPException(409, "This guest is no longer asking to join")
    guest.status = "ADMITTED"
    guest.decided_by_id, guest.decided_at = actor.id, _now()
    db.commit()
    return guest


def deny(db, actor, id, guest_id):
    """Turns a waiting guest away, or removes an admitted one from the call."""
    _host(db, actor, id)
    guest = _guest(db, id, guest_id)
    was_in = guest.status == "ADMITTED"
    guest.status = "DENIED"
    guest.decided_by_id, guest.decided_at = actor.id, _now()
    db.commit()
    if was_in and calls.enabled():
        calls.remove_guest(id, guest.id)
    return guest


# --- Guest side (no sign-in) ----------------------------------------------------


def by_code(db, code: str) -> Meeting:
    """The date the link opens: the current or next one, else the last."""
    rows = db.scalars(
        select(Meeting).where(Meeting.guest_code == code).order_by(Meeting.starts_at, Meeting.id)
    ).all() if code else []
    if not rows:
        raise HTTPException(404, "This meeting link is not valid or has been turned off")
    now = _now()
    return next((m for m in rows if _state(m, now) != "ENDED"), rows[-1])


def info(db, code):
    meeting = by_code(db, code)
    organizer = meeting.organizer
    return {
        "title": meeting.title,
        "organizer": f"{organizer.first_name} {organizer.last_name}".strip(),
        "starts_at": meeting.starts_at,
        "ends_at": meeting.ends_at,
        "state": _state(meeting),
        "calls_enabled": calls.enabled(),
    }


def ask(db, code, name: str):
    meeting = by_code(db, code)
    state = _state(meeting)
    if state == "EARLY":
        raise HTTPException(409, "The meeting has not opened yet. Come back 15 minutes before it starts")
    if state == "ENDED":
        raise HTTPException(409, "This meeting has ended")
    if not calls.enabled():
        raise HTTPException(503, "Video calls are not set up on this server")
    now = _now()
    waiting = db.scalars(
        select(MeetingGuest).where(
            MeetingGuest.meeting_id == meeting.id, MeetingGuest.status == "PENDING"
        )
    ).all()
    if sum(_present(g, now) for g in waiting) >= MAX_WAITING:
        raise HTTPException(429, "Too many people are waiting to join. Try again in a minute")
    key = secrets.token_urlsafe(24)
    guest = MeetingGuest(
        meeting_id=meeting.id, name=name, key_hash=_hash(key), status="PENDING", last_seen_at=now
    )
    db.add(guest)
    db.flush()
    # The organizer hears about it even when they are not in the call yet.
    db.add(
        Notification(
            user_id=meeting.organizer_id,
            actor_id=None,
            kind="call",
            title=f"{name} (guest) is asking to join “{meeting.title}”",
            body="Admit them from the meeting or its call",
            link=f"/calendar?meeting={meeting.id}",
        )
    )
    db.commit()
    return {"id": guest.id, "key": key, "status": guest.status}


def _mine(db, guest_id, key) -> MeetingGuest:
    guest = db.get(MeetingGuest, guest_id)
    if not guest or not key or not secrets.compare_digest(guest.key_hash, _hash(key)):
        raise HTTPException(404, "Request not found")
    return guest


def check(db, guest_id, key):
    """The guest's page asks every few seconds; once admitted it gets a call token."""
    guest = _mine(db, guest_id, key)
    meeting = db.get(Meeting, guest.meeting_id)
    if guest.status == "PENDING":
        guest.last_seen_at = _now()
        db.commit()
    result = {"status": guest.status, "join": None}
    if guest.status == "ADMITTED":
        if _state(meeting) == "ENDED" or not meeting.guest_code:
            return {"status": "ENDED", "join": None}
        if calls.enabled():
            result["join"] = calls.guest_join(meeting.id, guest)
    return result


def cancel(db, guest_id, key):
    guest = _mine(db, guest_id, key)
    if guest.status == "PENDING":
        guest.status = "CANCELLED"
        db.commit()

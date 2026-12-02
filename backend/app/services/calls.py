"""Video calls on a self-hosted LiveKit server.

Each project has one call room, "project-<id>", for its chat; each calendar
meeting has its own, "meeting-<id>". Only people who can open the project, or
who organize or are invited to the meeting, get a join token.
"""

import json
import time

import httpx
import jwt
from fastapi import HTTPException

from app.core.config import settings
from app.models import ChatMessage
from app.services import meetings, notifications
from app.services.access import project_access

TOKEN_TTL_SECONDS = 2 * 60 * 60
GUEST_TOKEN_TTL_SECONDS = 10 * 60
CALL_STARTED = "📞 started a video call"


def enabled() -> bool:
    return bool(settings.livekit_api_key and settings.livekit_api_secret)


def room_name(project_id: int) -> str:
    return f"project-{project_id}"


def _full_name(user) -> str:
    return f"{user.first_name} {user.last_name}".strip()


def _token(
    identity: str, grants: dict, name: str = "", metadata: str = "", ttl: int = TOKEN_TTL_SECONDS
) -> str:
    now = int(time.time())
    claims = {
        "iss": settings.livekit_api_key,
        "sub": identity,
        "jti": f"{identity}-{now}",
        "nbf": now - 10,
        "exp": now + ttl,
        "video": grants,
    }
    if name:
        claims["name"] = name
    if metadata:
        claims["metadata"] = metadata
    return jwt.encode(claims, settings.livekit_api_secret, algorithm="HS256")


def meeting_room(meeting_id: int) -> str:
    return f"meeting-{meeting_id}"


def participants(project_id: int) -> list[dict]:
    """Who is in the project's call right now; empty when no call is running."""
    return _participants(room_name(project_id))


def _participants(room: str) -> list[dict]:
    token = _token("zeno-backend", {"roomAdmin": True, "room": room})
    try:
        response = httpx.post(
            f"{settings.livekit_api_url.rstrip('/')}/twirp/livekit.RoomService/ListParticipants",
            json={"room": room},
            headers={"Authorization": f"Bearer {token}"},
            timeout=5,
        )
    except httpx.HTTPError:
        raise HTTPException(503, "The call server is not reachable")
    if response.status_code == 404:  # no participants yet, so the room does not exist
        return []
    if response.status_code >= 400:
        raise HTTPException(503, "The call server is not reachable")
    people = []
    for p in response.json().get("participants", []):
        try:
            meta = json.loads(p.get("metadata") or "{}")
        except ValueError:
            meta = {}
        people.append(
            {
                "identity": p.get("identity", ""),
                "name": p.get("name") or p.get("identity", ""),
                "user_id": meta.get("user_id"),
            }
        )
    return people


def status(db, actor, project_id: int) -> dict:
    project_access(db, project_id, actor)
    if not enabled():
        return {"enabled": False, "active": False, "participants": []}
    people = participants(project_id)
    return {"enabled": True, "active": bool(people), "participants": people}


def join(db, actor, project_id: int) -> dict:
    project = project_access(db, project_id, actor)
    if not enabled():
        raise HTTPException(503, "Video calls are not set up on this server")
    if not participants(project_id):
        # The first person in posts to the project chat, so the team sees the call.
        db.add(ChatMessage(project_id=project_id, user_id=actor.id, body=CALL_STARTED))
        notifications.call_started(db, actor, project)
        db.commit()
    return _join_token(actor, room_name(project_id))


def meeting_status(db, actor, meeting_id: int) -> dict:
    meetings.visible(db, actor, meeting_id)
    if not enabled():
        return {"enabled": False, "active": False, "participants": []}
    people = _participants(meeting_room(meeting_id))
    return {"enabled": True, "active": bool(people), "participants": people}


def meeting_join(db, actor, meeting_id: int) -> dict:
    meeting = meetings.visible(db, actor, meeting_id)
    if not enabled():
        raise HTTPException(503, "Video calls are not set up on this server")
    if not _participants(meeting_room(meeting_id)):
        # The first person in lets the others know the call has begun.
        notifications.meeting_call_started(db, actor, meeting)
        db.commit()
    return _join_token(actor, meeting_room(meeting_id))


def guest_join(meeting_id: int, guest) -> dict:
    """A join token for an admitted guest: no recording badge, short-lived.

    The short life means a guest who is removed cannot reconnect with an old
    token for long; LiveKit refreshes the token of people still in the call.
    """
    room = meeting_room(meeting_id)
    token = _token(
        f"guest-{guest.id}",
        {
            "room": room,
            "roomJoin": True,
            "canPublish": True,
            "canSubscribe": True,
            "canPublishData": True,
        },
        name=f"{guest.name} (guest)",
        metadata=json.dumps({"guest_id": guest.id}),
        ttl=GUEST_TOKEN_TTL_SECONDS,
    )
    return {"url": settings.livekit_url, "token": token, "room": room}


def remove_guest(meeting_id: int, guest_id: int) -> None:
    """Takes a guest out of the meeting's call, if they are in it."""
    room = meeting_room(meeting_id)
    token = _token("zeno-backend", {"roomAdmin": True, "room": room})
    try:
        httpx.post(
            f"{settings.livekit_api_url.rstrip('/')}/twirp/livekit.RoomService/RemoveParticipant",
            json={"room": room, "identity": f"guest-{guest_id}"},
            headers={"Authorization": f"Bearer {token}"},
            timeout=5,
        )
    except httpx.HTTPError:
        pass  # Their status is already DENIED, so they cannot get a new token.


def _join_token(actor, room: str) -> dict:
    token = _token(
        f"user-{actor.id}",
        {
            "room": room,
            "roomJoin": True,
            "canPublish": True,
            "canSubscribe": True,
            "canPublishData": True,
            # Lets the recorder show everyone a "Recording" badge.
            "canUpdateOwnMetadata": True,
        },
        name=_full_name(actor),
        metadata=json.dumps({"user_id": actor.id}),
    )
    return {"url": settings.livekit_url, "token": token, "room": room}

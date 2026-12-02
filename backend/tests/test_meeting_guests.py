from datetime import datetime, timedelta, timezone

import jwt
import pytest

from app.services import guests
from tests.conftest import create_user
from tests.test_calls import livekit  # noqa: F401  (fixture)


def iso(dt):
    return dt.isoformat()


def schedule(client, headers, start, minutes=30, **extra):
    body = {
        "title": "Client demo",
        "description": "Internal agenda",
        "starts_at": iso(start),
        "ends_at": iso(start + timedelta(minutes=minutes)),
        "attendee_ids": [],
        **extra,
    }
    response = client.post("/api/meetings", headers=headers, json=body)
    assert response.status_code == 201, response.text
    return response.json()


def now():
    return datetime.now(timezone.utc).replace(microsecond=0)


@pytest.fixture
def people(client, auth):
    """Alex is an admin; Mia organizes meetings; Raj is an employee who is invited."""
    mia = create_user(client, auth, "Mia", "Wong", "mia@example.com")
    raj = create_user(client, auth, "Raj", "Patel", "raj@example.com")
    return {"alex": auth, "mia": mia, "raj": raj}


def link_on(client, headers, meeting_id, **params):
    return client.post(f"/api/meetings/{meeting_id}/guest-link", headers=headers, params=params)


def test_organizer_turns_link_on_and_off(client, people, livekit):
    meeting = schedule(client, people["mia"], now())
    assert meeting["guest_code"] is None

    on = link_on(client, people["mia"], meeting["id"])
    assert on.status_code == 200, on.text
    code = on.json()["guest_code"]
    assert code and len(code) >= 12
    # Turning it on again keeps the same link; renew replaces it.
    assert link_on(client, people["mia"], meeting["id"]).json()["guest_code"] == code
    renewed = link_on(client, people["mia"], meeting["id"], renew="true").json()["guest_code"]
    assert renewed != code
    assert client.get(f"/api/guest/meetings/{code}").status_code == 404

    page = client.get(f"/api/guest/meetings/{renewed}")
    assert page.status_code == 200
    body = page.json()
    assert body["title"] == "Client demo"
    assert body["organizer"] == "Mia Wong"
    assert body["state"] == "OPEN"
    assert body["calls_enabled"] is True
    assert "description" not in body  # the agenda stays internal

    off = client.delete(f"/api/meetings/{meeting['id']}/guest-link", headers=people["mia"])
    assert off.json()["guest_code"] is None
    assert client.get(f"/api/guest/meetings/{renewed}").status_code == 404


def test_only_organizer_or_admin_manage_guests(client, people, livekit):
    me_raj = client.get("/api/auth/me", headers=people["raj"]).json()
    meeting = schedule(client, people["mia"], now(), attendee_ids=[me_raj["id"]])
    assert link_on(client, people["raj"], meeting["id"]).status_code == 403
    code = link_on(client, people["alex"], meeting["id"]).json()["guest_code"]
    # The invited person sees the link to pass on, but cannot run the lobby.
    assert client.get(f"/api/meetings/{meeting['id']}", headers=people["raj"]).json()["guest_code"] == code
    assert client.get(f"/api/meetings/{meeting['id']}/guests", headers=people["raj"]).status_code == 403


def test_guest_waits_until_admitted_then_gets_a_token(client, people, livekit):
    meeting = schedule(client, people["mia"], now())
    code = link_on(client, people["mia"], meeting["id"]).json()["guest_code"]

    asked = client.post(f"/api/guest/meetings/{code}/requests", json={"name": "  Jane   Client "})
    assert asked.status_code == 201, asked.text
    ticket = asked.json()
    assert ticket["status"] == "PENDING"
    key = {"X-Guest-Key": ticket["key"]}

    waiting = client.get(f"/api/guest/requests/{ticket['id']}", headers=key).json()
    assert waiting == {"status": "PENDING", "join": None}
    # A wrong key or none at all reveals nothing.
    assert client.get(f"/api/guest/requests/{ticket['id']}", headers={"X-Guest-Key": "nope"}).status_code == 404
    assert client.get(f"/api/guest/requests/{ticket['id']}").status_code == 404

    # The organizer is told, and sees them in the lobby.
    bell = client.get("/api/notifications", headers=people["mia"]).json()["items"]
    assert any("Jane Client (guest) is asking to join" in n["title"] for n in bell)
    lobby = client.get(f"/api/meetings/{meeting['id']}/guests", headers=people["mia"]).json()
    assert [(g["name"], g["status"]) for g in lobby] == [("Jane Client", "PENDING")]

    admitted = client.post(f"/api/meetings/{meeting['id']}/guests/{ticket['id']}/admit", headers=people["mia"])
    assert admitted.status_code == 200 and admitted.json()["status"] == "ADMITTED"

    result = client.get(f"/api/guest/requests/{ticket['id']}", headers=key).json()
    assert result["status"] == "ADMITTED"
    claims = jwt.decode(result["join"]["token"], "s" * 40, algorithms=["HS256"])
    assert claims["sub"] == f"guest-{ticket['id']}"
    assert claims["name"] == "Jane Client (guest)"
    assert claims["video"]["room"] == f"meeting-{meeting['id']}"
    assert "canUpdateOwnMetadata" not in claims["video"]
    assert claims["exp"] - claims["nbf"] <= 11 * 60


def test_denied_and_removed_guests_get_no_token(client, people, livekit):
    meeting = schedule(client, people["mia"], now())
    code = link_on(client, people["mia"], meeting["id"]).json()["guest_code"]
    a = client.post(f"/api/guest/meetings/{code}/requests", json={"name": "Spam"}).json()
    b = client.post(f"/api/guest/meetings/{code}/requests", json={"name": "Bob"}).json()

    client.post(f"/api/meetings/{meeting['id']}/guests/{a['id']}/deny", headers=people["mia"])
    assert client.get(f"/api/guest/requests/{a['id']}", headers={"X-Guest-Key": a["key"]}).json() == {
        "status": "DENIED",
        "join": None,
    }
    # Admitting someone who was turned away is refused.
    again = client.post(f"/api/meetings/{meeting['id']}/guests/{a['id']}/admit", headers=people["mia"])
    assert again.status_code == 409

    client.post(f"/api/meetings/{meeting['id']}/guests/{b['id']}/admit", headers=people["mia"])
    livekit["requests"].clear()
    client.post(f"/api/meetings/{meeting['id']}/guests/{b['id']}/deny", headers=people["mia"])
    url, payload, _ = livekit["requests"][-1]
    assert url.endswith("/RemoveParticipant")
    assert payload == {"room": f"meeting-{meeting['id']}", "identity": f"guest-{b['id']}"}
    assert client.get(f"/api/guest/requests/{b['id']}", headers={"X-Guest-Key": b["key"]}).json()["join"] is None


def test_guest_cancels_and_link_off_turns_waiting_away(client, people, livekit):
    meeting = schedule(client, people["mia"], now())
    code = link_on(client, people["mia"], meeting["id"]).json()["guest_code"]
    a = client.post(f"/api/guest/meetings/{code}/requests", json={"name": "Ann"}).json()
    b = client.post(f"/api/guest/meetings/{code}/requests", json={"name": "Ben"}).json()

    assert client.delete(f"/api/guest/requests/{a['id']}", headers={"X-Guest-Key": a["key"]}).status_code == 204
    lobby = client.get(f"/api/meetings/{meeting['id']}/guests", headers=people["mia"]).json()
    assert [g["name"] for g in lobby] == ["Ben"]

    client.delete(f"/api/meetings/{meeting['id']}/guest-link", headers=people["mia"])
    assert client.get(f"/api/guest/requests/{b['id']}", headers={"X-Guest-Key": b["key"]}).json()["status"] == "DENIED"


def test_waiting_guests_who_left_drop_out_of_the_lobby(client, people, livekit, monkeypatch):
    meeting = schedule(client, people["mia"], now())
    code = link_on(client, people["mia"], meeting["id"]).json()["guest_code"]
    client.post(f"/api/guest/meetings/{code}/requests", json={"name": "Gone"})
    later = now() + timedelta(minutes=2)
    monkeypatch.setattr(guests, "_now", lambda: later)
    assert client.get(f"/api/meetings/{meeting['id']}/guests", headers=people["mia"]).json() == []


def test_lobby_opens_15_minutes_before_and_closes_after_the_meeting(client, people, livekit):
    early = schedule(client, people["mia"], now() + timedelta(hours=3))
    code = link_on(client, people["mia"], early["id"]).json()["guest_code"]
    assert client.get(f"/api/guest/meetings/{code}").json()["state"] == "EARLY"
    assert client.post(f"/api/guest/meetings/{code}/requests", json={"name": "Jo"}).status_code == 409

    old = schedule(client, people["mia"], now() - timedelta(hours=5))
    code = link_on(client, people["mia"], old["id"]).json()["guest_code"]
    assert client.get(f"/api/guest/meetings/{code}").json()["state"] == "ENDED"
    assert client.post(f"/api/guest/meetings/{code}/requests", json={"name": "Jo"}).status_code == 409


def test_series_shares_one_link_that_opens_the_current_date(client, people, livekit):
    start = now() - timedelta(days=1)
    first = schedule(
        client,
        people["mia"],
        start,
        repeat="DAILY",
        repeat_until=(start + timedelta(days=4)).date().isoformat(),
    )
    code = link_on(client, people["mia"], first["id"]).json()["guest_code"]
    series = client.get(
        "/api/meetings",
        headers=people["mia"],
        params={"start": iso(start - timedelta(days=1)), "end": iso(start + timedelta(days=6))},
    ).json()
    assert len(series) >= 4 and all(m["guest_code"] == code for m in series)

    # Yesterday's date has ended, so the link opens today's one.
    ticket = client.post(f"/api/guest/meetings/{code}/requests", json={"name": "Jo"}).json()
    today = next(m for m in series if datetime.fromisoformat(m["starts_at"]) > start + timedelta(hours=12))
    lobby = client.get(f"/api/meetings/{today['id']}/guests", headers=people["mia"]).json()
    assert [g["id"] for g in lobby] == [ticket["id"]]


def test_guest_name_is_required_and_calls_must_be_on(client, people, livekit, monkeypatch):
    from app.core.config import settings

    meeting = schedule(client, people["mia"], now())
    code = link_on(client, people["mia"], meeting["id"]).json()["guest_code"]
    assert client.post(f"/api/guest/meetings/{code}/requests", json={"name": "   "}).status_code == 422
    monkeypatch.setattr(settings, "livekit_api_key", "")
    assert client.post(f"/api/guest/meetings/{code}/requests", json={"name": "Jo"}).status_code == 503

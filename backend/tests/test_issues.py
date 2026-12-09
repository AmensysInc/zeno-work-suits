from tests.conftest import create_user


def test_project_issue_flow_and_isolation(client, auth):
    p = client.post(
        "/api/projects", headers=auth, json={"key": "HRMS", "name": "Quick HRMS"}
    ).json()
    issue = client.post(
        "/api/issues",
        headers=auth,
        json={"project_id": p["id"], "summary": "Request leave"},
    )
    assert issue.status_code == 201, issue.text
    assert issue.json()["issue_key"] == "HRMS-1"
    id = issue.json()["id"]
    assert (
        client.patch(
            f"/api/issues/{id}/status", headers=auth, json={"status": "IN_PROGRESS"}
        ).json()["status"]
        == "IN_PROGRESS"
    )
    assert (
        client.put(
            f"/api/issues/{id}", headers=auth, json={"summary": None}
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/issues",
            headers=auth,
            json={"project_id": p["id"], "summary": "Bad", "assignee_id": 999},
        ).status_code
        == 422
    )
    other = create_user(client, auth, "Other", "User", "other@example.com")
    assert client.get("/api/issues", headers=other).json() == []
    assert client.get(f"/api/issues/{id}", headers=other).status_code == 404
    assert client.delete(f"/api/projects/{p['id']}", headers=other).status_code == 404
    assert client.delete(f"/api/projects/{p['id']}", headers=auth).status_code == 204


def test_workspace_issue_filters(client, auth):
    me = client.get("/api/auth/me", headers=auth).json()
    a = client.post("/api/projects", headers=auth, json={"key": "AAA", "name": "A"}).json()
    b = client.post("/api/projects", headers=auth, json={"key": "BBB", "name": "B"}).json()
    sprint = client.post(
        f"/api/projects/{a['id']}/sprints", headers=auth, json={"name": "S1"}
    ).json()

    def make(project, summary, **extra):
        r = client.post(
            "/api/issues",
            headers=auth,
            json={"project_id": project["id"], "summary": summary, **extra},
        )
        assert r.status_code == 201, r.text
        return r.json()["id"]

    mine = make(a, "Login page", assignee_id=me["id"], due_date="2026-03-10", sprint_id=sprint["id"])
    late = make(a, "Payroll export", due_date="2026-05-01")
    other = make(b, "Login audit", status="DONE")

    def ids(params):
        r = client.get("/api/issues", headers=auth, params=params)
        assert r.status_code == 200, r.text
        return {i["id"] for i in r.json()}

    assert ids({}) >= {mine, late, other}
    assert ids({"project_id": b["id"]}) == {other}
    assert ids({"q": "login"}) == {mine, other}
    assert ids({"assignee": me["id"]}) == {mine}
    assert ids({"assignee": "none"}) == {late, other}
    assert ids({"reporter_id": me["id"]}) == {mine, late, other}
    assert ids({"status": "DONE"}) == {other}
    assert ids({"status": ["DONE", "BACKLOG"]}) >= {other}
    assert ids({"sprint": sprint["id"]}) == {mine}
    assert ids({"sprint": "none", "project_id": a["id"]}) == {late}
    assert ids({"due_from": "2026-04-01"}) == {late}
    assert ids({"due_to": "2026-04-01"}) == {mine}
    assert ids({"due_from": "2026-03-01", "due_to": "2026-06-01"}) == {mine, late}
    assert client.get("/api/issues", headers=auth, params={"sprint": "x"}).status_code == 422

    sprints = client.get("/api/sprints", headers=auth).json()
    assert [s["id"] for s in sprints] == [sprint["id"]]
    outsider = create_user(client, auth, "Out", "Sider", "out@example.com")
    assert client.get("/api/sprints", headers=outsider).json() == []

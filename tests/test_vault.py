"""Tests for the client-encrypted profile vault endpoints."""
import os

import pytest

from app import store
from app.main import app


@pytest.fixture()
def user_client():
    """A fresh registered user session with its own cookie jar."""
    from app import security
    security.rate_limiter._hits.clear()
    store.reset_for_tests()
    with TestClient(app) as c:
        email = f"vault{os.urandom(4).hex()}@example.com"
        res = c.post("/api/auth/register", json={
            "email": email, "password": "strongpassword1",
            "name": "Vault User", "consent": True,
        })
        assert res.status_code == 200, res.text
        yield c
    store.reset_for_tests()


from fastapi.testclient import TestClient  # noqa: E402


def test_profile_roundtrip_client_blob(user_client):
    blob = "saltb64:cipherb64"  # opaque client ciphertext
    r = user_client.post("/api/vault/profiles", json={"name": "Main profile", "blob": blob})
    assert r.status_code == 200, r.text
    pid = r.json()["id"]
    assert r.json()["encrypted"] is True

    got = user_client.get(f"/api/vault/profiles/{pid}")
    assert got.status_code == 200
    assert got.json()["blob"] == blob  # server stores and returns it verbatim

    lst = user_client.get("/api/vault/profiles")
    assert lst.status_code == 200 and lst.json()["profiles"][0]["id"] == pid

    up = user_client.put(f"/api/vault/profiles/{pid}", json={"name": "Renamed", "blob": blob + "2"})
    assert up.status_code == 200

    dl = user_client.delete(f"/api/vault/profiles/{pid}")
    assert dl.status_code == 200
    assert user_client.get(f"/api/vault/profiles/{pid}").status_code == 404


def test_profile_requires_auth_and_limits(user_client):
    from app import security
    security.rate_limiter._hits.clear()
    fresh = TestClient(app)
    assert fresh.get("/api/vault/profiles").status_code == 401
    for i in range(20):
        assert user_client.post("/api/vault/profiles", json={
            "name": f"p{i}", "blob": "x" * 16}).status_code == 200
    assert user_client.post("/api/vault/profiles", json={"name": "over", "blob": "x" * 16}).status_code == 409


def test_other_users_cannot_read_profiles():
    from app import security
    security.rate_limiter._hits.clear()  # the suite shares one in-memory limiter
    store.reset_for_tests()
    a = TestClient(app)
    email_a = f"one{os.urandom(3).hex()}@example.com"
    assert a.post("/api/auth/register", json={
        "email": email_a, "password": "strongpassword1", "name": "One", "consent": True}).status_code == 200
    pid = a.post("/api/vault/profiles", json={"name": "a", "blob": "abc12345"}).json()["id"]

    store.reset_for_tests()
    b = TestClient(app)
    assert b.post("/api/auth/register", json={
        "email": f"two{os.urandom(3).hex()}@example.com", "password": "strongpassword1",
        "name": "Two", "consent": True}).status_code == 200
    assert b.get(f"/api/vault/profiles/{pid}").status_code == 404


def test_autofill_templates_served():
    fresh = TestClient(app)
    r = fresh.get("/api/autofill/templates")
    assert r.status_code == 200
    data = r.json()
    assert data["count"] >= 5
    for tpl in data["templates"]:
        assert tpl["fields"] and all(f.get("label") for f in tpl["fields"])

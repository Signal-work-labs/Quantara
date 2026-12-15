"""A real, synthetic P-256 authenticator; no biometric samples or provider network calls."""

import json
from hashlib import sha256

import cbor2
import httpx
import pyotp
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import select
from webauthn.helpers import bytes_to_base64url as b64

from app.core.config import settings
from app.core.security import encrypt_credential
from app.models.user import User

ORIGIN = "http://localhost:5173"
RP_ID = "localhost"
PREFIX = "/api/v1"
PASSKEYS = PREFIX + "/auth/passkeys"
LOGIN = {"email": "test@quantara.com", "password": "password"}


async def sign_in(client, **kwargs):
    result = await client.post(PREFIX + "/auth/login", json={**LOGIN, **kwargs})
    assert result.status_code == 200, result.text
    return {"Authorization": f"Bearer {result.json()['access_token']}"}


async def test_access_and_refresh_tokens_need_the_same_browser(client):
    auth = await sign_in(client)
    response = await client.get(PREFIX + "/users/me", headers=auth)
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    refresh = client.cookies.get("quantara_refresh")
    async with httpx.AsyncClient(transport=client._transport, base_url=str(client.base_url)) as other:
        assert (await other.get(PREFIX + "/users/me", headers=auth)).status_code == 401
        assert (await other.get(PREFIX + "/portfolio/", headers=auth)).status_code == 401
        assert refresh is not None
        other.cookies.set("quantara_refresh", refresh)
        assert (await other.post(PREFIX + "/auth/refresh")).status_code == 401
        other.cookies.clear()
        await sign_in(other)  # a valid browser cookie from a different session is also rejected
        assert (await other.get(PREFIX + "/users/me", headers=auth)).status_code == 401
    renewed = await client.post(PREFIX + "/auth/refresh")
    assert renewed.status_code == 200
    assert (await client.post(PREFIX + "/auth/logout")).status_code == 204
    assert (await client.get(PREFIX + "/users/me", headers=auth)).status_code == 401


def credential(options, private, cred_id, *, registering, origin=ORIGIN, verified=True, counter=1):
    challenge = options["challenge"]
    client_data = json.dumps({"challenge": challenge, "origin": origin,
                              "type": "webauthn.create" if registering else "webauthn.get"}).encode()
    flags = 1 | (4 if verified else 0) | (64 if registering else 0)
    data = sha256(RP_ID.encode()).digest() + bytes([flags]) + (0 if registering else counter).to_bytes(4, "big")
    response = {"clientDataJSON": b64(client_data)}
    if registering:
        pub = private.public_key().public_numbers()
        cose = {1: 2, 3: -7, -1: 1, -2: pub.x.to_bytes(32, "big"), -3: pub.y.to_bytes(32, "big")}
        data += bytes(16) + len(cred_id).to_bytes(2, "big") + cred_id + cbor2.dumps(cose)
        response["attestationObject"] = b64(cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": data}))
    else:
        response["authenticatorData"] = b64(data)
        response["signature"] = b64(private.sign(data + sha256(client_data).digest(), ec.ECDSA(hashes.SHA256())))
    return {"id": b64(cred_id), "rawId": b64(cred_id), "type": "public-key", "response": response}


async def test_real_passkey_proof_and_fallback(client, db_session, monkeypatch):
    monkeypatch.setattr(settings, "passkey_origin", ORIGIN)
    # Seed an account signed in before enabling two-factor, as in the account setup flow.
    auth = await sign_in(client)
    user = await db_session.scalar(select(User).where(User.email == LOGIN["email"]))
    secret = pyotp.random_base32()
    user.totp_secret = encrypt_credential(secret)
    user.totp_enabled = True
    await db_session.commit()
    private = ec.generate_private_key(ec.SECP256R1())
    key_id = b"quantara-test-internal-credential"
    headers = {**auth, "Origin": ORIGIN}
    body = {"password": LOGIN["password"], "code": pyotp.TOTP(secret).now(), "label": "My phone"}
    assert (await client.post(PASSKEYS + "/register/options", headers=auth, json=body)).status_code == 403
    assert (await client.post(PASSKEYS + "/register/options", headers=headers, json={**body, "password": "wrong"})).status_code == 401
    start = await client.post(PASSKEYS + "/register/options", headers=headers, json=body)
    assert start.status_code == 200, start.text
    begin = start.json()
    assert begin["options"]["authenticatorSelection"]["userVerification"] == "required"
    registration = {"ceremony": begin["ceremony"], "credential": credential(begin["options"], private, key_id, registering=True)}
    response = await client.post(PASSKEYS + "/register/verify", headers=headers, json=registration)
    assert response.status_code == 204, response.text
    assert (await client.post(PASSKEYS + "/register/verify", headers=headers, json=registration)).status_code == 401
    listing = await client.get(PASSKEYS, headers=auth)
    assert listing.json()["keys"][0]["label"] == "My phone"
    assert set(listing.json()["keys"][0]) == {"label", "id", "created_at"}
    assert (await client.post(PREFIX + "/auth/login", json=LOGIN)).json()["detail"] == "two_factor_required"

    async def begin_login():
        response = await client.post(PASSKEYS + "/login/options", headers={"Origin": ORIGIN}, json=LOGIN)
        assert response.status_code == 200, response.text
        return response.json()

    async def authenticate(begin, **kwargs):
        return await client.post(PASSKEYS + "/login/verify", headers={"Origin": ORIGIN}, json={
            "ceremony": begin["ceremony"], "credential": credential(begin["options"], private, key_id, registering=False, **kwargs),
        })

    for invalid in ({"verified": False}, {"origin": "https://incorrect.example"}):
        rejected = await authenticate(await begin_login(), **invalid)
        assert rejected.status_code == 401 and "access_token" not in rejected.json()

    begin = await begin_login()
    success = await authenticate(begin)
    assert success.status_code == 200, success.text
    assert (await authenticate(begin)).status_code == 401
    assert (await authenticate(await begin_login())).status_code == 401  # old counter, new challenge

    # A newly issued challenge cannot survive a password reset/logout or changed 2FA state.
    held = await begin_login()
    await db_session.refresh(user)
    user.token_version += 1
    await db_session.commit()
    assert (await authenticate(held)).status_code == 401


async def test_app_lock_needs_a_passkey_to_reopen_but_not_while_the_app_is_running(client, db_session, monkeypatch):
    monkeypatch.setattr(settings, "passkey_origin", ORIGIN)
    auth = await sign_in(client)
    user = await db_session.scalar(select(User).where(User.email == LOGIN["email"]))
    secret = pyotp.random_base32()
    user.totp_secret, user.totp_enabled = encrypt_credential(secret), True
    await db_session.commit()
    o = {"Origin": ORIGIN}
    lock = await client.post(PASSKEYS + "/lock", headers={**auth, **o}, json={"on": True})
    assert lock.status_code == 400  # no passkey yet

    private, key_id = ec.generate_private_key(ec.SECP256R1()), b"quantara-test-lock-credential"
    body = {"password": LOGIN["password"], "code": pyotp.TOTP(secret).now(), "label": "My phone"}
    begin = (await client.post(PASSKEYS + "/register/options", headers={**auth, **o}, json=body)).json()
    assert (await client.post(PASSKEYS + "/register/verify", headers={**auth, **o}, json={
        "ceremony": begin["ceremony"], "credential": credential(begin["options"], private, key_id, registering=True)})).status_code == 204

    lock = await client.post(PASSKEYS + "/lock", headers={**auth, **o}, json={"on": True})
    assert lock.status_code == 200, lock.text
    running = {"Authorization": f"Bearer {lock.json()['access_token']}"}
    assert (await client.get(PASSKEYS, headers=running)).json()["app_lock"] is True

    # Opened fresh (no token in memory): locked. Still running (its token, however old): carries on.
    closed = await client.post(PREFIX + "/auth/refresh")
    assert closed.status_code == 401 and closed.json()["detail"] == "app_locked"
    assert (await client.post(PREFIX + "/auth/refresh", headers={"Authorization": "Bearer forged.token.here"})).status_code == 401
    kept = await client.post(PREFIX + "/auth/refresh", headers=running)
    assert kept.status_code == 200
    running = {"Authorization": f"Bearer {kept.json()['access_token']}"}

    # A stolen refresh cookie can't be unlocked in another browser
    async with httpx.AsyncClient(transport=client._transport, base_url=str(client.base_url)) as other:
        other.cookies.set("quantara_refresh", client.cookies.get("quantara_refresh"))
        assert (await other.post(PASSKEYS + "/unlock/options", headers=o)).status_code == 401

    async def unlock(counter, **kwargs):
        start = await client.post(PASSKEYS + "/unlock/options", headers=o)
        assert start.status_code == 200, start.text
        b = start.json()
        return await client.post(PASSKEYS + "/unlock/verify", headers=o, json={
            "ceremony": b["ceremony"], "credential": credential(b["options"], private, key_id, registering=False,
                                                                counter=counter, **kwargs)})

    assert (await unlock(1, verified=False)).status_code == 401  # no fingerprint/face check
    opened = await unlock(1)
    assert opened.status_code == 200, opened.text
    assert (await client.post(PREFIX + "/auth/refresh")).json()["detail"] == "app_locked"  # locked again next open

    off = await client.post(PASSKEYS + "/lock", headers={**{"Authorization": f"Bearer {opened.json()['access_token']}"}, **o},
                            json={"on": False})
    assert off.status_code == 200
    assert (await client.post(PREFIX + "/auth/refresh")).status_code == 200  # unlocked opens need nothing

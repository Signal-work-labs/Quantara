import pytest
from httpx import AsyncClient

PORTFOLIOS = "/api/v1/portfolio/"
AUTH = "/api/v1/auth"
ACCOUNT = "/api/v1/users/me"
OWNER = {"email": "test@quantara.com", "password": "password"}
OTHER = {"email": "isolation-member@quantara.com", "password": "synthetic-member-password"}


async def headers_for(
    browser: AsyncClient, account: dict[str, str], action: str = "login"
) -> dict[str, str]:
    response = await browser.post(f"{AUTH}/{action}", json=account)
    assert response.status_code in (200, 201)
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


@pytest.mark.asyncio
async def test_portfolio_crud_and_export_respect_account_boundaries(
    client: AsyncClient, second_browser: AsyncClient
) -> None:
    owner = await headers_for(client, OWNER)
    other = await headers_for(second_browser, OTHER, "register")
    a = await client.post(PORTFOLIOS, headers=owner, json={"name": "Synthetic A"})
    b = await second_browser.post(PORTFOLIOS, headers=other, json={"name": "Synthetic B"})
    assert a.status_code == b.status_code == 201
    a_id, b_id = a.json()["id"], b.json()["id"]
    a_url = f"{PORTFOLIOS}{a_id}"

    for browser, headers, permitted_id, permitted_name in (
        (client, owner, a_id, "Synthetic A"),
        (second_browser, other, b_id, "Synthetic B"),
    ):
        listing = await browser.get(PORTFOLIOS, headers=headers)
        assert listing.status_code == 200
        assert [p["id"] for p in listing.json()["portfolios"]] == [permitted_id]
        export = await browser.get(f"{ACCOUNT}/export", headers=headers)
        assert export.status_code == 200
        assert [p["name"] for p in export.json()["portfolios"]] == [permitted_name]

    assert (await client.get(a_url, headers=owner)).status_code == 200
    assert (await second_browser.get(a_url, headers=other)).status_code == 404
    assert (
        await second_browser.put(a_url, headers=other, json={"name": "Not permitted"})
    ).status_code == 404
    assert (await second_browser.delete(a_url, headers=other)).status_code == 404
    unchanged = await client.get(a_url, headers=owner)
    assert unchanged.status_code == 200
    assert unchanged.json()["name"] == "Synthetic A"

    updated = await client.put(a_url, headers=owner, json={"name": "Updated by owner"})
    assert updated.status_code == 200
    assert updated.json()["name"] == "Updated by owner"
    assert (await client.delete(a_url, headers=owner)).status_code == 204
    assert (await second_browser.get(f"{PORTFOLIOS}{b_id}", headers=other)).status_code == 200


@pytest.mark.asyncio
async def test_logout_revokes_same_account_in_another_browser(
    client: AsyncClient, second_browser: AsyncClient
) -> None:
    first = await headers_for(client, OWNER)
    second = await headers_for(second_browser, OWNER)
    assert (await client.get(ACCOUNT, headers=first)).status_code == 200
    assert (await second_browser.get(ACCOUNT, headers=second)).status_code == 200

    assert (await client.post(f"{AUTH}/logout")).status_code == 204
    assert (await second_browser.get(ACCOUNT, headers=second)).status_code == 401
    assert (await second_browser.post(f"{AUTH}/refresh")).status_code == 401

    signed_in_again = await headers_for(second_browser, OWNER)
    assert (await second_browser.get(ACCOUNT, headers=signed_in_again)).status_code == 200

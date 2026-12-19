"""What leaves for Groq: only the minimal bundle. Anything outside it is refused before any outbound call, the request
carries no internal ids but the history ids, and the key appears only in the Authorization header."""

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.providers.groq import GroqProvider

from .conftest import AUTH, TOKEN

KEY = "gsk_test_not_a_real_key_0123456789"
HISTORY_ID = "a" * 24
BRIEF = {
    "summary": "Ravi at Sahyadri is qualified.",
    "nextAction": {"action": "Call Ravi", "dueDate": "2026-11-07"},
    "followUpEmail": {"subject": "Next steps", "body": "Hello Ravi, shall we talk on Friday?"},
    "citations": [{"claim": "Ravi at Sahyadri is qualified.", "sourceIds": [HISTORY_ID]}],
}


def bundle(**extra) -> dict:
    return {
        "today": "2026-11-05",
        "lead": {
            "name": "Ravi Deshpande",
            "company": "Sahyadri",
            "status": "qualified",
            "createdAt": "2026-10-01T00:00:00Z",
        },
        "history": [{"id": HISTORY_ID, "kind": "note", "text": "asked for pricing", "date": "2026-10-20T10:00:00Z"}],
        **extra,
    }


@pytest.fixture
def outbound() -> list[httpx.Request]:
    return []


@pytest.fixture
def client(outbound) -> TestClient:
    def handler(req: httpx.Request) -> httpx.Response:
        outbound.append(req)
        body = {"model": "m", "choices": [{"message": {"content": json.dumps(BRIEF)}}], "usage": {}}
        return httpx.Response(200, json=body)

    settings = Settings(ai_internal_token=TOKEN, ai_provider="groq", groq_api_key=KEY, _env_file=None)  # type: ignore[call-arg]
    provider = GroqProvider(settings, client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    return TestClient(create_app(settings, provider=provider))


def test_the_outbound_request_holds_the_bundle_and_nothing_else(client, outbound) -> None:
    res = client.post("/v1/lead-brief", json=bundle(), headers=AUTH)
    assert res.status_code == 200
    (req,) = outbound
    sent = json.loads(req.content)
    assert set(sent) <= {
        "model",
        "messages",
        "max_completion_tokens",
        "temperature",
        "response_format",
        "reasoning_effort",
    }
    text = json.dumps(sent["messages"])
    assert "Ravi Deshpande" in text and HISTORY_ID in text
    # The key is in the header and nowhere else: not in the body, not in the response to the caller.
    assert KEY not in req.content.decode() and KEY not in res.text
    assert req.headers["authorization"] == f"Bearer {KEY}"


@pytest.mark.parametrize(
    "extra",
    [
        {"email": "ravi@sahyadri.example.com"},
        {"phone": "+91 98765 43210"},
        {"ownerId": "b" * 24},
        {"users": [{"name": "A", "email": "a@x.example.com"}]},
        {"orgId": "c" * 24},
    ],
)
def test_fields_outside_the_bundle_are_refused_and_nothing_is_sent(client, outbound, extra) -> None:
    assert client.post("/v1/lead-brief", json=bundle(**extra), headers=AUTH).status_code == 422
    assert outbound == []


def test_lead_and_history_items_refuse_contact_fields_too(client, outbound) -> None:
    lead_with_email = bundle()
    lead_with_email["lead"]["email"] = "ravi@sahyadri.example.com"
    item_with_owner = bundle()
    item_with_owner["history"][0]["ownerId"] = "b" * 24
    for body in (lead_with_email, item_with_owner):
        assert client.post("/v1/lead-brief", json=body, headers=AUTH).status_code == 422
    assert outbound == []

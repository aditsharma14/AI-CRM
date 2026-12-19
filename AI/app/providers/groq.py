"""GroqProvider: Groq's OpenAI-compatible chat API on the free tier, over httpx (POST /chat/completions with a
JSON-schema `response_format`). The key is read from the environment by Settings and goes only into the Authorization
header: it is never in a log line, an error message or a response. A token bucket keeps calls under the free allowance,
so a burst becomes a short wait or a clean 429 here and not a 429 from Groq."""

import json
from collections.abc import AsyncIterator
from typing import Any

import httpx

from app.config import Settings
from app.lead_brief.models import LeadBriefRequest
from app.providers.base import (
    Completion,
    ProviderError,
    ProviderRateLimitedError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)
from app.providers.bucket import TokenBucket

CHARS_PER_TOKEN = 3  # a deliberately pessimistic count, so the bucket under- rather than over-spends the allowance
# Groq reports a model that broke the schema, or tried to call a tool we did not offer, as a 400 with its text attached.
BAD_ANSWER_CODES = ("json_validate_failed", "tool_use_failed")
MAX_BUCKET_WAIT_S = 5.0  # longer than this and the caller is told to retry (or the fallback answers), not kept waiting


def _retry_after(res: httpx.Response) -> float | None:
    try:
        return float(res.headers["retry-after"])
    except (KeyError, ValueError):
        return None


class GroqProvider:
    name = "groq"

    def __init__(
        self, settings: Settings, client: httpx.AsyncClient | None = None, bucket: TokenBucket | None = None
    ) -> None:
        self.model = settings.groq_model
        self._settings = settings
        self._url = f"{settings.groq_url.rstrip('/')}/chat/completions"
        self._client = client or httpx.AsyncClient()
        self._bucket = bucket or TokenBucket(settings.groq_rpm, settings.groq_tpm)

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self._settings.groq_api_key.get_secret_value()}"}

    def _body(self, model: str, system: str, messages: list[dict[str, str]], **extra: Any) -> dict[str, Any]:
        s = self._settings
        body: dict[str, Any] = {
            "model": model,
            "messages": [{"role": "system", "content": system}, *messages],
            "max_completion_tokens": s.groq_max_completion_tokens,
            **extra,
        }
        if model.startswith("openai/gpt-oss"):
            body["reasoning_effort"] = s.groq_reasoning_effort
        return body

    async def _reserve(self, system: str, messages: list[dict[str, str]]) -> None:
        size = (len(system) + sum(len(m["content"]) for m in messages)) // CHARS_PER_TOKEN
        await self._bucket.acquire(size + self._settings.groq_max_completion_tokens, max_wait_s=MAX_BUCKET_WAIT_S)

    async def _post(self, body: dict[str, Any], timeout_ms: int) -> httpx.Response:
        """One POST. A pooled connection Groq closed while we were idle fails at once with a protocol or read error:
        that is retried once on a fresh connection. A refused connection or a timeout is not."""
        for attempt in (1, 2):
            try:
                return await self._client.post(self._url, json=body, headers=self._headers(), timeout=timeout_ms / 1000)
            except httpx.TimeoutException as err:
                raise ProviderTimeoutError("Groq did not answer in time") from err
            except (httpx.RemoteProtocolError, httpx.ReadError, httpx.WriteError) as err:
                if attempt == 2:
                    raise ProviderUnavailableError("could not reach Groq") from err
            except httpx.HTTPError as err:
                raise ProviderUnavailableError("could not reach Groq") from err
        raise AssertionError("unreachable")  # pragma: no cover

    @staticmethod
    def _failed_generation(res: httpx.Response) -> str | None:
        """Groq's 400 `json_validate_failed` and `tool_use_failed` carry the text the model wrote: a bad answer (it
        broke the schema or tried to call a tool), not a bad request."""
        if res.status_code != 400:
            return None
        try:
            error = res.json()["error"]
            text = error["failed_generation"]
            return text if error.get("code") in BAD_ANSWER_CODES and isinstance(text, str) else None
        except (ValueError, KeyError, TypeError):
            return None

    @staticmethod
    def _refuse(res: httpx.Response) -> None:
        """Raises the right typed error for a failed response. Messages never carry the body, the key or the prompt."""
        if res.status_code == 429:
            raise ProviderRateLimitedError("Groq's free-tier limit was reached", retry_after=_retry_after(res))
        if res.status_code >= 500:
            raise ProviderUnavailableError(f"Groq returned {res.status_code}")
        if res.status_code >= 400:
            raise ProviderError(f"Groq returned {res.status_code}")

    async def complete(
        self,
        *,
        request: LeadBriefRequest,
        system: str,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        timeout_ms: int,
        model: str | None = None,
    ) -> Completion:
        model = model or self.model
        # strict: false because the brief's schema (Pydantic's, with optional fields) is not a strict-mode schema; the
        # service validates every answer and retries once, as for any provider.
        body = self._body(
            model,
            system,
            messages,
            temperature=0,
            response_format={
                "type": "json_schema",
                "json_schema": {"name": "response", "schema": schema, "strict": False},
            },
        )
        await self._reserve(system, messages)
        res = await self._post(body, timeout_ms)
        if (failed := self._failed_generation(res)) is not None:
            return Completion(text=failed, input_tokens=0, output_tokens=0, model=model, first_token_ms=None)
        self._refuse(res)
        try:
            data = res.json()
            text = data["choices"][0]["message"]["content"]
        except (ValueError, KeyError, IndexError, TypeError) as err:
            raise ProviderError("Groq returned a response without a message") from err
        usage = data.get("usage") or {}
        first_token_s = float(usage.get("queue_time", 0)) + float(usage.get("prompt_time", 0))
        return Completion(
            text=text,
            input_tokens=int(usage.get("prompt_tokens", 0)),
            output_tokens=int(usage.get("completion_tokens", 0)),
            model=str(data.get("model", model)),
            first_token_ms=round(first_token_s * 1000),
        )

    async def agent_step(
        self, *, request: Any, system: str, messages: list[dict[str, str]], timeout_ms: int
    ) -> Completion:
        """The planning step on the larger model, with the plan schema, as for Ollama."""
        from app.agent.schema import plan_schema  # local: the agent package imports the provider types

        return await self.complete(
            request=request,
            system=system,
            messages=messages,
            schema=plan_schema(request),
            timeout_ms=timeout_ms,
            model=self._settings.groq_agent_model,
        )

    async def stream_chat(self, *, system: str, messages: list[dict[str, str]], timeout_ms: int) -> AsyncIterator[str]:
        body = self._body(self.model, system, messages, temperature=0.2, stream=True)
        await self._reserve(system, messages)
        try:
            async with self._client.stream(
                "POST", self._url, json=body, headers=self._headers(), timeout=timeout_ms / 1000
            ) as res:
                self._refuse(res)
                async for line in res.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    if payload == "[DONE]":
                        return
                    try:
                        piece = json.loads(payload)["choices"][0]["delta"].get("content") or ""
                    except (ValueError, KeyError, IndexError, TypeError) as err:
                        raise ProviderError("Groq returned an unreadable stream") from err
                    if piece:
                        yield piece
        except httpx.TimeoutException as err:
            raise ProviderTimeoutError("Groq did not answer in time") from err
        except httpx.HTTPError as err:
            raise ProviderUnavailableError("could not reach Groq") from err

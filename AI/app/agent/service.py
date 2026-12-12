"""One planning step: build the prompt, ask the provider, validate what came back (Pydantic), retry once on invalid
output. The result is tool calls (each validated against its tool) or a final answer whose links are checked against
the results and whose citations are limited to refs Express handed out."""

import json
import re
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError

from app.agent import fake_policy
from app.agent.models import MAX_CALLS_PER_STEP, ModelOutput, StepRequest, ToolCall, validate_call
from app.agent.prompt import PROMPT_VERSION, build
from app.providers.base import Provider
from app.rag.chat import URL, LinkGuard

MARKER = re.compile(r"\[(\d{1,5})\]")


class AgentOutputError(Exception):
    """The model produced nothing usable twice."""


@dataclass
class StepResult:
    kind: str  # "tool_calls" | "answer"
    calls: list[ToolCall] = field(default_factory=list)
    text: str = ""
    dropped: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    model: str = ""

    def as_json(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "calls": [c.model_dump(by_alias=True) for c in self.calls],
            "text": self.text,
            "dropped": self.dropped,
            "usage": {"inputTokens": self.input_tokens, "outputTokens": self.output_tokens},
            "model": self.model,
            "promptVersion": PROMPT_VERSION,
        }


def _known_refs(request: StepRequest) -> set[int]:
    seen: set[int] = set()

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            if isinstance(node.get("ref"), int):
                seen.add(node["ref"])
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    for ob in request.observations:
        walk(ob.result)
    return seen


def _clean_answer(text: str, request: StepRequest) -> tuple[str, int]:
    corpus = json.dumps([o.result for o in request.observations], ensure_ascii=False, default=str)
    guard = LinkGuard(corpus + " " + request.question)
    cleaned = guard.feed(text) + guard.flush()
    refs = _known_refs(request)
    bad = 0

    def keep(m: re.Match[str]) -> str:
        nonlocal bad
        if int(m.group(1)) in refs:
            return m.group(0)
        bad += 1
        return ""

    return MARKER.sub(keep, cleaned).strip(), guard.dropped + bad


def parse_output(text: str, request: StepRequest) -> StepResult:
    try:
        out = ModelOutput.model_validate_json(text)
    except ValidationError as err:
        raise AgentOutputError(f"the model's output was not valid: {err.errors()[0]['msg']}") from err
    if out.tool_calls:
        if request.must_answer:
            raise AgentOutputError("tools were called after the step limit")
        calls: list[ToolCall] = []
        try:
            for i, raw in enumerate(out.tool_calls[:MAX_CALLS_PER_STEP]):
                calls.append(validate_call(raw, f"s{request.step}c{i + 1}", can_write=request.can_write))
        except ValueError as err:
            raise AgentOutputError(str(err)) from err
        return StepResult("tool_calls", calls=calls)
    cleaned, dropped = _clean_answer(out.answer or "", request)
    if not cleaned:
        raise AgentOutputError("the answer was empty after checking it")
    return StepResult("answer", text=cleaned, dropped=dropped)


async def step(request: StepRequest, provider: Provider, *, timeout_ms: int) -> StepResult:
    system, messages, _ = build(request)
    last_error = ""
    in_tokens = out_tokens = 0
    for attempt in range(2):
        retry_note = (
            []
            if attempt == 0
            else [{"role": "user", "content": f"Your last output was rejected: {last_error}. Return valid JSON only."}]
        )
        completion = await provider.agent_step(
            request=request, system=system, messages=[*messages, *retry_note], timeout_ms=timeout_ms
        )
        in_tokens += completion.input_tokens
        out_tokens += completion.output_tokens
        try:
            result = parse_output(completion.text, request)
        except AgentOutputError as err:
            last_error = str(err)[:200]
            continue
        result.input_tokens, result.output_tokens, result.model = in_tokens, out_tokens, completion.model
        return result
    raise AgentOutputError(last_error)


def fake_text(request: StepRequest) -> str:
    return json.dumps(fake_policy.plan(request))


__all__ = ["AgentOutputError", "StepResult", "step", "parse_output", "URL"]

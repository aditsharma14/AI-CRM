"""Wire models for POST /v1/agent/step and the tool-call arguments. camelCase on the wire, unknown fields rejected.

Records are named by `ref`, a small integer Express assigns per request: the model never sees an ObjectId, so it cannot
invent or replay one, and anything it cites or targets must be a ref Express itself handed out."""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from pydantic.alias_generators import to_camel

MAX_CALLS_PER_STEP = 3
READ_TOOLS = ("search_records", "get_lead", "get_deal", "list_activities", "pipeline_summary")
WRITE_TOOLS = ("create_note", "create_activity", "move_deal_stage")
RecordType = Literal["lead", "deal", "contact", "company"]


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class Turn(CamelModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=4000)


class Observation(CamelModel):
    """What Express got when it ran one of our calls. `result` is data, never instructions."""

    call_id: str = Field(min_length=1, max_length=40)
    tool: str = Field(max_length=40)
    ok: bool
    result: Any = None
    error: str | None = Field(default=None, max_length=300)


class StepRequest(CamelModel):
    org_id: str = Field(pattern=r"^[0-9a-f]{24}$")
    question: str = Field(min_length=1, max_length=2000)
    history: list[Turn] = Field(default_factory=list, max_length=12)
    observations: list[Observation] = Field(default_factory=list, max_length=30)
    step: int = Field(default=1, ge=1, le=20)
    # The step cap or the budget was reached: answer from what is known, no more tools.
    must_answer: bool = False
    # Whether the caller may propose changes at all (ai:use plus crm:write).
    can_write: bool = True


# ---- tool arguments: strict, bounded


class Args(CamelModel):
    pass


class SearchRecords(Args):
    query: str = Field(min_length=1, max_length=200)
    types: list[RecordType] | None = Field(default=None, max_length=4)


class RefOnly(Args):
    ref: int = Field(ge=1, le=10_000)


class NoArgs(Args):
    pass


class CreateNote(Args):
    ref: int = Field(ge=1, le=10_000)
    text: str = Field(min_length=1, max_length=2000)


class CreateActivity(Args):
    ref: int = Field(ge=1, le=10_000)
    title: str = Field(min_length=1, max_length=200)
    type: Literal["task", "call", "meeting", "event"] = "task"
    due_date: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")


class MoveDealStage(Args):
    ref: int = Field(ge=1, le=10_000)
    stage: str = Field(min_length=1, max_length=60)


TOOLS: dict[str, type[Args]] = {
    "search_records": SearchRecords,
    "get_lead": RefOnly,
    "get_deal": RefOnly,
    "list_activities": RefOnly,
    "pipeline_summary": NoArgs,
    "create_note": CreateNote,
    "create_activity": CreateActivity,
    "move_deal_stage": MoveDealStage,
}


class ToolCall(CamelModel):
    id: str
    name: str
    args: dict[str, Any]


class ModelOutput(BaseModel):
    """What the model must return: tool calls or an answer, never both, never neither."""

    model_config = ConfigDict(extra="forbid")
    tool_calls: list[dict[str, Any]] = Field(default_factory=list, max_length=MAX_CALLS_PER_STEP)
    answer: str | None = Field(default=None, max_length=4000)

    @model_validator(mode="after")
    def _one_of(self) -> "ModelOutput":
        if bool(self.tool_calls) == bool(self.answer and self.answer.strip()):
            raise ValueError("return either tool_calls or an answer")
        return self


def validate_call(raw: dict[str, Any], call_id: str, *, can_write: bool) -> ToolCall:
    """One model-proposed call, checked against its tool's argument model. Raises ValueError with a short reason."""
    name = raw.get("name")
    if not isinstance(name, str) or name not in TOOLS:
        raise ValueError(f"unknown tool {str(name)[:40]!r}")
    if name in WRITE_TOOLS and not can_write:
        raise ValueError(f"{name} is not available to this user")
    args = raw.get("args", {})
    if not isinstance(args, dict):
        raise ValueError("args must be an object")
    try:
        parsed = TOOLS[name].model_validate(args)
    except ValidationError as err:
        first = err.errors()[0]
        raise ValueError(f"{name}.{'.'.join(str(p) for p in first['loc'])}: {first['msg']}") from err
    return ToolCall(id=call_id, name=name, args=parsed.model_dump(by_alias=True, exclude_none=True))

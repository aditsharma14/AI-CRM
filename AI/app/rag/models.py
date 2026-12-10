"""Request bodies for indexing and chat (Pydantic: the boundary of the AI service, ADR 0014)."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

RecordType = Literal["lead", "deal", "contact", "company", "note"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class IndexRequest(Strict):
    org_id: str = Field(alias="orgId", min_length=1, max_length=64)
    record_type: RecordType = Field(alias="recordType")
    record_id: str = Field(alias="recordId", min_length=1, max_length=64)
    # The record's updatedAt in ms: an older version never replaces a newer one.
    version: int = Field(ge=0)
    title: str = Field(max_length=300)
    text: str = Field(max_length=20_000)


class DeleteRequest(Strict):
    org_id: str = Field(alias="orgId", min_length=1, max_length=64)
    record_type: RecordType = Field(alias="recordType")
    record_id: str = Field(alias="recordId", min_length=1, max_length=64)
    # When the record was deleted (ms): an index call at or before it is refused (a tombstone).
    version: int = Field(ge=0)


class ChatTurn(Strict):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=4000)


class ChatRequest(Strict):
    org_id: str = Field(alias="orgId", min_length=1, max_length=64)
    question: str = Field(min_length=1, max_length=2000)
    history: list[ChatTurn] = Field(default_factory=list, max_length=12)

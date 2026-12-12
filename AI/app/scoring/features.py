"""The features, and the one rule for them: each must be known at scoring time, before any outcome exists.

A lead's status, a deal's stage, closedAt and `converted` are written BY the outcome, so a model that sees them
learns to read the answer. They are not accepted here: the request model forbids unknown fields, and FORBIDDEN names
them so a test (and the notebook) can prove no feature is one. No name, email, phone or free text either: only counts,
ages and a source bucket."""

import math
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Source = Literal["referral", "inbound", "event", "outbound", "other"]

# The model's input vector, in order. Everything not listed is not a feature.
FEATURES: tuple[str, ...] = (
    "source_referral",
    "source_inbound",
    "source_event",
    "source_outbound",
    "has_company",
    "company_size",
    "age_days_log",
    "activities_log",
    "done_activities_log",
    "notes_log",
    "days_since_touch",
)

# What a reader sees when a feature is one of the top reasons: fixed text, never data from the record.
LABELS: dict[str, str] = {
    "source_referral": "Came from a referral",
    "source_inbound": "Came in through an inbound channel",
    "source_event": "Met at an event",
    "source_outbound": "Found by outbound outreach",
    "has_company": "Is linked to a company",
    "company_size": "Company size",
    "age_days_log": "How long ago the lead was created",
    "activities_log": "Number of tasks and meetings",
    "done_activities_log": "Tasks and meetings completed",
    "notes_log": "Number of notes",
    "days_since_touch": "Days since the last activity or note",
}

# Columns that exist only because of the outcome. Never features (see the module docstring).
FORBIDDEN: frozenset[str] = frozenset(
    {"status", "stage", "stage_key", "closed_at", "closedAt", "converted", "converted_at", "convertedToDealId", "won"}
)


class ScoreFeatures(BaseModel):
    """What Express sends for one lead: counts and ages computed at scoring time, no personal data, no ids."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    source: Source = "other"
    has_company: bool = Field(False, alias="hasCompany")
    company_size: int = Field(0, alias="companySize", ge=0, le=5)  # 0 = unknown, 1..5 = the size buckets
    age_days: int = Field(0, alias="ageDays", ge=0, le=36_500)
    activities: int = Field(0, ge=0, le=100_000)
    done_activities: int = Field(0, alias="doneActivities", ge=0, le=100_000)
    notes: int = Field(0, ge=0, le=100_000)
    days_since_touch: int = Field(0, alias="daysSinceTouch", ge=0, le=36_500)


def vector(f: ScoreFeatures) -> list[float]:
    """The model's input, in FEATURES order. Counts go through log1p (a 40th note matters less than the 2nd)."""
    return [
        float(f.source == "referral"),
        float(f.source == "inbound"),
        float(f.source == "event"),
        float(f.source == "outbound"),
        float(f.has_company),
        float(f.company_size),
        math.log1p(min(f.age_days, 730)),
        math.log1p(f.activities),
        math.log1p(f.done_activities),
        math.log1p(f.notes),
        float(min(f.days_since_touch, 90)),
    ]

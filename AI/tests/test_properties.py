"""Property tests (Hypothesis): the agent's plan schema for any request, and the scoring features and model for any
bounded input. They state invariants the example tests only sample."""

import json
import math

from hypothesis import given, settings
from hypothesis import strategies as st

from app.agent.models import MAX_CALLS_PER_STEP, TOOLS, WRITE_TOOLS, StepRequest
from app.agent.schema import plan_schema
from app.scoring.features import FEATURES, FORBIDDEN, LABELS, ScoreFeatures, vector
from app.scoring.model import load_model

ORG = "0123456789abcdef01234567"
MODEL = load_model()


@st.composite
def step_requests(draw: st.DrawFn) -> StepRequest:
    return StepRequest(
        orgId=ORG,
        question=draw(st.text(min_size=1, max_size=200).filter(lambda s: s.strip() != "")),
        step=draw(st.integers(1, 20)),
        mustAnswer=draw(st.booleans()),
        canWrite=draw(st.booleans()),
    )


def _walk(node: object):
    yield node
    if isinstance(node, dict):
        for v in node.values():
            yield from _walk(v)
    elif isinstance(node, list):
        for v in node:
            yield from _walk(v)


@given(step_requests())
def test_plan_schema_is_closed_self_contained_and_serialisable(request: StepRequest) -> None:
    schema = plan_schema(request)
    json.dumps(schema)  # the provider receives it as JSON
    for node in _walk(schema):
        assert not (isinstance(node, dict) and ("$ref" in node or "$defs" in node)), "references must be inlined"
        if isinstance(node, dict) and node.get("type") == "object":
            assert node.get("additionalProperties") is False, "every object is closed"
            assert set(node.get("required", [])) <= set(node.get("properties", {}))


@given(step_requests())
def test_plan_schema_offers_only_the_tools_the_request_may_use(request: StepRequest) -> None:
    schema = plan_schema(request)
    if request.must_answer:
        assert list(schema["properties"]) == ["answer"]
        assert schema["required"] == ["answer"]
        return
    variants = schema["properties"]["tool_calls"]["items"]["anyOf"]
    names = [v["properties"]["name"]["const"] for v in variants]
    assert len(names) == len(set(names))
    assert set(names) <= set(TOOLS)
    if request.can_write:
        assert set(names) == set(TOOLS)
    else:
        assert set(names) == set(TOOLS) - set(WRITE_TOOLS)
    assert schema["properties"]["tool_calls"]["maxItems"] == MAX_CALLS_PER_STEP


def test_plan_schema_arguments_match_each_tool_models_fields() -> None:
    schema = plan_schema(StepRequest(orgId=ORG, question="q"))
    for variant in schema["properties"]["tool_calls"]["items"]["anyOf"]:
        name = variant["properties"]["name"]["const"]
        fields = {f.alias or n for n, f in TOOLS[name].model_fields.items()}
        assert set(variant["properties"]["args"]["properties"]) == fields, name


features = st.builds(
    ScoreFeatures,
    source=st.sampled_from(["referral", "inbound", "event", "outbound", "other"]),
    hasCompany=st.booleans(),
    companySize=st.integers(0, 5),
    ageDays=st.integers(0, 36_500),
    activities=st.integers(0, 100_000),
    doneActivities=st.integers(0, 100_000),
    notes=st.integers(0, 100_000),
    daysSinceTouch=st.integers(0, 36_500),
)


@given(features)
def test_the_vector_has_one_finite_value_per_feature(f: ScoreFeatures) -> None:
    v = vector(f)
    assert len(v) == len(FEATURES)
    assert all(math.isfinite(x) and x >= 0 for x in v)
    assert sum(v[:4]) <= 1  # at most one source bucket is hot ("other" has none)


@given(features)
@settings(max_examples=300)
def test_the_score_is_a_probability_with_known_labelled_reasons(f: ScoreFeatures) -> None:
    p = MODEL.predict(f)
    assert 0.0 <= p.probability <= 1.0
    assert p.probability == round(p.probability, 4)
    assert len(p.reasons) <= 3 or len(p.reasons) <= len(FEATURES)
    for r in p.reasons:
        assert r.feature in FEATURES and r.label == LABELS[r.feature] and r.direction in ("up", "down")


@given(features, st.sampled_from(sorted(FORBIDDEN)))
def test_an_outcome_field_is_never_accepted_as_an_input(f: ScoreFeatures, name: str) -> None:
    import pytest
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        ScoreFeatures.model_validate({**f.model_dump(by_alias=True), name: "x"})

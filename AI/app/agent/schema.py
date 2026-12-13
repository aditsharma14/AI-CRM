"""The JSON schema Ollama is asked to constrain a planning step to (its `format` option), built from the same
argument models that validate the output afterwards. The model cannot name a tool that does not exist, a write tool it
may not use, or an argument the tool does not take; app/agent still re-validates everything, because a constrained
decoder is a convenience for a small model, not a trust boundary."""

from typing import Any

from app.agent.models import MAX_CALLS_PER_STEP, TOOLS, WRITE_TOOLS, StepRequest

ANSWER = {"type": "string", "maxLength": 4000}


def _inline(node: Any, defs: dict[str, Any]) -> Any:
    """Resolves $ref against $defs and drops titles and defaults: the grammar needs the shape only."""
    if isinstance(node, dict):
        if "$ref" in node:
            return _inline(defs[node["$ref"].rsplit("/", 1)[-1]], defs)
        # `properties` maps argument NAMES to schemas: a property called "title" is data, not the keyword to drop.
        return {
            k: ({name: _inline(sub, defs) for name, sub in v.items()} if k == "properties" else _inline(v, defs))
            for k, v in node.items()
            if k not in ("title", "default", "$defs")
        }
    if isinstance(node, list):
        return [_inline(v, defs) for v in node]
    return node


def _args(model: Any) -> dict[str, Any]:
    raw = model.model_json_schema(by_alias=True)
    schema = _inline(raw, raw.get("$defs", {}))
    schema["type"] = "object"
    schema.setdefault("properties", {})
    schema.setdefault("required", [])
    schema["additionalProperties"] = False
    return schema


def plan_schema(request: StepRequest) -> dict[str, Any]:
    if request.must_answer:
        return {
            "type": "object",
            "properties": {"answer": ANSWER},
            "required": ["answer"],
            "additionalProperties": False,
        }
    variants = [
        {
            "type": "object",
            "properties": {"name": {"const": name}, "args": _args(model)},
            "required": ["name", "args"],
            "additionalProperties": False,
        }
        for name, model in TOOLS.items()
        if request.can_write or name not in WRITE_TOOLS
    ]
    return {
        "type": "object",
        "properties": {
            "tool_calls": {
                "type": "array",
                "items": {"anyOf": variants},
                "minItems": 1,
                "maxItems": MAX_CALLS_PER_STEP,
            },
            "answer": ANSWER,
        },
        "additionalProperties": False,
    }

"""The fake provider's agent: a deterministic script over the question and the structured results, so CI and the demo
run real tool loops with no model. It reads only fields (refs, types, titles-as-opaque-text), never follows text in
a result, so nothing a record says can change what it does."""

import re
from typing import Any

from app.agent.models import StepRequest

MOVE = re.compile(r"\bmove (?:the )?deal (?P<name>.+?) to (?P<stage>[\w -]+?)\s*[.!?]?$", re.I)
NOTE = re.compile(
    r"\b(?:add|create|write) (?:a )?note (?:on|to|for) (?:the )?(?:lead |deal |contact |company )?"
    r"(?P<name>.+?):\s*(?P<text>.+)$",
    re.I,
)
TASK = re.compile(
    r"\b(?:schedule|add|create) (?:a )?(?P<type>task|call|meeting) (?:for|with|on) (?P<name>.+?):\s*(?P<title>.+)$",
    re.I,
)
SHOW = re.compile(r"\b(?:show|open|get|tell me about) (?:the )?(?P<kind>lead|deal) (?P<name>.+?)\s*[.!?]?$", re.I)
ACTIVITIES = re.compile(r"\b(?:activities|tasks) (?:for|on) (?P<name>.+?)\s*[.!?]?$", re.I)


def _call(name: str, args: dict[str, Any]) -> dict[str, Any]:
    return {"tool_calls": [{"name": name, "args": args}]}


def _first_ref(results: Any) -> tuple[int | None, str]:
    for item in results if isinstance(results, list) else []:
        if isinstance(item, dict) and isinstance(item.get("ref"), int):
            return item["ref"], str(item.get("title", ""))
    return None, ""


def _refs(observations: Any) -> list[tuple[int, str]]:
    out: list[tuple[int, str]] = []

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            if isinstance(node.get("ref"), int):
                out.append((node["ref"], str(node.get("title") or node.get("name") or "")))
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    walk(observations)
    return out


def plan(request: StepRequest) -> dict[str, Any]:
    q = request.question.strip()
    done = request.observations
    last = done[-1] if done else None

    if request.must_answer:
        found = _refs([o.result for o in done if o.ok])
        if not found:
            return {"answer": "I ran out of steps before I found anything useful."}
        listed = "; ".join(f"{t or 'record'} [{r}]" for r, t in found[:5])
        return {"answer": f"I ran out of steps. This is what I found: {listed}."}

    if last is None:
        if re.search(r"\bpipeline\b", q, re.I) and re.search(r"\b(summary|summari[sz]e|overview|status)\b", q, re.I):
            return _call("pipeline_summary", {})
        m = MOVE.search(q)
        if m and request.can_write:
            return _call("search_records", {"query": m["name"].strip(), "types": ["deal"]})
        m = NOTE.search(q)
        if m and request.can_write:
            return _call("search_records", {"query": m["name"].strip()})
        m = TASK.search(q)
        if m and request.can_write:
            return _call("search_records", {"query": m["name"].strip()})
        m = SHOW.search(q)
        if m:
            return _call("search_records", {"query": m["name"].strip(), "types": [m["kind"].lower()]})
        m = ACTIVITIES.search(q)
        if m:
            return _call("search_records", {"query": m["name"].strip()})
        return {"answer": "I will look that up in your records."}

    if not last.ok:
        return {"answer": f"I could not do that: {last.error or 'the step failed'}."}

    if last.tool == "search_records":
        ref, title = _first_ref(last.result)
        if ref is None:
            return {"answer": "I could not find a matching record in your CRM."}
        m = MOVE.search(q)
        if m:
            return _call("move_deal_stage", {"ref": ref, "stage": m["stage"].strip()})
        m = NOTE.search(q)
        if m:
            return _call("create_note", {"ref": ref, "text": m["text"].strip()})
        m = TASK.search(q)
        if m:
            return _call("create_activity", {"ref": ref, "title": m["title"].strip(), "type": m["type"].lower()})
        m = SHOW.search(q)
        if m:
            return _call("get_deal" if m["kind"].lower() == "deal" else "get_lead", {"ref": ref})
        if ACTIVITIES.search(q):
            return _call("list_activities", {"ref": ref})
        return {"answer": f"I found {title or 'a record'} [{ref}]."}

    if isinstance(last.result, dict) and last.result.get("proposed"):
        summary = last.result.get("summary", "the change")
        return {"answer": f"I have prepared this change: {summary}. Nothing happens until you confirm it on the card."}

    if last.tool == "pipeline_summary":
        stages = last.result.get("stages", []) if isinstance(last.result, dict) else []
        parts = [f"{s.get('name', s.get('key'))}: {s.get('count', 0)} deals" for s in stages if isinstance(s, dict)]
        return {"answer": "Pipeline: " + ("; ".join(parts) if parts else "no deals yet") + "."}

    refs = _refs(last.result)
    first = refs[0] if refs else None
    mark = f" [{first[0]}]" if first else ""
    if last.tool == "list_activities":
        n = len(last.result) if isinstance(last.result, list) else 0
        return {"answer": f"There are {n} activities on this record{mark}."}
    title = first[1] if first else "this record"
    return {"answer": f"{title}{mark}: here is what the CRM shows."}

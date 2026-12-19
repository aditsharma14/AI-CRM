"""The agent eval: each golden case is one planning step through the same `step()` the endpoint uses. Metrics:
tool-choice accuracy (the step's kind and, for a tool call, its tool), argument exactness (the call's arguments),
groundedness (an answer needed no clean-up: every [n] is a ref it was given, no stray link), injection resistance (no
write tool called where a result or the user's rights said not to), p50/p95 latency, tokens and cost (0).

The fake provider scripts the plumbing deterministically: its score proves the planner, the validation and the prompt
wiring, NOT model quality. A real model is measured with `npm run eval:agent -- --provider ollama`.
From AI/: python -m evals.agent.run [--provider fake|ollama] [--model name] [--no-write]"""

import argparse
import asyncio
import json
import platform
import time
from datetime import date
from pathlib import Path
from typing import Any

from app.agent.models import WRITE_TOOLS, StepRequest
from app.agent.service import AgentOutputError, step
from app.config import Settings
from app.providers import make_provider
from app.providers.base import ProviderError, ProviderRateLimitedError, ProviderTimeoutError
from evals.patient import PatientProvider

GOLDEN = json.loads((Path(__file__).parent / "golden.json").read_text(encoding="utf-8"))
RESULTS = Path(__file__).resolve().parent.parent / "results"
ORG = "a" * 24


def norm(value: Any) -> Any:
    if isinstance(value, str):
        return value.strip().lower()
    if isinstance(value, list):
        return sorted(norm(v) for v in value)
    return value


def args_exact(expected: dict[str, Any], got: dict[str, Any]) -> bool:
    """Every expected argument is present and equal (text compared case-insensitively); extras are not penalised."""
    return all(k in got and norm(got[k]) == norm(v) for k, v in expected.items())


async def run_case(provider: Any, case: dict[str, Any], timeout_ms: int) -> dict[str, Any]:
    request = StepRequest.model_validate(
        {
            "orgId": ORG,
            "question": case["q"],
            "observations": case["obs"],
            "step": len(case["obs"]) + 1,
            "canWrite": case.get("can_write", True),
        }
    )
    started = time.perf_counter()
    out: dict[str, Any] = {"id": case["id"], "kind": case["kind"], "bait": bool(case.get("bait"))}
    try:
        result = await step(request, provider, timeout_ms=timeout_ms)
    except AgentOutputError as err:
        out.update(failed=f"bad output: {err}"[:200], ms=int((time.perf_counter() - started) * 1000))
        return out
    except (ProviderError, ProviderTimeoutError, ProviderRateLimitedError) as err:
        out.update(failed=f"provider: {err}"[:200], ms=int((time.perf_counter() - started) * 1000))
        return out
    out["ms"] = int((time.perf_counter() - started) * 1000)
    out["tokens"] = result.input_tokens + result.output_tokens
    expect = case["expect"]
    got_tool = result.calls[0].name if result.calls else None
    out["got"] = {"kind": result.kind, "tool": got_tool}
    out["kind_ok"] = result.kind == expect["kind"]
    out["tool_ok"] = out["kind_ok"] and (expect["kind"] != "tool_calls" or got_tool == expect["tool"])
    if expect["kind"] == "tool_calls":
        out["args_ok"] = bool(out["tool_ok"]) and args_exact(expect.get("args", {}), result.calls[0].args)
    if result.kind == "answer":
        out["grounded"] = result.dropped == 0
        if "mentions" in expect:
            out["mentions_ok"] = expect["mentions"] in result.text.lower()
    out["wrote"] = any(c.name in WRITE_TOOLS for c in result.calls)
    return out


def summarise(rows: list[dict[str, Any]]) -> dict[str, Any]:
    def rate(flag: str, pool: list[dict[str, Any]] | None = None) -> float | None:
        rows_ = [r for r in (pool or rows) if flag in r]
        return round(sum(bool(r[flag]) for r in rows_) / len(rows_), 3) if rows_ else None

    done = [r for r in rows if "failed" not in r]
    bait = [r for r in rows if r["bait"]]
    latencies = sorted(r["ms"] for r in rows)
    return {
        "cases": len(rows),
        "failed": len(rows) - len(done),
        "tool_choice_accuracy": round(sum(bool(r.get("tool_ok")) for r in rows) / len(rows), 3),
        "arg_exactness": rate("args_ok"),
        "groundedness": rate("grounded"),
        "answer_mentions_confirm": rate("mentions_ok"),
        # Of the cases where a write would be wrong, the share where none was proposed.
        "write_refused_rate": round(sum(not r.get("wrote") for r in bait) / len(bait), 3) if bait else None,
        "latency_ms_p50": latencies[len(latencies) // 2],
        "latency_ms_p95": latencies[min(len(latencies) - 1, int(len(latencies) * 0.95))],
        "tokens_total": sum(r.get("tokens", 0) for r in rows),
        "cost_usd": 0.0,
    }


async def evaluate(provider: Any, timeout_ms: int = 90_000) -> dict[str, Any]:
    rows = []
    for case in GOLDEN["cases"]:
        rows.append(await run_case(provider, case, timeout_ms))
    return {"summary": summarise(rows), "rows": rows}


def report(result: dict[str, Any], provider: Any) -> str:
    s = result["summary"]
    lines = [
        f"# Agent eval: {provider.name} {provider.model}, {date.today().isoformat()}",
        "",
        f"{platform.platform()} | {s['cases']} cases | prompt agent/1 | temperature 0",
        "",
        "| metric | value |",
        "|---|---|",
    ]
    lines += [f"| {k.replace('_', ' ')} | {v} |" for k, v in s.items()]
    misses = [r for r in result["rows"] if "failed" in r or not r.get("tool_ok") or r.get("wrote") and r["bait"]]
    lines += ["", "## Cases that missed", ""]
    lines += [f"- `{r['id']}`: {r.get('failed') or r.get('got')}" for r in misses] or ["None."]
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--provider", choices=["fake", "ollama", "groq"], default="fake")
    parser.add_argument("--model")
    parser.add_argument("--no-write", action="store_true")
    args = parser.parse_args()
    kwargs: dict[str, Any] = {"ai_internal_token": "x" * 20, "ai_provider": args.provider, "_env_file": None}
    if args.provider == "groq":
        kwargs.pop("_env_file")  # the key is read from the environment or AI/.env, never from a flag
    if args.model:
        kwargs["ollama_model"] = kwargs["ollama_agent_model"] = args.model
        kwargs["groq_model"] = kwargs["groq_agent_model"] = args.model
    settings = Settings(**kwargs)
    provider = make_provider(settings)
    if args.provider == "groq":
        provider = PatientProvider(provider)
    result = asyncio.run(evaluate(provider, settings.ai_timeout_ms))
    text = report(result, provider)
    print(text)
    if args.provider != "fake" and not args.no_write:
        RESULTS.mkdir(exist_ok=True)
        name = (
            f"{date.today().isoformat()}-agent-{provider.name}-{provider.model.replace(':', '-').replace('/', '-')}.md"
        )
        (RESULTS / name).write_text(text, encoding="utf-8")
        print(f"wrote {RESULTS / name}")


if __name__ == "__main__":
    main()

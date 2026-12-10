"""The notebook's numbers are the service's numbers: its cells run here, and the pinned threshold is its pick."""

import json
from pathlib import Path

from app.config import Settings

NOTEBOOK = Path(__file__).resolve().parent.parent / "notebooks" / "01_rag.ipynb"


def test_notebook_runs_offline_and_its_threshold_is_the_one_pinned_in_config() -> None:
    cells = json.loads(NOTEBOOK.read_text(encoding="utf-8"))["cells"]
    scope: dict = {}
    for cell in cells:
        if cell["cell_type"] == "code":
            exec("".join(cell["source"]), scope)  # noqa: S102  (our own notebook, offline)
    result = scope["result"]
    assert result["cross_org_hits"] == 0
    assert result["recall_at_5"] >= 0.95 and result["mrr"] >= 0.9
    # Off-topic questions are all refused. Near-miss ones are not (the lexical reranker cannot tell them apart): the
    # notebook says so, and this test does not pretend otherwise.
    assert result["refused_correctly"]["unanswerable"] == result["n_refusable"]["unanswerable"]
    assert result["answered_correctly"] >= result["n_answerable"] - 3
    pinned = Settings(ai_internal_token="x" * 20, _env_file=None).rag_min_score  # type: ignore[call-arg]
    assert pinned == scope["THRESHOLD"], f"pin rag_min_score={scope['THRESHOLD']} (notebook cell 4)"

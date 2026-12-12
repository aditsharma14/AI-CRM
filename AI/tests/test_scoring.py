"""Lead scoring: the exported model, its checksum, the no-leakage rule, the endpoint, and reproducible retraining."""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.scoring.features import FEATURES, FORBIDDEN, ScoreFeatures
from app.scoring.model import DEFAULT_PATH, ModelError, checksum, load_model
from tests.conftest import AUTH

PAYLOAD = {
    "source": "referral",
    "hasCompany": True,
    "companySize": 3,
    "ageDays": 10,
    "activities": 4,
    "doneActivities": 3,
    "notes": 2,
    "daysSinceTouch": 2,
}


def test_no_feature_is_something_only_the_outcome_writes() -> None:
    assert not FORBIDDEN & set(FEATURES)
    fields = {f.alias or name for name, f in ScoreFeatures.model_fields.items()}
    assert not FORBIDDEN & fields
    assert not FORBIDDEN & {f["name"] for f in json.loads(DEFAULT_PATH.read_text())["features"]}


def test_a_request_with_an_outcome_field_or_personal_data_is_refused(client: TestClient) -> None:
    for extra in ({"status": "converted"}, {"closedAt": "2026-01-01"}, {"email": "a@b.co"}, {"name": "Ann"}):
        res = client.post("/v1/score", json={**PAYLOAD, **extra}, headers=AUTH)
        assert res.status_code == 422, extra


def test_the_endpoint_scores_with_reasons_the_model_version_and_its_checksum(client: TestClient) -> None:
    body = client.post("/v1/score", json=PAYLOAD, headers=AUTH).json()
    assert 0 <= body["probability"] <= 1
    assert body["model"] == "lead-score-v1" and len(body["sha256"]) == 64
    assert 1 <= len(body["reasons"]) <= 3
    assert {r["direction"] for r in body["reasons"]} <= {"up", "down"}
    assert all(set(r) == {"feature", "label", "direction"} for r in body["reasons"])


def test_a_warm_lead_outscores_a_cold_one_and_the_reasons_say_why(client: TestClient) -> None:
    cold = {"source": "outbound", "ageDays": 300, "daysSinceTouch": 90}
    hot = client.post("/v1/score", json=PAYLOAD, headers=AUTH).json()
    low = client.post("/v1/score", json=cold, headers=AUTH).json()
    assert hot["probability"] > low["probability"] + 0.2
    assert any(r["feature"] == "source_referral" and r["direction"] == "up" for r in hot["reasons"])
    assert any(r["direction"] == "down" for r in low["reasons"])


def test_the_endpoint_needs_the_internal_token(client: TestClient) -> None:
    assert client.post("/v1/score", json=PAYLOAD).status_code == 401


def test_a_tampered_artifact_is_refused_and_turns_the_endpoint_off(tmp_path: Path, settings, monkeypatch) -> None:
    body = json.loads(DEFAULT_PATH.read_text())
    body["coef"][0] = 9.0  # someone edits a coefficient but not the checksum
    bad = tmp_path / "m.json"
    bad.write_text(json.dumps(body))
    with pytest.raises(ModelError, match="checksum"):
        load_model(bad)
    monkeypatch.setattr("app.main.load_model", lambda: load_model(bad))
    res = TestClient(create_app(settings)).post("/v1/score", json=PAYLOAD, headers=AUTH)
    assert res.status_code == 503 and res.json()["error"]["code"] == "MODEL_UNAVAILABLE"


def test_an_artifact_with_an_outcome_feature_or_a_bad_spec_is_refused(tmp_path: Path) -> None:
    for mutate in (
        lambda b: b["features"].__setitem__(0, {**b["features"][0], "name": "converted"}),
        lambda b: b["features"][0].__setitem__("scale", 0),
        lambda b: b["coef"].pop(),
    ):
        body = json.loads(DEFAULT_PATH.read_text())
        mutate(body)
        body["sha256"] = checksum(body)  # a consistent checksum: the spec check must still catch it
        path = tmp_path / "m.json"
        path.write_text(json.dumps(body))
        with pytest.raises(ModelError):
            load_model(path)


def test_a_missing_or_garbled_file_is_a_model_error(tmp_path: Path) -> None:
    with pytest.raises(ModelError):
        load_model(tmp_path / "nope.json")
    junk = tmp_path / "j.json"
    junk.write_text("[1, 2")
    with pytest.raises(ModelError):
        load_model(junk)


def test_the_artifact_is_json_with_no_pickle_and_beats_the_rule_baseline() -> None:
    raw = DEFAULT_PATH.read_bytes()
    assert raw.lstrip().startswith(b"{") and b"\x80\x04" not in raw
    m = json.loads(raw)["testMetrics"]
    assert m["model_calibrated"]["auc"] > m["rule_baseline"]["auc"] + 0.05
    assert m["model_calibrated"]["brier"] < m["rule_baseline"]["brier"]


def test_retraining_reproduces_the_committed_artifact() -> None:
    pytest.importorskip("sklearn")
    from scoring.synthetic import generate  # noqa: PLC0415
    from scoring.train import export, fit  # noqa: PLC0415

    body = export(fit(generate(n=20_000, seed=7)), 7, 20_000)
    committed = json.loads(DEFAULT_PATH.read_text())
    assert body["sha256"] == committed["sha256"]


def test_the_shipped_model_is_calibrated_on_fresh_synthetic_leads() -> None:
    np = pytest.importorskip("numpy")
    from scoring.synthetic import generate, time_split  # noqa: PLC0415

    model = load_model()
    data = generate(n=8_000, seed=99)
    _, _, te = time_split(len(data.y))
    ps = []
    for row in data.X[te]:
        z = [(v - m) / s for v, m, s in zip(row, model.means, model.scales, strict=True)]
        from app.scoring.model import interpolate, sigmoid  # noqa: PLC0415

        ps.append(
            interpolate(
                model.cal_x,
                model.cal_y,
                sigmoid(model.intercept + sum(c * v for c, v in zip(model.coef, z, strict=True))),
            )
        )
    ps = np.array(ps)
    y = data.y[te]
    for lo, hi in ((0, 0.25), (0.25, 0.5), (0.5, 1.01)):
        mask = (ps >= lo) & (ps < hi)
        if mask.sum() > 50:
            assert abs(ps[mask].mean() - y[mask].mean()) < 0.1


def test_the_scoring_notebook_runs_offline_and_its_claims_hold() -> None:
    pytest.importorskip("sklearn")
    nb = Path(__file__).resolve().parent.parent / "notebooks" / "03_scoring.ipynb"
    cells = json.loads(nb.read_text(encoding="utf-8"))["cells"]
    scope: dict = {}
    for cell in cells:
        if cell["cell_type"] == "code":
            exec("".join(cell["source"]), scope)  # noqa: S102  (our own notebook, offline)
    r = scope["result"]
    assert r["model_auc"] > r["baseline_auc"] + 0.05 and r["model_brier"] < r["baseline_brier"]
    assert r["leaky_auc"] > r["model_auc"] + 0.1  # the leak is what it looks like when outcome columns get in
    assert r["calibration_gap"] < 0.08
    text = "".join("".join(c["source"]) for c in cells if c["cell_type"] == "markdown")
    assert "not served" in text and "synthetic" in text

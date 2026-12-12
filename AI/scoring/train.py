"""Fit, calibrate, evaluate and export the lead-score model.

Run from AI/:  python -m scoring.train            writes app/scoring/models/lead-score-v1.json (seeded: byte-identical)
The artifact is JSON (coefficients, intercept, calibration knots, the feature spec, version, sha256): no pickle."""

import json
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, roc_auc_score
from sklearn.preprocessing import StandardScaler

from app.scoring.features import FEATURES
from app.scoring.model import checksum
from scoring.synthetic import Dataset, generate, time_split

VERSION = "lead-score-v1"
ARTIFACT = Path(__file__).resolve().parent.parent / "app" / "scoring" / "models" / f"{VERSION}.json"


def rule_baseline(X: np.ndarray) -> np.ndarray:
    """What a person would write without data: a few points for the obvious signals, as a probability."""
    col = {name: i for i, name in enumerate(FEATURES)}
    pts = (
        0.25
        + 0.25 * X[:, col["source_referral"]]
        + 0.10 * X[:, col["source_event"]]
        + 0.10 * X[:, col["has_company"]]
        + 0.15 * (X[:, col["activities_log"]] > 0)
        - 0.15 * (X[:, col["days_since_touch"]] > 30)
    )
    return np.clip(pts, 0.01, 0.99)


def metrics(y: np.ndarray, p: np.ndarray) -> dict[str, float]:
    return {"auc": round(float(roc_auc_score(y, p)), 4), "brier": round(float(brier_score_loss(y, p)), 4)}


def fit(data: Dataset) -> dict[str, Any]:
    tr, ca, te = time_split(len(data.y))
    scaler = StandardScaler().fit(data.X[tr])
    clf = LogisticRegression(max_iter=1000).fit(scaler.transform(data.X[tr]), data.y[tr])
    raw = lambda X: clf.predict_proba(scaler.transform(X))[:, 1]  # noqa: E731
    iso = IsotonicRegression(out_of_bounds="clip", y_min=0.0, y_max=1.0).fit(raw(data.X[ca]), data.y[ca])
    calibrated = iso.predict(raw(data.X[te]))
    xs, ys = _knots(iso)
    return {
        "scaler": scaler,
        "clf": clf,
        "iso": iso,
        "knots": (xs, ys),
        "test": {
            "model_raw": metrics(data.y[te], raw(data.X[te])),
            "model_calibrated": metrics(data.y[te], calibrated),
            "rule_baseline": metrics(data.y[te], rule_baseline(data.X[te])),
        },
        "split": {"train": tr.stop, "calibration": ca.stop - ca.start, "test": te.stop - te.start},
    }


def _knots(iso: IsotonicRegression) -> tuple[list[float], list[float]]:
    """At most ~40 knots of the fitted step function: enough for the curve, small in the artifact."""
    xs = np.asarray(iso.X_thresholds_)
    ys = np.asarray(iso.y_thresholds_)
    if len(xs) > 40:
        keep = np.unique(np.linspace(0, len(xs) - 1, 40).round().astype(int))
        xs, ys = xs[keep], ys[keep]
    return [round(float(x), 5) for x in xs], [round(float(y), 5) for y in ys]


def export(fitted: dict[str, Any], seed: int, n: int) -> dict[str, Any]:
    scaler, clf = fitted["scaler"], fitted["clf"]
    xs, ys = fitted["knots"]
    body: dict[str, Any] = {
        "version": VERSION,
        "kind": "logistic-regression+isotonic",
        "trainedOn": {"source": "synthetic generator (scoring/synthetic.py)", "seed": seed, "n": n},
        "features": [
            {"name": name, "mean": round(float(m), 6), "scale": round(float(s), 6)}
            for name, m, s in zip(FEATURES, scaler.mean_, scaler.scale_, strict=True)
        ],
        "coef": [round(float(c), 6) for c in clf.coef_[0]],
        "intercept": round(float(clf.intercept_[0]), 6),
        "calibration": {"x": xs, "y": ys},
        "testMetrics": fitted["test"],
    }
    body["sha256"] = checksum(body)
    return body


def main(seed: int = 7, n: int = 20_000) -> None:
    body = export(fit(generate(n=n, seed=seed)), seed, n)
    ARTIFACT.parent.mkdir(parents=True, exist_ok=True)
    ARTIFACT.write_text(json.dumps(body, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps(body["testMetrics"], indent=1))


if __name__ == "__main__":
    main()

"""Loads and evaluates the exported lead-score model. The artifact is JSON, never a pickle: loading cannot run code.
Its sha256 covers all but the checksum field, and a mismatch refuses to load (a tampered or half-written file)."""

import hashlib
import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.scoring.features import FEATURES, FORBIDDEN, LABELS, ScoreFeatures, vector

DEFAULT_PATH = Path(__file__).parent / "models" / "lead-score-v1.json"
TOP_REASONS = 3


class ModelError(Exception):
    """The artifact is missing, malformed, does not match its checksum or its feature spec."""


def canonical(body: dict[str, Any]) -> bytes:
    return json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def checksum(body: dict[str, Any]) -> str:
    return hashlib.sha256(canonical({k: v for k, v in body.items() if k != "sha256"})).hexdigest()


def sigmoid(z: float) -> float:
    return 1.0 / (1.0 + math.exp(-z)) if z >= 0 else math.exp(z) / (1.0 + math.exp(z))


def interpolate(xs: list[float], ys: list[float], p: float) -> float:
    """The isotonic calibration map: piecewise linear between its knots, flat outside them."""
    if p <= xs[0]:
        return ys[0]
    if p >= xs[-1]:
        return ys[-1]
    hi = next(i for i, x in enumerate(xs) if x >= p)
    lo = hi - 1
    span = xs[hi] - xs[lo]
    return ys[lo] if span == 0 else ys[lo] + (ys[hi] - ys[lo]) * (p - xs[lo]) / span


@dataclass(frozen=True)
class Reason:
    feature: str
    label: str
    direction: str  # "up" raised the score, "down" lowered it
    weight: float


@dataclass(frozen=True)
class Prediction:
    probability: float
    reasons: list[Reason]
    model: str


@dataclass(frozen=True)
class LeadScoreModel:
    version: str
    sha256: str
    means: list[float]
    scales: list[float]
    coef: list[float]
    intercept: float
    cal_x: list[float]
    cal_y: list[float]

    def predict(self, features: ScoreFeatures) -> Prediction:
        x = vector(features)
        z = [(v - m) / s for v, m, s in zip(x, self.means, self.scales, strict=True)]
        contributions = [c * v for c, v in zip(self.coef, z, strict=True)]
        raw = sigmoid(self.intercept + sum(contributions))
        p = min(1.0, max(0.0, interpolate(self.cal_x, self.cal_y, raw)))
        ranked = sorted(zip(FEATURES, contributions, strict=True), key=lambda pair: abs(pair[1]), reverse=True)
        reasons = [
            Reason(name, LABELS[name], "up" if c > 0 else "down", round(abs(c), 4))
            for name, c in ranked[:TOP_REASONS]
            if abs(c) >= 0.05
        ]
        return Prediction(round(p, 4), reasons, self.version)


def load_model(path: Path = DEFAULT_PATH) -> LeadScoreModel:
    try:
        body = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        raise ModelError(f"cannot read the score model: {err}") from err
    if not isinstance(body, dict) or body.get("sha256") != checksum(body):
        raise ModelError("score model checksum mismatch: refusing to load it")
    names = [f["name"] for f in body.get("features", [])]
    if tuple(names) != FEATURES:
        raise ModelError("score model features do not match the service's feature list")
    if FORBIDDEN & set(names):
        raise ModelError("score model uses a feature that only exists after the outcome")
    if len(body["coef"]) != len(FEATURES) or len(body["calibration"]["x"]) < 2:
        raise ModelError("score model is malformed")
    if any(f["scale"] <= 0 for f in body["features"]):
        raise ModelError("score model has a non-positive scale")
    return LeadScoreModel(
        version=str(body["version"]),
        sha256=str(body["sha256"]),
        means=[float(f["mean"]) for f in body["features"]],
        scales=[float(f["scale"]) for f in body["features"]],
        coef=[float(c) for c in body["coef"]],
        intercept=float(body["intercept"]),
        cal_x=[float(v) for v in body["calibration"]["x"]],
        cal_y=[float(v) for v in body["calibration"]["y"]],
    )

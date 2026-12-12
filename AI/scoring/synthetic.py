"""The synthetic lead generator the v1 model is trained on. There is no real outcome data to train on yet, so this
is an assumption written down as code: the log-odds of a win below ARE the "truth" the model has to recover, and
the notebook reports how well it does against held-out leads generated the same way. What it can NOT show is that
real buyers behave like this. Replacing it with an org's own won/lost history is the point of the per-org section of
notebooks/03_scoring.ipynb (evaluated there only; not served: ADR 0027).

Every lead has a creation time over 24 months so the split can be by time, and the effect of a referral drifts down
over that time so a random split would flatter the model. Each lead also carries the columns the outcome writes
(status, closed_at, converted): they are generated so the notebook can show what leaking them would look like, and
they are never in FEATURES."""

from dataclasses import dataclass

import numpy as np

from app.scoring.features import FEATURES

SOURCES = ("referral", "inbound", "event", "outbound", "other")
SOURCE_P = (0.15, 0.30, 0.15, 0.25, 0.15)
# Log-odds contributions: the generating "truth".
TRUTH = {
    "intercept": -1.6,
    "source_referral": 1.3,
    "source_inbound": 0.35,
    "source_event": 0.55,
    "source_outbound": -0.35,
    "has_company": 0.55,
    "company_size": 0.22,
    "age_days_log": -0.1,
    "activities_log": 0.25,
    "done_activities_log": 0.65,
    "notes_log": 0.4,
    "days_since_touch": -0.03,
}


@dataclass(frozen=True)
class Dataset:
    X: np.ndarray  # n x len(FEATURES), in FEATURES order
    y: np.ndarray  # 1 = won
    t: np.ndarray  # creation time in days from the start, sorted ascending
    org: np.ndarray  # org index (own base rate, own referral strength)
    leaky: dict[str, np.ndarray]  # outcome-written columns: for the leakage demo only


def generate(n: int = 20_000, seed: int = 7, orgs: int = 1, noise: float = 0.0) -> Dataset:
    rng = np.random.default_rng(seed)
    t = np.sort(rng.uniform(0, 730, n))
    org = rng.integers(0, orgs, n)
    org_shift = rng.normal(0, 0.5, orgs)[org] if orgs > 1 else np.zeros(n)
    source = rng.choice(len(SOURCES), n, p=SOURCE_P)
    has_company = rng.random(n) < 0.7
    size = np.where(has_company, rng.integers(1, 6, n), 0)
    age_days = rng.integers(1, 365, n)
    activities = rng.poisson(2.5, n)
    done = rng.binomial(activities, 0.5)
    notes = rng.poisson(1.5, n)
    days_since_touch = np.minimum(rng.exponential(25, n), 90).round()
    cols = {
        "source_referral": (source == 0).astype(float),
        "source_inbound": (source == 1).astype(float),
        "source_event": (source == 2).astype(float),
        "source_outbound": (source == 3).astype(float),
        "has_company": has_company.astype(float),
        "company_size": size.astype(float),
        "age_days_log": np.log1p(np.minimum(age_days, 730)),
        "activities_log": np.log1p(activities),
        "done_activities_log": np.log1p(done),
        "notes_log": np.log1p(notes),
        "days_since_touch": days_since_touch,
    }
    X = np.column_stack([cols[name] for name in FEATURES])
    drift = 1.0 - 0.5 * (t / 730)  # referrals matter less as time goes on
    z = np.full(n, TRUTH["intercept"]) + org_shift
    for name in FEATURES:
        w = TRUTH[name] * (drift if name == "source_referral" else 1.0)
        z = z + w * cols[name]
    z = z + rng.normal(0, 0.8 + noise, n)  # what no feature explains
    y = (rng.random(n) < 1 / (1 + np.exp(-z))).astype(int)
    leaky = {
        "converted": y.astype(float),
        "status_qualified": np.where(y == 1, 1.0, (rng.random(n) < 0.25).astype(float)),
        "closed_after_days": np.where(y == 1, rng.integers(5, 60, n), rng.integers(1, 90, n)).astype(float),
    }
    return Dataset(X=X, y=y, t=t, org=org, leaky=leaky)


def time_split(n: int, train: float = 0.7, calib: float = 0.15) -> tuple[slice, slice, slice]:
    """Oldest leads train, the next ones calibrate, the newest test: the model is always judged on the future."""
    a, b = int(n * train), int(n * (train + calib))
    return slice(0, a), slice(a, b), slice(b, n)

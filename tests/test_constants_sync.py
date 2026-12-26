"""frontend/src/config.ts mirrors the assessment/demo limits in backend/constants.py
(the server enforces them; the UI shows them). Fail if the two drift apart."""
import re
from pathlib import Path

from backend import constants as C

CONFIG_TS = (Path(__file__).resolve().parents[1] / "frontend" / "src" / "config.ts").read_text()

SCALARS = [
    "MAX_ATTEMPTS_LIMIT", "DEFAULT_MAX_TURNS", "MAX_TURNS_LIMIT",
    "MIN_MATERIAL_WEEK", "MAX_MATERIAL_WEEK",
    "DEMO_LINK_DEFAULT_DAYS", "DEMO_LINK_DEFAULT_ATTEMPTS",
]


def _ts_number(name):
    m = re.search(rf"export const {name}\s*=\s*(\d+);", CONFIG_TS)
    assert m, f"{name} missing from frontend/src/config.ts"
    return int(m.group(1))


def test_scalar_limits_match():
    for name in SCALARS:
        assert _ts_number(name) == getattr(C, name), name


def test_default_attempts_match():
    m = re.search(r"export const DEFAULT_MAX_ATTEMPTS[^=]*=\s*\{([^}]*)\}", CONFIG_TS)
    assert m, "DEFAULT_MAX_ATTEMPTS missing from frontend/src/config.ts"
    ts = {k: int(v) for k, v in re.findall(r"(\w+)\s*:\s*(\d+)", m.group(1))}
    assert ts == C.DEFAULT_MAX_ATTEMPTS

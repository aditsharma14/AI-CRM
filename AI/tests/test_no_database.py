"""The AI service never touches MongoDB (ADR 0014): no driver is required and none is imported under app/."""

import ast
import re
from pathlib import Path

AI_DIR = Path(__file__).resolve().parent.parent
DRIVERS = {"pymongo", "motor", "mongoengine", "beanie", "bson", "odmantic", "umongo"}


def _requirement_names(path: Path) -> set[str]:
    names = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.split("#")[0].strip()
        if not line or line.startswith("-"):
            continue
        name = re.split(r"[\s\[<>=!~;@]", line, maxsplit=1)[0]
        names.add(name.lower().replace("_", "-"))
    return names


def test_no_mongo_driver_is_in_any_requirements_file() -> None:
    files = sorted(AI_DIR.glob("requirements*.txt"))
    assert files, "no requirements files found"
    found = {f.name: _requirement_names(f) & DRIVERS for f in files}
    assert {k: v for k, v in found.items() if v} == {}


def test_no_mongo_driver_is_imported_under_app() -> None:
    sources = sorted((AI_DIR / "app").rglob("*.py"))
    assert sources, "no sources found under AI/app"
    offenders = []
    for path in sources:
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            modules = []
            if isinstance(node, ast.Import):
                modules = [a.name for a in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
                modules = [node.module]
            offenders += [f"{path.name}: {m}" for m in modules if m.split(".")[0].lower() in DRIVERS]
    assert offenders == []

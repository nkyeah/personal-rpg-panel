#!/usr/bin/env python3
"""
Update Wealth daily JSON nutrition totals.

Use --file for one candidate file, or --root with --date/--all.
When run inside a vault, the plugin's settings provide the default root.

Fields written at the day/root level:
- total_calories_kcal
- total_macros_g.carbs / protein / fat

For each food event, the script also normalizes:
- food[].total_calories_kcal
- food[].total_macros_g
based on food[].items.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path, PurePosixPath
from typing import Any

MACRO_KEYS = ("carbs", "protein", "fat")


def today_shanghai() -> str:
    return datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d")


def record_root(explicit: Path | None = None) -> Path:
    if explicit is not None:
        return explicit.resolve()
    for vault in Path(__file__).resolve().parents:
        settings_path = vault / ".obsidian/plugins/personal-rpg-panel/data.json"
        if not settings_path.is_file():
            continue
        settings = json.loads(settings_path.read_text(encoding="utf-8-sig"))
        if not isinstance(settings, dict):
            raise ValueError("Plugin settings must be a JSON object.")
        folder = settings.get("wealthRecordsFolder") or ""
        if isinstance(folder, str) and not folder.strip():
            data_folder = settings.get("dataFolder", "RPG Panel/data")
            if not isinstance(data_folder, str) or not data_folder.strip():
                raise ValueError("dataFolder must be a nonempty vault-relative path.")
            folder = data_folder.strip().rstrip("/\\") + "/wealth"
        if not isinstance(folder, str) or not folder.strip():
            raise ValueError("wealthRecordsFolder must be a vault-relative path.")
        relative = PurePosixPath(folder.strip().replace("\\", "/"))
        if relative.is_absolute() or ".." in relative.parts or ":" in str(relative):
            raise ValueError("The records folder must be inside the vault.")
        return vault.joinpath(*relative.parts)
    raise ValueError("Pass --file or --root when running outside an Obsidian vault.")


def path_for_date(date_str: str, root: Path | None = None) -> Path:
    chosen = date.fromisoformat(date_str)
    if chosen.isoformat() != date_str:
        raise ValueError("Date must use YYYY-MM-DD.")
    return record_root(root) / f"{chosen.year:04d}" / f"{chosen.month:02d}" / f"{date_str}.json"


def to_number(value: Any) -> float:
    if isinstance(value, bool) or value is None:
        return 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return 0.0
        try:
            return float(text)
        except ValueError:
            return 0.0
    return 0.0


def tidy_number(value: float) -> int | float:
    rounded = round(value, 1)
    if abs(rounded - round(rounded)) < 1e-9:
        return int(round(rounded))
    return rounded


def blank_macros() -> dict[str, float]:
    return {key: 0.0 for key in MACRO_KEYS}


def add_macros(target: dict[str, float], source: Any) -> None:
    if not isinstance(source, dict):
        return
    for key in MACRO_KEYS:
        target[key] += to_number(source.get(key, 0))


def tidy_macros(macros: dict[str, float]) -> dict[str, int | float]:
    return {key: tidy_number(macros.get(key, 0.0)) for key in MACRO_KEYS}


def compute_event_totals(event: Any) -> tuple[float, dict[str, float]]:
    calories = 0.0
    macros = blank_macros()

    if isinstance(event, dict):
        items = event.get("items", [])
        if isinstance(items, list):
            for item in items:
                if not isinstance(item, dict):
                    continue
                calories += to_number(item.get("calories_kcal", 0))
                add_macros(macros, item.get("macros_g", {}))

    return calories, macros


def update_one_file(path: Path) -> bool:
    if not path.exists():
        raise FileNotFoundError(f"JSON file not found: {path}")

    with path.open("r", encoding="utf-8-sig") as f:
        data = json.load(f)

    if not isinstance(data, dict):
        raise ValueError(f"Top-level JSON must be an object: {path}")
    version = str(data.get("schema_version", ""))
    if version not in ("", "1", "1.0", "1.1", "1.2"):
        raise ValueError(f"Unsupported schema version: {version}")

    day_calories = 0.0
    day_macros = blank_macros()

    food = data.get("food", [])
    if isinstance(food, list):
        for event in food:
            if not isinstance(event, dict):
                continue
            event_calories, event_macros = compute_event_totals(event)

            # If an older entry has no items but has event totals, keep using them.
            items = event.get("items", [])
            if not isinstance(items, list) or len(items) == 0:
                event_calories = to_number(event.get("total_calories_kcal", 0))
                event_macros = blank_macros()
                add_macros(event_macros, event.get("total_macros_g", {}))

            event["total_calories_kcal"] = tidy_number(event_calories)
            event["total_macros_g"] = tidy_macros(event_macros)

            day_calories += event_calories
            for key in MACRO_KEYS:
                day_macros[key] += event_macros[key]

    data["total_calories_kcal"] = tidy_number(day_calories)
    data["total_macros_g"] = tidy_macros(day_macros)
    data["schema_version"] = "1.2"

    content = json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=path.parent,
                                         prefix=path.name + ".", suffix=".tmp", delete=False) as output:
            temporary = Path(output.name)
            output.write(content)
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)

    return True


def iter_json_files(root: Path) -> list[Path]:
    return sorted(path for path in root.rglob("*.json")
                  if path.is_file() and re.fullmatch(r"\d{4}-\d{2}-\d{2}\.json", path.name))


def main() -> int:
    parser = argparse.ArgumentParser(description="Update Wealth day-level nutrition totals.")
    parser.add_argument("--root", type=Path, help="Records directory used by --date and --all.")
    parser.add_argument("--date", help="Date to update, format YYYY-MM-DD. Defaults to today in Asia/Shanghai.")
    parser.add_argument("--file", help="Specific JSON or candidate .tmp file to update.")
    parser.add_argument("--all", action="store_true", help="Update date-named JSON files under the records directory.")
    args = parser.parse_args()

    if args.all:
        paths = iter_json_files(record_root(args.root))
    elif args.file:
        paths = [Path(args.file)]
    else:
        paths = [path_for_date(args.date or today_shanghai(), args.root)]

    for path in paths:
        update_one_file(path)
        print(f"updated: {path}")

    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    raise SystemExit(main())

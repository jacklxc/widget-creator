#!/usr/bin/env python3
"""Validate data/scholar.json against the Scriptable widget contract (schema v2)."""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
ISO_TS_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")


def _is_int(val: Any) -> bool:
    return isinstance(val, int) and not isinstance(val, bool)


def validate_scholar_data(data: Any) -> list[str]:
    errors: list[str] = []
    if not isinstance(data, dict):
        return ["Root JSON value must be an object."]

    if data.get("schema_version") != 2:
        errors.append("schema_version must be 2.")

    if not isinstance(data.get("source"), str) or not data["source"]:
        errors.append("source must be a non-empty string.")

    updated_at = data.get("updated_at")
    if not isinstance(updated_at, str) or not ISO_TS_RE.match(updated_at):
        errors.append("updated_at must be an ISO-8601 UTC timestamp ending in Z.")

    tracking_since = data.get("tracking_since")
    if not isinstance(tracking_since, str) or not ISO_DATE_RE.match(tracking_since):
        errors.append("tracking_since must be YYYY-MM-DD.")

    author = data.get("author")
    if not isinstance(author, dict):
        errors.append("author must be an object.")
    else:
        for field in ("name", "scholar_id", "profile_url"):
            if not isinstance(author.get(field), str) or not author[field]:
                errors.append(f"author.{field} must be a non-empty string.")

    metrics = data.get("metrics")
    if not isinstance(metrics, dict):
        errors.append("metrics must be an object.")
    else:
        for field in ("citations", "h_index", "i10_index"):
            if not _is_int(metrics.get(field)) or metrics[field] < 0:
                errors.append(f"metrics.{field} must be a non-negative integer.")
        for field in ("citations_5y", "h_index_5y", "i10_index_5y"):
            val = metrics.get(field)
            if val is not None and (not _is_int(val) or val < 0):
                errors.append(f"metrics.{field} must be a non-negative integer or null.")

    deltas = data.get("deltas")
    if not isinstance(deltas, dict):
        errors.append("deltas must be an object.")
    else:
        for key in ("vs_previous", "last_7d", "last_30d", "since_start"):
            entry = deltas.get(key)
            if not isinstance(entry, dict):
                errors.append(f"deltas.{key} must be an object.")
                continue
            cit = entry.get("citations")
            if cit is not None and not _is_int(cit):
                errors.append(f"deltas.{key}.citations must be an integer or null.")
            bdate = entry.get("baseline_date")
            if bdate is not None and (
                not isinstance(bdate, str) or not ISO_DATE_RE.match(bdate)
            ):
                errors.append(f"deltas.{key}.baseline_date must be YYYY-MM-DD or null.")

    daily_gains = data.get("daily_gains")
    if not isinstance(daily_gains, list):
        errors.append("daily_gains must be an array.")
    else:
        for idx, item in enumerate(daily_gains):
            if not isinstance(item, dict):
                errors.append(f"daily_gains[{idx}] must be an object.")
                continue
            if not isinstance(item.get("date"), str) or not ISO_DATE_RE.match(item["date"]):
                errors.append(f"daily_gains[{idx}].date must be YYYY-MM-DD.")
            if not _is_int(item.get("gain")):
                errors.append(f"daily_gains[{idx}].gain must be an integer.")
            if not _is_int(item.get("citations")) or item["citations"] < 0:
                errors.append(f"daily_gains[{idx}].citations must be a non-negative integer.")

    for list_field in ("recent_gainers", "top_papers"):
        items = data.get(list_field)
        if not isinstance(items, list):
            errors.append(f"{list_field} must be an array.")
            continue
        for idx, item in enumerate(items):
            if not isinstance(item, dict):
                errors.append(f"{list_field}[{idx}] must be an object.")
                continue
            if not isinstance(item.get("title"), str) or not item["title"]:
                errors.append(f"{list_field}[{idx}].title must be a non-empty string.")
            if not _is_int(item.get("citations")) or item["citations"] < 0:
                errors.append(f"{list_field}[{idx}].citations must be a non-negative integer.")

    history = data.get("history")
    if not isinstance(history, list) or not history:
        errors.append("history must be a non-empty array.")
    else:
        prev_date = ""
        for idx, item in enumerate(history):
            if not isinstance(item, dict):
                errors.append(f"history[{idx}] must be an object.")
                continue
            d = item.get("date")
            if not isinstance(d, str) or not ISO_DATE_RE.match(d):
                errors.append(f"history[{idx}].date must be YYYY-MM-DD.")
            elif d <= prev_date:
                errors.append(f"history dates must be strictly increasing at index {idx}.")
            else:
                prev_date = d
            for field in ("citations", "h_index", "i10_index"):
                if not _is_int(item.get(field)) or item[field] < 0:
                    errors.append(f"history[{idx}].{field} must be a non-negative integer.")

    if not isinstance(data.get("paper_history"), dict):
        errors.append("paper_history must be an object.")

    return errors


def main(argv: list[str] | None = None) -> int:
    path = Path(argv[0]) if argv else Path("data/scholar.json")
    if not path.exists():
        print(f"ERROR: file not found: {path}", file=sys.stderr)
        return 1
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        print(f"ERROR: invalid JSON in {path}: {exc}", file=sys.stderr)
        return 1

    errors = validate_scholar_data(data)
    if errors:
        for err in errors:
            print(f"VALIDATION ERROR: {err}", file=sys.stderr)
        return 1

    print(
        f"OK: {path} is valid (schema v{data['schema_version']}, "
        f"{len(data['paper_history'])} papers tracked, {len(data['recent_gainers'])} recent gainers)."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

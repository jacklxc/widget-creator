#!/usr/bin/env python3
"""Fetch Google Scholar metrics and update a Scriptable-friendly JSON file.

Uses only the Python standard library so it runs cleanly in GitHub Actions
without extra package installation.

Supported sources:
  - serpapi: Reliable API access via SERPAPI_KEY (recommended for automation)
  - google_scholar: Polite direct GET of the public citation profile page
  - auto: Uses serpapi when SERPAPI_KEY is set, otherwise google_scholar
  - manual: Record a snapshot directly from CLI flags

Never attempts to bypass rate limits, bot checks, or CAPTCHAs. If Google
Scholar returns a block/challenge page, this script fails cleanly with exit
code 2 and prints guidance for configuring SERPAPI_KEY or manual mode.
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
DEFAULT_SCHOLAR_ID = "DfYeDPwAAAAJ"
MAX_HISTORY_DAYS = 730
MAX_TOP_PAPERS = 5

USER_AGENT = (
    "Mozilla/5.0 (compatible; WidgetCreatorScholarTracker/1.0; "
    "+https://github.com/jacklxc/widget-creator)"
)

BLOCK_MARKERS = (
    "gs_captcha_ccl",
    "unusual traffic",
    "/sorry/index",
    "recaptcha",
    "g-recaptcha",
    "automated queries",
    "not a robot",
)


class BlockedError(RuntimeError):
    """Raised when Google Scholar blocks or challenges the request."""


@dataclass
class ScholarSnapshot:
    source: str
    scholar_id: str
    profile_url: str
    name: str
    affiliation: str
    citations: int
    citations_5y: int | None
    h_index: int
    h_index_5y: int | None
    i10_index: int
    i10_index_5y: int | None
    citations_by_year: list[dict[str, int]]
    top_papers: list[dict[str, Any]]


def _to_int(value: Any, default: int | None = None) -> int | None:
    if value is None:
        return default
    if isinstance(value, bool):
        return default
    if isinstance(value, int):
        return value
    cleaned = re.sub(r"[^\d-]", "", str(value))
    if not cleaned or cleaned == "-":
        return default
    try:
        return int(cleaned)
    except ValueError:
        return default


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def _parse_z_index(style: str) -> int | None:
    match = re.search(r"z-index\s*:\s*(\d+)", style, flags=re.IGNORECASE)
    return int(match.group(1)) if match else None


class _GoogleScholarHTMLParser(HTMLParser):
    """Minimal HTMLParser for public Google Scholar citation profile pages."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.name_parts: list[str] = []
        self.affiliations: list[str] = []
        self.stats_cells: list[str] = []
        self.year_labels: list[str] = []
        self.bar_entries: list[tuple[int | None, str]] = []
        self.papers: list[dict[str, Any]] = []

        self._in_name = False
        self._in_affiliation = False
        self._affil_buf: list[str] = []
        self._in_stat_cell = False
        self._stat_buf: list[str] = []
        self._in_year_label = False
        self._year_buf: list[str] = []
        self._current_bar_z: int | None = None
        self._in_bar_count = False
        self._bar_buf: list[str] = []

        self._in_paper_row = False
        self._paper_div_depth = 0
        self._current_paper: dict[str, Any] | None = None
        self._in_paper_title = False
        self._paper_title_buf: list[str] = []
        self._in_paper_gray = False
        self._paper_gray_buf: list[str] = []
        self._paper_gray_count = 0
        self._in_paper_cite = False
        self._paper_cite_buf: list[str] = []
        self._in_paper_year = False
        self._paper_year_buf: list[str] = []

    def _classes(self, attrs_dict: dict[str, str | None]) -> set[str]:
        raw = attrs_dict.get("class") or ""
        return set(raw.split())

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attrs_dict = dict(attrs)
        classes = self._classes(attrs_dict)
        el_id = attrs_dict.get("id") or ""

        if tag == "div" and el_id == "gsc_prf_in":
            self._in_name = True
        elif tag == "div" and "gsc_prf_il" in classes and len(self.affiliations) < 2:
            self._in_affiliation = True
            self._affil_buf = []
        elif tag == "td" and "gsc_rsb_std" in classes:
            self._in_stat_cell = True
            self._stat_buf = []
        elif tag == "span" and "gsc_g_t" in classes:
            self._in_year_label = True
            self._year_buf = []
        elif tag == "a" and "gsc_g_a" in classes:
            self._current_bar_z = _parse_z_index(attrs_dict.get("style") or "")
        elif tag == "span" and "gsc_g_al" in classes:
            self._in_bar_count = True
            self._bar_buf = []
        elif tag == "tr" and "gsc_a_tr" in classes:
            self._in_paper_row = True
            self._paper_gray_count = 0
            self._current_paper = {
                "title": "",
                "year": None,
                "citations": 0,
                "venue": "",
                "url": "",
            }
        elif self._in_paper_row:
            if tag == "a" and "gsc_a_at" in classes:
                self._in_paper_title = True
                self._paper_title_buf = []
                href = attrs_dict.get("href") or ""
                if href and self._current_paper is not None:
                    self._current_paper["url"] = (
                        urllib.parse.urljoin("https://scholar.google.com", href)
                    )
            elif tag == "div" and "gs_gray" in classes:
                self._in_paper_gray = True
                self._paper_div_depth = 1
                self._paper_gray_buf = []
            elif tag == "div" and self._in_paper_gray:
                self._paper_div_depth += 1
            elif tag == "a" and "gsc_a_ac" in classes:
                self._in_paper_cite = True
                self._paper_cite_buf = []
            elif tag == "span" and "gsc_a_hc" in classes:
                self._in_paper_year = True
                self._paper_year_buf = []

    def handle_endtag(self, tag: str) -> None:
        if tag == "div" and self._in_name:
            self._in_name = False
        elif tag == "div" and self._in_affiliation:
            self._in_affiliation = False
            text = _clean_text("".join(self._affil_buf))
            if text:
                self.affiliations.append(text)
        elif tag == "td" and self._in_stat_cell:
            self._in_stat_cell = False
            self.stats_cells.append(_clean_text("".join(self._stat_buf)))
        elif tag == "span" and self._in_year_label:
            self._in_year_label = False
            text = _clean_text("".join(self._year_buf))
            if text:
                self.year_labels.append(text)
        elif tag == "span" and self._in_bar_count:
            self._in_bar_count = False
            self.bar_entries.append(
                (self._current_bar_z, _clean_text("".join(self._bar_buf)))
            )
            self._current_bar_z = None
        elif self._in_paper_row:
            if tag == "a" and self._in_paper_title:
                self._in_paper_title = False
                if self._current_paper is not None:
                    self._current_paper["title"] = _clean_text(
                        "".join(self._paper_title_buf)
                    )
            elif tag == "div" and self._in_paper_gray:
                self._paper_div_depth -= 1
                if self._paper_div_depth <= 0:
                    self._in_paper_gray = False
                    gray_text = _clean_text("".join(self._paper_gray_buf))
                    if self._paper_gray_count == 1 and self._current_paper is not None:
                        self._current_paper["venue"] = gray_text
                    self._paper_gray_count += 1
            elif tag == "a" and self._in_paper_cite:
                self._in_paper_cite = False
                if self._current_paper is not None:
                    self._current_paper["citations"] = (
                        _to_int("".join(self._paper_cite_buf), 0) or 0
                    )
            elif tag == "span" and self._in_paper_year:
                self._in_paper_year = False
                if self._current_paper is not None:
                    self._current_paper["year"] = _to_int(
                        "".join(self._paper_year_buf), None
                    )
            elif tag == "tr":
                self._in_paper_row = False
                if self._current_paper and self._current_paper.get("title"):
                    self.papers.append(self._current_paper)
                self._current_paper = None

    def handle_data(self, data: str) -> None:
        if self._in_name:
            self.name_parts.append(data)
        if self._in_affiliation:
            self._affil_buf.append(data)
        if self._in_stat_cell:
            self._stat_buf.append(data)
        if self._in_year_label:
            self._year_buf.append(data)
        if self._in_bar_count:
            self._bar_buf.append(data)
        if self._in_paper_title:
            self._paper_title_buf.append(data)
        if self._in_paper_gray:
            self._paper_gray_buf.append(data)
        if self._in_paper_cite:
            self._paper_cite_buf.append(data)
        if self._in_paper_year:
            self._paper_year_buf.append(data)


def parse_google_scholar_html(page_html: str, scholar_id: str) -> ScholarSnapshot:
    """Parse a Google Scholar public author profile page into a snapshot."""
    lower = page_html.lower()
    if any(marker in lower for marker in BLOCK_MARKERS):
        raise BlockedError(
            "Google Scholar returned a CAPTCHA or anti-bot challenge page. "
            "Configure SERPAPI_KEY or use --source manual."
        )

    parser = _GoogleScholarHTMLParser()
    parser.feed(page_html)

    if len(parser.stats_cells) < 6:
        raise ValueError(
            f"Could not find Google Scholar stats table (got {len(parser.stats_cells)} cells)."
        )

    citations = _to_int(parser.stats_cells[0])
    citations_5y = _to_int(parser.stats_cells[1])
    h_index = _to_int(parser.stats_cells[2])
    h_index_5y = _to_int(parser.stats_cells[3])
    i10_index = _to_int(parser.stats_cells[4])
    i10_index_5y = _to_int(parser.stats_cells[5])

    if citations is None or h_index is None or i10_index is None:
        raise ValueError(f"Failed to parse integer stats from {parser.stats_cells[:6]!r}.")

    # Align year labels with bar counts.
    # On Google Scholar, gsc_g_a anchors carry z-index: N down to 1 matching years[0..N-1]
    # from right (most recent) to left (oldest).
    years = [_to_int(y) for y in parser.year_labels]
    years = [y for y in years if y is not None]
    citations_by_year: list[dict[str, int]] = []
    if years:
        counts_by_year: dict[int, int] = {y: 0 for y in years}
        if parser.bar_entries and all(z is not None for z, _ in parser.bar_entries):
            for z, raw_count in parser.bar_entries:
                assert z is not None
                idx = len(years) - z
                if 0 <= idx < len(years):
                    counts_by_year[years[idx]] = _to_int(raw_count, 0) or 0
        else:
            raw_counts = [_to_int(c, 0) or 0 for _, c in parser.bar_entries]
            offset = len(years) - len(raw_counts)
            for i, count in enumerate(raw_counts):
                if 0 <= offset + i < len(years):
                    counts_by_year[years[offset + i]] = count
        citations_by_year = [
            {"year": y, "count": counts_by_year[y]} for y in sorted(counts_by_year)
        ]

    top_papers = sorted(
        parser.papers, key=lambda p: (p.get("citations") or 0, p.get("year") or 0), reverse=True
    )[:MAX_TOP_PAPERS]

    profile_url = f"https://scholar.google.com/citations?user={urllib.parse.quote(scholar_id)}&hl=en"
    name = _clean_text("".join(parser.name_parts)) or scholar_id
    affiliation = parser.affiliations[0] if parser.affiliations else ""

    return ScholarSnapshot(
        source="google_scholar",
        scholar_id=scholar_id,
        profile_url=profile_url,
        name=name,
        affiliation=affiliation,
        citations=citations,
        citations_5y=citations_5y,
        h_index=h_index,
        h_index_5y=h_index_5y,
        i10_index=i10_index,
        i10_index_5y=i10_index_5y,
        citations_by_year=citations_by_year,
        top_papers=top_papers,
    )


def parse_serpapi_payload(payload: dict[str, Any], scholar_id: str) -> ScholarSnapshot:
    """Parse a SerpAPI google_scholar_author response."""
    if payload.get("error"):
        raise RuntimeError(f"SerpAPI error: {payload['error']}")

    author = payload.get("author") or {}
    cited_by = payload.get("cited_by") or {}
    table = cited_by.get("table") or []

    def _extract_metric(key: str) -> tuple[int | None, int | None]:
        for row in table:
            if key in row:
                entry = row[key] or {}
                all_val = _to_int(entry.get("all"))
                recent_val = None
                for k, v in entry.items():
                    if k.startswith("since_"):
                        recent_val = _to_int(v)
                        break
                return all_val, recent_val
        return None, None

    citations, citations_5y = _extract_metric("citations")
    h_index, h_index_5y = _extract_metric("h_index")
    i10_index, i10_index_5y = _extract_metric("i10_index")

    if citations is None or h_index is None or i10_index is None:
        raise ValueError("SerpAPI response missing required cited_by.table metrics.")

    graph = cited_by.get("graph") or []
    citations_by_year = sorted(
        [
            {"year": int(item["year"]), "count": int(item.get("citations") or 0)}
            for item in graph
            if item.get("year") is not None
        ],
        key=lambda x: x["year"],
    )

    articles = payload.get("articles") or []
    papers: list[dict[str, Any]] = []
    for art in articles:
        title = _clean_text(str(art.get("title") or ""))
        if not title:
            continue
        cited_info = art.get("cited_by") or {}
        papers.append(
            {
                "title": title,
                "year": _to_int(art.get("year")),
                "citations": _to_int(cited_info.get("value"), 0) or 0,
                "venue": _clean_text(str(art.get("publication") or "")),
                "url": str(art.get("link") or ""),
            }
        )
    top_papers = sorted(
        papers, key=lambda p: (p.get("citations") or 0, p.get("year") or 0), reverse=True
    )[:MAX_TOP_PAPERS]

    profile_url = f"https://scholar.google.com/citations?user={urllib.parse.quote(scholar_id)}&hl=en"
    return ScholarSnapshot(
        source="serpapi",
        scholar_id=scholar_id,
        profile_url=profile_url,
        name=_clean_text(str(author.get("name") or scholar_id)),
        affiliation=_clean_text(str(author.get("affiliations") or "")),
        citations=citations,
        citations_5y=citations_5y,
        h_index=h_index,
        h_index_5y=h_index_5y,
        i10_index=i10_index,
        i10_index_5y=i10_index_5y,
        citations_by_year=citations_by_year,
        top_papers=top_papers,
    )


def fetch_google_scholar(scholar_id: str, timeout: int = 20) -> ScholarSnapshot:
    url = (
        "https://scholar.google.com/citations"
        f"?user={urllib.parse.quote(scholar_id)}&hl=en&sortby=cited&pagesize=20"
    )
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        if exc.code in (403, 429, 503):
            raise BlockedError(
                f"Google Scholar returned HTTP {exc.code}. "
                "Configure SERPAPI_KEY or use --source manual."
            ) from exc
        raise
    return parse_google_scholar_html(body, scholar_id)


def fetch_serpapi(scholar_id: str, api_key: str, timeout: int = 20) -> ScholarSnapshot:
    params = urllib.parse.urlencode(
        {
            "engine": "google_scholar_author",
            "author_id": scholar_id,
            "hl": "en",
            "sort": "cited",
            "num": "20",
            "api_key": api_key,
        }
    )
    url = f"https://serpapi.com/search.json?{params}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    return parse_serpapi_payload(payload, scholar_id)


def _baseline_on_or_before(
    history: list[dict[str, Any]], target_date: dt.date
) -> dict[str, Any] | None:
    target_iso = target_date.isoformat()
    candidates = [item for item in history if item["date"] <= target_iso]
    return candidates[-1] if candidates else None


def compute_deltas(history: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Compute citation/index deltas from sorted daily history entries."""
    empty_full = {
        "citations": None,
        "h_index": None,
        "i10_index": None,
        "baseline_date": None,
    }
    empty_cite = {"citations": None, "baseline_date": None}

    if not history:
        return {
            "vs_previous": dict(empty_full),
            "last_7d": dict(empty_cite),
            "last_30d": dict(empty_cite),
            "ytd": dict(empty_cite),
        }

    latest = history[-1]
    latest_date = dt.date.fromisoformat(latest["date"])

    if len(history) >= 2:
        prev = history[-2]
        vs_previous = {
            "citations": latest["citations"] - prev["citations"],
            "h_index": latest["h_index"] - prev["h_index"],
            "i10_index": latest["i10_index"] - prev["i10_index"],
            "baseline_date": prev["date"],
        }
    else:
        vs_previous = dict(empty_full)

    def _window_delta(target_date: dt.date) -> dict[str, Any]:
        base = _baseline_on_or_before(history, target_date)
        if base is None:
            return dict(empty_cite)
        return {
            "citations": latest["citations"] - base["citations"],
            "baseline_date": base["date"],
        }

    # For YTD, compare against the latest entry on or before Jan 1 of the same year,
    # or the last day of the previous year if available.
    jan_1 = dt.date(latest_date.year, 1, 1)
    prev_year_end = dt.date(latest_date.year - 1, 12, 31)
    ytd_base = _baseline_on_or_before(history, prev_year_end) or _baseline_on_or_before(
        history, jan_1
    )
    if ytd_base is None or ytd_base["date"] == latest["date"]:
        ytd = dict(empty_cite)
    else:
        ytd = {
            "citations": latest["citations"] - ytd_base["citations"],
            "baseline_date": ytd_base["date"],
        }

    return {
        "vs_previous": vs_previous,
        "last_7d": _window_delta(latest_date - dt.timedelta(days=7)),
        "last_30d": _window_delta(latest_date - dt.timedelta(days=30)),
        "ytd": ytd,
    }


def merge_snapshot(
    existing: dict[str, Any] | None,
    snapshot: ScholarSnapshot,
    now_utc: dt.datetime | None = None,
) -> dict[str, Any]:
    """Merge a new ScholarSnapshot into existing JSON data and refresh deltas."""
    now = (now_utc or dt.datetime.now(dt.timezone.utc)).astimezone(dt.timezone.utc)
    today_iso = now.date().isoformat()

    history_by_date: dict[str, dict[str, Any]] = {}
    if existing and isinstance(existing.get("history"), list):
        for entry in existing["history"]:
            date_str = str(entry.get("date") or "")
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date_str):
                continue
            c = _to_int(entry.get("citations"))
            h = _to_int(entry.get("h_index"))
            i10 = _to_int(entry.get("i10_index"))
            if c is None or h is None or i10 is None:
                continue
            history_by_date[date_str] = {
                "date": date_str,
                "citations": c,
                "h_index": h,
                "i10_index": i10,
            }

    history_by_date[today_iso] = {
        "date": today_iso,
        "citations": snapshot.citations,
        "h_index": snapshot.h_index,
        "i10_index": snapshot.i10_index,
    }

    sorted_history = [history_by_date[d] for d in sorted(history_by_date)]
    if len(sorted_history) > MAX_HISTORY_DAYS:
        sorted_history = sorted_history[-MAX_HISTORY_DAYS:]

    prev_metrics = (existing or {}).get("metrics") or {}
    citations_by_year = snapshot.citations_by_year or (existing or {}).get(
        "citations_by_year", []
    )
    top_papers = snapshot.top_papers or (existing or {}).get("top_papers", [])

    return {
        "schema_version": SCHEMA_VERSION,
        "source": snapshot.source,
        "author": {
            "name": snapshot.name,
            "affiliation": snapshot.affiliation,
            "scholar_id": snapshot.scholar_id,
            "profile_url": snapshot.profile_url,
        },
        "updated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "metrics": {
            "citations": snapshot.citations,
            "citations_5y": (
                snapshot.citations_5y
                if snapshot.citations_5y is not None
                else prev_metrics.get("citations_5y")
            ),
            "h_index": snapshot.h_index,
            "h_index_5y": (
                snapshot.h_index_5y
                if snapshot.h_index_5y is not None
                else prev_metrics.get("h_index_5y")
            ),
            "i10_index": snapshot.i10_index,
            "i10_index_5y": (
                snapshot.i10_index_5y
                if snapshot.i10_index_5y is not None
                else prev_metrics.get("i10_index_5y")
            ),
        },
        "deltas": compute_deltas(sorted_history),
        "history": sorted_history,
        "citations_by_year": citations_by_year,
        "top_papers": top_papers,
    }


def _load_existing(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except json.JSONDecodeError:
        return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Fetch Google Scholar metrics and update Scriptable JSON."
    )
    parser.add_argument(
        "--scholar-id",
        default=os.environ.get("SCHOLAR_ID") or DEFAULT_SCHOLAR_ID,
        help="Google Scholar user ID (default: %(default)s)",
    )
    parser.add_argument(
        "--source",
        choices=("auto", "serpapi", "google_scholar", "manual"),
        default="auto",
        help="Data source mode (default: auto)",
    )
    parser.add_argument(
        "--data-path",
        type=Path,
        default=Path("data/scholar.json"),
        help="Path to output JSON file (default: data/scholar.json)",
    )
    parser.add_argument("--dry-run", action="store_true", help="Print JSON without writing.")
    # Manual snapshot flags
    parser.add_argument("--name", help="Author name (manual mode override)")
    parser.add_argument("--affiliation", help="Author affiliation (manual mode override)")
    parser.add_argument("--citations", type=int, help="Total citations (manual mode)")
    parser.add_argument("--citations-5y", type=int, help="Citations last 5y (manual mode)")
    parser.add_argument("--h-index", type=int, help="h-index (manual mode)")
    parser.add_argument("--h-index-5y", type=int, help="h-index last 5y (manual mode)")
    parser.add_argument("--i10-index", type=int, help="i10-index (manual mode)")
    parser.add_argument("--i10-index-5y", type=int, help="i10-index last 5y (manual mode)")
    parser.add_argument("--date", help="ISO date YYYY-MM-DD override (manual mode)")
    args = parser.parse_args(argv)

    existing = _load_existing(args.data_path)
    serpapi_key = os.environ.get("SERPAPI_KEY", "").strip()

    try:
        if args.source == "manual":
            if args.citations is None or args.h_index is None or args.i10_index is None:
                parser.error("--citations, --h-index, and --i10-index are required in manual mode.")
            existing_author = (existing or {}).get("author") or {}
            snapshot = ScholarSnapshot(
                source="manual",
                scholar_id=args.scholar_id,
                profile_url=f"https://scholar.google.com/citations?user={urllib.parse.quote(args.scholar_id)}&hl=en",
                name=args.name or existing_author.get("name") or args.scholar_id,
                affiliation=args.affiliation
                if args.affiliation is not None
                else existing_author.get("affiliation", ""),
                citations=args.citations,
                citations_5y=args.citations_5y,
                h_index=args.h_index,
                h_index_5y=args.h_index_5y,
                i10_index=args.i10_index,
                i10_index_5y=args.i10_index_5y,
                citations_by_year=[],
                top_papers=[],
            )
        elif args.source == "serpapi" or (args.source == "auto" and serpapi_key):
            if not serpapi_key:
                raise RuntimeError("SERPAPI_KEY environment variable is not set.")
            snapshot = fetch_serpapi(args.scholar_id, serpapi_key)
        else:
            snapshot = fetch_google_scholar(args.scholar_id)
    except BlockedError as exc:
        print(f"BLOCKED: {exc}", file=sys.stderr)
        return 2
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    now_utc = dt.datetime.now(dt.timezone.utc)
    if args.date:
        parsed_date = dt.date.fromisoformat(args.date)
        now_utc = dt.datetime.combine(
            parsed_date, now_utc.time().replace(microsecond=0), tzinfo=dt.timezone.utc
        )

    merged = merge_snapshot(existing, snapshot, now_utc=now_utc)
    output_text = json.dumps(merged, indent=2, ensure_ascii=False) + "\n"

    if args.dry_run:
        sys.stdout.write(output_text)
        return 0

    args.data_path.parent.mkdir(parents=True, exist_ok=True)
    args.data_path.write_text(output_text, encoding="utf-8")
    print(
        f"Updated {args.data_path}: citations={merged['metrics']['citations']}, "
        f"h={merged['metrics']['h_index']}, i10={merged['metrics']['i10_index']} "
        f"(source={merged['source']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

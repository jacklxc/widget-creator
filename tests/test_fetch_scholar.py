"""Unit tests for fetch_scholar.py and validate_json.py (schema v2)."""

from __future__ import annotations

import datetime as dt
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import fetch_scholar as fs  # noqa: E402
import validate_json as vj  # noqa: E402

SAMPLE_HTML = """
<html>
  <body>
    <div id="gsc_prf_in">Xiangci Li</div>
    <div class="gsc_prf_il">Research Scientist</div>
    <table id="gsc_rsb_st">
      <tr><td class="gsc_rsb_sc1">Citations</td><td class="gsc_rsb_std">1,240</td><td class="gsc_rsb_std">990</td></tr>
      <tr><td class="gsc_rsb_sc1">h-index</td><td class="gsc_rsb_std">18</td><td class="gsc_rsb_std">16</td></tr>
      <tr><td class="gsc_rsb_sc1">i10-index</td><td class="gsc_rsb_std">25</td><td class="gsc_rsb_std">22</td></tr>
    </table>
    <table>
      <tr class="gsc_a_tr">
        <td class="gsc_a_t">
          <a href="/citations?view_op=view_citation&citation_for_view=AAA:p1" class="gsc_a_at">Paper A</a>
          <div class="gs_gray">Xiangci Li, Coauthor</div>
          <div class="gs_gray">ACL 2023</div>
        </td>
        <td class="gsc_a_c"><a class="gsc_a_ac gs_ibl">213</a></td>
        <td class="gsc_a_y"><span class="gsc_a_h gsc_a_hc gs_ibl">2023</span></td>
      </tr>
      <tr class="gsc_a_tr">
        <td class="gsc_a_t">
          <a href="/citations?view_op=view_citation&citation_for_view=AAA:p2" class="gsc_a_at">Paper B</a>
          <div class="gs_gray">Xiangci Li</div>
          <div class="gs_gray">EMNLP 2024</div>
        </td>
        <td class="gsc_a_c"><a class="gsc_a_ac gs_ibl">323</a></td>
        <td class="gsc_a_y"><span class="gsc_a_h gsc_a_hc gs_ibl">2024</span></td>
      </tr>
      <tr class="gsc_a_tr">
        <td class="gsc_a_t">
          <a href="/citations?view_op=view_citation&citation_for_view=AAA:p3" class="gsc_a_at">New Paper C</a>
          <div class="gs_gray">Xiangci Li</div>
          <div class="gs_gray">arXiv 2026</div>
        </td>
        <td class="gsc_a_c"><a class="gsc_a_ac gs_ibl">2</a></td>
        <td class="gsc_a_y"><span class="gsc_a_h gsc_a_hc gs_ibl">2026</span></td>
      </tr>
    </table>
  </body>
</html>
"""


class FetchScholarTests(unittest.TestCase):
    def test_parse_google_scholar_html(self) -> None:
        snap = fs.parse_google_scholar_html(SAMPLE_HTML, "DfYeDPwAAAAJ")
        self.assertEqual(snap.name, "Xiangci Li")
        self.assertEqual(snap.citations, 1240)
        self.assertEqual(len(snap.papers), 3)
        self.assertEqual(snap.papers[0]["id"], "gs_p2")
        self.assertEqual(snap.papers[0]["citations"], 323)

    def test_detects_captcha_block(self) -> None:
        with self.assertRaises(fs.BlockedError):
            fs.parse_google_scholar_html(
                "<html><body>Our systems have detected unusual traffic.</body></html>",
                "DfYeDPwAAAAJ",
            )

    def test_per_paper_deltas_and_daily_gains(self) -> None:
        existing = {
            "history": [
                {"date": "2026-12-19", "citations": 1220, "h_index": 18, "i10_index": 25},
                {"date": "2026-12-26", "citations": 1234, "h_index": 18, "i10_index": 25},
            ],
            "paper_history": {
                "gs_p1": {
                    "title": "Paper A",
                    "year": 2023,
                    "venue": "ACL 2023",
                    "url": "https://scholar.google.com/citations?view_op=view_citation&citation_for_view=AAA:p1",
                    "first_seen": "2026-12-19",
                    "snapshots": {"2026-12-19": 210, "2026-12-26": 212},
                },
                "gs_p2": {
                    "title": "Paper B",
                    "year": 2024,
                    "venue": "EMNLP 2024",
                    "url": "https://scholar.google.com/citations?view_op=view_citation&citation_for_view=AAA:p2",
                    "first_seen": "2026-12-19",
                    "snapshots": {"2026-12-19": 318},
                },
            },
        }
        snap = fs.parse_google_scholar_html(SAMPLE_HTML, "DfYeDPwAAAAJ")
        merged = fs.merge_snapshot(
            existing,
            snap,
            now_utc=dt.datetime(2026, 12, 27, 10, 0, 0, tzinfo=dt.timezone.utc),
        )
        self.assertEqual(merged["deltas"]["vs_previous"]["citations"], 6)
        self.assertEqual(merged["deltas"]["last_7d"]["citations"], 20)
        self.assertEqual(merged["daily_gains"][-1]["gain"], 6)
        self.assertEqual(merged["recent_gainers"][0]["title"], "Paper B")
        self.assertEqual(merged["recent_gainers"][0]["delta_7d"], 5)
        self.assertEqual(merged["recent_gainers"][0]["delta_prev"], 5)
        p1 = next(p for p in merged["recent_gainers"] if p["title"] == "Paper A")
        self.assertEqual(p1["delta_prev"], 1)
        self.assertEqual(p1["delta_7d"], 3)
        # Newly seen paper with no prior snapshot uses today as baseline (not 0), so excluded from gainers
        self.assertFalse(any(p["title"] == "New Paper C" for p in merged["recent_gainers"]))
        self.assertEqual(vj.validate_scholar_data(merged), [])

    def test_validator_catches_bad_data(self) -> None:
        errors = vj.validate_scholar_data({"schema_version": 1})
        self.assertTrue(len(errors) > 0)


if __name__ == "__main__":
    unittest.main()

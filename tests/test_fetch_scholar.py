"""Unit tests for fetch_scholar.py and validate_json.py."""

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
      <tr><td class="gsc_rsb_sc1">Citations</td><td class="gsc_rsb_std">1,234</td><td class="gsc_rsb_std">987</td></tr>
      <tr><td class="gsc_rsb_sc1">h-index</td><td class="gsc_rsb_std">18</td><td class="gsc_rsb_std">16</td></tr>
      <tr><td class="gsc_rsb_sc1">i10-index</td><td class="gsc_rsb_std">25</td><td class="gsc_rsb_std">22</td></tr>
    </table>
    <div class="gsc_md_hist_b">
      <span class="gsc_g_t" style="right:92px">2023</span>
      <span class="gsc_g_t" style="right:62px">2024</span>
      <span class="gsc_g_t" style="right:32px">2025</span>
      <span class="gsc_g_t" style="right:2px">2026</span>
      <a class="gsc_g_a" style="right:92px;z-index:4"><span class="gsc_g_al">120</span></a>
      <a class="gsc_g_a" style="right:62px;z-index:3"><span class="gsc_g_al">260</span></a>
      <a class="gsc_g_a" style="right:32px;z-index:2"><span class="gsc_g_al">390</span></a>
      <a class="gsc_g_a" style="right:2px;z-index:1"><span class="gsc_g_al">464</span></a>
    </div>
    <table>
      <tr class="gsc_a_tr">
        <td class="gsc_a_t">
          <a href="/citations?view_op=view_citation&citation_for_view=1" class="gsc_a_at">Paper A</a>
          <div class="gs_gray">Xiangci Li, Coauthor</div>
          <div class="gs_gray">ACL 2023</div>
        </td>
        <td class="gsc_a_c"><a class="gsc_a_ac gs_ibl">210</a></td>
        <td class="gsc_a_y"><span class="gsc_a_h gsc_a_hc gs_ibl">2023</span></td>
      </tr>
      <tr class="gsc_a_tr">
        <td class="gsc_a_t">
          <a href="/citations?view_op=view_citation&citation_for_view=2" class="gsc_a_at">Paper B</a>
          <div class="gs_gray">Xiangci Li</div>
          <div class="gs_gray">EMNLP 2024</div>
        </td>
        <td class="gsc_a_c"><a class="gsc_a_ac gs_ibl">320</a></td>
        <td class="gsc_a_y"><span class="gsc_a_h gsc_a_hc gs_ibl">2024</span></td>
      </tr>
    </table>
  </body>
</html>
"""


class FetchScholarTests(unittest.TestCase):
    def test_parse_google_scholar_html(self) -> None:
        snap = fs.parse_google_scholar_html(SAMPLE_HTML, "DfYeDPwAAAAJ")
        self.assertEqual(snap.name, "Xiangci Li")
        self.assertEqual(snap.affiliation, "Research Scientist")
        self.assertEqual(snap.citations, 1234)
        self.assertEqual(snap.citations_5y, 987)
        self.assertEqual(snap.h_index, 18)
        self.assertEqual(snap.i10_index, 25)
        self.assertEqual(
            snap.citations_by_year,
            [
                {"year": 2023, "count": 120},
                {"year": 2024, "count": 260},
                {"year": 2025, "count": 390},
                {"year": 2026, "count": 464},
            ],
        )
        self.assertEqual(snap.top_papers[0]["title"], "Paper B")
        self.assertEqual(snap.top_papers[0]["citations"], 320)
        self.assertEqual(snap.top_papers[0]["venue"], "EMNLP 2024")
        self.assertTrue(snap.top_papers[0]["url"].startswith("https://scholar.google.com/"))

    def test_detects_captcha_block(self) -> None:
        with self.assertRaises(fs.BlockedError):
            fs.parse_google_scholar_html(
                "<html><body>Our systems have detected unusual traffic.</body></html>",
                "DfYeDPwAAAAJ",
            )

    def test_parse_serpapi_payload(self) -> None:
        payload = {
            "author": {"name": "Xiangci Li", "affiliations": "Example Lab"},
            "cited_by": {
                "table": [
                    {"citations": {"all": 500, "since_2021": 450}},
                    {"h_index": {"all": 12, "since_2021": 11}},
                    {"i10_index": {"all": 15, "since_2021": 14}},
                ],
                "graph": [
                    {"year": 2024, "citations": 150},
                    {"year": 2025, "citations": 200},
                ],
            },
            "articles": [
                {
                    "title": "Top Paper",
                    "year": "2024",
                    "publication": "ACL 2024",
                    "link": "https://scholar.google.com/x",
                    "cited_by": {"value": 99},
                }
            ],
        }
        snap = fs.parse_serpapi_payload(payload, "DfYeDPwAAAAJ")
        self.assertEqual(snap.source, "serpapi")
        self.assertEqual(snap.citations, 500)
        self.assertEqual(snap.citations_5y, 450)
        self.assertEqual(snap.h_index, 12)
        self.assertEqual(snap.i10_index_5y, 14)
        self.assertEqual(snap.top_papers[0]["citations"], 99)

    def test_merge_snapshot_and_deltas(self) -> None:
        existing = {
            "history": [
                {"date": "2025-12-30", "citations": 1000, "h_index": 16, "i10_index": 21},
                {"date": "2026-11-20", "citations": 1180, "h_index": 17, "i10_index": 24},
                {"date": "2026-12-19", "citations": 1220, "h_index": 18, "i10_index": 25},
                {"date": "2026-12-25", "citations": 1230, "h_index": 18, "i10_index": 25},
            ]
        }
        snap = fs.parse_google_scholar_html(SAMPLE_HTML, "DfYeDPwAAAAJ")
        merged = fs.merge_snapshot(
            existing,
            snap,
            now_utc=dt.datetime(2026, 12, 26, 10, 0, 0, tzinfo=dt.timezone.utc),
        )
        self.assertEqual(merged["deltas"]["vs_previous"]["citations"], 4)
        self.assertEqual(merged["deltas"]["last_7d"]["citations"], 14)
        self.assertEqual(merged["deltas"]["last_30d"]["citations"], 54)
        self.assertEqual(merged["deltas"]["ytd"]["citations"], 234)
        self.assertEqual(vj.validate_scholar_data(merged), [])

    def test_validator_catches_bad_data(self) -> None:
        errors = vj.validate_scholar_data({"schema_version": 2})
        self.assertTrue(len(errors) > 0)


if __name__ == "__main__":
    unittest.main()

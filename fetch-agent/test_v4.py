"""v4 tests: quoted metadata evidence in the 'details' reply is escaped and shows "none found"."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

import teardown

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def report_with(*findings: dict) -> dict:
    base = json.loads((FIXTURES / "minerva_report.json").read_text())
    base["findings"] = list(findings)
    return base


def finding(id_: str, title: str, evidence: str) -> dict:
    return {"id": id_, "category": "metadata", "title": title, "evidence": evidence}


class QuotedEvidenceTests(unittest.TestCase):
    def test_details_show_quoted_title_description_and_h1(self) -> None:
        report = report_with(
            finding("seen_title", "Title", 'Title: "Acme Plumbing" (14 chars)'),
            finding("seen_description", "Meta description", 'Meta description: "Fast repairs." (13 chars)'),
            finding("seen_h1", "H1", 'H1: "Plumbing that shows up" (22 chars)'),
        )
        details = teardown.format_details(report, latency_ms=1)
        self.assertIn("**What we saw**", details)
        self.assertIn('- Title: "Acme Plumbing" (14 chars)', details)
        self.assertIn('Meta description: "Fast repairs." (13 chars)', details)
        self.assertIn('H1: "Plumbing that shows up" (22 chars)', details)

    def test_none_found_is_listed(self) -> None:
        report = report_with(
            finding("no_title", "No title", "Title: none found (No <title> found in the HTML)"),
            finding("seen_h1", "H1", "H1: none found"),
        )
        details = teardown.format_details(report, latency_ms=1)
        self.assertIn("Title: none found", details)
        self.assertIn("H1: none found", details)

    def test_page_text_cannot_inject_html_links_or_markdown(self) -> None:
        hostile = 'H1: "<img src=x onerror=alert(1)> [click](http://evil.example) **bold** `code`" (60 chars)'
        details = teardown.format_details(report_with(finding("seen_h1", "H1", hostile)), latency_ms=1)
        line = next(row for row in details.splitlines() if row.startswith("- H1:"))
        self.assertNotIn("<", line)
        self.assertNotIn(">", line)
        self.assertIn("&lt;img", line)
        self.assertNotRegex(line, r"(?<!\\)\]\(")
        self.assertIn("\\[click\\](http://evil.example)", line)
        self.assertIn("\\*\\*bold\\*\\*", line)
        self.assertIn("\\`code\\`", line)

    def test_other_findings_are_not_rewritten(self) -> None:
        report = report_with(finding("no_jsonld", "No JSON-LD", 'No <script type="application/ld+json"> block found'))
        self.assertIn('No <script type="application/ld+json"> block found', teardown.format_details(report, latency_ms=1))

    def test_control_characters_are_removed(self) -> None:
        self.assertEqual(teardown.md_safe("a\x00b\u202ec"), "a b c")


if __name__ == "__main__":
    unittest.main()

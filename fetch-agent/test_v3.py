"""v3 tests: score legend line and math, per-finding evidence in details, project-path advice."""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

import plain
import teardown

FIXTURES = Path(__file__).resolve().parent / "fixtures"
FIXTURE_NAMES = ("minerva_report", "eidophora_shell_report", "ghpath_report")
JARGON = re.compile(r"TTFB|JSON-LD|\bh1\b|44px|viewport|og:|Open Graph|meta description|sitemap\.xml|robots\.txt", re.I)


def load(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text())


def non_blank(text: str) -> list[str]:
    return [line for line in text.splitlines() if line.strip()]


class LegendTests(unittest.TestCase):
    def test_summary_has_one_legend_line_with_the_real_weights(self) -> None:
        for name in FIXTURE_NAMES:
            report = load(name)
            reply = teardown.format_report(report, latency_ms=0)
            lines = [line for line in reply.splitlines() if line.startswith("*Score = ")]
            self.assertEqual(len(lines), 1, name)
            for row in report["legend"]["rows"]:
                self.assertIn(f"{plain.CATEGORY_LABELS[row['id']]} {row['weight']}%", lines[0])
            weights = [int(w) for w in re.findall(r"(\d+)%", lines[0])]
            self.assertEqual(sum(weights), 100)

    def test_summary_still_fits_one_phone_screen_and_stays_plain(self) -> None:
        for name in FIXTURE_NAMES:
            reply = teardown.format_report(load(name), latency_ms=0)
            self.assertLessEqual(len(non_blank(reply)), 15, name)
            self.assertFalse(JARGON.search(reply), name)

    def test_no_legend_line_when_the_report_has_no_legend(self) -> None:
        report = load("minerva_report")
        del report["legend"]
        self.assertNotIn("Score =", teardown.format_report(report, latency_ms=0))

    def test_details_math_adds_up_to_the_score(self) -> None:
        for name in FIXTURE_NAMES:
            report = load(name)
            details = teardown.format_details(report, latency_ms=1)
            self.assertIn("**How the score adds up**", details, name)
            rows = re.findall(r"^- .*?: ([\d.]+) × (\d+)% = ([\d.]+)$", details, re.M)
            self.assertEqual(len(rows), 6, name)
            hundredths = 0
            for score, weight, points in rows:
                self.assertEqual(round(float(score) * int(weight)), round(float(points) * 100), name)
                hundredths += round(float(points) * 100)
            self.assertEqual((hundredths + 50) // 100, report["score"], name)
            self.assertIn(f"rounded {report['score']}", details, name)

    def test_legend_in_fixtures_matches_the_score(self) -> None:
        for name in FIXTURE_NAMES:
            report = load(name)
            self.assertEqual(report["legend"]["score"], report["score"], name)
            self.assertEqual(sum(row["weight"] for row in report["legend"]["rows"]), 100, name)


class EvidenceTests(unittest.TestCase):
    def test_details_list_the_seen_value_for_each_finding(self) -> None:
        details = teardown.format_details(load("eidophora_shell_report"), latency_ms=1)
        self.assertIn("**What we saw**", details)
        self.assertIn("No <script type=\"application/ld+json\"> block found", details)
        self.assertRegex(details, r"Hero text: ")

    def test_every_failing_check_has_engine_evidence(self) -> None:
        for name in FIXTURE_NAMES:
            report = load(name)
            have = {f["id"] for f in report["findings"]}
            for check in plain.failing_checks(report):
                self.assertIn(check.id, have, f"{name}: {check.id}")


class ProjectPathTests(unittest.TestCase):
    def test_root_only_advice_is_replaced_on_a_project_path(self) -> None:
        reply = teardown.format_report(load("ghpath_report"), latency_ms=0)
        self.assertIn("link a sitemap from your page header", reply)
        self.assertIn("inside your folder", reply)
        self.assertNotIn("Publish a sitemap", reply)

    def test_root_sites_keep_the_normal_advice(self) -> None:
        report = load("ghpath_report")
        report["projectPath"] = None
        reply = teardown.format_report(report, latency_ms=0)
        self.assertIn("Publish a sitemap", reply)

    def test_details_explain_the_alternatives(self) -> None:
        details = teardown.format_details(load("ghpath_report"), latency_ms=1)
        self.assertIn("**Project-path site**", details)
        self.assertIn("/mdBook/", details)
        self.assertIn("robots meta tag", details)


if __name__ == "__main__":
    unittest.main()

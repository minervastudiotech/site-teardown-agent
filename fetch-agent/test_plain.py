"""Tests for the plain-language chat reply (plain.py) and the "details" follow-up."""

from __future__ import annotations

import asyncio
import copy
import json
import os
import re
import unittest
from pathlib import Path
from unittest.mock import patch

import agent
import plain
import teardown
from budget import reset_guard

FIXTURES = Path(__file__).resolve().parent / "fixtures"
TICK = "\x60"
JARGON = re.compile(
    r"TTFB|JSON-LD|\bh1\b|44px|tap[- ]target|viewport|og:|Open Graph|meta description|\bDOM\b|sitemap\.xml|robots\.txt|\bms\b",
    re.IGNORECASE,
)


def load_minerva() -> dict:
    return json.loads((FIXTURES / "minerva_report.json").read_text())


class PlainReplyTests(unittest.TestCase):
    def test_minerva_snapshot(self) -> None:
        expected = (FIXTURES / "minerva_reply.txt").read_text().rstrip("\n")
        self.assertEqual(teardown.format_report(load_minerva(), latency_ms=1234), expected)

    def test_shape_fits_one_phone_screen_and_is_jargon_free(self) -> None:
        reply = teardown.format_report(load_minerva(), latency_ms=0)
        lines = [line for line in reply.splitlines() if line.strip()]
        self.assertLessEqual(len(lines), 15)
        self.assertTrue(lines[0].startswith("### 75/100 (C) · "))
        self.assertTrue(lines[0].endswith("minerva-studio.pages.dev"))
        self.assertEqual(len(re.findall(r"^\d\. ", reply, re.M)), 3)
        self.assertEqual(len(re.findall(r"^- ", reply, re.M)), 6)
        self.assertIn("Reply 'details' for the full breakdown.", reply)
        self.assertIn("Minerva Studio can handle it: https://minerva-studio.pages.dev", reply)
        self.assertNotRegex(reply, JARGON)
        self.assertNotIn(TICK, reply)
        self.assertNotIn("budget_limited", reply)

    def test_fixes_ranked_by_impact(self) -> None:
        ranked = plain.failing_checks(load_minerva())
        impacts = [c.impact for c in ranked]
        self.assertEqual(impacts, sorted(impacts, reverse=True))
        self.assertEqual([c.id for c in ranked[:3]], ["no_jsonld", "no_llms", "no_share_card"])

    def test_every_check_is_plain_and_scorecard_notes_are_3_to_6_words(self) -> None:
        for check in plain.CHECKS.values():
            self.assertNotRegex(check.sentence, JARGON, check.id)
            self.assertTrue(check.sentence.endswith("."), check.id)
            self.assertIn(check.category, plain.CATEGORY_LABELS, check.id)
            self.assertTrue(3 <= len(check.note.split()) <= 6, check.id)
        for cid, note in plain.CATEGORY_OK_NOTES.items():
            self.assertTrue(3 <= len(note.split()) <= 6, cid)

    def test_worst_case_site_names_blocked_ai_first(self) -> None:
        report = load_minerva()
        facts = report["facts"]
        facts["bots"]["GPTBot"] = "blocked"
        facts["bots"]["ClaudeBot"] = "blocked"
        facts["visibleTextChars"] = 20
        facts["ttfbMs"] = 3000
        reply = teardown.format_report(report, latency_ms=0)
        fixes = re.findall(r"^\d\. (.*)$", reply, re.M)
        self.assertEqual(len(fixes), 3)
        self.assertTrue(fixes[0].startswith("Unblock ChatGPT and Claude"))
        self.assertIn("main message in the page text", fixes[1])
        self.assertNotRegex(reply, JARGON)

    def test_clean_site_has_no_invented_fixes(self) -> None:
        report = load_minerva()
        report["facts"].update(
            ogImage="https://x/y.png", jsonLdValid=1, jsonLdTypes=["WebSite"], llmsStatus=200,
            tinyFontPx=None, hasTapTargetHint=True, telLinks=1,
        )
        self.assertEqual(plain.failing_checks(report), [])
        self.assertIn("1. Nothing big to fix.", teardown.format_report(report, latency_ms=0))

    def test_budget_limited_note_and_no_facts_fallback_use_the_table(self) -> None:
        report = load_minerva()
        report["budget_limited"] = True
        self.assertIn("*Quick scan: some checks were limited.*", teardown.format_report(report, latency_ms=0))
        no_facts = copy.deepcopy(report)
        no_facts.pop("facts")
        no_facts["fixes"] = [{"id": "llms"}, {"id": "jsonld"}]
        reply = teardown.format_report(no_facts, latency_ms=0)
        self.assertIn("1. Add business data tags", reply)
        self.assertIn("2. Add an llms.txt file so AI assistants can read and recommend you.", reply)

    def test_unreadable_site_reply(self) -> None:
        report = {
            "ok": False, "score": 0, "grade": "F", "finalUrl": "https://nope.invalid/", "categories": [],
            "facts": {"fetchError": "dns"}, "fixes": [],
        }
        reply = teardown.format_report(report, latency_ms=0)
        self.assertTrue(reply.startswith("### Couldn't read nope.invalid"))
        self.assertNotIn("Top 3 fixes", reply)

    def test_details_request_matching(self) -> None:
        for text in ("details", "Details", " 'details' ", "Full breakdown!", "more details"):
            self.assertTrue(plain.is_details_request(text), text)
        for text in ("what are details of flights", "https://example.com details", ""):
            self.assertFalse(plain.is_details_request(text), text)

    def test_details_follow_up_returns_full_breakdown_for_last_audit(self) -> None:
        os.environ["AUDIT_TRANSPORT"] = "direct"
        reset_guard()
        agent.reset_history()
        with patch("agent.run_engine", return_value=load_minerva()):
            first = asyncio.run(
                agent.handle_user_query(
                    "teardown https://minerva-studio.pages.dev", sender="agent1qdetails", sla_seconds=10.0,
                    track_usage=False,
                )
            )
        self.assertIn("Reply 'details'", first)
        self.assertNotIn(TICK * 3, first)
        details = asyncio.run(agent.handle_user_query("details", sender="agent1qdetails", track_usage=False))
        self.assertTrue(details.startswith("### Technical details · 75/100 · C"))
        self.assertIn("**3 copy-paste fixes**", details)
        self.assertIn("status: completed | transport: direct | model: deterministic | budget_limited: false", details)
        self.assertGreaterEqual(details.count(TICK * 3), 6)
        other = asyncio.run(agent.handle_user_query("details", sender="agent1qsomeoneelse", track_usage=False))
        self.assertEqual(other, agent._NO_DETAILS_REPLY)
        agent.reset_history()
        again = asyncio.run(agent.handle_user_query("details", sender="agent1qdetails", track_usage=False))
        self.assertEqual(again, agent._NO_DETAILS_REPLY)

    def test_details_follow_up_never_calls_engine_or_model(self) -> None:
        agent.reset_history()
        with patch("agent.run_engine") as engine, patch("agent.run_specialist_task") as llm:
            reply = asyncio.run(agent.handle_user_query("details", sender="agent1qnone", track_usage=False))
        self.assertEqual(reply, agent._NO_DETAILS_REPLY)
        engine.assert_not_called()
        llm.assert_not_called()


def load_shell() -> dict:
    return json.loads((FIXTURES / "eidophora_shell_report.json").read_text())


class ShellSpeedTests(unittest.TestCase):
    """A JS shell (modelled on eidophora) must not read as a plain fast site."""

    def test_scorecard_labels_the_shell_and_never_shows_a_plain_fast_note(self) -> None:
        reply = teardown.format_report(load_shell(), latency_ms=0)
        self.assertRegex(reply, r"- Shell speed: \*\*[BC]\*\* · fast shell, heavy app load")
        self.assertNotIn("- Speed:", reply)
        self.assertNotIn("fast and light", reply)
        self.assertNotRegex(reply, JARGON)
        lines = [line for line in reply.splitlines() if line.strip()]
        self.assertLessEqual(len(lines), 15)
        self.assertEqual(len(re.findall(r"^- ", reply, re.M)), 6)

    def test_heavy_and_light_shell_checks(self) -> None:
        report = load_shell()
        self.assertIn("js_shell_heavy", [c.id for c in plain.failing_checks(report)])
        light = copy.deepcopy(report)
        light["facts"]["jsBytes"] = 90_000
        ids = [c.id for c in plain.failing_checks(light)]
        self.assertIn("js_shell", ids)
        self.assertNotIn("js_shell_heavy", ids)
        reply = teardown.format_report(light, latency_ms=0)
        self.assertIn("fast shell, app loads later", reply)

    def test_non_shell_sites_are_unchanged(self) -> None:
        report = load_minerva()
        ids = [c.id for c in plain.failing_checks(report)]
        self.assertFalse({"js_shell", "js_shell_heavy"} & set(ids))
        reply = teardown.format_report(report, latency_ms=0)
        self.assertIn("- Speed: ", reply)
        self.assertNotIn("Shell speed", reply)
        details = teardown.format_details(report, latency_ms=0)
        self.assertNotIn("JavaScript shell", details)

    def test_details_explain_the_shell_and_keep_the_engine_label(self) -> None:
        details = teardown.format_details(load_shell(), latency_ms=5)
        self.assertIn("**Shell speed (before the app loads)**", details)
        self.assertIn("Shell only:", details)
        self.assertIn("JavaScript shell", details)

    def test_copy_paste_fixes_carry_no_ui_text(self) -> None:
        details = teardown.format_details(load_shell(), latency_ms=5)
        self.assertNotIn("Opening studio", details)
        self.assertNotRegex(details, r"Retry|Enable JavaScript|Open in a new tab")


if __name__ == "__main__":
    unittest.main(verbosity=2)

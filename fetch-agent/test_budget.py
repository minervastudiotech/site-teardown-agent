"""Caps for the Fetch.ai process. These do not call Luxor or a model."""

from __future__ import annotations

import os
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

import budget
from budget import BudgetGuard, GuardConfig


def _config(**overrides: object) -> GuardConfig:
    base = GuardConfig(persistence="memory")
    for key, value in overrides.items():
        setattr(base, key, value)
    return base


class BudgetTests(unittest.TestCase):
    def test_defaults(self) -> None:
        old = {name: os.environ.get(name) for name in ("MAX_LUXOR_RUNS_PER_DAY", "KILL_SWITCH", "LUXOR_ESTIMATE_USD_PER_RUN")}
        os.environ["MAX_LUXOR_RUNS_PER_DAY"] = "nope"
        os.environ["KILL_SWITCH"] = "on"
        os.environ["LUXOR_ESTIMATE_USD_PER_RUN"] = "0"
        try:
            cfg = budget.load_config()
        finally:
            for name, value in old.items():
                if value is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = value
        self.assertEqual(cfg.max_luxor_runs_per_day, 150)
        self.assertEqual(cfg.max_llm_calls_per_day, 1000)
        self.assertEqual(cfg.max_audits_per_user_per_hour, 10)
        self.assertEqual(cfg.max_luxor_spend_usd, 15)
        self.assertEqual(cfg.luxor_estimate_usd_per_run, 0.10)
        self.assertTrue(cfg.kill_switch)

    def test_luxor_daily_cap(self) -> None:
        guard = BudgetGuard(_config(max_luxor_runs_per_day=1))
        self.assertTrue(guard.admit("agent:a", luxor=True, llm=True).allow_luxor)
        blocked = guard.admit("agent:a", luxor=True, llm=True)
        self.assertFalse(blocked.allow_luxor)
        self.assertTrue(blocked.allow_llm)
        self.assertEqual(blocked.reasons, ["luxor_daily_cap"])
        self.assertTrue(blocked.budget_limited)

    def test_spend_cap(self) -> None:
        guard = BudgetGuard(_config(max_luxor_runs_per_day=100, max_luxor_spend_usd=0.15, luxor_estimate_usd_per_run=0.1))
        self.assertTrue(guard.admit("agent:a", luxor=True, llm=False).allow_luxor)
        blocked = guard.admit("agent:b", luxor=True, llm=False)
        self.assertFalse(blocked.allow_luxor)
        self.assertEqual(blocked.reasons, ["luxor_spend_cap"])

    def test_llm_cap(self) -> None:
        guard = BudgetGuard(_config(max_llm_calls_per_day=1))
        self.assertTrue(guard.admit("agent:a", luxor=False, llm=True).allow_llm)
        blocked = guard.admit("agent:a", luxor=False, llm=True)
        self.assertFalse(blocked.allow_llm)
        self.assertEqual(blocked.reasons, ["llm_daily_cap"])

    def test_hourly_cap_is_per_sender(self) -> None:
        guard = BudgetGuard(_config(max_audits_per_user_per_hour=1))
        self.assertFalse(guard.admit("agent:a", luxor=True, llm=True).budget_limited)
        blocked = guard.admit("agent:a", luxor=True, llm=True)
        self.assertTrue(blocked.budget_limited)
        self.assertFalse(blocked.allow_luxor)
        self.assertFalse(blocked.allow_llm)
        self.assertEqual(blocked.reasons, ["audit_hourly_cap"])
        self.assertTrue(guard.admit("agent:b", luxor=True, llm=True).allow_luxor)

    def test_kill_switch(self) -> None:
        guard = BudgetGuard(_config(kill_switch=True))
        decision = guard.admit("agent:a", luxor=True, llm=True)
        self.assertFalse(decision.allow_luxor)
        self.assertFalse(decision.allow_llm)
        self.assertEqual(decision.reasons, ["kill_switch"])
        env = decision.subprocess_env()
        self.assertEqual(env["BUDGET_PRECLAIMED"], "1")
        self.assertEqual(env["AUDIT_ALLOW_LUXOR"], "0")
        self.assertEqual(env["AUDIT_ALLOW_LLM"], "0")
        self.assertEqual(env["BUDGET_LIMITED"], "1")
        self.assertNotIn("LUXOR_API_KEY", env)

    def test_day_rollover(self) -> None:
        now = {"value": datetime(2026, 12, 14, 23, 0, tzinfo=timezone.utc)}
        guard = BudgetGuard(_config(max_luxor_runs_per_day=1), now=lambda: now["value"])
        self.assertTrue(guard.admit("agent:a", luxor=True, llm=False).allow_luxor)
        self.assertFalse(guard.admit("agent:a", luxor=True, llm=False).allow_luxor)
        now["value"] = datetime(2026, 12, 15, 0, 10, tzinfo=timezone.utc)
        self.assertTrue(guard.admit("agent:a", luxor=True, llm=False).allow_luxor)

    def test_file_tally(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state.json"
            old = os.environ.get("BUDGET_STATE_PATH")
            os.environ["BUDGET_STATE_PATH"] = str(path)
            try:
                cfg = _config(max_llm_calls_per_day=1, persistence="file")
                first = BudgetGuard(cfg)
                self.assertTrue(first.admit("cli", luxor=False, llm=True).allow_llm)
                second = BudgetGuard(cfg)
                self.assertFalse(second.admit("cli", luxor=False, llm=True).allow_llm)
            finally:
                if old is None:
                    os.environ.pop("BUDGET_STATE_PATH", None)
                else:
                    os.environ["BUDGET_STATE_PATH"] = old


if __name__ == "__main__":
    unittest.main(verbosity=2)

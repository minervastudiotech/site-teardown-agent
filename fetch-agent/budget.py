"""Spend guard for the long-lived Fetch.ai process.

The Node CLI is a new process on every teardown, so this module decides before
the subprocess starts and passes the decision in the environment. Counters stay
in this process unless BUDGET_STATE_PATH is set. The JSON shape matches
engine/src/budget.ts. The file writer is one process at a time; it is not a
shared database.

LUXOR_ESTIMATE_USD_PER_RUN defaults to 0.10. That is a guard ceiling
(150 runs * 0.10 = the default $15 cap), not a Luxor invoice.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_MAX_LUXOR_RUNS_PER_DAY = 150
DEFAULT_MAX_LLM_CALLS_PER_DAY = 1000
DEFAULT_MAX_AUDITS_PER_USER_PER_HOUR = 10
DEFAULT_MAX_LUXOR_SPEND_USD = 15.0
DEFAULT_LUXOR_ESTIMATE_USD_PER_RUN = 0.10

REASONS = (
    "kill_switch",
    "luxor_daily_cap",
    "luxor_spend_cap",
    "llm_daily_cap",
    "audit_hourly_cap",
)


def _flag(value: str) -> bool:
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _int_env(name: str, fallback: int, upper: int) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return fallback
    try:
        parsed = int(raw)
    except ValueError:
        return fallback
    if parsed < 0:
        return fallback
    return min(upper, parsed)


def _money_env(name: str, fallback: float) -> float:
    raw = os.getenv(name, "").strip()
    if not raw:
        return fallback
    try:
        parsed = float(raw)
    except ValueError:
        return fallback
    if parsed < 0:
        return fallback
    return min(1_000_000.0, parsed)


@dataclass
class GuardConfig:
    max_luxor_runs_per_day: int = DEFAULT_MAX_LUXOR_RUNS_PER_DAY
    max_llm_calls_per_day: int = DEFAULT_MAX_LLM_CALLS_PER_DAY
    max_audits_per_user_per_hour: int = DEFAULT_MAX_AUDITS_PER_USER_PER_HOUR
    max_luxor_spend_usd: float = DEFAULT_MAX_LUXOR_SPEND_USD
    luxor_estimate_usd_per_run: float = DEFAULT_LUXOR_ESTIMATE_USD_PER_RUN
    kill_switch: bool = False
    persistence: str = "memory"

    def public(self) -> dict:
        return {
            "maxLuxorRunsPerDay": self.max_luxor_runs_per_day,
            "maxLlmCallsPerDay": self.max_llm_calls_per_day,
            "maxAuditsPerUserPerHour": self.max_audits_per_user_per_hour,
            "maxLuxorSpendUsd": self.max_luxor_spend_usd,
            "luxorEstimateUsdPerRun": self.luxor_estimate_usd_per_run,
            "killSwitch": self.kill_switch,
            "persistence": self.persistence,
        }


def load_config() -> GuardConfig:
    estimate = _money_env("LUXOR_ESTIMATE_USD_PER_RUN", DEFAULT_LUXOR_ESTIMATE_USD_PER_RUN)
    path = os.getenv("BUDGET_STATE_PATH", "").strip()
    return GuardConfig(
        max_luxor_runs_per_day=_int_env("MAX_LUXOR_RUNS_PER_DAY", DEFAULT_MAX_LUXOR_RUNS_PER_DAY, 100_000),
        max_llm_calls_per_day=_int_env("MAX_LLM_CALLS_PER_DAY", DEFAULT_MAX_LLM_CALLS_PER_DAY, 1_000_000),
        max_audits_per_user_per_hour=_int_env(
            "MAX_AUDITS_PER_USER_PER_HOUR", DEFAULT_MAX_AUDITS_PER_USER_PER_HOUR, 100_000
        ),
        max_luxor_spend_usd=_money_env("MAX_LUXOR_SPEND_USD", DEFAULT_MAX_LUXOR_SPEND_USD),
        luxor_estimate_usd_per_run=estimate if estimate > 0 else DEFAULT_LUXOR_ESTIMATE_USD_PER_RUN,
        kill_switch=_flag(os.getenv("KILL_SWITCH", "")),
        persistence="file" if path else "memory",
    )


@dataclass
class Decision:
    allow_luxor: bool
    allow_llm: bool
    budget_limited: bool
    reasons: list[str] = field(default_factory=list)

    def subprocess_env(self) -> dict[str, str]:
        return {
            "BUDGET_PRECLAIMED": "1",
            "AUDIT_ALLOW_LUXOR": "1" if self.allow_luxor else "0",
            "AUDIT_ALLOW_LLM": "1" if self.allow_llm else "0",
            "BUDGET_LIMITED": "1" if self.budget_limited else "0",
            "BUDGET_REASONS": ",".join(self.reasons),
        }


def _cents(usd: float) -> int:
    return int(round(usd * 100))


def _day(now: datetime) -> str:
    return now.astimezone(timezone.utc).strftime("%Y-%m-%d")


def _hour(now: datetime) -> str:
    return now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H")


class BudgetGuard:
    def __init__(self, config: GuardConfig | None = None, now=None) -> None:
        self.config = config or load_config()
        self._now = now or (lambda: datetime.now(timezone.utc))
        self._state = self._empty()
        self._path = os.getenv("BUDGET_STATE_PATH", "").strip()

    def _empty(self) -> dict:
        return {"v": 1, "day": _day(self._now()), "luxorRuns": 0, "llmCalls": 0, "hours": {}}

    def _load(self) -> dict:
        if self.config.persistence != "file" or not self._path:
            state = self._state
        else:
            try:
                state = json.loads(Path(self._path).read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                state = self._empty()
        if state.get("day") != _day(self._now()):
            return self._empty()
        hour = _hour(self._now())
        hours = state.get("hours") or {}
        state["hours"] = {hour: hours.get(hour, {})} if hour in hours else {}
        return state

    def _save(self, state: dict) -> None:
        if self.config.persistence == "file" and self._path:
            path = Path(self._path)
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(path.suffix + ".tmp")
            tmp.write_text(json.dumps(state), encoding="utf-8")
            tmp.replace(path)
            return
        self._state = state

    def usage(self) -> dict:
        state = self._load()
        spend = (int(state["luxorRuns"]) * _cents(self.config.luxor_estimate_usd_per_run)) / 100
        return {
            "luxorRunsToday": int(state["luxorRuns"]),
            "llmCallsToday": int(state["llmCalls"]),
            "estimatedLuxorSpendUsd": round(spend, 2),
        }

    def admit(self, actor: str, *, luxor: bool, llm: bool, count_audit: bool = True) -> Decision:
        state = self._load()
        key = (actor or "anonymous").strip()[:200] or "anonymous"
        hour = _hour(self._now())
        hour_counts = dict((state.get("hours") or {}).get(hour) or {})
        used = int(hour_counts.get(key) or 0)
        reasons: list[str] = []
        allow_luxor = luxor
        allow_llm = llm
        if self.config.kill_switch:
            allow_luxor = False
            allow_llm = False
            reasons.append("kill_switch")
        if count_audit and used >= self.config.max_audits_per_user_per_hour:
            allow_luxor = False
            allow_llm = False
            reasons.append("audit_hourly_cap")
        if allow_luxor:
            if int(state["luxorRuns"]) >= self.config.max_luxor_runs_per_day:
                allow_luxor = False
                reasons.append("luxor_daily_cap")
            elif (int(state["luxorRuns"]) + 1) * _cents(self.config.luxor_estimate_usd_per_run) > _cents(
                self.config.max_luxor_spend_usd
            ):
                allow_luxor = False
                reasons.append("luxor_spend_cap")
        if allow_llm and int(state["llmCalls"]) >= self.config.max_llm_calls_per_day:
            allow_llm = False
            reasons.append("llm_daily_cap")
        if count_audit:
            hour_counts[key] = used + 1
            state["hours"] = {hour: hour_counts}
        if allow_luxor:
            state["luxorRuns"] = int(state["luxorRuns"]) + 1
        if allow_llm:
            state["llmCalls"] = int(state["llmCalls"]) + 1
        self._save(state)
        return Decision(allow_luxor, allow_llm, bool(reasons), reasons)


_GUARD: BudgetGuard | None = None


def get_guard() -> BudgetGuard:
    global _GUARD
    if _GUARD is None:
        _GUARD = BudgetGuard()
    return _GUARD


def reset_guard() -> None:
    global _GUARD
    _GUARD = None


def luxor_key_configured() -> bool:
    key = os.getenv("LUXOR_API_KEY", "").strip() or os.getenv("LUXOR_AUTH_TOKEN", "").strip()
    return key.startswith("lx_") or key.startswith("tk_")


def wants_luxor() -> bool:
    mode = os.getenv("AUDIT_TRANSPORT", "auto").strip().lower() or "auto"
    if mode == "direct":
        return False
    if mode == "luxor":
        return True
    return luxor_key_configured()

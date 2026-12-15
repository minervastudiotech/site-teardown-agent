"""Run the shared audit engine and format the chat replies."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from plain import legend_details, render_summary

_URL_RE = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)
_SECRET_RE = re.compile(r"\b(?:lx|tk)_[A-Za-z0-9_-]{4,}")
_ENGINE = Path(__file__).resolve().parents[1] / "engine" / "src" / "cli.ts"


def extract_url(text: str) -> str | None:
    match = _URL_RE.search(text or "")
    if not match:
        return None
    return match.group(0).rstrip(").,;]")


def scrub(text: str) -> str:
    return _SECRET_RE.sub("[redacted]", text or "")


def run_engine(url: str, timeout: float, extra_env: dict[str, str] | None = None) -> dict:
    if not _ENGINE.is_file():
        raise RuntimeError("audit engine is not in the repo")
    node = shutil.which("node")
    if not node:
        raise RuntimeError("node is required to run the audit engine")
    env = os.environ.copy()
    if extra_env:
        env.update(extra_env)
    env["AUDIT_BUDGET_MS"] = str(max(1000, int(min(timeout, 12) * 1000)))
    env.pop("AUDIT_RECORD_PROOF", None)
    proc = subprocess.run(
        [node, str(_ENGINE), url],
        capture_output=True,
        text=True,
        timeout=max(0.5, timeout),
        env=env,
        check=False,
    )
    report = _parse_stdout(proc.stdout or "")
    if report is None:
        detail = scrub(proc.stderr or "").strip()[:240]
        raise RuntimeError(detail or f"audit engine exited {proc.returncode}")
    return report


def format_report(report: dict, *, latency_ms: int = 0) -> str:
    """Short plain-language reply sent first (see plain.py). latency_ms is kept for callers."""
    return render_summary(report)


QUOTED_FINDINGS = {"seen_title", "seen_description", "seen_h1"}
_MD_SPECIALS = re.compile(r"([\\`*_\[\]|~])")


def md_safe(text: str) -> str:
    """Make page text inert in a markdown reply: no HTML tags, links, emphasis or code spans."""
    text = re.sub(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]", " ", text)
    text = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return _MD_SPECIALS.sub(r"\\\1", text)


def _finding_evidence(finding: dict) -> str:
    """Evidence line for the details reply. Quoted page text (title, description, H1) is escaped."""
    evidence = str(finding.get("evidence") or "")
    if finding.get("id") in QUOTED_FINDINGS:
        return md_safe(evidence)
    return evidence


def _finding_line(finding: dict) -> str:
    # Quoted rows already start with their label ('Title: "..." (N chars)'), so skip the duplicate title prefix.
    if finding.get("id") in QUOTED_FINDINGS:
        return _finding_evidence(finding)
    return f"{finding.get('title') or finding.get('id')}: {_finding_evidence(finding)}"


def format_details(report: dict, *, latency_ms: int) -> str:
    """Full technical breakdown, returned when the user replies "details"."""
    score = int(report.get("score") or 0)
    grade = str(report.get("grade") or "F")
    model = str(report.get("model") or "deterministic")
    transport = str(report.get("transport") or "direct")
    if report.get("partial"):
        status = "partial"
    elif report.get("ok"):
        status = "completed"
    else:
        status = "fallback_error"
    final_url = str(report.get("finalUrl") or report.get("requestedUrl") or "")
    lines = [
        f"### Technical details · {score}/100 · {grade}",
        "",
        final_url,
        "",
        str(report.get("verdict") or "").strip(),
        "",
    ]
    for category in report.get("categories") or []:
        label = category.get("label") or category.get("id") or "Category"
        lines.append(
            f"**{label}** {category.get('grade', '')} ({category.get('score', 0)}) — {category.get('evidence', '')}"
        )
    legend = legend_details(report)
    if legend:
        lines.extend(["", *legend])
    findings = [f for f in report.get("findings") or [] if isinstance(f, dict) and f.get("evidence")]
    if findings:
        lines.extend(["", "**What we saw**"])
        lines.extend(f"- {_finding_line(f)}" for f in findings)
    project = report.get("projectPath")
    if isinstance(project, dict):
        lines.extend(["", f"**Project-path site** — {project.get('summary', '')}"])
        lines.append("Root-only files you can't place here: " + ", ".join(project.get("rootOnly") or []) + ".")
        lines.extend(f"- {text}" for text in project.get("alternatives") or [])
    facts = report.get("facts") or {}
    if facts.get("jsShell"):
        lines.extend(
            [
                "",
                "_Heads-up: this page is a JavaScript shell. The speed line above measures only the first HTML "
                "the server sends, not the time until the app is usable._",
            ]
        )
    fixes = report.get("fixes") or []
    if fixes:
        lines.extend(["", "**3 copy-paste fixes**"])
        for index, fix in enumerate(fixes, start=1):
            language = str(fix.get("language") or "")
            lines.extend(
                [
                    "",
                    f"{index}. {fix.get('title') or 'Fix'}",
                    f"```{language}",
                    str(fix.get("code") or "").rstrip(),
                    "```",
                ]
            )
    notes = [str(note) for note in (report.get("notes") or []) if str(note).strip()]
    if notes:
        lines.extend(["", "**Notes**"])
        lines.extend(f"- {note}" for note in notes[:4])
    limited = "true" if report.get("budget_limited") else "false"
    lines.extend(
        [
            "",
            f"`status: {status} | transport: {transport} | model: {model} | budget_limited: {limited} | latency: {latency_ms} ms`",
        ]
    )
    return "\n".join(lines)


def _parse_stdout(stdout: str) -> dict | None:
    for line in reversed(stdout.splitlines()):
        stripped = line.strip()
        if not stripped.startswith("{"):
            continue
        try:
            parsed = json.loads(stripped)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict) and "score" in parsed:
            return parsed
    return None

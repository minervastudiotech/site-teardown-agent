"""Plain-language chat reply for a site audit.

Everything here is deterministic: a lookup table keyed by check id maps measured
facts to one jargon-free sentence, a short scorecard note and an impact weight.
No model call is involved, so the reply reads the same when the LLM is skipped
or budget-limited. The raw technical breakdown lives in teardown.format_details
and is returned when the user replies "details".
"""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlparse

STUDIO_URL = "https://minerva-studio.pages.dev"
BOT_NAMES = {
    "GPTBot": "ChatGPT",
    "ClaudeBot": "Claude",
    "PerplexityBot": "Perplexity",
    "Google-Extended": "Google's AI",
}
BOTS = tuple(BOT_NAMES)


@dataclass(frozen=True)
class Check:
    id: str
    category: str  # engine category id
    impact: int  # higher = fix first
    sentence: str  # may contain {names}
    note: str  # 3-6 words for the scorecard


# One row per check id. Order does not matter; ranking uses impact then id.
CHECKS: dict[str, Check] = {
    c.id: c
    for c in (
        Check(
            "ai_blocked", "ai", 96,
            "Unblock {names} in your robots file so they can read and recommend your site.",
            "AI assistants are blocked",
        ),
        Check(
            "thin_text", "ai", 90,
            "Put your main message in the page text itself, not only in scripts, so search and AI can read it.",
            "page text hard to read",
        ),
        Check(
            "no_llms", "ai", 70,
            "Add an llms.txt file so AI assistants can read and recommend you.",
            "no guide file for AI",
        ),
        Check(
            "jsonld_broken", "structured", 76,
            "Fix your business data tags, because search engines currently cannot read them.",
            "business data tags broken",
        ),
        Check(
            "no_jsonld", "structured", 72,
            "Add business data tags so Google and AI assistants know who you are and what you offer.",
            "no business data tags",
        ),
        Check(
            "slow_server", "speed", 68,
            "Speed up your site, because visitors leave when a page takes more than a second or two to appear.",
            "slow to load",
        ),
        Check(
            "no_title", "metadata", 65,
            "Give the page a clear title so people and search engines know what it is.",
            "page title missing",
        ),
        Check(
            "no_viewport", "mobile", 62,
            "Make the page fit phone screens, since most visitors browse on mobile.",
            "not set up for phones",
        ),
        Check(
            "no_description", "metadata", 60,
            "Write a one-line page summary so search results show a clear pitch for you.",
            "no search summary",
        ),
        Check(
            "js_shell_heavy", "speed", 66,
            "Your page loads as an empty shell and the real site arrives later in heavy scripts, so slim down the app code and put the key content in the page itself.",
            "fast shell, heavy app load",
        ),
        Check(
            "js_shell", "speed", 58,
            "Your page loads as an empty shell and fills in with scripts afterwards, so show the key content in the page itself.",
            "fast shell, app loads later",
        ),
        Check(
            "heavy_page", "speed", 55,
            "Shrink your images and scripts so the page loads faster, especially on phones.",
            "page is heavy",
        ),
        Check(
            "no_sitemap", "discovery", 50,
            "Publish a sitemap so search engines can find all of your pages.",
            "no sitemap for search",
        ),
        Check(
            "no_robots", "discovery", 45,
            "Add a robots file that welcomes search engines and AI crawlers.",
            "no robots file",
        ),
        Check(
            "no_share_card", "metadata", 40,
            "Add a share title and image so your links look good when shared on social apps.",
            "links look bare when shared",
        ),
        Check(
            "tiny_text", "mobile", 35,
            "Enlarge the smallest text so it is easy to read on a phone.",
            "some text too small",
        ),
        Check(
            "small_buttons", "mobile", 30,
            "Make buttons and links bigger so they are easy to tap on a phone.",
            "buttons may be hard to tap",
        ),
        Check(
            "no_call_link", "mobile", 10,
            "Add a tap-to-call link so customers on a phone can reach you in one tap.",
            "no tap-to-call link",
        ),
    )
}

# Used only when a report carries no measured facts: map engine fix ids to checks.
FIX_ID_TO_CHECK = {
    "robots-blocked": "ai_blocked",
    "answer": "thin_text",
    "jsonld": "no_jsonld",
    "head": "no_description",
    "robots": "no_robots",
    "llms": "no_llms",
    "robots-meta": "no_robots",
}

# A site under user.github.io/repo/ cannot place root files, so the advice changes (wording and scorecard note).
PROJECT_ALTS: dict[str, tuple[str, str]] = {
    "no_robots": (
        "Your site sits in a sub-folder, so a robots file can't go here. Add a robots tag to your page header instead.",
        "use a robots tag instead",
    ),
    "no_sitemap": (
        "The domain's main sitemap isn't yours to place, so link a sitemap from your page header.",
        "link a sitemap from header",
    ),
    "no_llms": (
        "Add an llms.txt guide inside your folder and link it from your page header, so AI assistants can find it.",
        "link an llms.txt guide",
    ),
}

SHELL_SPEED_LABEL = "Shell speed"  # the engine labels this "Shell speed (before the app loads)"
HEAVY_JS_BYTES = 300_000
CATEGORY_LABELS = {
    "speed": "Speed",
    "metadata": "Search listing",
    "structured": "Business data",
    "discovery": "Findability",
    "ai": "AI readability",
    "mobile": "Mobile",
}
CATEGORY_OK_NOTES = {
    "speed": "fast and light",
    "metadata": "clear title and summary",
    "structured": "clear business data",
    "discovery": "easy for search to find",
    "ai": "AI assistants can read it",
    "mobile": "works well on phones",
}
MATERIAL_IMPACT = 30  # failing checks at or above this show in the scorecard even on an A
CATEGORY_ORDER = ("speed", "metadata", "structured", "discovery", "ai", "mobile")


def _num(value: object) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _failing_ids(facts: dict) -> list[str]:
    """Check ids that fail for these measured facts."""
    bots = facts.get("bots") or {}
    out: list[str] = []
    if any(bots.get(bot) == "blocked" for bot in BOTS):
        out.append("ai_blocked")
    if (_num(facts.get("visibleTextChars")) or 0) < 120:
        out.append("thin_text")
    if facts.get("llmsStatus") != 200:
        out.append("no_llms")
    valid, invalid = _num(facts.get("jsonLdValid")) or 0, _num(facts.get("jsonLdInvalid")) or 0
    if valid == 0:
        out.append("jsonld_broken" if invalid > 0 else "no_jsonld")
    ttfb, load = _num(facts.get("ttfbMs")), _num(facts.get("loadMs"))
    if (ttfb is not None and ttfb > 1000) or (load is not None and load > 3000):
        out.append("slow_server")
    if not facts.get("title"):
        out.append("no_title")
    if not facts.get("viewport"):
        out.append("no_viewport")
    if not facts.get("metaDescription"):
        out.append("no_description")
    if facts.get("jsShell"):
        heavy = (_num(facts.get("jsBytes")) or 0) >= HEAVY_JS_BYTES
        out.append("js_shell_heavy" if heavy else "js_shell")
    if (_num(facts.get("pageWeightBytes")) or 0) > 1_500_000 or (_num(facts.get("requestCount")) or 0) > 50:
        out.append("heavy_page")
    if facts.get("sitemapStatus") != 200:
        out.append("no_sitemap")
    if facts.get("robotsStatus") != 200:
        out.append("no_robots")
    if not (facts.get("ogTitle") and facts.get("ogDescription") and facts.get("ogImage")):
        out.append("no_share_card")
    if facts.get("tinyFontPx") is not None:
        out.append("tiny_text")
    if not facts.get("hasTapTargetHint"):
        out.append("small_buttons")
    if not (_num(facts.get("telLinks")) or 0) > 0:
        out.append("no_call_link")
    return out


def failing_checks(report: dict) -> list[Check]:
    facts = report.get("facts")
    if isinstance(facts, dict) and facts:
        ids = _failing_ids(facts)
    else:
        ids = [FIX_ID_TO_CHECK[f.get("id")] for f in report.get("fixes") or [] if f.get("id") in FIX_ID_TO_CHECK]
    checks = [CHECKS[i] for i in dict.fromkeys(ids)]
    return sorted(checks, key=lambda c: (-c.impact, c.id))


def _is_project_path(report: dict) -> bool:
    return isinstance(report.get("projectPath"), dict)


def _sentence(check: Check, report: dict) -> str:
    if _is_project_path(report) and check.id in PROJECT_ALTS:
        return PROJECT_ALTS[check.id][0]
    if "{names}" not in check.sentence:
        return check.sentence
    bots = (report.get("facts") or {}).get("bots") or {}
    names = [BOT_NAMES[b] for b in BOTS if bots.get(b) == "blocked"] or ["AI assistants"]
    return check.sentence.format(names=_join(names))


def _join(items: list[str]) -> str:
    if len(items) <= 1:
        return "".join(items)
    return ", ".join(items[:-1]) + " and " + items[-1]


def host_of(report: dict) -> str:
    raw = str(report.get("finalUrl") or report.get("requestedUrl") or "")
    parsed = urlparse(raw)
    return (parsed.netloc or raw).removeprefix("www.")[:80]


def plain_verdict(report: dict) -> str:
    score = int(report.get("score") or 0)
    if score >= 90:
        verdict = "In great shape"
    elif score >= 80:
        verdict = "Strong, with a few gaps"
    elif score >= 70:
        verdict = "Solid basics, some gaps"
    elif score >= 60:
        verdict = "Needs work"
    else:
        verdict = "Big gaps to close"
    ai = next((c for c in report.get("categories") or [] if c.get("id") == "ai"), None)
    if score < 90 and ai is not None and int(ai.get("score") or 0) < 70:
        verdict += ", and AI assistants struggle to read it"
    return verdict


def scorecard_note(category: dict, ranked: list[Check], project: bool = False) -> str:
    cid = str(category.get("id"))
    below_a = int(category.get("score") or 0) < 90
    for check in ranked:
        if check.category == cid and (below_a or check.impact >= MATERIAL_IMPACT):
            if project and check.id in PROJECT_ALTS:
                return PROJECT_ALTS[check.id][1]
            return check.note
    return CATEGORY_OK_NOTES.get(cid, "looks fine")


def legend_line(report: dict) -> str | None:
    """One line: the weights the engine really used. Returns None when the report carries no legend."""
    rows = (report.get("legend") or {}).get("rows")
    if not isinstance(rows, list) or not rows:
        return None
    parts = []
    for row in rows:
        weight = _num(row.get("weight"))
        label = CATEGORY_LABELS.get(str(row.get("id")), str(row.get("label") or row.get("id")))
        if weight is None:
            return None
        parts.append(f"{label} {weight:g}%")
    return "*Score = " + " · ".join(parts) + "*"


def _fmt(value: object) -> str:
    number = _num(value) or 0.0
    return f"{number:.2f}".rstrip("0").rstrip(".")


def legend_details(report: dict) -> list[str]:
    """Full score math: score x weight = points per category, then the rounded total."""
    legend = report.get("legend") or {}
    rows = legend.get("rows")
    if not isinstance(rows, list) or not rows:
        return []
    lines = ["**How the score adds up**"]
    for row in rows:
        label = str(row.get("label") or row.get("id"))
        lines.append(f"- {label}: {_fmt(row.get('score'))} × {_fmt(row.get('weight'))}% = {_fmt(row.get('contribution'))}")
    lines.append(f"- Total {_fmt(legend.get('total'))} → rounded {_fmt(legend.get('score'))}")
    return lines


def render_summary(report: dict) -> str:
    """The short phone-screen reply: headline, top 3 fixes, scorecard, soft close."""
    host = host_of(report)
    categories = report.get("categories") or []
    facts = report.get("facts") or {}
    if not categories or facts.get("fetchError"):
        return "\n".join(
            [
                f"### Couldn't read {host or 'that site'}",
                "",
                "The page didn't load, so there is nothing to grade yet. Check the link is public and try again.",
                "",
                f"Want a hand? Minerva Studio can help: {STUDIO_URL}",
            ]
        )
    score = int(report.get("score") or 0)
    grade = str(report.get("grade") or "F")
    ranked = failing_checks(report)
    lines = [f"### {score}/100 ({grade}) · {plain_verdict(report)} · {host}", ""]
    if report.get("budget_limited") or report.get("partial"):
        lines.extend(["*Quick scan: some checks were limited.*", ""])
    lines.append("**Top 3 fixes**")
    if ranked:
        for index, check in enumerate(ranked[:3], start=1):
            lines.append(f"{index}. {_sentence(check, report)}")
    else:
        lines.append("1. Nothing big to fix. Keep your pages and files up to date.")
    lines.extend(["", "**Scorecard**"])
    by_id = {str(c.get("id")): c for c in categories}
    for cid in CATEGORY_ORDER:
        category = by_id.get(cid)
        if category is None:
            continue
        label = SHELL_SPEED_LABEL if cid == "speed" and facts.get("jsShell") else CATEGORY_LABELS[cid]
        lines.append(
            f"- {label}: **{category.get('grade', '')}** · {scorecard_note(category, ranked, _is_project_path(report))}"
        )
    legend = legend_line(report)
    if legend:
        lines.extend(["", legend])
    lines.extend(
        [
            "",
            f"Want these fixed for you? Minerva Studio can handle it: {STUDIO_URL}",
            "",
            "*Reply 'details' for the full breakdown.*",
        ]
    )
    return "\n".join(lines)


DETAILS_WORDS = {"details", "detail", "full details", "more details", "show details", "full breakdown", "breakdown"}


def is_details_request(text: str) -> bool:
    cleaned = "".join(ch for ch in (text or "").lower() if ch.isalnum() or ch == " ").strip()
    return " ".join(cleaned.split()) in DETAILS_WORDS

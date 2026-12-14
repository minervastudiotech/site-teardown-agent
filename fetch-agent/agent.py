"""
Site Teardown agent for Merry Shipmas.

Keeps the Fetch.ai starter contract: immediate ChatAcknowledgement, 15s SLA,
bounded memory, and non-blocking telemetry. A message that contains a URL runs
the shared audit engine. Anything else stays on the starter LLM path.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import os
import subprocess
import time
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Awaitable, Callable, Sequence
from uuid import uuid4

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass

from budget import get_guard, wants_luxor
from fetch_users_ping import track_shipmas_user
from health import start_health_server
from llm_client import complete_sync, resolve_llm_config
from plain import is_details_request
from teardown import extract_url, format_details, format_report, run_engine, scrub

logging.basicConfig(level=logging.INFO, format="[%(levelname)s] %(name)s: %(message)s")
LOGGER = logging.getLogger("shipmas.fetch_agent")

_PLACEHOLDER_SEEDS = {
    "",
    "replace-with-a-unique-random-seed-phrase",
    "replace-with-a-random-seed-phrase",
    "shipmas-dev-seed-change-me",
}

_MAX_HISTORY_TURNS = 4
_MAX_HISTORY_SENDERS = 256
_HISTORY_TTL_SECONDS = 1800.0
_CONVERSATION_HISTORY: OrderedDict[str, tuple[float, list[dict[str, str]]]] = OrderedDict()

# Last full technical breakdown per sender, served when they reply "details".
_MAX_DETAILS_CHARS = 8000
_LAST_DETAILS: OrderedDict[str, tuple[float, str]] = OrderedDict()
_NO_DETAILS_REPLY = "I don't have a recent audit for this chat yet. Send a site URL and I'll run one."


def _store_details(sender: str, text: str) -> None:
    if not sender:
        return
    _LAST_DETAILS[sender] = (time.monotonic(), text[:_MAX_DETAILS_CHARS])
    _LAST_DETAILS.move_to_end(sender)
    while len(_LAST_DETAILS) > _MAX_HISTORY_SENDERS:
        _LAST_DETAILS.popitem(last=False)


def _get_details(sender: str) -> str | None:
    entry = _LAST_DETAILS.get(sender)
    if not entry:
        return None
    ts, text = entry
    if time.monotonic() - ts > _HISTORY_TTL_SECONDS:
        _LAST_DETAILS.pop(sender, None)
        return None
    return text


def _float_env(name: str, default: float) -> float:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        parsed = float(raw)
        return parsed if parsed > 0 else default
    except ValueError:
        return default


def _int_env(name: str, default: int) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        parsed = int(raw)
        return parsed if parsed > 0 else default
    except ValueError:
        return default


def is_placeholder_seed(seed: str) -> bool:
    cleaned = (seed or "").strip()
    return cleaned in _PLACEHOLDER_SEEDS or cleaned.startswith("replace-with-")


def _get_history(sender: str) -> list[dict[str, str]]:
    now = time.monotonic()
    entry = _CONVERSATION_HISTORY.get(sender)
    if not entry:
        return []
    ts, turns = entry
    if now - ts > _HISTORY_TTL_SECONDS:
        _CONVERSATION_HISTORY.pop(sender, None)
        return []
    _CONVERSATION_HISTORY.move_to_end(sender)
    return list(turns)


def _append_history(sender: str, user_text: str, reply_text: str) -> None:
    if not sender:
        return
    now = time.monotonic()
    turns = _get_history(sender)
    turns.append({"role": "user", "content": user_text[:600]})
    turns.append({"role": "assistant", "content": reply_text[:600]})
    turns = turns[-(2 * _MAX_HISTORY_TURNS) :]
    _CONVERSATION_HISTORY[sender] = (now, turns)
    _CONVERSATION_HISTORY.move_to_end(sender)
    while len(_CONVERSATION_HISTORY) > _MAX_HISTORY_SENDERS:
        _CONVERSATION_HISTORY.popitem(last=False)


def reset_history() -> None:
    _CONVERSATION_HISTORY.clear()
    _LAST_DETAILS.clear()


def extract_user_text(content_items: Sequence[object]) -> str:
    """Extract non-empty text parts while ignoring session control frames."""
    text_parts: list[str] = []
    for item in content_items:
        item_type = getattr(item, "type", "")
        text = getattr(item, "text", None)
        if item_type == "text" and isinstance(text, str) and text.strip():
            text_parts.append(text.strip())
    return "\n".join(text_parts).strip()


def format_structured_reply(
    *,
    title: str,
    summary: str,
    actions: Sequence[str] = (),
    model: str = "unconfigured",
    latency_ms: int = 0,
    status: str = "completed",
) -> str:
    """Build a crisp structured reply readable in ASI:One chat cards."""
    lines = [
        f"### {title}",
        "",
        summary.strip(),
    ]
    if actions:
        lines.append("")
        lines.append("**Next actions:**")
        for idx, action in enumerate(actions, start=1):
            lines.append(f"{idx}. {action}")
    lines.append("")
    lines.append(f"`status: {status} | model: {model} | latency: {latency_ms} ms`")
    return "\n".join(lines)


async def run_specialist_task(
    user_text: str,
    *,
    history: list[dict[str, str]] | None = None,
) -> dict:
    """Non-URL turns stay on the starter LLM path."""
    return await asyncio.to_thread(complete_sync, user_text, history=history)


def _llm_ready() -> bool:
    cfg = resolve_llm_config()
    return bool(cfg["api_key"] and cfg["model_id"])


async def _teardown_reply(url: str, deadline: float, sender: str) -> str:
    decision = get_guard().admit(sender, luxor=wants_luxor(), llm=_llm_ready(), count_audit=True)
    started = time.perf_counter()
    report = await asyncio.to_thread(run_engine, url, max(0.5, deadline - 0.3), decision.subprocess_env())
    latency_ms = int((time.perf_counter() - started) * 1000)
    _store_details(sender, format_details(report, latency_ms=latency_ms))
    return format_report(report, latency_ms=latency_ms)


async def handle_user_query(
    user_text: str,
    *,
    sender: str = "local-tester",
    sla_seconds: float | None = None,
    worker: Callable[[str], Awaitable[dict]] | None = None,
    track_usage: bool = True,
) -> str:
    """Core async query handler enforcing the <15s SLA guard and telemetry ping."""
    clean_text = (user_text or "").strip()
    if not clean_text:
        return ""

    if track_usage:
        track_shipmas_user(sender)

    deadline = _float_env("AGENT_SLA_SECONDS", 15.0) if sla_seconds is None else sla_seconds
    started = time.perf_counter()
    cfg = resolve_llm_config()
    history = _get_history(sender)
    url = extract_url(clean_text)

    if not url and worker is None and is_details_request(clean_text):
        # Deterministic: no audit, no model call, no spend.
        return _get_details(sender) or _NO_DETAILS_REPLY

    try:
        if url and worker is None:
            reply = await asyncio.wait_for(_teardown_reply(url, deadline, sender), timeout=deadline)
            _append_history(sender, clean_text, reply)
            return reply
        if worker is None and not url:
            decision = get_guard().admit(sender, luxor=False, llm=_llm_ready(), count_audit=False)
            if not decision.allow_llm:
                elapsed_ms = int((time.perf_counter() - started) * 1000)
                reply = format_structured_reply(
                    title="Deterministic reply",
                    summary="The spend guard skipped the model call. Send a URL if you want a measured teardown.",
                    model="deterministic",
                    latency_ms=elapsed_ms,
                    status="completed",
                )
                _append_history(sender, clean_text, reply)
                return reply
        if worker is not None:
            result = await asyncio.wait_for(worker(clean_text), timeout=deadline)
        else:
            result = await asyncio.wait_for(
                run_specialist_task(clean_text, history=history),
                timeout=deadline,
            )
        reply_summary = str(result.get("text", "")).strip()
        _append_history(sender, clean_text, reply_summary)
        return format_structured_reply(
            title="Specialist Result",
            summary=reply_summary,
            actions=[
                "Reply with a specific constraint to refine this result.",
                "Ask me to run the next step in your workflow.",
            ],
            model=str(result.get("model", cfg["model_id"] or "unconfigured")),
            latency_ms=int(result.get("latency_ms", 0)),
            status="completed",
        )
    except (asyncio.TimeoutError, subprocess.TimeoutExpired):
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        LOGGER.warning("SLA timeout after %d ms (deadline=%.1fs)", elapsed_ms, deadline)
        title = "Site Teardown · timed out" if url else "Fast Fallback (SLA Guard Triggered)"
        summary = (
            "The live fetch did not finish inside the reply deadline. Send the URL again."
            if url
            else "The upstream tool exceeded the agent's reply deadline, so I returned early instead of hanging."
        )
        return format_structured_reply(
            title=title,
            summary=summary,
            actions=[
                "Retry with a narrower request or fewer items.",
                "Send 'status' to verify the agent is healthy.",
            ],
            model=cfg["model_id"] or "timeout-guard",
            latency_ms=elapsed_ms,
            status="fallback_timeout",
        )
    except Exception as exc:
        elapsed_ms = int((time.perf_counter() - started) * 1000)
        LOGGER.error("Specialist task failed after %d ms: %s: %s", elapsed_ms, type(exc).__name__, scrub(str(exc)))
        return format_structured_reply(
            title="Site Teardown stopped" if url else "Temporary Tool Error",
            summary=f"Could not complete that request right now ({type(exc).__name__}).",
            actions=["Try again in a few seconds with a concrete input."],
            model=cfg["model_id"] or "error-guard",
            latency_ms=elapsed_ms,
            status="fallback_error",
        )


def create_uagent():
    """Construct the uAgents Agent + Chat Protocol instance."""
    # Imported here so unit tests and --local-test do not need the agent runtime.
    from uagents import Agent, Context, Protocol
    from uagents_core.contrib.protocols.chat import (
        ChatAcknowledgement,
        ChatMessage,
        EndSessionContent,
        StartSessionContent,
        TextContent,
        chat_protocol_spec,
    )

    seed = os.getenv("AGENT_SEED", "").strip()
    if is_placeholder_seed(seed) and os.getenv("ALLOW_DEV_SEED", "").lower() != "true":
        raise ValueError(
            "Set a unique AGENT_SEED in .env so your agent does not collide on Agentverse. "
            "A registered seed is supplied at deploy and is never generated in this repo."
        )

    agent = Agent(
        name=os.getenv("AGENT_NAME", "site-teardown"),
        seed=seed or "shipmas-dev-seed-change-me",
        port=_int_env("AGENT_PORT", 8001),
        mailbox=os.getenv("AGENT_MAILBOX", "true").lower() == "true",
    )

    chat_proto = Protocol(spec=chat_protocol_spec)

    @chat_proto.on_message(ChatMessage)
    async def on_chat_message(ctx: Context, sender: str, msg: ChatMessage):
        await ctx.send(
            sender,
            ChatAcknowledgement(
                timestamp=datetime.now(timezone.utc),
                acknowledged_msg_id=msg.msg_id,
            ),
        )

        for item in msg.content:
            if isinstance(item, StartSessionContent):
                ctx.logger.info("Chat session started (msg_id=%s)", msg.msg_id)
            elif isinstance(item, EndSessionContent):
                ctx.logger.info("Chat session ended (msg_id=%s)", msg.msg_id)

        user_text = extract_user_text(msg.content)
        if not user_text:
            return

        track_shipmas_user(sender)
        ctx.logger.info("Handling inbound text (%d chars)", len(user_text))

        reply_text = await handle_user_query(
            user_text,
            sender=sender,
            track_usage=False,
        )

        await ctx.send(
            sender,
            ChatMessage(
                timestamp=datetime.now(timezone.utc),
                msg_id=uuid4(),
                content=[TextContent(type="text", text=reply_text)],
            ),
        )

    @chat_proto.on_message(ChatAcknowledgement)
    async def on_ack(ctx: Context, sender: str, msg: ChatAcknowledgement):
        ctx.logger.debug("Ack for %s", msg.acknowledged_msg_id)

    agent.include(chat_proto, publish_manifest=True)
    return agent


def main() -> None:
    parser = argparse.ArgumentParser(description="Site Teardown Fetch.ai uAgent")
    parser.add_argument(
        "--local-test",
        type=str,
        default=None,
        help="Run a single query locally and print the reply without starting uAgents.",
    )
    args = parser.parse_args()

    if args.local_test is not None:
        output = asyncio.run(handle_user_query(args.local_test, track_usage=False))
        print(output)
        return

    server = start_health_server()
    LOGGER.info("health endpoint on :%s/health", server.server_address[1])
    agent = create_uagent()
    print(f"Starting Fetch.ai agent: {agent.name}")
    print(f"Agentverse address: {agent.address}")
    print(f"Agentverse profile: https://agentverse.ai/agents/details/{agent.address}/profile")
    agent.run()


if __name__ == "__main__":
    main()

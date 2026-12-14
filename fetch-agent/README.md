# Fetch.ai agent

uAgents mailbox process for Site Teardown. A chat message that contains a URL runs the shared audit in `../engine` and replies with a short plain-language summary (headline, top 3 fixes, scorecard). Reply 'details' to get the full technical breakdown and copy-paste snippets for the last site audited in that chat (kept in memory, 30 min). Wording comes from a per-check lookup table in plain.py, so it is identical whether or not the model runs. Any other message stays on the starter's OpenAI-compatible completion path.

The handler sends `ChatAcknowledgement` before doing work, enforces `AGENT_SLA_SECONDS` (default 15), and pings Merry Shipmas telemetry only for real text turns.

## Registration checklist

- [ ] Copy `.env.example` to `.env`. Set `AGENT_SEED` to the registered seed. Do not generate a new one in this repo.
- [ ] Set `OPENAI_API_KEY` plus `OPENAI_BASE_URL` / `OPENAI_MODEL`, or `NEBIUS_API_KEY` plus `NEBIUS_MODEL_ID`. For Gemini use `OPENAI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/` and `OPENAI_MODEL=gemini-3.5-flash-lite`.
- [ ] Optional: `LUXOR_API_KEY` and `AUDIT_TRANSPORT=auto` so the audit runs inside a Luxor sandbox.
- [ ] From the repo root, `cd engine && npm install` (the agent shells out to Node).
- [ ] `python3 register_stub.py` prints the `agent1q...` address and Agentverse profile URL.
- [ ] `python3 agent.py --local-test "Tear down https://example.com"` finishes in under 15 seconds.
- [ ] `python3 test_smoke.py`
- [ ] `python3 agent.py`, open the Agent Inspector, Connect -> Mailbox, and write the Agentverse profile so ASI:One can index it.
- [ ] Paste the profile URL into `app.merryshipmas.com/ms/build`, then copy `MS_PROJECT_ID` and `MS_INGEST_KEY` into `.env`.
- [ ] Set `asiHandle` in `../web/public/config.js` to the claimed handle (`https://asi1.ai/ai/<handle>`).

## Keep it warm

ASI:One needs the acknowledgement inside the chat SLA. This process has to already be running.

`agent.py` binds `0.0.0.0:$PORT` (`HEALTH_PORT` if `PORT` is unset, default 8080) and answers `GET /health` before the mailbox starts. The body includes `guards` (the caps, not secrets) and `usage` for this process. Spend limits live in `budget.py`; see the Limits section in the repo README. Railway (`../railway.json`) and Render (`../render.yaml`) use that path. Build from the repo root so the image can see `engine/`:

```bash
docker build -f fetch-agent/Dockerfile -t site-teardown-agent .
```

Use an always-on plan. A cold start that spends the first several seconds booting will miss the ack. If the host still idles, ping `/health` every few minutes from outside, and do not run more than one replica.

## Quickstart

```bash
cd fetch-agent
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python3 register_stub.py
python3 agent.py --local-test "Tear down https://example.com"
python3 test_smoke.py
python3 agent.py
```

`engine/` dependencies must be installed first (`cd ../engine && npm install`).

The agent is based on the [Merry Shipmas starter](https://github.com/nerdconf/shipmas-starter) `fetch-agent/` folder: Chat Protocol, SLA fallback, memory, and `fetch_users_ping.py`.

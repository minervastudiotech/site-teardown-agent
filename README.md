# Site Teardown

Drop a public URL. The agent is built to answer within 15 seconds (`AGENT_SLA_SECONDS`): a blunt score from 0 to 100, the top three fixes in plain words, and six category grades with a short note each. In chat, reply 'details' for the technical evidence and three copy-paste fixes (HTML, robots.txt, or JSON-LD) written for that page. If the deadline wins, the reply is the timeout fallback, not a hung chat.

Merry Shipmas 2026. Main challenge: Fetch.ai (get the agent hired). Power-up: Luxor Agent Cloud (give the agent a computer). Submissions close Sat 19 Dec 23:59 PT.

## What it measures

- Speed: time to headers, time to finish the HTML, page weight, and how many subresources the HTML points at
- Metadata: title, meta description, Open Graph tags
- Structured data: JSON-LD blocks and their `@type`s
- Discovery: `robots.txt` and `sitemap.xml`
- AI crawlability: robots rules for GPTBot, ClaudeBot, PerplexityBot, and Google-Extended; `llms.txt`; server-rendered text versus script-heavy pages; an h1 or other entity cue
- Mobile basics: viewport meta, `tel:` links, sub-12px font-size, and a 44px-style tap-target hint in CSS

An OpenAI-compatible LLM may rewrite the verdict and the three snippets from those measurements. If it is slow, missing, or returns something that does not match the measured score, the deterministic scorecard is what you get.

## Score legend

The overall score is the weighted average of six category scores, rounded to a whole number. Weights (from `categoryWeight` in `engine/src/score.ts`): Speed 20%, Metadata 15%, Structured data 15%, Discovery 15%, AI crawlability 25%, Mobile 10%. `computeScore()` is the only place the score is computed and it also builds the `legend` (score × weight = points per category) that the web report and the chat "details" reply print, so the displayed math is the real math. `engine/test/v3.test.ts` re-adds the displayed rows in integer hundredths and checks they give the same score.

## Findings evidence and project paths

`findings[]` in the report lists each failing check with the value that was actually fetched or seen (for example `robots.txt: 404`, `No <meta name="description"> found`, or the first 80 characters of the hero text). For `user.github.io/repo/` style sites the report adds `projectPath` and swaps root-only fixes (robots.txt, root sitemap, root llms.txt) for head tags.

## Embedding

`web/public/_headers` sends `Content-Security-Policy: frame-ancestors 'self' https://app.merryshipmas.com https://merryshipmas.com https://*.merryshipmas.com`. There is no `X-Frame-Options` because it cannot allowlist an origin. The page has no frame-busting script and does not use cookies, localStorage or sessionStorage, so it works inside a third-party iframe. The Railway service only returns JSON (`/health`), so it has nothing to preview.

## Score card page built with Shelled AI

After an audit, the web report shows a **Share score card** link to `/card/#d=<base64url JSON>`. The JSON holds the site, score, grade, verdict, the six categories with the weights from `report.legend`, the top 3 plain fixes (the same sentences as the chat reply) and `audited_at`. The card page reads the hash in the browser, so nothing is stored on a server.

The page at `web/public/card/` was built by Shelled AI (project "Single Self-Contained Shareable Score Card", share snapshot https://app.shelled.ai/share/00805ee1-16b3-4469-bf08-56c6099d6de1). The unmodified Shelled files are in commit fd2c10b, with the prompt in `shelled/`. The next commit holds our edits: CSS and JS moved to separate files so the card can run under a strict `/card/*` Content-Security-Policy (the frame-ancestors allowlist is kept), grades mapped onto A-F, totals rounded the same way as the score legend (`55.25 → 55`), a warning when the weights do not add up to 100, and DOM rendering with `textContent`. See `PROOF.md`.

## Architecture

```mermaid
flowchart LR
  person[Person] --> pages[Cloudflare Pages]
  person --> asi[ASI:One]
  pages --> fn[Pages Function]
  asi --> agent[Fetch.ai uAgent]
  fn --> edge[Edge audit]
  agent --> cli[Node audit CLI]
  cli -->|AUDIT_TRANSPORT=luxor or auto with key| luxor[Luxor sandbox]
  cli -->|no key or AUDIT_TRANSPORT=direct| direct[Direct fetch]
  edge --> direct
  luxor --> site[Live site]
  direct --> site
  cli --> llm[OpenAI-compatible LLM]
  edge --> llm
```

The shared core is `engine/`. The Pages function imports `engine/src/run-edge.ts`. The Fetch.ai agent shells out to `engine/src/cli.ts`. Both grade the same way.

Luxor path: `@luxorai/sandbox` creates a session, writes the audit sources into `/home/tenki/teardown`, and runs `node guest.ts <url>` inside the VM. The guest fetches the live page. The host never puts `LUXOR_API_KEY` in the guest environment and never logs the key. Session ids for real runs go in [PROOF.md](./PROOF.md).

`AUDIT_TRANSPORT`:

| Value | Behavior |
| --- | --- |
| `auto` (default) | Luxor when `LUXOR_API_KEY` starts with `lx_` or `tk_`. Otherwise direct fetch. If the sandbox misses the time budget, direct fetch runs with the time left. |
| `direct` | Always fetch from this process. |
| `luxor` | Sandbox only. A failed sandbox returns a partial scorecard instead of fetching here. |

Cloudflare Workers cannot open the SDK's Node HTTP/2 data plane. The Pages function therefore runs the same measurement with direct fetch, and says so in the notes when a Luxor key is present. The agent and `node engine/src/cli.ts` are the path that actually enters a sandbox.

## How the tracks are met

Fetch.ai

- Chat Protocol in `fetch-agent/agent.py`, with an immediate `ChatAcknowledgement` on every `ChatMessage`
- A URL in the chat runs the live audit and returns the scorecard plus three fixes inside the 15 second SLA, or a timeout fallback
- Mailbox mode (`AGENT_MAILBOX=true`) for ASI:One
- `register_stub.py` prints the Agentverse address. `AGENT_SEED` is read from the environment only and is never generated or committed
- Telemetry via `fetch_users_ping.py` (hashed sender, `MS_PROJECT_ID` / `MS_INGEST_KEY`)
- The site links to the address in `web/public/config.js` (`asiUrl`). The current value is the registered agent `agent1q2ywja24e3e9e3wgjtj3amrczxsvpgze23w3rwf8y2ah2vjnzkny7t9m26f`. `asiHandle` is `siteteardown`.

Luxor Agent Cloud

- `@luxorai/sandbox` in `engine/src/luxor.ts` performs the real fetch and audit inside the sandbox
- Direct fetch is the fallback behind `AUDIT_TRANSPORT`
- [PROOF.md](./PROOF.md) is where a keyed run records the session id

## Local run

```bash
cd engine && npm install && npm test && npm run typecheck
cd ../fetch-agent
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
python3 test_smoke.py
python3 register_stub.py
python3 agent.py --local-test "Tear down https://example.com"
```

Web UI (Pages Function, no login):

```bash
cd web && npm install && npm run dev
```

Open `http://127.0.0.1:8788`. Audits of public sites return through `/api/audit`.

Gemini, when you have a key:

```bash
export OPENAI_API_KEY=...
export OPENAI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
export OPENAI_MODEL=gemini-3.5-flash-lite
```

## Deploy

Cloudflare Pages, from `web/`:

```bash
npx wrangler pages deploy public --project-name site-teardown-agent
npx wrangler pages secret put OPENAI_API_KEY --project-name site-teardown-agent
npx wrangler pages secret put LUXOR_API_KEY --project-name site-teardown-agent
```

Optional secrets, names only: `OPENAI_BASE_URL`, `OPENAI_MODEL`, `NEBIUS_API_KEY`, `NEBIUS_BASE_URL`, `NEBIUS_MODEL_ID`, `AUDIT_TRANSPORT`. Do not set `AUDIT_ALLOW_PRIVATE` in production.

After the first deploy, save `https://site-teardown-agent.pages.dev` on `app.merryshipmas.com/ms/build` and use Connect your app. The counter in the page head is:

```html
<script defer src="https://app.merryshipmas.com/u.js" data-project="site-teardown-agent"></script>
```

`projectSlug` in `web/public/config.js` must stay equal to `data-project`. `/u.js` only counts visitors on the production origin saved in the app, not on localhost.

If the Pages hostname differs, update `publicOrigin` in `web/public/config.js` and the absolute URLs in `web/public/robots.txt`, `sitemap.xml`, `llms.txt`, and the JSON-LD in `index.html`.

Agent host (always on):

```bash
docker build -f fetch-agent/Dockerfile -t site-teardown-agent .
```

Railway reads `railway.json` at the repo root (`dockerfilePath`: `fetch-agent/Dockerfile`). Render reads `render.yaml`. Set the secrets in the host dashboard. Required at boot: `AGENT_SEED`. Useful: `LUXOR_API_KEY`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL`, `MS_PROJECT_ID`, `MS_INGEST_KEY`.

The process listens on `$PORT` (`/health`) before the mailbox connects. Use an always-on instance. A sleeping free tier will miss ASI:One's ack window on a cold start, because the acknowledgement has to go out inside the chat SLA and this process is the thing that sends it. If a platform idles anyway, ping `GET /health` every few minutes from an external monitor, and still prefer a plan that does not scale to zero. One replica is enough: the mailbox agent is a single long-lived process.

The chat link is already `asiUrl` in `web/public/config.js`. Change `asiUrl` and `asiHandle` together if the Agentverse address changes, then redeploy the page.

## Limits

These are enforced in `engine/src/budget.ts` (CLI and Pages) and `fetch-agent/budget.py` (the agent decides before it starts the CLI). Defaults:

| Env | Default | What it does |
| --- | --- | --- |
| `MAX_LUXOR_RUNS_PER_DAY` | 150 | After this many sandbox admissions in a UTC day, the next audit uses direct fetch. |
| `MAX_LLM_CALLS_PER_DAY` | 1000 | After this many model admissions in a UTC day, the verdict stays deterministic. |
| `MAX_AUDITS_PER_USER_PER_HOUR` | 10 | Keyed by `ip:<address>` on the web and by the chat sender on the agent. Over the cap: direct fetch, no model call. |
| `MAX_LUXOR_SPEND_USD` | 15 | Estimated ceiling. Not an invoice. |
| `LUXOR_ESTIMATE_USD_PER_RUN` | 0.10 | Guard price per sandbox admission. `150 * 0.10 = 15`. Luxor's own session cost is not read. |
| `KILL_SWITCH` | off | `1` / `true` / `yes` / `on` disables Luxor and the model. The scorecard is still returned. |
| `BUDGET_STATE_PATH` | unset | Optional JSON file so CLI processes share one tally. Unset means in-memory. |

A hit sets `budget_limited` on the JSON report and does not return an error. The Pages burst limit is separate: 8 POSTs per minute per IP per isolate, and that one responds `429`.

Counters reset when the process or isolate dies, unless `BUDGET_STATE_PATH` is set. The Pages audit function and `/api/health` do not share memory, so health shows the caps, not the audit function's live tally. The agent `/health` includes both the caps and that process's usage. No KV or D1 binding is configured.

## Environment variables

See `.env.example` and `fetch-agent/.env.example`. Names only. `.env` is gitignored.

## Limitations

- There is no browser. Request count is the document plus URLs found in script, image, stylesheet, preload, iframe, and source tags (capped at 40). Page weight is the HTML plus `Content-Length` from up to eight HEAD requests. TTFB is time-to-headers for that document fetch.
- Font size and tap targets are hints in the HTML and CSS text, not a rendered layout. A page can fail the tap-target hint and still be fine on a phone.
- Text that appears only after JavaScript runs is invisible here. That is the server-rendered check, not a bug in the parser.
- JSON-LD, meta tags, and robots groups are parsed with a focused HTML/text scan. Unusual markup can be missed. Broken JSON-LD is counted as invalid.
- `tel:` links are reported. A site with no phone number is not failed for that.
- Private and link-local hosts are refused. DNS answers are checked against Cloudflare's DNS-over-HTTPS when it responds; if that lookup fails open, literal private IPs and local names are still blocked. `AUDIT_ALLOW_PRIVATE` exists for tests and must stay off in production.
- The edge rate limit is eight POSTs per minute per IP per isolate, not a global counter. Response bodies are capped (1.5 MB of HTML).
- Luxor cold start can spend the 12 second audit budget. `auto` then falls back to direct fetch. `luxor` returns a partial card. Proof runs should use `node src/cli.ts --record-proof`, which allows a longer budget.
- The Pages function does not execute `@luxorai/sandbox` inside the Worker. Sandbox runs happen in the agent and the CLI.
- Without an LLM key the verdict and snippets are deterministic templates filled from the measured title, text, and origin. They are real snippets, not a redesign.
- `AGENT_SEED`, API keys, and `MS_INGEST_KEY` are not in this repo. The ASI:One handle and the Merry Shipmas project id still have to be filled in at deploy.

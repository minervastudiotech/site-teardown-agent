# Luxor sandbox proof

The fetch and the audit run inside a Luxor sandbox when `LUXOR_API_KEY` is set and `AUDIT_TRANSPORT` is `auto` or `luxor`. The SDK is `@luxorai/sandbox` 1.9.1. The key is read from the environment and is never printed.

The runs below were recorded on 14 Dec 2026 with a real `lx_` key, `AUDIT_TRANSPORT=luxor` (sandbox only, no direct-fetch fallback), SDK 1.9.1. Each row is one sandbox session; `transport` in the report was `luxor` and `partial` was false.

Scores from the same runs: example.com 55, getclientkit.pages.dev 98, minerva-studio.pages.dev 75 (score out of 100).

## Record a run

```bash
export LUXOR_API_KEY=lx_...    # do not commit, do not paste into this file
export AUDIT_TRANSPORT=luxor
cd engine
npm install
node src/cli.ts --record-proof https://example.com
```

`--record-proof` waits up to 90 seconds, prints one JSON report on stdout, and appends a row here. Stderr prints the session id only.

## Runs

| UTC | session id | url | duration ms | transport | notes |
| --- | --- | --- | --- | --- | --- |
| 2026-12-14T05:36:47.883Z | 01a2730d-a5cf-7a48-8ab5-5b6ca9c92f13 | https://example.com/ | 4069 | luxor | ok |
| 2026-12-14T05:36:54.007Z | 01a2730d-bd10-7cdb-a21a-9de339caa085 | https://getclientkit.pages.dev/ | 4329 | luxor | ok |
| 2026-12-14T05:36:59.269Z | 01a2730d-cf17-7386-b74f-d79ace6a45be | https://minerva-studio.pages.dev/ | 4869 | luxor | ok |

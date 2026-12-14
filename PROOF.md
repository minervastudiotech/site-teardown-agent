# Luxor sandbox proof

The fetch and the audit run inside a Luxor sandbox when `LUXOR_API_KEY` is set and `AUDIT_TRANSPORT` is `auto` or `luxor`. The SDK is `@luxorai/sandbox` 1.9.1. The key is read from the environment and is never printed.

This build environment had no `LUXOR_API_KEY`, so the table below has no live session id yet. Direct fetch was used for the local timing runs.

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

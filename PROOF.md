# Luxor sandbox proof

The fetch and the audit run inside a Luxor sandbox when `LUXOR_API_KEY` is set and `AUDIT_TRANSPORT` is `auto` or `luxor`. The SDK is `@luxorai/sandbox` 1.9.1. The key is read from the environment and is never printed.

The runs below were recorded on 14 Dec 2026 with a real `lx_` key, `AUDIT_TRANSPORT=luxor` (sandbox only, no direct-fetch fallback), SDK 1.9.1. Each row is one sandbox session written by `engine/src/proof.ts`. `transport` in the report was `luxor` and `partial` was false. This table does not store the numeric score.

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


# Shelled AI score card proof

Shelled AI built the shareable score card page in its web app. We copied its files into this repo unchanged, then made our own fixes in a separate commit.

- Project: "Single Self-Contained Shareable Score Card" (`shelled://f09830e3`)
- Public share snapshot: https://app.shelled.ai/share/00805ee1-16b3-4469-bf08-56c6099d6de1
- Run: submitted Sat 19 Dec 2026 12:31:36 Bangkok (UTC+7), ended about 12:33:30 Bangkok. Mode: SUPERLOOPER "finish goal", approvals on auto, no retries.
- Usage reported by Shelled: 127.0K tokens in, 5.4K tokens out, estimated $0.16 on the free plan. No payment and no card.
- Shelled's end message: "Run ended. Source changes saved. Preview unverified." and "The audited preview frame was closed and no same-revision replacement became ready."
- Shelled's preview and share viewers drop the `#d=` hash, so they only show the empty state. The files were copied by hand from Shelled's editor into `/workspace/shipmas/shelled-build/` on the build machine.
- Shelled-only commit (files byte-identical to what Shelled produced): [fd2c10b](https://github.com/minervastudiotech/site-teardown-agent/commit/fd2c10b). Files: `web/public/card/index.html`, `shelled/README.md`, `shelled/PROMPT_WIZARD.md`, `shelled/PROMPT.md`, `shelled/styles.css` (Shelled's unused starter stylesheet).
- Our edits: [305597d](https://github.com/minervastudiotech/site-teardown-agent/commit/305597d).
- Merge commit: [4a9c937](https://github.com/minervastudiotech/site-teardown-agent/commit/4a9c937), [PR #8](https://github.com/minervastudiotech/site-teardown-agent/pull/8), merged with a merge commit so fd2c10b stays in main history.
- Pages deployment: `deeb751a` (https://deeb751a.site-teardown-agent.pages.dev), serving https://site-teardown-agent.pages.dev. Railway was not redeployed because the chat agent did not change.

## Exact prompt given to Shelled

```
# Single Self-Contained Shareable Score Card

Build a single self-contained shareable 'Score Card' page in plain HTML, CSS and vanilla JS (no frameworks, no external requests) for Site Teardown Agent, a website audit tool. It reads a URL hash like #d=<base64url JSON> containing {site, score (0-100), grade (A-F), verdict, categories:[{name, weight, score, grade, note}], fixes:[string x3], audited_at}, and renders: a headline with site, big score and grade, one-line verdict; a weighted breakdown table (weight × score = points, summing to the total); the top 3 fixes; a 'Copy link' button and a print-friendly layout. Design: minimal, premium, dark neutral with one accent, no purple gradients, mobile-first, accessible (WCAG AA contrast, semantic HTML). Include a sample data link for demo. If the hash is missing or invalid, show a friendly empty state.
```

## What we changed after Shelled (305597d)

- Moved the inline `<style>` and `<script>` into `card.css` and `card.js`, and replaced the inline `onclick` print handler with a listener. `/card/*` now sends `default-src 'none'; script-src 'self'; style-src 'self'` and keeps the same `frame-ancestors` allowlist (self plus the Merry Shipmas origins).
- Rounding: Shelled printed points and the total with one decimal (55.3). The card now uses the same format as the score legend (two decimals, trimmed) and shows "Total 55.25 → rounded 55".
- Grades: Shelled's sample used "B-". Grades are now mapped onto A-F: "B-" and "B+" become "B", and anything else is derived from the score with the engine's thresholds.
- Weights guard: if the category weights do not add up to 100, the card shows a warning. It also warns if the rounded total does not match the headline score.
- Rendering uses `textContent` instead of `innerHTML` templates.
- The sample link now uses a real example.com audit instead of a made-up site.
- New `web/public/card-payload.js` builds `/card/#d=<base64url JSON>` from the real audit, and the web report shows a "Share score card" link after each run. The chat agent's "details" reply does not include the link, because card links are about 1,600 to 2,200 characters long.

## Live check (Sat 19 Dec 2026, about 12:41 Bangkok)

Headless Chrome on the live site. Each audit was run from the home page, then its "Share score card" link was opened.

| Site | Report | Card | Breakdown total |
| --- | --- | --- | --- |
| getclientkit.pages.dev | 94 A | 94/100 A | 93.7 → 94, weights 100% |
| example.com | 55 F | 55/100 F | 55.25 → 55, weights 100% |

`/card/` with no hash shows the empty state. A bad hash shows "This score card link could not be read." No CSP errors or script errors were logged.

Card links from the live audits at 12:41 Bangkok (05:41 UTC):

- https://getclientkit.pages.dev 94 A 2026-12-19T05:41:30.907Z: https://site-teardown-agent.pages.dev/card/#d=eyJzaXRlIjoiZ2V0Y2xpZW50a2l0LnBhZ2VzLmRldiIsInNjb3JlIjo5NCwiZ3JhZGUiOiJBIiwidmVyZGljdCI6Ijk0LzEwMC4gZ2V0Y2xpZW50a2l0LnBhZ2VzLmRldjogYSBKYXZhU2NyaXB0IHNoZWxsLCBzbyBzcGVlZCBvbmx5IGNvdmVycyB0aGUgZW1wdHkgcGFnZS4iLCJjYXRlZ29yaWVzIjpbeyJuYW1lIjoiU2hlbGwgc3BlZWQgKGJlZm9yZSB0aGUgYXBwIGxvYWRzKSIsIndlaWdodCI6MjAsInNjb3JlIjo3NSwiZ3JhZGUiOiJDIiwibm90ZSI6IlNoZWxsIG9ubHk6IFRURkIgOTMgbXMsIDMuNyBLQiBvZiBIVE1MLiBUaGUgYXBwIGxvYWRzIGFmdGVyIHRoaXMgKDQ1OSBLQiBvZiBzY3JpcHRzKS4gU3BlZWQgY2Fubm90IHNjb3JlIGFib3ZlIEMgaGVyZTogdGhlIGFwcCBsb2FkIGlzIG5vdCBtZWFzdXJlZC4ifSx7Im5hbWUiOiJNZXRhZGF0YSIsIndlaWdodCI6MTUsInNjb3JlIjoxMDAsImdyYWRlIjoiQSIsIm5vdGUiOiJ0aXRsZSDigJxDbGllbnRLaXQg4oCUIENsaWVudCBwb3J0YWwgZm9yIGZyZWVsYW5jZXJzIHwgT25lIGxpbmsgZm9yIGZp4oCm4oCdOyBtZXRhIGRlc2NyaXB0aW9uIHByZXNlbnQ7IG9nOnRpdGxlLCBvZzpkZXNjcmlwdGlvbiwgb2c6aW1hZ2UuIn0seyJuYW1lIjoiU3RydWN0dXJlZCBkYXRhIiwid2VpZ2h0IjoxNSwic2NvcmUiOjEwMCwiZ3JhZGUiOiJBIiwibm90ZSI6IjIgdmFsaWQgSlNPTi1MRCBibG9jayhzKTogU29mdHdhcmVBcHBsaWNhdGlvbiwgV2ViU2l0ZS4ifSx7Im5hbWUiOiJEaXNjb3ZlcnkiLCJ3ZWlnaHQiOjE1LCJzY29yZSI6MTAwLCJncmFkZSI6IkEiLCJub3RlIjoicm9ib3RzLnR4dCAyMDA7IHNpdGVtYXAgMjAwLiJ9LHsibmFtZSI6IkFJIGNyYXdsYWJpbGl0eSIsIndlaWdodCI6MjUsInNjb3JlIjoxMDAsImdyYWRlIjoiQSIsIm5vdGUiOiJHUFRCb3QsIENsYXVkZUJvdCwgUGVycGxleGl0eUJvdCwgYW5kIEdvb2dsZS1FeHRlbmRlZCBhcmUgYWxsb3dlZDsgbGxtcy50eHQgcHJlc2VudDsgNDM2IGNoYXJzIG9mIHNlcnZlci1yZW5kZXJlZCB0ZXh0OyBoMSDigJxDbGllbnRLaXQ6IGV2ZXJ5dGhpbmcgeW91IG5lZWQsIG9uZSBjbGnigKbigJ0uIn0seyJuYW1lIjoiTW9iaWxlIiwid2VpZ2h0IjoxMCwic2NvcmUiOjg3LCJncmFkZSI6IkIiLCJub3RlIjoidmlld3BvcnQgc2V0cyBkZXZpY2Utd2lkdGg7IG5vIHRlbDogbGlua3M7IG5vIHN1Yi0xMnB4IGZvbnQtc2l6ZTsgbm8gNDRweCB0YXAtdGFyZ2V0IGhpbnQuIn1dLCJmaXhlcyI6WyJZb3VyIHBhZ2UgbG9hZHMgYXMgYW4gZW1wdHkgc2hlbGwgYW5kIHRoZSByZWFsIHNpdGUgYXJyaXZlcyBsYXRlciBpbiBoZWF2eSBzY3JpcHRzLCBzbyBzbGltIGRvd24gdGhlIGFwcCBjb2RlIGFuZCBwdXQgdGhlIGtleSBjb250ZW50IGluIHRoZSBwYWdlIGl0c2VsZi4iLCJNYWtlIGJ1dHRvbnMgYW5kIGxpbmtzIGJpZ2dlciBzbyB0aGV5IGFyZSBlYXN5IHRvIHRhcCBvbiBhIHBob25lLiIsIkFkZCBhIHRhcC10by1jYWxsIGxpbmsgc28gY3VzdG9tZXJzIG9uIGEgcGhvbmUgY2FuIHJlYWNoIHlvdSBpbiBvbmUgdGFwLiJdLCJhdWRpdGVkX2F0IjoiMjAyNi0xMi0xOVQwNTo0MTozMC45MDdaIn0
- https://example.com 55 F 2026-12-19T05:41:31.284Z: https://site-teardown-agent.pages.dev/card/#d=eyJzaXRlIjoiZXhhbXBsZS5jb20iLCJzY29yZSI6NTUsImdyYWRlIjoiRiIsInZlcmRpY3QiOiI1NS8xMDAuIGV4YW1wbGUuY29tOiBubyBtZXRhIGRlc2NyaXB0aW9uLCBubyB2YWxpZCBKU09OLUxELCBubyBsbG1zLnR4dC4iLCJjYXRlZ29yaWVzIjpbeyJuYW1lIjoiU3BlZWQiLCJ3ZWlnaHQiOjIwLCJzY29yZSI6MTAwLCJncmFkZSI6IkEiLCJub3RlIjoiVFRGQiAzMyBtcywgbG9hZCAzNSBtcywgMi41IEtCLCAyIHJlcXVlc3RzLiJ9LHsibmFtZSI6Ik1ldGFkYXRhIiwid2VpZ2h0IjoxNSwic2NvcmUiOjM1LCJncmFkZSI6IkYiLCJub3RlIjoidGl0bGUg4oCcRXhhbXBsZSBEb21haW7igJ07IG1ldGEgZGVzY3JpcHRpb24gbWlzc2luZzsgbm8gT3BlbiBHcmFwaCB0YWdzLiJ9LHsibmFtZSI6IlN0cnVjdHVyZWQgZGF0YSIsIndlaWdodCI6MTUsInNjb3JlIjowLCJncmFkZSI6IkYiLCJub3RlIjoiTm8gSlNPTi1MRCBibG9ja3MuIn0seyJuYW1lIjoiRGlzY292ZXJ5Iiwid2VpZ2h0IjoxNSwic2NvcmUiOjIyLCJncmFkZSI6IkYiLCJub3RlIjoicm9ib3RzLnR4dCA0MDQ7IHNpdGVtYXAgNDA0LiJ9LHsibmFtZSI6IkFJIGNyYXdsYWJpbGl0eSIsIndlaWdodCI6MjUsInNjb3JlIjo3MiwiZ3JhZGUiOiJDIiwibm90ZSI6IkdQVEJvdCwgQ2xhdWRlQm90LCBQZXJwbGV4aXR5Qm90LCBhbmQgR29vZ2xlLUV4dGVuZGVkIGFyZSBhbGxvd2VkOyBsbG1zLnR4dCBtaXNzaW5nOyAxNzEgY2hhcnMgb2Ygc2VydmVyLXJlbmRlcmVkIHRleHQ7IG5vIGgxLiJ9LHsibmFtZSI6Ik1vYmlsZSIsIndlaWdodCI6MTAsInNjb3JlIjo4NywiZ3JhZGUiOiJCIiwibm90ZSI6InZpZXdwb3J0IHNldHMgZGV2aWNlLXdpZHRoOyBubyB0ZWw6IGxpbmtzOyBubyBzdWItMTJweCBmb250LXNpemU7IG5vIDQ0cHggdGFwLXRhcmdldCBoaW50LiJ9XSwiZml4ZXMiOlsiQWRkIGJ1c2luZXNzIGRhdGEgdGFncyBzbyBHb29nbGUgYW5kIEFJIGFzc2lzdGFudHMga25vdyB3aG8geW91IGFyZSBhbmQgd2hhdCB5b3Ugb2ZmZXIuIiwiQWRkIGFuIGxsbXMudHh0IGZpbGUgc28gQUkgYXNzaXN0YW50cyBjYW4gcmVhZCBhbmQgcmVjb21tZW5kIHlvdS4iLCJXcml0ZSBhIG9uZS1saW5lIHBhZ2Ugc3VtbWFyeSBzbyBzZWFyY2ggcmVzdWx0cyBzaG93IGEgY2xlYXIgcGl0Y2ggZm9yIHlvdS4iXSwiYXVkaXRlZF9hdCI6IjIwMjYtMTItMTlUMDU6NDE6MzEuMjg0WiJ9

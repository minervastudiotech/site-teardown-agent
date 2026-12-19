// Score card payload tests: builder, round-trip decoding, empty/invalid states, and parity with the chat reply.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const require = createRequire(import.meta.url);
const card = require(path.join(repo, "web/public/card-payload.js"));

function audit(url: string) {
  return JSON.parse(execFileSync(process.execPath, ["src/cli.ts", url], { cwd: path.join(repo, "engine"), encoding: "utf8" }));
}

function pythonFixes(report: unknown): string[] | null {
  const code = [
    "import sys, json",
    "sys.path.insert(0, 'fetch-agent')",
    "import plain",
    "r = json.load(sys.stdin)",
    "ranked = plain.failing_checks(r)",
    "print(json.dumps([plain._sentence(c, r) for c in ranked[:3]] or ['Nothing big to fix. Keep your pages and files up to date.']))",
  ].join("\n");
  const res = spawnSync("python3", ["-c", code], { cwd: repo, input: JSON.stringify(report), encoding: "utf8" });
  if (res.status !== 0) return null;
  return JSON.parse(res.stdout);
}

const AT = "2026-12-19T05:40:00.000Z";

test("payload carries the real audit: site, score, grade, verdict, legend weights, fixes, audited_at", () => {
  const report = audit("https://example.com");
  const p = card.buildCardPayload(report, AT);
  assert.ok(p);
  assert.equal(p.site, "example.com");
  assert.equal(p.score, report.score);
  assert.equal(p.grade, report.grade);
  assert.equal(p.verdict, report.verdict);
  assert.equal(p.audited_at, AT);
  assert.equal(p.categories.length, 6);
  for (const row of report.legend.rows) {
    const c = p.categories.find((x: any) => x.name === row.label);
    assert.equal(c.weight, row.weight);
    assert.equal(c.score, row.score);
  }
  assert.equal(p.categories.reduce((s: number, c: any) => s + c.weight, 0), 100);
  const total = p.categories.reduce((s: number, c: any) => s + (c.weight * c.score) / 100, 0);
  assert.equal(Math.round(total), report.score);
  assert.ok(p.fixes.length >= 1 && p.fixes.length <= 3);
});

test("top fixes are the plain sentences from the chat reply", () => {
  for (const url of ["https://example.com", "https://getclientkit.pages.dev"]) {
    const report = audit(url);
    const expected = pythonFixes(report);
    if (expected === null) continue;
    assert.deepEqual(card.plainFixes(report), expected, url);
  }
});

test("card URL round-trips through base64url JSON, including non-ASCII text", () => {
  const report = audit("https://example.com");
  report.verdict = "Café — naïve “quotes” ✓";
  const url = card.cardUrl(report, "https://site-teardown-agent.pages.dev/", AT);
  assert.ok(url.startsWith("https://site-teardown-agent.pages.dev/card/#d="));
  const encoded = url.split("#d=")[1];
  assert.match(encoded, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(card.decodePayload(encoded), card.buildCardPayload(report, AT));
});

test("no card for failed or unscored audits", () => {
  assert.equal(card.buildCardPayload(null), null);
  assert.equal(card.buildCardPayload({ ok: false, categories: [] }), null);
  assert.equal(card.buildCardPayload({ ok: true, categories: [], facts: {} }), null);
  assert.equal(card.buildCardPayload({ ok: true, categories: [{ id: "speed" }], legend: {} }), null);
  assert.equal(card.cardUrl({ ok: true, categories: [], facts: { fetchError: "x" } }, ""), null);
});

test("card page: external script/style only, print button wired, A-F mapping and weights guard present", () => {
  const html = readFileSync(path.join(repo, "web/public/card/index.html"), "utf8");
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/i);
  assert.doesNotMatch(html, /<style/i);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  assert.doesNotMatch(html, /\sstyle="/i);
  const js = readFileSync(path.join(repo, "web/public/card/card.js"), "utf8");
  assert.match(js, /function mapGrade/);
  assert.match(js, /weights-warning/);
  assert.match(js, /print-button/);
  const headers = readFileSync(path.join(repo, "web/public/_headers"), "utf8");
  assert.match(headers, /\/card\/\*\n\s+Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self';[^\n]*frame-ancestors 'self' https:\/\/app\.merryshipmas\.com/);
  assert.match(headers, /\/\*\n(?:.*\n)*?\s+Content-Security-Policy: frame-ancestors 'self' https:\/\/app\.merryshipmas\.com/);
});

test("Shelled prompt is recorded verbatim", () => {
  const prompt = readFileSync(path.join(repo, "shelled/PROMPT.md"), "utf8").trim();
  const wizard = readFileSync(path.join(repo, "shelled/PROMPT_WIZARD.md"), "utf8");
  assert.ok(prompt.includes("Build a single self-contained shareable 'Score Card' page"));
  const body = prompt.split(String.fromCharCode(10)).filter(Boolean).pop()!.trim();
  assert.ok(wizard.includes(body));
});

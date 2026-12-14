import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { auditUrl } from "../src/audit.ts";
import { botAccess, parseRobots } from "../src/extract.ts";
import { pickRoute } from "../src/mode.ts";
import { isPrivateHostname, validateUrlShape } from "../src/net.ts";
import { emptyFacts, letterGrade, scoreFacts } from "../src/score.ts";
import { applyTailor } from "../src/tailor.ts";
import type { AuditReport } from "../src/types.ts";

const FIXTURE = `<!doctype html>
<html>
<head><title>Fixture Cafe</title></head>
<body>
<h1>Fixture Cafe</h1>
<p>We pour coffee at 1 Main Street and that is the whole page.</p>
<a href="/menu">Menu</a>
</body>
</html>`;

describe("routing and guards", () => {
  it("keeps auto on direct fetch unless a Luxor key is configured", () => {
    assert.equal(pickRoute("auto", false), "direct");
    assert.equal(pickRoute("auto", true), "sandbox");
    assert.equal(pickRoute("direct", true), "direct");
    assert.equal(pickRoute("luxor", false), "sandbox");
  });

  it("rejects private hosts and credential URLs", () => {
    assert.equal(isPrivateHostname("127.0.0.1"), true);
    assert.equal(isPrivateHostname("10.1.2.3"), true);
    assert.equal(isPrivateHostname("169.254.169.254"), true);
    assert.equal(isPrivateHostname("example.com"), false);
    assert.equal(validateUrlShape("http://user:pass@example.com/").ok, false);
    assert.equal(validateUrlShape("file:///etc/passwd").ok, false);
  });

  it("reads a GPTBot block from robots.txt", () => {
    const parsed = parseRobots("User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n");
    assert.equal(botAccess(parsed, "GPTBot"), "blocked");
    assert.equal(botAccess(parsed, "ClaudeBot"), "allowed");
  });
});

describe("scorecard", () => {
  it("always returns three fixes for a thin page", () => {
    const facts = emptyFacts();
    delete facts.fetchError;
    facts.title = "Fixture Cafe";
    facts.h1 = "Fixture Cafe";
    facts.excerpt = "We pour coffee at 1 Main Street.";
    facts.visibleTextChars = facts.excerpt.length;
    facts.robotsStatus = 404;
    facts.sitemapStatus = 404;
    facts.llmsStatus = 404;
    facts.bots = {
      GPTBot: "allowed",
      ClaudeBot: "allowed",
      PerplexityBot: "allowed",
      "Google-Extended": "allowed",
    };
    const scored = scoreFacts(facts, "https://fixture.test/");
    assert.equal(scored.fixes.length, 3);
    assert.ok(scored.score >= 0 && scored.score <= 100);
    assert.equal(scored.grade, letterGrade(scored.score));
    assert.match(scored.fixes.map((fix) => fix.code).join("\n"), /Fixture Cafe/);
  });

  it("keeps a tailored verdict only when it does not invent a score", () => {
    const base = {
      ...scoreFacts(emptyFacts("x"), "https://example.com/"),
      ok: true,
      partial: false,
      transport: "direct" as const,
      requestedUrl: "https://example.com/",
      finalUrl: "https://example.com/",
      notes: [],
      durationMs: 1,
      model: "deterministic",
      budget_limited: false,
      facts: emptyFacts("x"),
    } satisfies AuditReport;
    const rejected = applyTailor(base, JSON.stringify({ verdict: "This site scores 99/100 and is perfect." }));
    assert.equal(rejected.verdict, base.verdict);
    const accepted = applyTailor(
      base,
      JSON.stringify({
        verdict: `${base.score}/100. example.com is still a stub.`,
        fixes: base.fixes.map((fix) => ({ title: fix.title, language: fix.language, code: fix.code })),
      }),
      "gemini-3.5-flash-lite",
    );
    assert.match(accepted.verdict, /stub/);
    assert.equal(accepted.model, "gemini-3.5-flash-lite");
    assert.equal(accepted.fixes.length, 3);
  });
});

describe("live fixture", () => {
  it("audits a local page in well under 15 seconds", async () => {
    const server = await listen();
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const url = `http://127.0.0.1:${address.port}/fixture`;
    const started = Date.now();
    try {
      const report = await auditUrl(url, { allowPrivate: true, budgetMs: 8_000 });
      const elapsed = Date.now() - started;
      assert.equal(report.ok, true);
      assert.equal(report.facts.title, "Fixture Cafe");
      assert.equal(report.facts.metaDescription, null);
      assert.equal(report.fixes.length, 3);
      assert.ok(report.categories.length === 6);
      assert.ok(elapsed < 15_000, `elapsed ${elapsed}`);
      assert.match(report.fixes.map((fix) => fix.code).join("\n"), /description|json|User-agent|viewport/i);
    } finally {
      await close(server);
    }
  });

  it("refuses a loopback URL unless private hosts are allowed", async () => {
    const started = Date.now();
    const report = await auditUrl("http://127.0.0.1:9/", { allowPrivate: false, budgetMs: 3_000 });
    assert.equal(report.ok, false);
    assert.equal(report.fixes.length, 0);
    assert.ok(Date.now() - started < 2_000);
  });

  it("refuses metadata and non-http targets", async () => {
    for (const url of [
      "http://169.254.169.254/latest/meta-data/",
      "http://metadata.google.internal/",
      "http://[::1]/",
      "http://10.0.0.1/",
      "http://2130706433/",
      "file:///etc/passwd",
    ]) {
      const report = await auditUrl(url, { allowPrivate: false, budgetMs: 2_000 });
      assert.equal(report.ok, false, url);
      assert.equal(report.budget_limited, false);
    }
  });
});

describe("public page contract", () => {
  it("ships the Merry Shipmas counter and matching slug", () => {
    const html = readFileSync(new URL("../../web/public/index.html", import.meta.url), "utf8");
    const config = readFileSync(new URL("../../web/public/config.js", import.meta.url), "utf8");
    const snippet =
      '<script defer src="https://app.merryshipmas.com/u.js" data-project="site-teardown-agent"></script>';
    assert.ok(html.includes(snippet));
    assert.match(config, /projectSlug:\s*"site-teardown-agent"/);
    assert.match(config, /asiHandle:\s*"siteteardown"/);
    const asi = /asiUrl:\s*"(https:\/\/asi1\.ai\/ai\/[^"]+)"/.exec(config);
    assert.ok(asi?.[1]);
    assert.ok(html.includes(asi[1]));
    assert.ok(html.includes('data-project="site-teardown-agent"'));
  });
});

function listen(): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.url === "/fixture") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(FIXTURE);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("missing");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

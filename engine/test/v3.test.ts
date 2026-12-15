import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { buildFindings, categoryWeight, computeScore, detectProjectPath, emptyFacts, LEGEND_RULE, scoreFacts } from "../src/score.ts";
import type { CategoryId, CategoryScore, PublicFacts } from "../src/types.ts";

const IDS: CategoryId[] = ["speed", "metadata", "structured", "discovery", "ai", "mobile"];

function cats(scores: number[]): CategoryScore[] {
  return IDS.map((id, index) => ({ id, label: id, score: scores[index] ?? 0, grade: "A", evidence: "" }));
}

function baseFacts(): PublicFacts {
  const facts = emptyFacts();
  delete facts.fetchError;
  facts.bots = { GPTBot: "allowed", ClaudeBot: "allowed", PerplexityBot: "allowed", "Google-Extended": "allowed" };
  facts.status = 200;
  return facts;
}

describe("score legend", () => {
  it("uses the real weights and they sum to 100", () => {
    const weights = IDS.map((id) => categoryWeight(id));
    assert.deepEqual(weights, [20, 15, 15, 15, 25, 10]);
    assert.equal(weights.reduce((a, b) => a + b, 0), 100);
    assert.deepEqual(computeScore(cats([1, 2, 3, 4, 5, 6])).legend.rows.map((row) => row.weight), weights);
  });

  it("explains the reviewer case: one A and three Fs", () => {
    // Speed A (95), the rest weak: the legend must add up to the score that is shown.
    const { score, legend } = computeScore(cats([95, 70, 0, 22, 40, 30]));
    assert.equal(legend.score, score);
    assert.equal(legend.rule, LEGEND_RULE);
    const sum = legend.rows.reduce((total, row) => total + row.contribution, 0);
    assert.ok(Math.abs(sum - legend.total) < 1e-9);
    assert.equal(Math.round(legend.total), score);
    assert.equal(legend.rows[0]?.contribution, 19);
  });

  it("matches the real computation exactly for every combination of sampled scores", () => {
    const samples = [0, 8, 22, 55, 64, 70, 82, 95, 100];
    let checked = 0;
    for (const a of samples) for (const b of samples) for (const c of [0, 100]) for (const d of [22, 77]) for (const e of [0, 64, 100]) for (const f of [30, 93]) {
      const categories = cats([a, b, c, d, e, f]);
      const { score, legend } = computeScore(categories);
      // Independent re-computation from the displayed rows only, in integer hundredths so that
      // a .5 boundary (e.g. 79.5 -> 80) cannot be flipped by float error.
      const hundredths = legend.rows.reduce((total, row) => total + Math.round(row.contribution * 100), 0);
      assert.equal(hundredths, categories.reduce((total, category) => total + category.score * categoryWeight(category.id), 0));
      assert.equal(Math.floor((hundredths + 50) / 100), score);
      assert.equal(legend.score, score);
      assert.ok(Math.abs(legend.total - legend.rows.reduce((total, row) => total + row.contribution, 0)) < 1e-9);
      checked += 1;
    }
    assert.ok(checked > 1000);
  });

  it("scoreFacts reports the same score as its legend and categories", () => {
    const facts = baseFacts();
    facts.title = "Fixture Cafe";
    facts.visibleTextChars = 50;
    facts.robotsStatus = 404;
    const scored = scoreFacts(facts, "https://fixture.test/");
    assert.equal(scored.legend?.score, scored.score);
    assert.deepEqual(
      scored.legend?.rows.map((row) => [row.id, row.score]),
      scored.categories.map((category) => [category.id, category.score]),
    );
  });
});

describe("evidence per finding", () => {
  it("shows the fetched values behind each failing check", () => {
    const facts = baseFacts();
    facts.visibleTextChars = 12;
    facts.h1 = "Welcome";
    facts.excerpt = "x".repeat(200);
    facts.robotsStatus = 404;
    facts.sitemapStatus = 404;
    facts.llmsStatus = 404;
    facts.ogTitle = "T";
    const byId = new Map(buildFindings(facts).map((finding) => [finding.id, finding.evidence]));
    assert.match(byId.get("no_description") ?? "", /No <meta name="description"> found/);
    assert.match(byId.get("no_title") ?? "", /No <title> found/);
    assert.match(byId.get("no_robots") ?? "", /robots\.txt: 404/);
    assert.match(byId.get("no_llms") ?? "", /llms\.txt: 404/);
    assert.match(byId.get("no_share_card") ?? "", /title yes, description no, image no/);
    const hero = byId.get("thin_text") ?? "";
    assert.match(hero, /12 chars/);
    assert.match(hero, /Hero text: “Welcome x{50,}/);
    assert.ok(hero.length < 200, "hero text is clipped to about 80 chars");
  });

  it("names the blocked AI crawlers and the slow timings", () => {
    const facts = baseFacts();
    facts.bots.GPTBot = "blocked";
    facts.ttfbMs = 1500;
    facts.loadMs = 4000;
    facts.robotsStatus = 200;
    const byId = new Map(buildFindings(facts).map((finding) => [finding.id, finding.evidence]));
    assert.match(byId.get("ai_blocked") ?? "", /GPTBot/);
    assert.match(byId.get("slow_server") ?? "", /TTFB 1500 ms, load 4000 ms/);
    assert.equal(byId.has("no_robots"), false);
  });

  it("returns no findings when the page did not load", () => {
    assert.deepEqual(buildFindings(emptyFacts("boom")), []);
  });
});

describe("project-path sites", () => {
  it("detects user.github.io/repo/ but not a root site", () => {
    const project = detectProjectPath("https://someone.github.io/my-repo/docs/");
    assert.equal(project?.basePath, "/my-repo/");
    assert.equal(project?.host, "someone.github.io");
    assert.ok(project?.rootOnly.includes("robots.txt"));
    assert.equal(detectProjectPath("https://someone.github.io/"), null);
    assert.equal(detectProjectPath("https://someone.github.io/index.html"), null);
    assert.equal(detectProjectPath("https://example.com/blog/post"), null);
  });

  it("swaps root-only fixes for head tags and says the evidence is for the domain root", () => {
    const facts = baseFacts();
    facts.title = "Repo docs";
    facts.metaDescription = "Docs for the repo, with enough words to count as a description.";
    facts.robotsStatus = 404;
    facts.sitemapStatus = 404;
    facts.llmsStatus = 404;
    facts.visibleTextChars = 900;
    const scored = scoreFacts(facts, "https://someone.github.io/repo/");
    assert.equal(scored.projectPath?.basePath, "/repo/");
    const codes = scored.fixes.map((fix) => fix.id);
    assert.ok(codes.includes("robots-meta"));
    assert.equal(codes.includes("robots"), false);
    const meta = scored.fixes.find((fix) => fix.id === "robots-meta");
    assert.match(meta?.code ?? "", /<meta name="robots" content="index, follow/);
    assert.match(meta?.code ?? "", /<link rel="sitemap"[^>]*href="\/repo\/sitemap\.xml"/);
    assert.match(meta?.code ?? "", /href="\/repo\/llms\.txt"/);
    const robots = scored.findings?.find((finding) => finding.id === "no_robots");
    assert.match(robots?.evidence ?? "", /domain root/);
  });

  it("leaves a root-level site alone", () => {
    const facts = baseFacts();
    facts.title = "Repo docs";
    facts.metaDescription = "Docs for the repo, with enough words to count as a description.";
    facts.robotsStatus = 404;
    facts.sitemapStatus = 404;
    facts.llmsStatus = 404;
    facts.visibleTextChars = 900;
    const scored = scoreFacts(facts, "https://example.com/");
    assert.equal(scored.projectPath, null);
    assert.ok(scored.fixes.some((fix) => fix.id === "robots"));
    assert.equal(scored.fixes.some((fix) => fix.id === "robots-meta"), false);
  });
});

describe("embeddable preview headers", () => {
  const headers = readFileSync(new URL("../../web/public/_headers", import.meta.url), "utf8");
  const csp = headers.split("\n").find((line) => line.trim().startsWith("Content-Security-Policy:")) ?? "";

  it("allows framing only from self and merryshipmas", () => {
    assert.match(csp, /frame-ancestors 'self' https:\/\/app\.merryshipmas\.com/);
    const ancestors = csp.split("frame-ancestors")[1]?.trim().split(/\s+/) ?? [];
    for (const source of ancestors) {
      assert.ok(source === "'self'" || /^https:\/\/(\*\.)?(app\.)?merryshipmas\.com$/.test(source), source);
    }
    assert.equal(ancestors.includes("*"), false);
  });

  it("drops X-Frame-Options and keeps the other security headers", () => {
    assert.doesNotMatch(headers, /X-Frame-Options/i);
    assert.match(headers, /X-Content-Type-Options: nosniff/);
    assert.match(headers, /Referrer-Policy: strict-origin-when-cross-origin/);
    assert.match(headers, /Permissions-Policy:/);
  });

  it("has no frame-busting code in the page or script", () => {
    const sources = ["index.html", "app.js", "config.js"].map((name) =>
      readFileSync(new URL(`../../web/public/${name}`, import.meta.url), "utf8"),
    );
    for (const source of sources) {
      assert.doesNotMatch(source, /top\s*(!==?|===?)\s*(self|window)|top\.location|window\.top|parent\.location/);
      assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/);
    }
  });
});

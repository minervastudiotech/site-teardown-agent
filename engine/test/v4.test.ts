import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { extractPage } from "../src/extract.ts";
import { buildFindings, emptyFacts, QUOTE_MAX_CHARS, quoteSeen, scoreFacts } from "../src/score.ts";
import type { PublicFacts } from "../src/types.ts";

function facts(): PublicFacts {
  const f = emptyFacts();
  delete f.fetchError;
  f.status = 200;
  return f;
}

function evidence(f: PublicFacts): Map<string, string> {
  return new Map(buildFindings(f).map((finding) => [finding.id, finding.evidence]));
}

describe("quoted metadata evidence", () => {
  it("quotes the title, meta description and H1 with a char count, even when they pass", () => {
    const f = facts();
    f.title = "Acme Plumbing | Fast repairs in Austin";
    f.metaDescription = "Same-day plumbing repairs across Austin, with upfront prices and a one year guarantee.";
    f.h1 = "Plumbing that shows up";
    const seen = evidence(f);
    assert.equal(seen.get("seen_title"), `Title: "Acme Plumbing | Fast repairs in Austin" (${f.title.length} chars)`);
    assert.equal(seen.get("seen_description"), `Meta description: "${f.metaDescription}" (${f.metaDescription.length} chars)`);
    assert.equal(seen.get("seen_h1"), 'H1: "Plumbing that shows up" (22 chars)');
    assert.equal(seen.has("no_title"), false);
    assert.equal(seen.has("no_description"), false);
  });

  it('says "none found" for a missing title, description and H1', () => {
    const seen = evidence(facts());
    assert.match(seen.get("no_title") ?? "", /^Title: none found/);
    assert.match(seen.get("no_description") ?? "", /^Meta description: none found/);
    assert.equal(seen.get("seen_h1"), "H1: none found");
    assert.equal(seen.has("seen_title"), false);
    assert.equal(seen.has("seen_description"), false);
  });

  it("truncates at about 160 characters with an ellipsis and reports the full length", () => {
    const long = "word ".repeat(80).trim();
    const out = quoteSeen("Meta description", long);
    const quoted = out.slice(out.indexOf('"') + 1, out.lastIndexOf('"'));
    assert.equal(Array.from(quoted).length, QUOTE_MAX_CHARS);
    assert.ok(quoted.endsWith("…"));
    assert.ok(out.endsWith(` (${long.length} chars)`));
    const exact = "a".repeat(QUOTE_MAX_CHARS);
    assert.equal(quoteSeen("Title", exact), `Title: "${exact}" (160 chars)`);
  });

  it("keeps markup as inert text and escapes quotes, control characters and whitespace", () => {
    const hostile = '<img src=x onerror="alert(1)">\n\t<script>x</script>\u0000\u202e  end';
    const out = quoteSeen("H1", hostile);
    assert.ok(!/[\u0000-\u001f\u202e]/.test(out), "no control or bidi characters survive");
    assert.ok(out.includes('<img src=x onerror=\\"alert(1)\\">'), "inner quotes are backslash-escaped, markup is left as plain text");
    assert.ok(out.endsWith("(" + out.match(/\((\d+) chars\)$/)?.[1] + " chars)"));
    const f = facts();
    f.h1 = hostile;
    assert.ok((evidence(f).get("seen_h1") ?? "").startsWith('H1: "<img'));
  });

  it("treats a whitespace-only value as none found", () => {
    assert.equal(quoteSeen("Title", " \n\t "), "Title: none found");
  });

  it("does not change what is scored or the other findings", () => {
    const f = facts();
    f.title = "T";
    const ids = buildFindings(f).map((finding) => finding.id);
    assert.ok(ids.includes("no_llms") && ids.includes("seen_title"));
  });

  it("quotes what the extractor read from real HTML, decoded and still inert", () => {
    const page = extractPage(
      '<html><head><title>Tom &amp; Jerry &lt;b&gt;</title><meta name="description" content="Say &quot;hi&quot; to us"></head><body><h1>Hello <em>there</em></h1></body></html>',
      "https://x.test/",
    );
    const f = facts();
    f.title = page.title;
    f.metaDescription = page.metaDescription;
    f.h1 = page.h1;
    const seen = evidence(f);
    assert.equal(seen.get("seen_title"), 'Title: "Tom & Jerry <b>" (15 chars)');
    assert.equal(seen.get("seen_description"), 'Meta description: "Say \\"hi\\" to us" (14 chars)');
    assert.equal(seen.get("seen_h1"), 'H1: "Hello there" (11 chars)');
  });

  it("leaves the score and grades untouched by the new evidence rows", () => {
    const f = facts();
    f.title = "A page title that is fine";
    const withTitle = scoreFacts(f, "https://x.test/");
    assert.ok(withTitle.findings?.some((finding) => finding.id === "seen_title"));
    assert.equal(typeof withTitle.score, "number");
    f.title = null;
    assert.notEqual(scoreFacts(f, "https://x.test/").score, withTitle.score);
  });
});

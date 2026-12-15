import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { describe, it } from "node:test";

import { auditUrl } from "../src/audit.ts";
import { detectJsShell, firstRealParagraph, pickDescription } from "../src/describe.ts";
import { extractPage } from "../src/extract.ts";
import { emptyFacts, SHELL_SPEED_LABEL, scoreFacts } from "../src/score.ts";
import type { PublicFacts } from "../src/types.ts";

// Modelled on eidophora.vercel.app: tiny HTML, empty #root, a boot overlay with an "Opening studio…" label
// and an "Open in a new tab" link, and one big script bundle that builds the real page later.
const SHELL_HEAD = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Motion Studio</title>__META__
<style>#boot{position:fixed}</style><link rel="preload" href="/studio.js" as="script"></head>`;
const SHELL_BODY = `<body><div id="boot" role="status"><svg aria-hidden="true"><path d="M1 1"/></svg><strong>MOTION</strong>
<span>Opening studio…</span><a hidden href="">Retry</a><a href="./" target="_blank">Open in a new tab</a>
<noscript>Enable JavaScript to open the studio.</noscript></div><div id="root"></div>
<script>window.__boot = 1;<\/script><script id="studio-js" async src="/studio.js"><\/script></body></html>`;
const META = '<meta name="description" content="Explore 260 motions and build interactive websites in your browser with an AI agent.">';

const CONTENT_SITE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Harbor Bakery - fresh bread in Chiang Mai</title></head>
<body><header><nav><a href="/">Home</a> <a href="/menu">Menu</a></nav><button>Open menu</button></header>
<main><h1>Harbor Bakery</h1>
<p aria-hidden="true">Open the hidden carousel and look at all the pictures here today please.</p>
<p>Order now</p>
<p>We bake sourdough, croissants and cardamom buns every morning at 5am and sell them from our corner shop on Nimman Road.</p>
<p>Come by after nine for the second batch of the day, still warm from the oven.</p></main>
<footer><p>Copyright 2026 Harbor Bakery. All rights reserved by the owners of this shop.</p></footer></body></html>`;

const JS_BUNDLE = "/* app */".padEnd(400_000, "x");

function serve(routes: Record<string, { type: string; body: string }>): Promise<Server> {
  const server = createServer((req, res) => {
    const route = routes[req.url ?? ""];
    if (!route) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("missing");
      return;
    }
    res.writeHead(200, { "content-type": route.type });
    res.end(route.body);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

async function audit(routes: Record<string, { type: string; body: string }>) {
  const server = await serve(routes);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  try {
    return await auditUrl(`http://127.0.0.1:${address.port}/`, { allowPrivate: true, budgetMs: 8_000 });
  } finally {
    await close(server);
  }
}

function speedOf(report: Awaited<ReturnType<typeof audit>>) {
  const speed = report.categories.find((category) => category.id === "speed");
  assert.ok(speed);
  return speed;
}

describe("JS shell speed honesty", () => {
  it("labels and caps Speed for a thin JS shell, and reports the script weight", async () => {
    const report = await audit({
      "/": { type: "text/html", body: SHELL_HEAD.replace("__META__", META) + SHELL_BODY },
      "/studio.js": { type: "application/javascript", body: JS_BUNDLE },
    });
    assert.equal(report.facts.jsShell, true);
    assert.ok(report.facts.jsBytes >= 399_000, `jsBytes ${report.facts.jsBytes}`);
    const speed = speedOf(report);
    assert.equal(speed.label, SHELL_SPEED_LABEL);
    assert.notEqual(speed.grade, "A");
    assert.ok(speed.score <= 75, `score ${speed.score}`);
    assert.match(speed.evidence, /Shell only/);
    assert.match(speed.evidence, /app loads after/i);
    assert.match(report.verdict, /JavaScript shell/);
  });

  it("detectJsShell: tiny text plus empty root or heavy script is a shell; real content is not", () => {
    const base = { status: 200, bodyTextChars: 50, emptyRoot: false, scriptSrcCount: 1, scriptChars: 100, htmlBytes: 5_000, jsBytes: 0 };
    assert.equal(detectJsShell({ ...base, emptyRoot: true }), true);
    assert.equal(detectJsShell({ ...base, jsBytes: 400_000 }), true);
    assert.equal(detectJsShell({ ...base, scriptChars: 5_000 }), true);
    assert.equal(detectJsShell(base), false); // thin page with one small script
    assert.equal(detectJsShell({ ...base, emptyRoot: true, bodyTextChars: 900 }), false); // real text
    assert.equal(detectJsShell({ ...base, emptyRoot: true, scriptSrcCount: 0, scriptChars: 0 }), false); // no scripts
    assert.equal(detectJsShell({ ...base, emptyRoot: true, fetchError: "boom" }), false);
  });

  function shellFacts(patch: Partial<PublicFacts>): PublicFacts {
    const facts = emptyFacts();
    delete facts.fetchError;
    return {
      ...facts,
      status: 200,
      ttfbMs: 120,
      loadMs: 150,
      htmlBytes: 5_000,
      pageWeightBytes: 5_000,
      requestCount: 3,
      title: "Motion Studio",
      ...patch,
    };
  }

  it("never hands a shell a plain A: B at best with light scripts, C at best otherwise", () => {
    const fast = shellFacts({ jsShell: false });
    assert.equal(scoreFacts(fast, "https://x.test/").categories[0]?.grade, "A");
    const light = scoreFacts(shellFacts({ jsShell: true, jsScripts: 1, jsSized: 1, jsBytes: 80_000 }), "https://x.test/");
    assert.equal(light.categories[0]?.grade, "B");
    assert.equal(light.categories[0]?.label, SHELL_SPEED_LABEL);
    const heavy = scoreFacts(shellFacts({ jsShell: true, jsScripts: 1, jsSized: 1, jsBytes: 1_300_000 }), "https://x.test/");
    assert.equal(heavy.categories[0]?.grade, "C");
    const unknown = scoreFacts(shellFacts({ jsShell: true, jsScripts: 2, jsSized: 1, jsBytes: 80_000 }), "https://x.test/");
    assert.equal(unknown.categories[0]?.grade, "C");
  });

  it("leaves a normal content site's Speed label and grade alone", async () => {
    const report = await audit({ "/": { type: "text/html", body: CONTENT_SITE } });
    assert.equal(report.facts.jsShell, false);
    const speed = speedOf(report);
    assert.equal(speed.label, "Speed");
    assert.equal(speed.grade, "A");
    assert.doesNotMatch(speed.evidence, /Shell only/);
  });

  it("does not treat a content-heavy page with big scripts as a shell", async () => {
    const body = CONTENT_SITE.replace("</body>", '<script src="/big.js"><\/script></body>');
    const report = await audit({
      "/": { type: "text/html", body: body + "<p>" + "More real words about bread. ".repeat(30) + "</p>" },
      "/big.js": { type: "application/javascript", body: JS_BUNDLE },
    });
    assert.equal(report.facts.jsShell, false);
    assert.equal(speedOf(report).label, "Speed");
  });
});

describe("description extraction", () => {
  const NO_META = SHELL_HEAD.replace("__META__", "") + SHELL_BODY;

  it("never turns shell UI text into the description (no meta description, an Open... button and link)", async () => {
    const report = await audit({
      "/": { type: "text/html", body: NO_META },
      "/studio.js": { type: "application/javascript", body: JS_BUNDLE },
    });
    assert.equal(report.facts.descriptionSource, null);
    const code = report.fixes.map((fix) => fix.code).join("\n");
    assert.doesNotMatch(code, /Open/);
    assert.doesNotMatch(code, /Opening studio/);
    assert.doesNotMatch(code, /Retry|Enable JavaScript/);
    assert.match(code, /\[Describe what .+ does and who it's for in one sentence\]/);
  });

  it("uses the real meta description on the same shell", async () => {
    const report = await audit({
      "/": { type: "text/html", body: SHELL_HEAD.replace("__META__", META) + SHELL_BODY },
      "/studio.js": { type: "application/javascript", body: JS_BUNDLE },
    });
    assert.equal(report.facts.descriptionSource, "meta");
    assert.match(report.fixes.map((fix) => fix.code).join("\n"), /Explore 260 motions/);
  });

  it("falls back to the first real paragraph, skipping buttons, nav, hidden text and footer", async () => {
    const report = await audit({ "/": { type: "text/html", body: CONTENT_SITE } });
    assert.equal(report.facts.descriptionSource, "paragraph");
    assert.match(report.facts.descriptionText ?? "", /^We bake sourdough, croissants/);
    assert.doesNotMatch(report.fixes.map((fix) => fix.code).join("\n"), /Open menu|Order now|hidden carousel|Copyright/);
  });

  it("prefers meta, then og:description, then JSON-LD, then a paragraph", () => {
    const ld = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","description":"A JSON-LD description of the site that is long enough."}<\/script>';
    const og = '<meta property="og:description" content="An Open Graph description that is long enough to use.">';
    const meta = '<meta name="description" content="A plain meta description that is long enough to use.">';
    const para = "<main><p>This paragraph describes the whole site in a sentence that is clearly long enough.</p></main>";
    const page = (head: string) => extractPage(`<html><head>${head}</head><body>${para}</body></html>`, "https://x.test/");
    assert.equal(page(meta + og + ld).descriptionSource, "meta");
    assert.equal(page(og + ld).descriptionSource, "og");
    assert.equal(page(ld).descriptionSource, "jsonld");
    assert.match(page(ld).descriptionText ?? "", /^A JSON-LD description/);
    assert.equal(page("").descriptionSource, "paragraph");
  });

  it("rejects short, label-like and shouting paragraphs", () => {
    assert.equal(firstRealParagraph("<main><p>Open the studio</p></main>"), null);
    assert.equal(firstRealParagraph("<main><p>OPEN THE STUDIO NOW AND START CREATING YOUR OWN MOTION VIDEOS TODAY</p></main>"), null);
    assert.equal(firstRealParagraph('<main><p role="button">Open the studio and start creating your own motion videos today.</p></main>'), null);
    assert.equal(firstRealParagraph("<main><p><button>Open the studio and start creating your own motion videos today.</button></p></main>"), null);
    assert.equal(
      firstRealParagraph("<div><p>This paragraph sits outside main but is a real sentence about the business and what it does.</p></div>"),
      "This paragraph sits outside main but is a real sentence about the business and what it does.",
    );
    assert.equal(pickDescription("", { description: null, ogDescription: null }, null).text, null);
  });
});

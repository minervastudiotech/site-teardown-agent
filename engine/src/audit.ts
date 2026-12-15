import { detectJsShell } from "./describe.ts";
import { botsFromRobots, extractPage, parseRobots } from "./extract.ts";
import { envFlag, readBudgetMs } from "./mode.ts";
import {
  fetchDocument,
  fetchText,
  headContentLength,
  mapPool,
  measureScriptBytes,
  resolveTarget,
  type TextFetch,
} from "./net.ts";
import { blockedReport, emptyFacts, scoreFacts } from "./score.ts";
import { stage } from "./safe.ts";
import type { AuditOptions, AuditReport, PublicFacts } from "./types.ts";

export async function auditUrl(rawUrl: string, options: AuditOptions = {}): Promise<AuditReport> {
  const started = Date.now();
  const budgetMs = readBudgetMs(options.budgetMs);
  const deadline = started + budgetMs;
  const allowPrivate = options.allowPrivate ?? envFlag("AUDIT_ALLOW_PRIVATE");
  const cache = new Map<string, boolean>();
  stage(options.onStage, "Checking the host");
  const target = await resolveTarget(rawUrl.trim(), allowPrivate, options.signal, cache);
  if (!target.ok) return blockedReport(rawUrl, target.reason, started);

  stage(options.onStage, "Fetching the document");
  const document = await fetchDocument(target.url, deadline, allowPrivate, options.signal, cache);
  const finalUrl = document.finalUrl || target.url.href;
  if (document.error || document.status === null) {
    const facts = emptyFacts(document.error || "document fetch failed");
    const scored = scoreFacts(facts, finalUrl);
    return {
      ok: true,
      partial: true,
      transport: "direct",
      requestedUrl: rawUrl,
      finalUrl,
      ...scored,
      notes: [facts.fetchError || "document fetch failed"],
      durationMs: Date.now() - started,
      model: "deterministic",
      budget_limited: false,
      facts,
    };
  }

  const page = extractPage(document.html, finalUrl);
  const notes: string[] = [];
  if (document.truncated) notes.push("HTML was truncated at 1.5 MB.");
  if (document.status >= 400) notes.push(`Document responded ${document.status}.`);

  stage(options.onStage, "Reading robots.txt, sitemap.xml, and llms.txt");
  const origin = new URL(finalUrl).origin;
  const robots = await fetchText(`${origin}/robots.txt`, deadline, allowPrivate, options.signal, cache);
  const sitemapUrl = sitemapCandidate(origin, robots);
  const [sitemap, llms] = await Promise.all([
    sitemapUrl
      ? fetchText(sitemapUrl, deadline, allowPrivate, options.signal, cache)
      : Promise.resolve<TextFetch>({ status: null, body: "", bytes: 0, error: "no sitemap" }),
    fetchText(`${origin}/llms.txt`, deadline, allowPrivate, options.signal, cache),
  ]);

  let assetsSized = 0;
  let extraBytes = 0;
  let jsBytes = 0;
  let jsSized = 0;
  let jsCapped = false;
  // A thin page may be a JS shell, so its scripts are streamed and counted (HEAD has no length for compressed files).
  const measureScripts = page.bodyTextChars < 200;
  const scriptSet = new Set(page.scriptUrls);
  const left = deadline - Date.now();
  if (left > 700 && page.assetUrls.length > 0) {
    // Scripts first: JS weight is what decides whether a thin page is a shell or a real page.
    const ordered = [
      ...page.assetUrls.filter((asset) => scriptSet.has(asset)),
      ...page.assetUrls.filter((asset) => !scriptSet.has(asset)),
    ];
    const sample = ordered.slice(0, 8);
    const sizes = await mapPool(sample, 4, async (asset): Promise<number | null> => {
      if (measureScripts && scriptSet.has(asset)) {
        const probe = await measureScriptBytes(asset, deadline, allowPrivate, options.signal, cache);
        if (probe?.capped) jsCapped = true;
        return probe ? probe.bytes : null;
      }
      return headContentLength(asset, deadline, allowPrivate, options.signal, cache);
    });
    sizes.forEach((size, index) => {
      if (size === null) return;
      assetsSized += 1;
      extraBytes += size;
      if (scriptSet.has(sample[index] ?? "")) {
        jsSized += 1;
        jsBytes += size;
      }
    });
    if (jsCapped) notes.push("A script was larger than 2.5 MB; its size was counted up to that cap.");
  } else if (page.assetUrls.length > 0) {
    notes.push("Asset sizes were skipped because the time budget was nearly spent.");
  }

  const llmsOk = llms.status === 200 && looksLikeLlms(llms.body);
  const facts: PublicFacts = {
    ttfbMs: document.ttfbMs,
    loadMs: document.loadMs,
    htmlBytes: document.bytes,
    pageWeightBytes: document.bytes + extraBytes,
    requestCount: 1 + page.assetUrls.length,
    assetsDiscovered: page.assetUrls.length,
    assetsSized,
    status: document.status,
    title: page.title,
    metaDescription: page.metaDescription,
    ogTitle: page.ogTitle,
    ogDescription: page.ogDescription,
    ogImage: page.ogImage,
    jsonLdTypes: page.jsonLdTypes,
    jsonLdValid: page.jsonLdValid,
    jsonLdInvalid: page.jsonLdInvalid,
    robotsStatus: robots.status,
    sitemapStatus: sitemap.status,
    llmsStatus: llmsOk ? 200 : llms.status === 200 ? 204 : llms.status,
    bots: botsFromRobots(robots.status, robots.body),
    visibleTextChars: page.visibleTextChars,
    scriptChars: page.scriptChars,
    h1: page.h1,
    excerpt: page.excerpt,
    bodyTextChars: page.bodyTextChars,
    emptyRoot: page.emptyRoot,
    scriptSrcCount: page.scriptSrcCount,
    jsBytes,
    jsSized,
    jsScripts: page.scriptUrls.length,
    jsShell: false,
    descriptionText: page.descriptionText,
    descriptionSource: page.descriptionSource,
    viewport: page.viewport,
    telLinks: page.telLinks,
    tinyFontPx: page.tinyFontPx,
    hasTapTargetHint: page.hasTapTargetHint,
  };

  facts.jsShell = detectJsShell(facts);
  stage(options.onStage, "Scoring the page");
  const scored = scoreFacts(facts, finalUrl);
  const partial = notes.some((note) => note.includes("skipped") || note.includes("truncated"));
  return {
    ok: true,
    partial,
    transport: "direct",
    requestedUrl: rawUrl,
    finalUrl,
    ...scored,
    notes,
    durationMs: Date.now() - started,
    model: "deterministic",
    budget_limited: false,
    facts,
  };
}

function sitemapCandidate(origin: string, robots: TextFetch): string | null {
  if (robots.status === 200) {
    const listed = parseRobots(robots.body).sitemaps.find((item) => item.startsWith("http"));
    if (listed) return listed;
  }
  return `${origin}/sitemap.xml`;
}

function looksLikeLlms(body: string): boolean {
  const text = body.trim();
  if (text.length < 40) return false;
  const head = text.slice(0, 20).toLowerCase();
  return !head.startsWith("<!doctype") && !head.startsWith("<html");
}

import {
  BOTS,
  type AuditReport,
  type CategoryId,
  type CategoryScore,
  type Finding,
  type Fix,
  type Grade,
  type Legend,
  type LegendRow,
  type ProjectPath,
  type PublicFacts,
} from "./types.ts";

const KNOWN_TYPES = new Set([
  "WebSite",
  "Organization",
  "Article",
  "NewsArticle",
  "BlogPosting",
  "Product",
  "FAQPage",
  "LocalBusiness",
  "Person",
  "SoftwareApplication",
]);

export function letterGrade(score: number): Grade {
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 60) return "D";
  return "F";
}

export function categoryWeight(id: CategoryId): number {
  switch (id) {
    case "speed":
      return 20;
    case "metadata":
      return 15;
    case "structured":
      return 15;
    case "discovery":
      return 15;
    case "ai":
      return 25;
    case "mobile":
      return 10;
    default: {
      const unexpected: never = id;
      return unexpected;
    }
  }
}

export function categoryLabel(id: CategoryId): string {
  switch (id) {
    case "speed":
      return "Speed";
    case "metadata":
      return "Metadata";
    case "structured":
      return "Structured data";
    case "discovery":
      return "Discovery";
    case "ai":
      return "AI crawlability";
    case "mobile":
      return "Mobile";
    default: {
      const unexpected: never = id;
      return unexpected;
    }
  }
}

export function emptyFacts(error?: string): PublicFacts {
  const bots = {} as PublicFacts["bots"];
  for (const bot of BOTS) bots[bot] = "unknown";
  return {
    ttfbMs: null,
    loadMs: null,
    htmlBytes: 0,
    pageWeightBytes: 0,
    requestCount: 0,
    assetsDiscovered: 0,
    assetsSized: 0,
    status: null,
    title: null,
    metaDescription: null,
    ogTitle: null,
    ogDescription: null,
    ogImage: null,
    jsonLdTypes: [],
    jsonLdValid: 0,
    jsonLdInvalid: 0,
    robotsStatus: null,
    sitemapStatus: null,
    llmsStatus: null,
    bots,
    visibleTextChars: 0,
    scriptChars: 0,
    h1: null,
    excerpt: "",
    viewport: null,
    telLinks: 0,
    tinyFontPx: null,
    hasTapTargetHint: false,
    bodyTextChars: 0,
    emptyRoot: false,
    scriptSrcCount: 0,
    jsBytes: 0,
    jsSized: 0,
    jsScripts: 0,
    jsShell: false,
    descriptionText: null,
    descriptionSource: null,
    fetchError: error,
  };
}

export const LEGEND_RULE = "Overall score = the weighted average of the six category scores, rounded to a whole number.";

/**
 * The one place the overall score is computed. The legend shown to users is built from the same
 * numbers, so the displayed math cannot drift from the real score.
 */
export function computeScore(categories: CategoryScore[]): { score: number; legend: Legend } {
  const weightSum = categories.reduce((sum, category) => sum + category.score * categoryWeight(category.id), 0);
  const score = Math.round(weightSum / 100);
  const rows: LegendRow[] = categories.map((category) => {
    const weight = categoryWeight(category.id);
    return {
      id: category.id,
      label: category.label,
      weight,
      score: category.score,
      contribution: (category.score * weight) / 100,
    };
  });
  return { score, legend: { rows, total: weightSum / 100, score, rule: LEGEND_RULE } };
}

export function scoreFacts(facts: PublicFacts, finalUrl: string): Pick<
  AuditReport,
  "score" | "grade" | "verdict" | "categories" | "legend" | "findings" | "projectPath" | "fixes"
> {
  const categories = buildCategories(facts);
  const { score, legend } = computeScore(categories);
  const projectPath = detectProjectPath(finalUrl);
  return {
    score,
    grade: letterGrade(score),
    verdict: buildVerdict(score, facts, finalUrl),
    categories,
    legend,
    findings: buildFindings(facts, projectPath),
    projectPath,
    fixes: buildFixes(facts, finalUrl, projectPath),
  };
}

const PROJECT_HOSTS = /\.(github|gitlab)\.io$/i;

/** user.github.io/repo/ style sites: the page is not at the root of the host, and the root belongs to someone else. */
export function detectProjectPath(finalUrl: string): ProjectPath | null {
  let url: URL;
  try {
    url = new URL(finalUrl);
  } catch {
    return null;
  }
  if (!PROJECT_HOSTS.test(url.hostname)) return null;
  const first = url.pathname.split("/").filter(Boolean)[0];
  if (!first || /^index\.html?$/i.test(first)) return null;
  const basePath = `/${first}/`;
  return {
    host: url.host,
    basePath,
    summary: `This site lives under ${basePath} on ${url.host}, not at the root of the domain.`,
    rootOnly: ["robots.txt", "sitemap.xml at the domain root", "llms.txt at the domain root"],
    alternatives: [
      "A robots meta tag in the page head (index, follow) instead of robots.txt.",
      `A <link rel="sitemap"> in the head pointing at ${basePath}sitemap.xml, and submit it in Search Console.`,
      `An llms.txt inside ${basePath}, linked from the head, since crawlers look for the one at the root first.`,
    ],
  };
}

const FINDING_ORDER = [
  "ai_blocked",
  "thin_text",
  "no_llms",
  "jsonld_broken",
  "no_jsonld",
  "slow_server",
  "no_title",
  "no_viewport",
  "no_description",
  "seen_title",
  "seen_description",
  "seen_h1",
  "js_shell_heavy",
  "js_shell",
  "heavy_page",
  "no_sitemap",
  "no_robots",
  "no_share_card",
  "tiny_text",
  "small_buttons",
  "no_call_link",
] as const;

const HEAVY_JS_BYTES = 300_000;

export const QUOTE_MAX_CHARS = 160;
const QUOTE_EVIDENCE_MAX = 400;
const NONE_FOUND = { title: "Title: none found", description: "Meta description: none found", h1: "H1: none found" } as const;

/**
 * Quote page text as evidence: `Label: "text" (N chars)`. Control characters are dropped, whitespace is collapsed,
 * the quote is cut at QUOTE_MAX_CHARS with an ellipsis, and inner double quotes are escaped. The text stays plain:
 * every renderer (web UI via textContent, chat reply via markdown escaping) escapes it for its own medium.
 */
export function quoteSeen(label: string, raw: string): string {
  const clean = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return `${label}: none found`;
  const chars = Array.from(clean);
  const shown = chars.length > QUOTE_MAX_CHARS ? `${chars.slice(0, QUOTE_MAX_CHARS - 1).join("").trimEnd()}…` : clean;
  return `${label}: "${shown.replace(/"/g, '\\"')}" (${chars.length} chars)`;
}

/** Failing checks with the value that was actually fetched or seen. Ids match fetch-agent/plain.py. */
export function buildFindings(facts: PublicFacts, projectPath: ProjectPath | null = null): Finding[] {
  if (facts.fetchError) return [];
  const root = projectPath ? " (domain root, a different site from this project)" : "";
  const status = (value: number | null): string => (value === null ? "not checked" : String(value));
  const out = new Map<string, Finding>();
  const add = (id: (typeof FINDING_ORDER)[number], category: CategoryId, title: string, evidence: string, max = 200): void => {
    out.set(id, { id, category, title, evidence: clip(evidence, max) });
  };
  const blocked = BOTS.filter((bot) => facts.bots[bot] === "blocked");
  if (blocked.length) add("ai_blocked", "ai", "AI crawlers are blocked", `robots.txt disallows: ${blocked.join(", ")}${root}`);
  if (facts.visibleTextChars < 120) {
    const hero = (facts.h1 ? facts.h1 + " " : "") + facts.excerpt;
    const heroText = clipPlain(hero, 80);
    add(
      "thin_text",
      "ai",
      "Little readable text in the HTML",
      `${facts.visibleTextChars} chars of text in the HTML. Hero text: ${heroText ? `“${heroText}”` : "none found"}`,
    );
  }
  if (facts.llmsStatus !== 200) add("no_llms", "ai", "No llms.txt", `llms.txt: ${status(facts.llmsStatus)}${root}`);
  if (facts.jsonLdValid === 0) {
    if (facts.jsonLdInvalid > 0) {
      add("jsonld_broken", "structured", "JSON-LD does not parse", `${facts.jsonLdInvalid} JSON-LD block(s) failed to parse, 0 valid`);
    } else {
      add("no_jsonld", "structured", "No JSON-LD", "No <script type=\"application/ld+json\"> block found");
    }
  }
  if ((facts.ttfbMs ?? 0) > 1000 || (facts.loadMs ?? 0) > 3000) {
    add("slow_server", "speed", "Slow to respond", `TTFB ${facts.ttfbMs ?? "n/a"} ms, load ${facts.loadMs ?? "n/a"} ms (limits 1000 / 3000)`);
  }
  if (!facts.title) add("no_title", "metadata", "No title", `${NONE_FOUND.title} (No <title> found in the HTML)`);
  if (!facts.viewport) add("no_viewport", "mobile", "No viewport tag", "No <meta name=\"viewport\"> found");
  if (!facts.metaDescription) add(
      "no_description",
      "metadata",
      "No meta description",
      `${NONE_FOUND.description} (No <meta name="description"> found in the HTML)`,
    );
  // What was actually read, quoted so a reader can spot a false positive. Shown whether or not the check passes.
  if (facts.title) add("seen_title", "metadata", "Title", quoteSeen("Title", facts.title), QUOTE_EVIDENCE_MAX);
  if (facts.metaDescription) {
    add("seen_description", "metadata", "Meta description", quoteSeen("Meta description", facts.metaDescription), QUOTE_EVIDENCE_MAX);
  }
  add("seen_h1", "ai", "H1", facts.h1 ? quoteSeen("H1", facts.h1) : NONE_FOUND.h1, QUOTE_EVIDENCE_MAX);
  if (facts.jsShell) {
    const heavy = facts.jsBytes >= HEAVY_JS_BYTES;
    add(
      heavy ? "js_shell_heavy" : "js_shell",
      "speed",
      "JavaScript shell",
      `${formatBytes(facts.htmlBytes)} of HTML, ${facts.bodyTextChars} chars of text${facts.emptyRoot ? ", empty app root" : ""}, ${
        facts.jsSized ? `${formatBytes(facts.jsBytes)} of scripts sized (${facts.jsSized} of ${facts.jsScripts})` : "script size unknown"
      }`,
    );
  }
  if (facts.pageWeightBytes > 1_500_000 || facts.requestCount > 50) {
    add("heavy_page", "speed", "Heavy page", `${formatBytes(facts.pageWeightBytes)} over ${facts.requestCount} requests (limits 1.5 MB / 50)`);
  }
  if (facts.sitemapStatus !== 200) add("no_sitemap", "discovery", "No sitemap", `sitemap.xml: ${status(facts.sitemapStatus)}${root}`);
  if (facts.robotsStatus !== 200) add("no_robots", "discovery", "No robots.txt", `robots.txt: ${status(facts.robotsStatus)}${root}`);
  if (!(facts.ogTitle && facts.ogDescription && facts.ogImage)) {
    const yn = (value: string | null): string => (value ? "yes" : "no");
    add(
      "no_share_card",
      "metadata",
      "Incomplete share card",
      `Open Graph: title ${yn(facts.ogTitle)}, description ${yn(facts.ogDescription)}, image ${yn(facts.ogImage)}`,
    );
  }
  if (facts.tinyFontPx !== null) add("tiny_text", "mobile", "Tiny text", `Smallest font-size found: ${facts.tinyFontPx}px (under 12px)`);
  if (!facts.hasTapTargetHint) add("small_buttons", "mobile", "No tap-target sizing", "No 44px min-height/min-width rule found");
  if (!(facts.telLinks > 0)) add("no_call_link", "mobile", "No tap-to-call link", "No tel: links found");
  return FINDING_ORDER.flatMap((id) => {
    const finding = out.get(id);
    return finding ? [finding] : [];
  });
}

function buildCategories(facts: PublicFacts): CategoryScore[] {
  const rows: Array<{ id: CategoryId; score: number; evidence: string; label?: string }> = facts.fetchError
    ? [
        { id: "speed", score: 0, evidence: `No timing sample. ${clip(facts.fetchError)}` },
        { id: "metadata", score: 0, evidence: "Document did not load, so title and meta were not read." },
        { id: "structured", score: 0, evidence: "Document did not load, so JSON-LD was not read." },
        { id: "discovery", score: 0, evidence: "robots.txt and sitemap were not checked." },
        { id: "ai", score: 0, evidence: "Crawl rules and server-rendered text were not checked." },
        { id: "mobile", score: 0, evidence: "Viewport and tap hints were not checked." },
      ]
    : [
        speedRow(facts),
        { id: "metadata", score: metadataScore(facts), evidence: metadataEvidence(facts) },
        { id: "structured", score: structuredScore(facts), evidence: structuredEvidence(facts) },
        { id: "discovery", score: discoveryScore(facts), evidence: discoveryEvidence(facts) },
        { id: "ai", score: aiScore(facts), evidence: aiEvidence(facts) },
        { id: "mobile", score: mobileScore(facts), evidence: mobileEvidence(facts) },
      ];
  return rows.map((row) => ({
    id: row.id,
    label: row.label ?? categoryLabel(row.id),
    score: row.score,
    grade: letterGrade(row.score),
    evidence: clip(row.evidence, 220),
  }));
}

function speedScore(facts: PublicFacts): number {
  const ttfb = band(facts.ttfbMs, [
    [200, 100],
    [500, 82],
    [1000, 58],
    [2000, 32],
  ]);
  const load = band(facts.loadMs, [
    [800, 100],
    [1500, 80],
    [3000, 55],
    [5000, 28],
  ]);
  const weight = band(facts.pageWeightBytes, [
    [100_000, 100],
    [500_000, 82],
    [1_500_000, 55],
    [3_000_000, 30],
  ]);
  const requests = band(facts.requestCount, [
    [10, 100],
    [25, 78],
    [50, 48],
  ]);
  return Math.round((ttfb + load + weight + requests) / 4);
}

export const SHELL_SPEED_LABEL = "Shell speed (before the app loads)";
const SHELL_CAP_LIGHT_JS = 85; // B at best, only when every script was sized and the total is small
const SHELL_CAP_DEFAULT = 75; // C at best
const LIGHT_JS_BYTES = 150_000;

/** Speed of a thin JavaScript shell only measures the empty HTML, so it is labelled and capped. */
function speedRow(facts: PublicFacts): { id: CategoryId; score: number; evidence: string; label?: string } {
  const raw = speedScore(facts);
  if (!facts.jsShell) return { id: "speed", score: raw, evidence: speedEvidence(facts) };
  const lightJs =
    facts.jsScripts > 0 && facts.jsSized === facts.jsScripts && facts.jsBytes <= LIGHT_JS_BYTES;
  const cap = lightJs ? SHELL_CAP_LIGHT_JS : SHELL_CAP_DEFAULT;
  const score = Math.min(raw, cap);
  const ttfb = facts.ttfbMs === null ? "TTFB n/a" : `TTFB ${facts.ttfbMs} ms`;
  const js =
    facts.jsSized === 0
      ? "app script size unknown"
      : `${formatBytes(facts.jsBytes)} of scripts${facts.jsSized < facts.jsScripts ? ` (${facts.jsSized} of ${facts.jsScripts} sized)` : ""}`;
  const evidence = `Shell only: ${ttfb}, ${formatBytes(facts.htmlBytes)} of HTML. The app loads after this (${js}). Speed cannot score above ${letterGrade(cap)} here: the app load is not measured.`;
  return { id: "speed", score, evidence, label: SHELL_SPEED_LABEL };
}

function metadataScore(facts: PublicFacts): number {
  const title = facts.title ? (facts.title.length >= 10 && facts.title.length <= 70 ? 100 : 55) : 0;
  const description = facts.metaDescription
    ? facts.metaDescription.length >= 40 && facts.metaDescription.length <= 180
      ? 100
      : 60
    : 0;
  const og = facts.ogTitle && facts.ogDescription ? 100 : facts.ogTitle || facts.ogDescription ? 45 : 0;
  const image = facts.ogImage ? 100 : 0;
  return Math.round(title * 0.35 + description * 0.35 + og * 0.2 + image * 0.1);
}

function structuredScore(facts: PublicFacts): number {
  if (facts.jsonLdValid === 0 && facts.jsonLdInvalid === 0) return 0;
  if (facts.jsonLdValid === 0) return 25;
  const known = facts.jsonLdTypes.some((type) => KNOWN_TYPES.has(type));
  return known ? 100 : 70;
}

function discoveryScore(facts: PublicFacts): number {
  let robots = 8;
  if (facts.robotsStatus === 200) robots = 55;
  else if (facts.robotsStatus === 404 || facts.robotsStatus === 410) robots = 22;
  const starBlocked = BOTS.every((bot) => facts.bots[bot] === "blocked");
  if (facts.robotsStatus === 200 && starBlocked) robots = 12;
  const sitemap = facts.sitemapStatus === 200 ? 45 : 0;
  return Math.min(100, robots + sitemap);
}

function aiScore(facts: PublicFacts): number {
  let bots = 0;
  for (const bot of BOTS) {
    const access = facts.bots[bot];
    if (access === "allowed") bots += 15;
    else if (access === "unknown") bots += 8;
  }
  const llms = facts.llmsStatus === 200 ? 20 : 0;
  let text = 0;
  if (facts.visibleTextChars >= 400) text = 20;
  else if (facts.visibleTextChars >= 120) text = 12;
  else if (facts.visibleTextChars >= 40) text = 6;
  if (facts.scriptChars > facts.visibleTextChars * 8 && facts.visibleTextChars < 120) {
    text = Math.min(text, 4);
  }
  return Math.min(100, bots + llms + text);
}

function mobileScore(facts: PublicFacts): number {
  const viewport = facts.viewport
    ? /width\s*=\s*device-width/i.test(facts.viewport)
      ? 60
      : 30
    : 0;
  const tel = facts.telLinks > 0 ? 15 : 8;
  const font = facts.tinyFontPx === null ? 15 : 5;
  const tap = facts.hasTapTargetHint ? 10 : 4;
  return viewport + tel + font + tap;
}

function speedEvidence(facts: PublicFacts): string {
  const ttfb = facts.ttfbMs === null ? "TTFB n/a" : `TTFB ${facts.ttfbMs} ms`;
  const load = facts.loadMs === null ? "load n/a" : `load ${facts.loadMs} ms`;
  const sized =
    facts.assetsDiscovered > facts.assetsSized
      ? `${formatBytes(facts.pageWeightBytes)} sized of ${facts.assetsDiscovered} assets`
      : formatBytes(facts.pageWeightBytes);
  return `${ttfb}, ${load}, ${sized}, ${facts.requestCount} requests.`;
}

function metadataEvidence(facts: PublicFacts): string {
  const title = facts.title ? `title “${clip(facts.title, 60)}”` : "title missing";
  const description = facts.metaDescription ? "meta description present" : "meta description missing";
  const og = [facts.ogTitle ? "og:title" : "", facts.ogDescription ? "og:description" : "", facts.ogImage ? "og:image" : ""]
    .filter(Boolean)
    .join(", ");
  return `${title}; ${description}; ${og || "no Open Graph tags"}.`;
}

function structuredEvidence(facts: PublicFacts): string {
  if (facts.jsonLdValid === 0 && facts.jsonLdInvalid === 0) return "No JSON-LD blocks.";
  if (facts.jsonLdValid === 0) return `${facts.jsonLdInvalid} JSON-LD block(s) failed to parse.`;
  const types = facts.jsonLdTypes.length ? facts.jsonLdTypes.join(", ") : "no @type";
  const broken = facts.jsonLdInvalid ? `, ${facts.jsonLdInvalid} invalid` : "";
  return `${facts.jsonLdValid} valid JSON-LD block(s): ${types}${broken}.`;
}

function discoveryEvidence(facts: PublicFacts): string {
  const robots =
    facts.robotsStatus === null
      ? "robots.txt not checked"
      : `robots.txt ${facts.robotsStatus}`;
  const sitemap =
    facts.sitemapStatus === null ? "sitemap not checked" : `sitemap ${facts.sitemapStatus}`;
  return `${robots}; ${sitemap}.`;
}

function aiEvidence(facts: PublicFacts): string {
  const blocked = BOTS.filter((bot) => facts.bots[bot] === "blocked");
  const unknown = BOTS.filter((bot) => facts.bots[bot] === "unknown");
  let bots = "GPTBot, ClaudeBot, PerplexityBot, and Google-Extended are allowed";
  if (blocked.length) bots = `${blocked.join(", ")} blocked`;
  else if (unknown.length === BOTS.length) bots = "bot rules unknown";
  else if (unknown.length) bots = `${unknown.join(", ")} unknown; the rest are allowed`;
  const llms = facts.llmsStatus === 200 ? "llms.txt present" : "llms.txt missing";
  const jsOnly =
    facts.scriptChars > facts.visibleTextChars * 8 && facts.visibleTextChars < 120
      ? "mostly script"
      : `${facts.visibleTextChars} chars of server-rendered text`;
  const h1 = facts.h1 ? `h1 “${clip(facts.h1, 40)}”` : "no h1";
  return `${bots}; ${llms}; ${jsOnly}; ${h1}.`;
}

function mobileEvidence(facts: PublicFacts): string {
  const viewport = facts.viewport
    ? /width\s*=\s*device-width/i.test(facts.viewport)
      ? "viewport sets device-width"
      : "viewport present without device-width"
    : "viewport meta missing";
  const tel = facts.telLinks > 0 ? `${facts.telLinks} tel: link(s)` : "no tel: links";
  const font = facts.tinyFontPx === null ? "no sub-12px font-size" : `font-size ${facts.tinyFontPx}px`;
  const tap = facts.hasTapTargetHint ? "44px-style tap hint found" : "no 44px tap-target hint";
  return `${viewport}; ${tel}; ${font}; ${tap}.`;
}

function buildVerdict(score: number, facts: PublicFacts, finalUrl: string): string {
  const host = hostOf(finalUrl);
  if (facts.fetchError) {
    return `${score}/100. ${host} did not load: ${clip(facts.fetchError, 140)}`;
  }
  const problems: string[] = [];
  if (!facts.metaDescription) problems.push("no meta description");
  if (facts.jsonLdValid === 0) problems.push("no valid JSON-LD");
  if (facts.jsShell) problems.push("a JavaScript shell, so speed only covers the empty page");
  else if (facts.visibleTextChars < 80) problems.push("almost no server-rendered text");
  if (BOTS.some((bot) => facts.bots[bot] === "blocked")) problems.push("an AI crawler is blocked");
  if (!facts.viewport) problems.push("no viewport meta");
  if (facts.llmsStatus !== 200) problems.push("no llms.txt");
  if ((facts.ttfbMs ?? 0) > 1000) problems.push(`TTFB ${facts.ttfbMs} ms`);
  if (problems.length === 0) {
    return `${score}/100. ${host} covers the measured basics. The snippets below tighten what is still thin.`;
  }
  return `${score}/100. ${host}: ${problems.slice(0, 3).join(", ")}.`;
}

function buildFixes(facts: PublicFacts, finalUrl: string, projectPath: ProjectPath | null = null): Fix[] {
  const url = safeUrl(finalUrl);
  const origin = url.origin;
  const name = siteName(facts, url);
  const description = clipPlain(
    facts.descriptionText ||
      facts.metaDescription ||
      facts.excerpt ||
      `[Describe what ${name} does and who it's for in one sentence]`,
    160,
  );
  const candidates: Fix[] = [];
  const head = headFix(facts, url, name, description, projectPath);
  if (head) candidates.push(head);
  candidates.push(jsonLdFix(facts, url, name, description, projectPath));
  const blockedBots = BOTS.some((bot) => facts.bots[bot] === "blocked");
  // On a project path the root robots.txt is not ours, so offer head tags instead (unless a bot is blocked: that needs the root owner).
  if (projectPath && !blockedBots) candidates.push(projectHeadFix(projectPath, facts));
  else candidates.push(robotsFix(facts, origin));
  if (facts.llmsStatus !== 200) candidates.push(llmsFix(url, name, description, facts.excerpt, false, projectPath));
  if (!facts.fetchError && facts.visibleTextChars < 120) candidates.push(answerFix(name, facts));
  candidates.sort((a, b) => severity(b.id) - severity(a.id) || a.id.localeCompare(b.id));
  const picked: Fix[] = [];
  const seen = new Set<string>();
  for (const fix of candidates) {
    if (seen.has(fix.id)) continue;
    seen.add(fix.id);
    picked.push(fix);
    if (picked.length === 3) break;
  }
  if (picked.length < 3 && !seen.has("faq")) picked.push(faqFix(name, description));
  if (picked.length < 3 && !seen.has("llms")) {
    picked.push(llmsFix(url, name, description, facts.excerpt, facts.llmsStatus === 200));
  }
  if (picked.length < 3 && !seen.has("robots") && !seen.has("robots-meta")) {
    picked.push(projectPath && !blockedBots ? projectHeadFix(projectPath, facts) : robotsFix(facts, origin));
  }
  return picked.slice(0, 3);
}

function severity(id: string): number {
  switch (id) {
    case "robots-blocked":
      return 96;
    case "answer":
      return 86;
    case "jsonld":
      return 80;
    case "head":
      return 74;
    case "robots":
    case "robots-meta":
      return 64;
    case "llms":
      return 57;
    case "robots-explicit":
      return 30;
    case "faq":
      return 24;
    default:
      return 10;
  }
}

function headFix(facts: PublicFacts, url: URL, name: string, description: string, projectPath: ProjectPath | null = null): Fix | null {
  const lines: string[] = [];
  const imageBase = projectPath ? projectPath.basePath : "/";
  if (!facts.title) lines.push(`<title>${esc(name)}</title>`);
  else lines.push(`<title>${esc(facts.title)}</title>`);
  if (!facts.metaDescription) lines.push(`<meta name="description" content="${escAttr(description)}">`);
  if (!facts.ogTitle || !facts.ogDescription) {
    lines.push(`<meta property="og:title" content="${escAttr(facts.ogTitle || facts.title || name)}">`);
    lines.push(`<meta property="og:description" content="${escAttr(description)}">`);
    lines.push(`<meta property="og:url" content="${escAttr(url.href)}">`);
    lines.push(`<meta property="og:type" content="website">`);
  }
  if (!facts.ogImage) {
    lines.push(`<meta property="og:image" content="${escAttr(`${url.origin}${imageBase}REPLACE-with-a-1200x630-image.png`)}">`);
  }
  if (!facts.viewport) lines.push(`<meta name="viewport" content="width=device-width, initial-scale=1">`);
  const missing =
    !facts.title || !facts.metaDescription || !facts.ogTitle || !facts.ogDescription || !facts.ogImage || !facts.viewport;
  if (!missing && !facts.fetchError) return null;
  return {
    id: "head",
    title: "Paste the missing title, description, and social tags",
    language: "html",
    code: lines.join("\n"),
  };
}

function jsonLdFix(facts: PublicFacts, url: URL, name: string, description: string, projectPath: ProjectPath | null = null): Fix {
  const hasKnown = facts.jsonLdTypes.some((type) => KNOWN_TYPES.has(type));
  if (hasKnown && facts.jsonLdValid > 0) {
    return faqFix(name, description);
  }
  const payload = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name,
    url: projectPath ? url.href : url.origin + "/",
    description,
  };
  return {
    id: "jsonld",
    title: "Add WebSite JSON-LD this crawler can parse",
    language: "html",
    code: `<script type="application/ld+json">\n${JSON.stringify(payload, null, 2).replace(/</g, "\\u003c")}\n</script>`,
  };
}

function faqFix(name: string, description: string): Fix {
  const payload = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: [
      {
        "@type": "Question",
        name: `What is ${name}?`,
        acceptedAnswer: { "@type": "Answer", text: description },
      },
    ],
  };
  return {
    id: "faq",
    title: "Add one FAQ answer an engine can cite",
    language: "html",
    code: `<script type="application/ld+json">\n${JSON.stringify(payload, null, 2).replace(/</g, "\\u003c")}\n</script>`,
  };
}

function robotsFix(facts: PublicFacts, origin: string): Fix {
  const blocked = BOTS.filter((bot) => facts.bots[bot] === "blocked");
  const id = blocked.length ? "robots-blocked" : facts.robotsStatus === 200 ? "robots-explicit" : "robots";
  const title = blocked.length
    ? `Allow ${blocked.join(", ")} in robots.txt`
    : facts.robotsStatus === 200
      ? "Name the AI crawlers explicitly in robots.txt"
      : "Publish robots.txt with explicit AI crawler rules";
  const lines = ["User-agent: *", "Allow: /", ""];
  for (const bot of BOTS) {
    lines.push(`User-agent: ${bot}`, "Allow: /", "");
  }
  lines.push(`Sitemap: ${origin}/sitemap.xml`);
  return { id, title, language: "robots", code: lines.join("\n") };
}

function projectHeadFix(project: ProjectPath, facts: PublicFacts): Fix {
  const lines = [
    "<!-- robots.txt, sitemap.xml and llms.txt at the domain root are not yours to place on a project path. -->",
    `<!-- Put these in the <head> of every page under ${project.basePath} instead. -->`,
    `<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large">`,
  ];
  if (facts.sitemapStatus !== 200) lines.push(`<link rel="sitemap" type="application/xml" href="${project.basePath}sitemap.xml">`);
  if (facts.llmsStatus !== 200) {
    lines.push(`<link rel="alternate" type="text/markdown" title="llms.txt" href="${project.basePath}llms.txt">`);
  }
  return {
    id: "robots-meta",
    title: `Use head tags, since robots.txt can't live under ${project.basePath}`,
    language: "html",
    code: lines.join("\n"),
  };
}

function llmsFix(
  url: URL,
  name: string,
  description: string,
  excerpt: string,
  exists: boolean,
  projectPath: ProjectPath | null = null,
): Fix {
  const line = description || excerpt;
  return {
    id: "llms",
    title: projectPath
      ? `Add llms.txt inside ${projectPath.basePath} and link it from the head`
      : exists
        ? "Refresh /llms.txt so the cite line matches this page"
        : "Add /llms.txt so answer engines know what to cite",
    language: "txt",
    code: `# ${name}\n\n> ${description}\n\n## Pages\n\n- [${name}](${url.href}): ${line}\n`,
  };
}

function answerFix(name: string, facts: PublicFacts): Fix {
  const heading = facts.h1 || facts.title || name;
  const paragraph =
    facts.descriptionText ||
    facts.excerpt ||
    `[Describe what ${name} does and who it's for in one sentence]`;
  return {
    id: "answer",
    title: "Put the answer in server-rendered HTML",
    language: "html",
    code: `<main>\n  <h1>${esc(heading)}</h1>\n  <p>${esc(paragraph)}</p>\n</main>`,
  };
}

function siteName(facts: PublicFacts, url: URL): string {
  return clip(facts.h1 || facts.title || url.hostname.replace(/^www\./, ""), 80);
}

function hostOf(raw: string): string {
  try {
    return new URL(raw).host;
  } catch {
    return raw.slice(0, 80);
  }
}

function safeUrl(raw: string): URL {
  try {
    return new URL(raw);
  } catch {
    return new URL("https://example.invalid/");
  }
}

function band(value: number | null, steps: Array<[number, number]>): number {
  if (value === null) return 0;
  for (const [limit, score] of steps) {
    if (value <= limit) return score;
  }
  return 12;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function clipPlain(value: string, max = 160): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return (space > 40 ? cut.slice(0, space) : cut).trim();
}

function clip(value: string, max = 180): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escAttr(value: string): string {
  return esc(value).replace(/"/g, "&quot;");
}

export function blockedReport(requestedUrl: string, reason: string, started: number): AuditReport {
  const facts = emptyFacts(reason);
  return {
    ok: false,
    partial: false,
    transport: "direct",
    requestedUrl,
    finalUrl: requestedUrl,
    score: 0,
    grade: "F",
    verdict: reason,
    categories: [],
    fixes: [],
    notes: [reason],
    durationMs: Date.now() - started,
    model: "deterministic",
    budget_limited: false,
    facts,
  };
}

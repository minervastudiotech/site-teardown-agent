export const BOTS = ["GPTBot", "ClaudeBot", "PerplexityBot", "Google-Extended"] as const;

export type BotName = (typeof BOTS)[number];
export type BotAccess = "allowed" | "blocked" | "unknown";
export type Grade = "A" | "B" | "C" | "D" | "F";
export type CategoryId = "speed" | "metadata" | "structured" | "discovery" | "ai" | "mobile";
export type FixLanguage = "html" | "robots" | "txt";
export type DescriptionSource = "meta" | "og" | "jsonld" | "paragraph";
export type Transport = "direct" | "luxor";

export interface PublicFacts {
  ttfbMs: number | null;
  loadMs: number | null;
  htmlBytes: number;
  pageWeightBytes: number;
  requestCount: number;
  assetsDiscovered: number;
  assetsSized: number;
  status: number | null;
  title: string | null;
  metaDescription: string | null;
  ogTitle: string | null;
  ogDescription: string | null;
  ogImage: string | null;
  jsonLdTypes: string[];
  jsonLdValid: number;
  jsonLdInvalid: number;
  robotsStatus: number | null;
  sitemapStatus: number | null;
  llmsStatus: number | null;
  bots: Record<BotName, BotAccess>;
  visibleTextChars: number;
  scriptChars: number;
  h1: string | null;
  excerpt: string;
  /** Page text in characters with scripts, styles, noscript and svg stripped. */
  bodyTextChars: number;
  /** An empty #root / #__next / #app style mount point is in the HTML. */
  emptyRoot: boolean;
  scriptSrcCount: number;
  /** Total bytes of the scripts we could size with a HEAD request (content-length). */
  jsBytes: number;
  jsSized: number;
  jsScripts: number;
  /** The HTML is a thin JavaScript shell: the real page only appears after the app loads. */
  jsShell: boolean;
  /** Description the copy-paste fixes reuse, and where it came from. Never UI text. */
  descriptionText: string | null;
  descriptionSource: DescriptionSource | null;
  viewport: string | null;
  telLinks: number;
  tinyFontPx: number | null;
  hasTapTargetHint: boolean;
  fetchError?: string;
}

export interface CategoryScore {
  id: CategoryId;
  label: string;
  score: number;
  grade: Grade;
  evidence: string;
}

export interface Fix {
  id: string;
  title: string;
  language: FixLanguage;
  code: string;
}

/** One line of the score legend: this category's score times its weight is its contribution. */
export interface LegendRow {
  id: CategoryId;
  label: string;
  /** Percent of the overall score. All weights sum to 100. */
  weight: number;
  score: number;
  /** score * weight / 100, exact (a multiple of 0.05). */
  contribution: number;
}

export interface Legend {
  rows: LegendRow[];
  /** Exact sum of the contributions, before rounding. */
  total: number;
  /** total rounded to a whole number. This is the overall score. */
  score: number;
  rule: string;
}

/** A failing check with the value the audit actually fetched or saw. */
export interface Finding {
  /** Matches the check ids used by the chat reply (fetch-agent/plain.py). */
  id: string;
  category: CategoryId;
  title: string;
  evidence: string;
}

/** The page lives under a sub-path of a shared host (user.github.io/repo/), so root-only files are not ours to place. */
export interface ProjectPath {
  host: string;
  basePath: string;
  summary: string;
  rootOnly: string[];
  alternatives: string[];
}

export interface AuditReport {
  ok: boolean;
  partial: boolean;
  transport: Transport;
  requestedUrl: string;
  finalUrl: string;
  score: number;
  grade: Grade;
  verdict: string;
  categories: CategoryScore[];
  legend?: Legend;
  findings?: Finding[];
  projectPath?: ProjectPath | null;
  fixes: Fix[];
  notes: string[];
  durationMs: number;
  model: string;
  budget_limited: boolean;
  sandboxSessionId?: string;
  facts: PublicFacts;
}

export interface AuditOptions {
  budgetMs?: number;
  allowPrivate?: boolean;
  signal?: AbortSignal;
  onStage?: (label: string) => void;
  actor?: string;
}

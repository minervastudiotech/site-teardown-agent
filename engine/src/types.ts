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

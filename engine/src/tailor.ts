import type { AuditReport, Fix, FixLanguage } from "./types.ts";

const PLACEHOLDERS = new Set([
  "your-nebius-api-key",
  "your-active-nebius-model-id",
  "your-openai-api-key",
]);

const DEFAULT_NEBIUS_BASE = "https://api.tokenfactory.nebius.com/v1";
const DEFAULT_OPENAI_BASE = "https://api.openai.com/v1";
const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";

const SYSTEM = [
  "You rewrite the verdict and exactly three copy-paste fixes for a measured website audit.",
  "Use only the facts in the user message. Do not invent scores, timings, tags, or crawler rules.",
  "Return JSON only, no markdown fence:",
  '{"verdict":"one blunt sentence","fixes":[{"title":"...","language":"html|robots|txt","code":"..."}]}',
  "If the measured verdict is already blunt and the snippets are specific, return them unchanged.",
  "The verdict may include the measured score. It must not state a different score.",
].join(" ");

export interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  provider: string;
}

type EnvLike = object;

function readKey(env: EnvLike, key: string): string | undefined {
  const value = (env as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

export function resolveLlm(env: EnvLike = process.env): LlmConfig | null {
  const nebiusKey = clean(readKey(env, "NEBIUS_API_KEY"));
  const nebiusModel = clean(readKey(env, "NEBIUS_MODEL_ID")) || clean(readKey(env, "NEBIUS_MODEL"));
  if (nebiusKey && nebiusModel) {
    return {
      provider: "nebius-token-factory",
      apiKey: nebiusKey,
      baseUrl: (clean(readKey(env, "NEBIUS_BASE_URL")) || DEFAULT_NEBIUS_BASE).replace(/\/$/, ""),
      model: nebiusModel,
    };
  }
  const openaiKey = clean(readKey(env, "OPENAI_API_KEY"));
  if (openaiKey) {
    return {
      provider: "openai",
      apiKey: openaiKey,
      baseUrl: (clean(readKey(env, "OPENAI_BASE_URL")) || DEFAULT_OPENAI_BASE).replace(/\/$/, ""),
      model: clean(readKey(env, "OPENAI_MODEL")) || DEFAULT_OPENAI_MODEL,
    };
  }
  return null;
}

export async function finalizeReport(
  report: AuditReport,
  options: { timeoutMs?: number; llm?: LlmConfig | null } = {},
): Promise<AuditReport> {
  const llm = options.llm === undefined ? resolveLlm() : options.llm;
  if (!report.ok || !llm) return report;
  const timeoutMs = Math.max(400, Math.min(options.timeoutMs ?? 3_000, 8_000));
  const started = Date.now();
  try {
    const completed = await complete(llm, timeoutMs, report);
    const next = applyTailor(report, completed.text, completed.model);
    next.durationMs += Date.now() - started;
    return next;
  } catch {
    report.durationMs += Date.now() - started;
    report.model = "deterministic";
    return report;
  }
}

export function applyTailor(report: AuditReport, text: string, modelName = "tailored"): AuditReport {
  const parsed = parseModelJson(text);
  if (!parsed || typeof parsed !== "object") return report;
  const record = parsed as Record<string, unknown>;
  const next: AuditReport = { ...report, categories: report.categories, fixes: report.fixes, notes: report.notes };
  let changed = false;
  if (typeof record.verdict === "string" && verdictOk(record.verdict, report.score)) {
    next.verdict = record.verdict.trim();
    changed = true;
  }
  const fixes = fixesOk(record.fixes);
  if (fixes) {
    next.fixes = fixes;
    changed = true;
  }
  next.model = changed ? modelName : "deterministic";
  return next;
}

async function complete(
  llm: LlmConfig,
  timeoutMs: number,
  report: AuditReport,
): Promise<{ text: string; model: string }> {
  const payload = {
    finalUrl: report.finalUrl,
    score: report.score,
    grade: report.grade,
    verdict: report.verdict,
    categories: report.categories.map((category) => ({
      id: category.id,
      grade: category.grade,
      score: category.score,
      evidence: category.evidence,
    })),
    fixes: report.fixes.map((fix) => ({
      title: fix.title,
      language: fix.language,
      code: fix.code,
    })),
    facts: report.facts,
  };
  const response = await fetch(`${llm.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${llm.apiKey}`,
    },
    body: JSON.stringify({
      model: llm.model,
      temperature: 0.2,
      max_tokens: 700,
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: JSON.stringify(payload) },
      ],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`LLM HTTP ${response.status}`);
  }
  const data = (await response.json()) as {
    model?: string;
    choices?: { message?: { content?: string } }[];
  };
  return {
    text: data.choices?.[0]?.message?.content || "",
    model: data.model || llm.model,
  };
}

function parseModelJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return null;
  }
}

function verdictOk(verdict: string, score: number): boolean {
  const clean = verdict.trim();
  if (clean.length < 12 || clean.length > 360) return false;
  const match = /\b(\d+)\s*\/\s*100\b/.exec(clean);
  if (match && Number(match[1]) !== score) return false;
  return true;
}

function fixesOk(value: unknown): Fix[] | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const fixes: Fix[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const record = item as Record<string, unknown>;
    if (typeof record.title !== "string" || record.title.trim().length < 3 || record.title.length > 140) {
      return null;
    }
    if (!isLanguage(record.language)) return null;
    if (typeof record.code !== "string" || record.code.trim().length < 8 || record.code.length > 4000) {
      return null;
    }
    fixes.push({
      id: "tailored",
      title: record.title.trim(),
      language: record.language,
      code: record.code.trim(),
    });
  }
  return fixes;
}

function isLanguage(value: unknown): value is FixLanguage {
  return value === "html" || value === "robots" || value === "txt";
}

function clean(value: string | undefined): string {
  const text = (value || "").trim();
  if (!text || PLACEHOLDERS.has(text)) return "";
  return text;
}

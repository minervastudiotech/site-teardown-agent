import { auditUrl } from "./audit.ts";
import { getGuard, reasonNote, type GuardDecision } from "./budget.ts";
import { envFlag, luxorKeyConfigured, readBudgetMs, transportMode } from "./mode.ts";
import { stage } from "./safe.ts";
import { finalizeReport, resolveLlm, type LlmConfig } from "./tailor.ts";
import type { AuditOptions, AuditReport } from "./types.ts";

export interface EdgeEnv {
  LUXOR_API_KEY?: string;
  LUXOR_AUTH_TOKEN?: string;
  AUDIT_TRANSPORT?: string;
  AUDIT_BUDGET_MS?: string;
  AUDIT_ALLOW_PRIVATE?: string;
  NEBIUS_API_KEY?: string;
  NEBIUS_BASE_URL?: string;
  NEBIUS_MODEL_ID?: string;
  NEBIUS_MODEL?: string;
  OPENAI_API_KEY?: string;
  OPENAI_BASE_URL?: string;
  OPENAI_MODEL?: string;
}

/**
 * Cloudflare Workers cannot open the Luxor data plane (Node HTTP/2).
 * The CLI and the Fetch.ai agent call run.ts, which uses @luxorai/sandbox.
 * This entry runs the same measurement on the edge and says so when a key is present.
 */
export async function runEdgeAudit(
  rawUrl: string,
  env: EdgeEnv,
  options: AuditOptions = {},
): Promise<AuditReport> {
  const budgetMs = readBudgetMs(options.budgetMs, env);
  const allowPrivate = options.allowPrivate ?? envFlag("AUDIT_ALLOW_PRIVATE", env);
  const llm: LlmConfig | null = resolveLlm(env);
  const decision: GuardDecision = getGuard(env).admit(options.actor || "edge", {
    luxor: false,
    llm: Boolean(llm),
    countAudit: true,
  });
  const report = await auditUrl(rawUrl, {
    ...options,
    budgetMs: Math.max(1_000, budgetMs - (decision.allowLlm ? 2_500 : 0)),
    allowPrivate,
  });
  report.transport = "direct";
  report.budget_limited = decision.budget_limited;
  const notes = [...report.notes];
  if (luxorKeyConfigured(env) && transportMode(env) !== "direct") {
    notes.unshift(
      "Edge runtime fetched the page directly. The Fetch.ai agent runs this same audit inside a Luxor sandbox when LUXOR_API_KEY is set.",
    );
  }
  if (decision.budget_limited) notes.unshift(...decision.reasons.map(reasonNote));
  report.notes = notes;
  if (!decision.allowLlm) {
    report.model = "deterministic";
    return report;
  }
  stage(options.onStage, "Writing the verdict");
  const finished = await finalizeReport(report, { timeoutMs: 2_500, llm });
  finished.budget_limited = decision.budget_limited;
  return finished;
}

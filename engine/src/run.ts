import { auditUrl } from "./audit.ts";
import { auditInSandbox } from "./luxor.ts";
import { luxorKeyConfigured, pickRoute, readBudgetMs, transportMode, type TransportMode } from "./mode.ts";
import { safeError } from "./safe.ts";
import { emptyFacts, scoreFacts } from "./score.ts";
import { finalizeReport, resolveLlm, type LlmConfig } from "./tailor.ts";
import type { AuditOptions, AuditReport } from "./types.ts";

export interface RunOptions extends AuditOptions {
  mode?: TransportMode;
  llm?: LlmConfig | null;
  tailorMs?: number;
}

export async function runAudit(rawUrl: string, options: RunOptions = {}): Promise<AuditReport> {
  const started = Date.now();
  const budgetMs = readBudgetMs(options.budgetMs);
  const deadline = started + budgetMs;
  const mode = options.mode ?? transportMode();
  const route = pickRoute(mode, luxorKeyConfigured());
  let report: AuditReport;
  if (route === "sandbox") {
    try {
      report = await auditInSandbox(rawUrl, { ...options, budgetMs: Math.max(1_000, budgetMs - tailorReserve(options)) });
    } catch (error) {
      const left = deadline - Date.now();
      const reason = `Luxor sandbox did not finish: ${safeError(error)}`;
      if (mode === "luxor" || left < 1_500) {
        const facts = emptyFacts(reason);
        report = {
          ok: true,
          partial: true,
          transport: "luxor",
          requestedUrl: rawUrl,
          finalUrl: rawUrl,
          ...scoreFacts(facts, rawUrl),
          notes: [reason],
          durationMs: Date.now() - started,
          model: "deterministic",
          facts,
        };
      } else {
        report = await auditUrl(rawUrl, { ...options, budgetMs: left - 200 });
        report.partial = true;
        report.transport = "direct";
        report.notes = [
          `Luxor sandbox failed (${safeError(error)}). Measured with direct fetch instead.`,
          ...report.notes,
        ];
      }
    }
  } else {
    report = await auditUrl(rawUrl, { ...options, budgetMs: Math.max(1_000, budgetMs - tailorReserve(options)) });
    report.transport = "direct";
  }
  report.durationMs = Date.now() - started;
  const tailorMs = Math.min(options.tailorMs ?? 2_500, Math.max(0, deadline - Date.now() - 100));
  if (tailorMs < 400) return report;
  return finalizeReport(report, { timeoutMs: tailorMs, llm: options.llm });
}

function tailorReserve(options: RunOptions): number {
  if (options.llm === null) return 0;
  if (options.llm) return 2_500;
  return resolveLlm() ? 2_500 : 0;
}

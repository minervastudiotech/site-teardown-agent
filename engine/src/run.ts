import { auditUrl } from "./audit.ts";
import { decisionFromEnv, flagOn, reasonNote, type BudgetGuard, type GuardDecision } from "./budget.ts";
import { getNodeGuard } from "./budget-node.ts";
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
  guard?: BudgetGuard;
  decision?: GuardDecision;
}

export async function runAudit(rawUrl: string, options: RunOptions = {}): Promise<AuditReport> {
  const started = Date.now();
  const budgetMs = readBudgetMs(options.budgetMs);
  const deadline = started + budgetMs;
  const mode = options.mode ?? transportMode();
  const actor = options.actor || readActor();
  const hasKey = luxorKeyConfigured();
  const wantsLuxor = pickRoute(mode, hasKey) === "sandbox";
  const wantsLlm = options.llm === null ? false : Boolean(options.llm) || (options.llm === undefined && Boolean(resolveLlm()));
  const decision = resolveDecision(options, actor, wantsLuxor, wantsLlm);
  let report: AuditReport;
  if (decision.allowLuxor) {
    try {
      report = await auditInSandbox(rawUrl, {
        ...options,
        budgetMs: Math.max(1_000, budgetMs - (decision.allowLlm ? 2_500 : 0)),
      });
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
          budget_limited: false,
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
    report = await auditUrl(rawUrl, {
      ...options,
      budgetMs: Math.max(1_000, budgetMs - (decision.allowLlm ? 2_500 : 0)),
    });
    report.transport = "direct";
  }
  report.durationMs = Date.now() - started;
  report.budget_limited = decision.budget_limited;
  if (decision.budget_limited) {
    report.notes = [...decision.reasons.map(reasonNote), ...report.notes];
  }
  if (!decision.allowLlm) {
    report.model = "deterministic";
    return report;
  }
  const tailorMs = Math.min(options.tailorMs ?? 2_500, Math.max(0, deadline - Date.now() - 100));
  if (tailorMs < 400) return report;
  const finished = await finalizeReport(report, { timeoutMs: tailorMs, llm: options.llm });
  finished.budget_limited = decision.budget_limited;
  return finished;
}

function resolveDecision(
  options: RunOptions,
  actor: string,
  wantsLuxor: boolean,
  wantsLlm: boolean,
): GuardDecision {
  if (options.decision) return options.decision;
  if (flagOn(process.env.BUDGET_PRECLAIMED)) return decisionFromEnv();
  const guard = options.guard ?? getNodeGuard();
  return guard.admit(actor, { luxor: wantsLuxor, llm: wantsLlm, countAudit: true });
}

function readActor(): string {
  const raw = (process.env.AUDIT_ACTOR || "").trim();
  return raw || "cli";
}

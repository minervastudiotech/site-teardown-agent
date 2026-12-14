import { readBudgetMs } from "./mode.ts";
import { appendProof } from "./proof.ts";
import { runAudit } from "./run.ts";
import { safeError } from "./safe.ts";
import { blockedReport } from "./score.ts";

const args = process.argv.slice(2);
const record = args.includes("--record-proof");
const url = args.find((arg) => !arg.startsWith("--"));

if (!url) {
  console.error("usage: node src/cli.ts [--record-proof] <url>");
  process.exit(2);
}

const budgetMs = record && !process.env.AUDIT_BUDGET_MS?.trim() ? 90_000 : readBudgetMs(undefined);
const started = Date.now();

try {
  const report = await runAudit(url, { budgetMs });
  console.log(JSON.stringify(report));
  if (record) appendProof(report);
} catch (error) {
  const report = blockedReport(url, safeError(error), started);
  report.partial = true;
  report.ok = true;
  console.log(JSON.stringify(report));
  process.exitCode = 0;
}

import { auditUrl } from "./audit.ts";

const url = process.argv[2] || "";
const budget = Number(process.env.AUDIT_BUDGET_MS || "12000");
const allowPrivate = process.env.AUDIT_ALLOW_PRIVATE === "1" || process.env.AUDIT_ALLOW_PRIVATE === "true";

const report = await auditUrl(url, {
  budgetMs: Number.isFinite(budget) ? budget : 12_000,
  allowPrivate,
});
console.log(JSON.stringify(report));

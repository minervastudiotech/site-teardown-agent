import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { AuditReport } from "./types.ts";

export function appendProof(report: AuditReport): void {
  if (report.transport !== "luxor" || !report.sandboxSessionId) {
    console.error(`No Luxor session id to record (transport=${report.transport}).`);
    return;
  }
  const proofPath = fileURLToPath(new URL("../../PROOF.md", import.meta.url));
  const note = report.partial ? "partial" : "ok";
  const row = `| ${new Date().toISOString()} | ${report.sandboxSessionId} | ${report.finalUrl} | ${report.durationMs} | luxor | ${note} |\n`;
  appendFileSync(proofPath, row);
  console.error(`Recorded sandbox session ${report.sandboxSessionId}`);
}

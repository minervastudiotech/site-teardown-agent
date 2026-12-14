import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { LuxorSandbox, stderrText, stdoutText } from "@luxorai/sandbox";

import { readBudgetMs } from "./mode.ts";
import { safeError, stage } from "./safe.ts";
import type { AuditOptions, AuditReport } from "./types.ts";

const GUEST_FILES = ["types.ts", "safe.ts", "mode.ts", "net.ts", "extract.ts", "score.ts", "audit.ts", "guest.ts"] as const;

/**
 * Runs the same audit module inside a Luxor sandbox.
 * The API key is read by the SDK from the environment and is never logged.
 */
export async function auditInSandbox(rawUrl: string, options: AuditOptions = {}): Promise<AuditReport> {
  const started = Date.now();
  const budgetMs = readBudgetMs(options.budgetMs);
  const sandbox = new LuxorSandbox();
  let sessionId = "";
  let opened = false;
  try {
    stage(options.onStage, "Opening a Luxor sandbox");
    const waitCap = budgetMs > 20_000 ? 60_000 : 7_000;
    const session = await sandbox.create({
      name: `teardown-${randomUUID().slice(0, 8)}`,
      cpuCores: 1,
      memoryMb: 512,
      allowOutbound: true,
      allowInbound: false,
      maxDurationMs: Math.min(120_000, Math.max(20_000, budgetMs + 10_000)),
      waitTimeoutMs: Math.max(1_000, Math.min(budgetMs - 1_500, waitCap)),
      tags: ["site-teardown"],
      metadata: { app: "site-teardown" },
    });
    opened = true;
    sessionId = session.id;
    try {
      await uploadGuest(session);
      const remaining = budgetMs - (Date.now() - started);
      if (remaining < 1_000) {
        throw new Error("sandbox became ready after the time budget was spent");
      }
      stage(options.onStage, "Running the audit inside the sandbox");
      const result = await session.exec("node", {
        args: ["--experimental-strip-types", "/home/tenki/teardown/guest.ts", rawUrl],
        cwd: "/home/tenki/teardown",
        timeoutMs: remaining,
        maxOutputBytes: 400_000,
        env: {
          AUDIT_BUDGET_MS: String(Math.max(1_000, remaining - 400)),
          AUDIT_TRANSPORT: "direct",
          ...(options.allowPrivate ? { AUDIT_ALLOW_PRIVATE: "1" } : {}),
        },
      });
      const parsed = parseReport(stdoutText(result));
      parsed.transport = "luxor";
      parsed.sandboxSessionId = sessionId;
      parsed.durationMs = Date.now() - started;
      parsed.notes = [...parsed.notes, `Measured inside Luxor sandbox ${sessionId}.`];
      if (result.exitCode !== 0) {
        parsed.partial = true;
        const err = safeError(new Error(stderrText(result) || `exit ${result.exitCode}`));
        parsed.notes.push(`Sandbox command exit ${result.exitCode}: ${err}`);
      }
      return parsed;
    } finally {
      try {
        await session.close();
      } catch {
        // Closing must not print the client, which serializes the API key.
      }
    }
  } catch (error) {
    if (opened && sessionId) {
      throw new Error(`Luxor sandbox ${sessionId} failed: ${safeError(error)}`);
    }
    throw new Error(`Luxor sandbox failed: ${safeError(error)}`);
  }
}

async function uploadGuest(session: { mkdir: (path: string) => Promise<void>; writeFile: (path: string, data: string) => Promise<void> }): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  await session.mkdir("/home/tenki/teardown");
  await session.writeFile("/home/tenki/teardown/package.json", '{"type":"module"}\n');
  await Promise.all(
    GUEST_FILES.map(async (name) => {
      const body = await readFile(join(here, name), "utf8");
      await session.writeFile(`/home/tenki/teardown/${name}`, body);
    }),
  );
}

function parseReport(stdout: string): AuditReport {
  const line = stdout
    .split(/\r?\n/)
    .map((item) => item.trim())
    .reverse()
    .find((item) => item.startsWith("{"));
  if (!line) throw new Error("sandbox audit returned no JSON");
  const parsed = JSON.parse(line) as AuditReport;
  if (typeof parsed.score !== "number" || !Array.isArray(parsed.fixes)) {
    throw new Error("sandbox audit JSON was incomplete");
  }
  return parsed;
}

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { createServer, type Server } from "node:http";

import {
  BudgetGuard,
  MemoryBudgetStore,
  loadGuardConfig,
  reasonNote,
  resetGuardForTests,
  type GuardConfig,
} from "../src/budget.ts";
import { FileBudgetStore, resetNodeGuardForTests } from "../src/budget-node.ts";
import { runAudit } from "../src/run.ts";

const baseConfig: GuardConfig = {
  maxLuxorRunsPerDay: 150,
  maxLlmCallsPerDay: 1000,
  maxAuditsPerUserPerHour: 10,
  maxLuxorSpendUsd: 15,
  luxorEstimateUsdPerRun: 0.1,
  killSwitch: false,
  persistence: "memory",
};

function guard(overrides: Partial<GuardConfig> = {}, now = () => Date.parse("2026-12-14T05:00:00.000Z")): BudgetGuard {
  return new BudgetGuard(new MemoryBudgetStore(now()), { ...baseConfig, ...overrides }, now);
}

describe("guard config", () => {
  it("uses the documented defaults and ignores junk", () => {
    const config = loadGuardConfig({
      MAX_LUXOR_RUNS_PER_DAY: "nope",
      MAX_LLM_CALLS_PER_DAY: "-3",
      KILL_SWITCH: "true",
      LUXOR_ESTIMATE_USD_PER_RUN: "0",
    });
    assert.equal(config.maxLuxorRunsPerDay, 150);
    assert.equal(config.maxLlmCallsPerDay, 1000);
    assert.equal(config.maxAuditsPerUserPerHour, 10);
    assert.equal(config.maxLuxorSpendUsd, 15);
    assert.equal(config.luxorEstimateUsdPerRun, 0.1);
    assert.equal(config.killSwitch, true);
  });
});

describe("caps", () => {
  it("stops Luxor after the daily run cap and still allows the model", () => {
    const limits = guard({ maxLuxorRunsPerDay: 1 });
    const first = limits.admit("ip:1", { luxor: true, llm: true });
    const second = limits.admit("ip:1", { luxor: true, llm: true });
    assert.equal(first.allowLuxor, true);
    assert.equal(first.budget_limited, false);
    assert.equal(second.allowLuxor, false);
    assert.equal(second.allowLlm, true);
    assert.deepEqual(second.reasons, ["luxor_daily_cap"]);
    assert.equal(second.budget_limited, true);
    assert.match(reasonNote("luxor_daily_cap"), /Direct fetch/);
  });

  it("stops Luxor when the estimated spend would pass the cap", () => {
    const limits = guard({ maxLuxorRunsPerDay: 100, maxLuxorSpendUsd: 0.15, luxorEstimateUsdPerRun: 0.1 });
    assert.equal(limits.admit("ip:1", { luxor: true, llm: false }).allowLuxor, true);
    const blocked = limits.admit("ip:2", { luxor: true, llm: false });
    assert.equal(blocked.allowLuxor, false);
    assert.deepEqual(blocked.reasons, ["luxor_spend_cap"]);
    assert.equal(limits.usage().estimatedLuxorSpendUsd, 0.1);
  });

  it("stops model calls after the daily cap", () => {
    const limits = guard({ maxLlmCallsPerDay: 1 });
    assert.equal(limits.admit("ip:1", { luxor: false, llm: true }).allowLlm, true);
    const blocked = limits.admit("ip:1", { luxor: false, llm: true });
    assert.equal(blocked.allowLlm, false);
    assert.deepEqual(blocked.reasons, ["llm_daily_cap"]);
  });

  it("caps audits per caller per hour and does not mix callers", () => {
    const limits = guard({ maxAuditsPerUserPerHour: 2 });
    assert.equal(limits.admit("agent:a", { luxor: true, llm: true }).budget_limited, false);
    assert.equal(limits.admit("agent:a", { luxor: true, llm: true }).budget_limited, false);
    const over = limits.admit("agent:a", { luxor: true, llm: true });
    assert.equal(over.allowLuxor, false);
    assert.equal(over.allowLlm, false);
    assert.deepEqual(over.reasons, ["audit_hourly_cap"]);
    const other = limits.admit("agent:b", { luxor: true, llm: true });
    assert.equal(other.allowLuxor, true);
    assert.equal(other.budget_limited, false);
  });

  it("does not count a non-audit model call toward the hourly audit cap", () => {
    const limits = guard({ maxAuditsPerUserPerHour: 1, maxLlmCallsPerDay: 5 });
    limits.admit("agent:a", { luxor: false, llm: true, countAudit: false });
    const audit = limits.admit("agent:a", { luxor: false, llm: true });
    assert.equal(audit.budget_limited, false);
    assert.equal(audit.allowLlm, true);
  });

  it("kill switch forces direct and deterministic", () => {
    const limits = guard({ killSwitch: true });
    const decision = limits.admit("ip:1", { luxor: true, llm: true });
    assert.equal(decision.allowLuxor, false);
    assert.equal(decision.allowLlm, false);
    assert.equal(decision.budget_limited, true);
    assert.deepEqual(decision.reasons, ["kill_switch"]);
    assert.equal(limits.usage().luxorRunsToday, 0);
    assert.equal(limits.usage().llmCallsToday, 0);
  });

  it("resets the daily counters on the next UTC day", () => {
    let now = Date.parse("2026-12-14T23:00:00.000Z");
    const limits = guard({ maxLuxorRunsPerDay: 1 }, () => now);
    assert.equal(limits.admit("ip:1", { luxor: true, llm: false }).allowLuxor, true);
    assert.equal(limits.admit("ip:1", { luxor: true, llm: false }).allowLuxor, false);
    now = Date.parse("2026-12-15T00:10:00.000Z");
    assert.equal(limits.admit("ip:1", { luxor: true, llm: false }).allowLuxor, true);
  });

  it("persists the tally in a JSON file", () => {
    const dir = mkdtempSync(join(tmpdir(), "teardown-budget-"));
    const path = join(dir, "state.json");
    const now = () => Date.parse("2026-12-14T05:00:00.000Z");
    const first = new BudgetGuard(new FileBudgetStore(path, now), { ...baseConfig, maxLlmCallsPerDay: 1 }, now);
    assert.equal(first.admit("cli", { luxor: false, llm: true }).allowLlm, true);
    const second = new BudgetGuard(new FileBudgetStore(path, now), { ...baseConfig, maxLlmCallsPerDay: 1 }, now);
    assert.equal(second.admit("cli", { luxor: false, llm: true }).allowLlm, false);
  });
});

describe("runAudit degrade", () => {
  it("serves a direct deterministic card when the kill switch is on", async () => {
    resetGuardForTests();
    resetNodeGuardForTests();
    const server = await listen();
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const limits = guard({ killSwitch: true });
    try {
      const report = await runAudit(`http://127.0.0.1:${address.port}/fixture`, {
        allowPrivate: true,
        budgetMs: 5_000,
        llm: null,
        guard: limits,
        actor: "test",
      });
      assert.equal(report.ok, true);
      assert.equal(report.transport, "direct");
      assert.equal(report.model, "deterministic");
      assert.equal(report.budget_limited, true);
      assert.match(report.notes.join(" "), /kill switch/i);
      assert.equal(report.fixes.length, 3);
    } finally {
      await close(server);
      resetGuardForTests();
      resetNodeGuardForTests();
    }
  });
});

function listen(): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.url === "/fixture") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><head><title>Fixture</title></head><body><p>Hi</p></body></html>");
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

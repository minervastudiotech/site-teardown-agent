import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import {
  BudgetGuard,
  MemoryBudgetStore,
  emptyBudgetState,
  loadGuardConfig,
  type BudgetState,
  type BudgetStore,
} from "./budget.ts";

/**
 * Node-only file tally. The Pages function must not import this module:
 * it uses node:fs, which the Worker bundle cannot run.
 */
export class FileBudgetStore implements BudgetStore {
  private readonly path: string;
  private readonly now: () => number;

  constructor(path: string, now: () => number = Date.now) {
    this.path = path;
    this.now = now;
  }

  load(): BudgetState {
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as BudgetState;
      if (parsed && parsed.v === 1 && typeof parsed.luxorRuns === "number" && parsed.hours) return parsed;
    } catch {
      // A missing file is a fresh day, not an error for the caller.
    }
    return emptyBudgetState(this.now());
  }

  save(state: BudgetState): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(state));
    renameSync(tmp, this.path);
  }
}

let singleton: BudgetGuard | undefined;

export function getNodeGuard(env: Record<string, string | undefined> = process.env): BudgetGuard {
  if (!singleton) {
    const config = loadGuardConfig(env);
    const path = (env.BUDGET_STATE_PATH || "").trim();
    const store = path ? new FileBudgetStore(path) : new MemoryBudgetStore();
    singleton = new BudgetGuard(store, config);
  }
  return singleton;
}

export function resetNodeGuardForTests(): void {
  singleton = undefined;
}

/**
 * Spend and abuse guard.
 *
 * Counters live in memory for this process. If BUDGET_STATE_PATH is set, the
 * same JSON file is read and written on each decision so separate CLI
 * processes share one tally. That file is not a database: two writers at the
 * same moment can overwrite each other. The Pages isolate does not set the
 * path, so its counters reset when the isolate dies.
 *
 * LUXOR_ESTIMATE_USD_PER_RUN (default 0.10) is a guard ceiling, not a Luxor
 * invoice. 150 runs at $0.10 is the default $15 cap. Session cost from the
 * API is not read here.
 */

export const DEFAULT_MAX_LUXOR_RUNS_PER_DAY = 150;
export const DEFAULT_MAX_LLM_CALLS_PER_DAY = 1000;
export const DEFAULT_MAX_AUDITS_PER_USER_PER_HOUR = 10;
export const DEFAULT_MAX_LUXOR_SPEND_USD = 15;
export const DEFAULT_LUXOR_ESTIMATE_USD_PER_RUN = 0.1;

export type GuardReason =
  | "kill_switch"
  | "luxor_daily_cap"
  | "luxor_spend_cap"
  | "llm_daily_cap"
  | "audit_hourly_cap";

export interface GuardConfig {
  maxLuxorRunsPerDay: number;
  maxLlmCallsPerDay: number;
  maxAuditsPerUserPerHour: number;
  maxLuxorSpendUsd: number;
  luxorEstimateUsdPerRun: number;
  killSwitch: boolean;
  persistence: "memory" | "file";
}

export interface GuardDecision {
  allowLuxor: boolean;
  allowLlm: boolean;
  budget_limited: boolean;
  reasons: GuardReason[];
}

export interface BudgetState {
  v: 1;
  day: string;
  luxorRuns: number;
  llmCalls: number;
  hours: Record<string, Record<string, number>>;
}

export interface BudgetStore {
  load(): BudgetState;
  save(state: BudgetState): void;
}

type EnvLike = object;

function readKey(env: EnvLike, key: string): string | undefined {
  const value = (env as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function runtimeEnv(): EnvLike {
  if (typeof process === "undefined" || !process.env) return {};
  return process.env;
}

function clean(value: string | undefined): string {
  return (value || "").trim();
}

function intEnv(env: EnvLike, name: string, fallback: number, max: number): number {
  const raw = clean(readKey(env, name));
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(max, Math.floor(parsed));
}

function moneyEnv(env: EnvLike, name: string, fallback: number): number {
  const raw = clean(readKey(env, name));
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(1_000_000, parsed);
}

export function flagOn(value: string | undefined): boolean {
  const raw = clean(value).toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export function loadGuardConfig(env: EnvLike = runtimeEnv()): GuardConfig {
  const estimate = moneyEnv(env, "LUXOR_ESTIMATE_USD_PER_RUN", DEFAULT_LUXOR_ESTIMATE_USD_PER_RUN);
  return {
    maxLuxorRunsPerDay: intEnv(env, "MAX_LUXOR_RUNS_PER_DAY", DEFAULT_MAX_LUXOR_RUNS_PER_DAY, 100_000),
    maxLlmCallsPerDay: intEnv(env, "MAX_LLM_CALLS_PER_DAY", DEFAULT_MAX_LLM_CALLS_PER_DAY, 1_000_000),
    maxAuditsPerUserPerHour: intEnv(env, "MAX_AUDITS_PER_USER_PER_HOUR", DEFAULT_MAX_AUDITS_PER_USER_PER_HOUR, 100_000),
    maxLuxorSpendUsd: moneyEnv(env, "MAX_LUXOR_SPEND_USD", DEFAULT_MAX_LUXOR_SPEND_USD),
    luxorEstimateUsdPerRun: estimate > 0 ? estimate : DEFAULT_LUXOR_ESTIMATE_USD_PER_RUN,
    killSwitch: flagOn(readKey(env, "KILL_SWITCH")),
    persistence: clean(readKey(env, "BUDGET_STATE_PATH")) ? "file" : "memory",
  };
}

export function publicGuardConfig(env: EnvLike = runtimeEnv()): GuardConfig {
  return loadGuardConfig(env);
}

export function reasonNote(reason: GuardReason): string {
  switch (reason) {
    case "kill_switch":
      return "Spend guard: kill switch is on. Direct fetch, deterministic verdict.";
    case "luxor_daily_cap":
      return "Spend guard: daily Luxor run cap reached. Direct fetch.";
    case "luxor_spend_cap":
      return "Spend guard: estimated Luxor spend cap reached. Direct fetch.";
    case "llm_daily_cap":
      return "Spend guard: daily model-call cap reached. Deterministic verdict.";
    case "audit_hourly_cap":
      return "Spend guard: hourly audit cap for this caller. Direct fetch, deterministic verdict.";
    default: {
      const unexpected: never = reason;
      return unexpected;
    }
  }
}

export function emptyBudgetState(now: number): BudgetState {
  return { v: 1, day: utcDay(now), luxorRuns: 0, llmCalls: 0, hours: {} };
}

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function utcHour(now: number): string {
  return new Date(now).toISOString().slice(0, 13);
}

function cents(usd: number): number {
  return Math.round(usd * 100);
}

export class MemoryBudgetStore implements BudgetStore {
  private state: BudgetState;

  constructor(now = Date.now()) {
    this.state = emptyBudgetState(now);
  }

  load(): BudgetState {
    return structuredClone(this.state);
  }

  save(state: BudgetState): void {
    this.state = structuredClone(state);
  }
}

export class BudgetGuard {
  private readonly store: BudgetStore;
  private readonly config: GuardConfig;
  private readonly now: () => number;

  constructor(store: BudgetStore, config: GuardConfig, now: () => number = Date.now) {
    this.store = store;
    this.config = config;
    this.now = now;
  }

  get configSnapshot(): GuardConfig {
    return { ...this.config };
  }

  usage(): { luxorRunsToday: number; llmCallsToday: number; estimatedLuxorSpendUsd: number } {
    const state = this.fresh(this.store.load());
    const spend = (state.luxorRuns * cents(this.config.luxorEstimateUsdPerRun)) / 100;
    return {
      luxorRunsToday: state.luxorRuns,
      llmCallsToday: state.llmCalls,
      estimatedLuxorSpendUsd: Math.round(spend * 100) / 100,
    };
  }

  admit(actor: string, wants: { luxor: boolean; llm: boolean; countAudit?: boolean }): GuardDecision {
    const state = this.fresh(this.store.load());
    const key = actor.trim().slice(0, 200) || "anonymous";
    const hour = utcHour(this.now());
    const hourCounts = state.hours[hour] ?? {};
    const used = hourCounts[key] ?? 0;
    const countAudit = wants.countAudit !== false;
    const reasons: GuardReason[] = [];
    let allowLuxor = wants.luxor;
    let allowLlm = wants.llm;

    if (this.config.killSwitch) {
      allowLuxor = false;
      allowLlm = false;
      reasons.push("kill_switch");
    }
    if (countAudit && used >= this.config.maxAuditsPerUserPerHour) {
      allowLuxor = false;
      allowLlm = false;
      reasons.push("audit_hourly_cap");
    }
    if (allowLuxor) {
      if (state.luxorRuns >= this.config.maxLuxorRunsPerDay) {
        allowLuxor = false;
        reasons.push("luxor_daily_cap");
      } else if (
        (state.luxorRuns + 1) * cents(this.config.luxorEstimateUsdPerRun) >
        cents(this.config.maxLuxorSpendUsd)
      ) {
        allowLuxor = false;
        reasons.push("luxor_spend_cap");
      }
    }
    if (allowLlm && state.llmCalls >= this.config.maxLlmCallsPerDay) {
      allowLlm = false;
      reasons.push("llm_daily_cap");
    }

    if (countAudit) {
      hourCounts[key] = used + 1;
      state.hours[hour] = hourCounts;
    }
    if (allowLuxor) state.luxorRuns += 1;
    if (allowLlm) state.llmCalls += 1;
    this.store.save(state);

    return {
      allowLuxor,
      allowLlm,
      budget_limited: reasons.length > 0,
      reasons,
    };
  }

  private fresh(state: BudgetState): BudgetState {
    const day = utcDay(this.now());
    const hour = utcHour(this.now());
    if (state.day !== day) {
      return { v: 1, day, luxorRuns: 0, llmCalls: 0, hours: {} };
    }
    const hours: Record<string, Record<string, number>> = {};
    if (state.hours[hour]) hours[hour] = state.hours[hour];
    return { ...state, hours };
  }
}

let singleton: BudgetGuard | undefined;

export function getGuard(env: EnvLike = runtimeEnv()): BudgetGuard {
  if (!singleton) {
    const config = loadGuardConfig(env);
    // This module has no filesystem. A state path is honored only by budget-node.ts.
    config.persistence = "memory";
    singleton = new BudgetGuard(new MemoryBudgetStore(), config);
  }
  return singleton;
}

export function resetGuardForTests(): void {
  singleton = undefined;
}

export function decisionFromEnv(env: EnvLike = runtimeEnv()): GuardDecision {
  const reasons = clean(readKey(env, "BUDGET_REASONS"))
    .split(",")
    .map((item) => item.trim())
    .filter(isGuardReason);
  return {
    allowLuxor: flagOn(readKey(env, "AUDIT_ALLOW_LUXOR")),
    allowLlm: flagOn(readKey(env, "AUDIT_ALLOW_LLM")),
    budget_limited: flagOn(readKey(env, "BUDGET_LIMITED")) || reasons.length > 0,
    reasons,
  };
}

function isGuardReason(value: string): value is GuardReason {
  switch (value) {
    case "kill_switch":
    case "luxor_daily_cap":
    case "luxor_spend_cap":
    case "llm_daily_cap":
    case "audit_hourly_cap":
      return true;
    default:
      return false;
  }
}

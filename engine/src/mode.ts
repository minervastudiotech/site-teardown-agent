export type TransportMode = "auto" | "direct" | "luxor";

type EnvLike = object;

function runtimeEnv(): EnvLike {
  if (typeof process === "undefined" || !process.env) return {};
  return process.env;
}

function readKey(env: EnvLike, key: string): string | undefined {
  const value = (env as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function clean(value: string | undefined): string {
  return (value || "").trim();
}

export function transportMode(env: EnvLike = runtimeEnv()): TransportMode {
  const raw = clean(readKey(env, "AUDIT_TRANSPORT")).toLowerCase();
  if (raw === "direct" || raw === "luxor" || raw === "auto") return raw;
  return "auto";
}

export function luxorKeyConfigured(env: EnvLike = runtimeEnv()): boolean {
  const key = clean(readKey(env, "LUXOR_API_KEY")) || clean(readKey(env, "LUXOR_AUTH_TOKEN"));
  return key.startsWith("lx_") || key.startsWith("tk_");
}

export function pickRoute(mode: TransportMode, hasKey: boolean): "sandbox" | "direct" {
  switch (mode) {
    case "direct":
      return "direct";
    case "luxor":
      return "sandbox";
    case "auto":
      return hasKey ? "sandbox" : "direct";
    default: {
      const unexpected: never = mode;
      return unexpected;
    }
  }
}

export function readBudgetMs(explicit: number | undefined, env: EnvLike = runtimeEnv()): number {
  if (explicit !== undefined && Number.isFinite(explicit)) {
    return clampBudget(explicit);
  }
  const raw = clean(readKey(env, "AUDIT_BUDGET_MS"));
  if (raw) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return clampBudget(parsed);
  }
  return 12_000;
}

function clampBudget(value: number): number {
  return Math.max(1_000, Math.min(120_000, Math.round(value)));
}

export function envFlag(name: string, env: EnvLike = runtimeEnv()): boolean {
  const raw = clean(readKey(env, name)).toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

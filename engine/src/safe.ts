export function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "unexpected error";
  return message
    .replace(/\b(?:lx|tk)_[A-Za-z0-9_-]{4,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function stage(onStage: ((label: string) => void) | undefined, label: string): void {
  try {
    onStage?.(label);
  } catch {
    // Progress labels are best-effort and must not fail the audit.
  }
}

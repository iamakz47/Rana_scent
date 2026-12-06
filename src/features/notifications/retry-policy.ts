import type { Failure } from "./resend";

// When to try a failed email again. Exponential back-off with jitter, so a
// Resend outage is retried patiently without every message hammering the API
// at the same moment. The database separately enforces the attempt limit,
// the overall deadline and the 23-hour idempotency safety window.
//
// Transient (network, timeout, 5xx), attempt n = 1, 2, 3 ...:
//   30 s · 2^(n-1), capped at 2 hours, randomised to 50–100 % ("equal jitter").
//   With the default 12 attempts this covers roughly 8 hours of outage.
// Rate limited: the provider's Retry-After (plus up to 1 s of jitter).
// Daily quota: just after midnight UTC, when Resend resets it.
// Monthly quota: every 6 hours, until the plan is upgraded or the deadline.
// Configuration (key, domain): 10 min · 2^(n-1), capped at 4 hours, so a fix
//   made by the owner is picked up without hammering a broken setup.
// Recipient / permanent / ambiguous conflict: never automatically.

export const TRANSIENT_BASE_MS = 30_000;
export const TRANSIENT_CAP_MS = 2 * 3600_000;
export const CONFIG_BASE_MS = 10 * 60_000;
export const CONFIG_CAP_MS = 4 * 3600_000;

export function retryable(failure: Failure): boolean {
  return ["transient", "rate_limited", "quota", "config"].includes(failure.category);
}

function equalJitter(ms: number, random: () => number): number {
  return Math.round(ms / 2 + random() * (ms / 2));
}

export function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
}

// Delay in ms before the next attempt, or null when it must not be retried
// automatically. `attempt` is the attempt that just failed (1-based).
export function retryDelayMs(failure: Failure, attempt: number, now = Date.now(), random: () => number = Math.random): number | null {
  if (!retryable(failure)) return null;
  const n = Math.max(1, Math.floor(attempt));
  switch (failure.category) {
    case "rate_limited":
      return Math.max(1_000, failure.retryAfterMs ?? 2_000) + Math.round(random() * 1_000);
    case "quota":
      if (failure.code === "daily_quota_exceeded") return nextUtcMidnight(now) - now + 60_000 + Math.round(random() * 5 * 60_000);
      return equalJitter(6 * 3600_000, random);
    case "config":
      return equalJitter(Math.min(CONFIG_CAP_MS, CONFIG_BASE_MS * 2 ** (n - 1)), random);
    default: {
      const backoff = equalJitter(Math.min(TRANSIENT_CAP_MS, TRANSIENT_BASE_MS * 2 ** (n - 1)), random);
      return Math.max(backoff, failure.retryAfterMs ?? 0);
    }
  }
}

import { describe, expect, it } from "vitest";
import type { Failure } from "./resend";
import { CONFIG_CAP_MS, nextUtcMidnight, retryDelayMs, TRANSIENT_BASE_MS, TRANSIENT_CAP_MS } from "./retry-policy";

const f = (category: Failure["category"], code = "x", retryAfterMs: number | null = null): Failure => ({
  category,
  code,
  httpStatus: null,
  ambiguous: false,
  retryAfterMs,
  message: "",
});
const now = Date.parse("2026-12-05T21:30:00Z");

describe("retry policy", () => {
  it("backs off exponentially with jitter for transient errors, capped", () => {
    for (const random of [0, 0.5, 0.999]) {
      for (let attempt = 1; attempt <= 15; attempt++) {
        const full = Math.min(TRANSIENT_CAP_MS, TRANSIENT_BASE_MS * 2 ** (attempt - 1));
        const delay = retryDelayMs(f("transient"), attempt, now, () => random)!;
        expect(delay).toBeGreaterThanOrEqual(full / 2);
        expect(delay).toBeLessThanOrEqual(full);
      }
    }
    expect(retryDelayMs(f("transient"), 1, now, () => 0)).toBe(15_000);
  });

  it("respects Retry-After", () => {
    expect(retryDelayMs(f("transient", "server_error", 600_000), 1, now, () => 0)).toBe(600_000);
    const delay = retryDelayMs(f("rate_limited", "rate_limited", 4_000), 1, now, () => 0.5)!;
    expect(delay).toBe(4_500);
  });

  it("waits for the quota reset", () => {
    const daily = retryDelayMs(f("quota", "daily_quota_exceeded"), 1, now, () => 0)!;
    expect(now + daily).toBe(nextUtcMidnight(now) + 60_000);
    const monthly = retryDelayMs(f("quota", "monthly_quota_exceeded"), 1, now, () => 1)!;
    expect(monthly).toBe(6 * 3600_000);
  });

  it("retries configuration errors slowly and never more often than every 5 minutes", () => {
    expect(retryDelayMs(f("config"), 1, now, () => 0)).toBe(5 * 60_000);
    expect(retryDelayMs(f("config"), 20, now, () => 1)).toBe(CONFIG_CAP_MS);
  });

  it("never retries recipient, permanent or ambiguous conflicts automatically", () => {
    expect(retryDelayMs(f("recipient"), 1, now)).toBeNull();
    expect(retryDelayMs(f("permanent"), 1, now)).toBeNull();
    expect(retryDelayMs(f("ambiguous"), 1, now)).toBeNull();
  });
});

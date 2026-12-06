import { describe, expect, it } from "vitest";
import { evaluateEmailHealth, type HealthFacts } from "./health";

const now = Date.parse("2026-12-05T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const healthRow = {
  id: 1,
  scheduler_tick_at: ago(1),
  worker_run_at: ago(1),
  provider_mode: "resend",
  last_accepted_at: ago(30),
  last_delivered_at: ago(29),
  last_webhook_at: ago(29),
  last_error_at: null,
  last_error_category: "",
  last_error_code: "",
  last_error_message: "",
  config_error_since: null,
  quota_daily_used: null,
  quota_monthly_used: null,
  quota_seen_at: null,
  updated_at: ago(1),
} as unknown as NonNullable<HealthFacts["health"]>;

const base: HealthFacts = {
  mode: "resend",
  production: true,
  webhookConfigured: true,
  recipients: 1,
  orderNotificationsEnabled: true,
  health: healthRow,
  failed: 0,
  recipientProblems: 0,
  oldestDueAt: null,
  awaitingConfirmation: 0,
};

describe("email health", () => {
  it("is ok when everything works", () => {
    expect(evaluateEmailHealth(base, now)).toEqual({ level: "ok", issues: [] });
  });

  it("reports missing configuration and recipients as errors", () => {
    const r = evaluateEmailHealth({ ...base, mode: "missing", recipients: 0 }, now);
    expect(r.level).toBe("error");
    expect(r.issues).toEqual(expect.arrayContaining(["not_configured", "no_recipient"]));
  });

  it("reports a current configuration or quota error until a later success", () => {
    const config = { ...healthRow, last_error_at: ago(5), last_error_category: "config", config_error_since: ago(5) };
    expect(evaluateEmailHealth({ ...base, health: config }, now).issues).toContain("config_error");
    const quota = { ...healthRow, last_error_at: ago(5), last_error_category: "quota", last_accepted_at: ago(60) };
    expect(evaluateEmailHealth({ ...base, health: quota }, now).issues).toContain("quota");
    const recovered = { ...healthRow, last_error_at: ago(60), last_error_category: "transient", last_accepted_at: ago(5) };
    expect(evaluateEmailHealth({ ...base, health: recovered }, now).issues).not.toContain("outage");
  });

  it("warns when the scheduler stopped, work is stuck or the webhook is missing", () => {
    const r = evaluateEmailHealth({ ...base, health: { ...healthRow, scheduler_tick_at: ago(30) }, oldestDueAt: ago(20), webhookConfigured: false }, now);
    expect(r.issues).toEqual(expect.arrayContaining(["scheduler_down", "stuck", "webhook_missing"]));
    expect(r.level).toBe("warning");
  });

  it("flags failed and bounced notifications", () => {
    expect(evaluateEmailHealth({ ...base, failed: 2 }, now).level).toBe("error");
    expect(evaluateEmailHealth({ ...base, recipientProblems: 1 }, now).issues).toContain("recipient_problem");
  });

  it("flags test mode only in production", () => {
    expect(evaluateEmailHealth({ ...base, mode: "test", production: false, webhookConfigured: false }, now).issues).toEqual([]);
    expect(evaluateEmailHealth({ ...base, mode: "test", production: true }, now).issues).toContain("test_mode");
  });
});

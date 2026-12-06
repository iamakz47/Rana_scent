import { describe, expect, it } from "vitest";
import { emailConfig, transportFor, webhookSecret } from "./transport";

describe("email configuration", () => {
  it("uses Resend when the key and a valid sender are set", () => {
    expect(emailConfig({ RESEND_API_KEY: "re_x", EMAIL_FROM: "Rana Scent <orders@ranascent.com>" })).toMatchObject({ mode: "resend" });
    expect(emailConfig({ RESEND_API_KEY: "re_x", RESEND_FROM_EMAIL: "orders@ranascent.com" })).toMatchObject({ mode: "resend", from: "orders@ranascent.com" });
  });

  it("reports missing configuration in production instead of silently not sending", () => {
    expect(emailConfig({ VERCEL_ENV: "production" })).toEqual({ mode: "missing", missing: ["RESEND_API_KEY", "EMAIL_FROM"] });
    expect(emailConfig({ VERCEL_ENV: "production", RESEND_API_KEY: "re_x", EMAIL_FROM: "not an address" })).toEqual({ mode: "missing", missing: ["EMAIL_FROM"] });
    expect(emailConfig({ VERCEL_ENV: "production", EMAIL_PROVIDER: "test" })).toMatchObject({ mode: "missing" });
  });

  it("records without sending outside production when not configured", () => {
    expect(emailConfig({})).toEqual({ mode: "test" });
    expect(emailConfig({ EMAIL_PROVIDER: "test", RESEND_API_KEY: "re_x", EMAIL_FROM: "a@b.co" })).toEqual({ mode: "test" });
  });

  it("missing configuration fails as a retryable configuration error", async () => {
    const t = transportFor("owner@example.com", { VERCEL_ENV: "production" })!;
    const outcome = await t.send({ to: "owner@example.com", subject: "s", html: "h", text: "t", idempotencyKey: "k" });
    expect(!outcome.ok && outcome.failure).toMatchObject({ category: "config", code: "not_configured", ambiguous: false });
  });

  it("previews only email allow-listed addresses", () => {
    const env = { VERCEL_ENV: "preview", RESEND_API_KEY: "re_x", EMAIL_FROM: "a@b.co", EMAIL_TEST_ALLOWLIST: "qa@b.co" };
    expect(transportFor("customer@gmail.com", env)).toBeNull();
    expect(transportFor("qa@b.co", env)?.name).toBe("resend");
  });

  it("accepts only whsec_ webhook secrets", () => {
    expect(webhookSecret({ RESEND_WEBHOOK_SECRET: "whsec_abc" })).toBe("whsec_abc");
    expect(webhookSecret({ RESEND_WEBHOOK_SECRET: "abc" })).toBeUndefined();
  });
});

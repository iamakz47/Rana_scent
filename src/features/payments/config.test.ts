import { afterEach, describe, expect, it, vi } from "vitest";
import { getDeemaConfig, getPaymentsConfig, MAAKPAY_SANDBOX_BASE, providerStatus } from "./config";

afterEach(() => vi.unstubAllEnvs());

describe("payments config", () => {
  it("is disabled until configured", () => {
    vi.stubEnv("PAYMENTS_PROVIDER", "");
    expect(getPaymentsConfig()).toEqual({ kind: "disabled", reason: "not_configured" });
  });

  it("accepts test keys and refuses live keys unless explicitly enabled", () => {
    vi.stubEnv("PAYMENTS_PROVIDER", "tap");
    vi.stubEnv("TAP_SECRET_KEY", "sk_test_abc");
    expect(getPaymentsConfig()).toMatchObject({ kind: "tap", live: false, sourceId: "src_all" });
    vi.stubEnv("TAP_SECRET_KEY", "sk_live_abc");
    expect(getPaymentsConfig()).toEqual({ kind: "disabled", reason: "live_key_not_enabled" });
    vi.stubEnv("TAP_LIVE_ENABLED", "true");
    expect(getPaymentsConfig()).toMatchObject({ kind: "tap", live: true });
    vi.stubEnv("TAP_SECRET_KEY", "pk_test_public");
    expect(getPaymentsConfig()).toEqual({ kind: "disabled", reason: "invalid_key" });
  });

  it("never allows the test provider on the production deployment", () => {
    vi.stubEnv("PAYMENTS_PROVIDER", "mock");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(getPaymentsConfig()).toEqual({ kind: "mock" });
    vi.stubEnv("VERCEL_ENV", "production");
    expect(getPaymentsConfig()).toEqual({ kind: "disabled", reason: "mock_in_production" });
  });
});

describe("MaakPay and deema config", () => {
  it("defaults MaakPay to the documented sandbox", () => {
    vi.stubEnv("PAYMENTS_PROVIDER", "maakpay");
    vi.stubEnv("MAAKPAY_CLIENT_ID", "");
    vi.stubEnv("MAAKPAY_ACCESS_TOKEN", "");
    expect(getPaymentsConfig()).toEqual({ kind: "disabled", reason: "not_configured" });
    vi.stubEnv("MAAKPAY_CLIENT_ID", "cid");
    vi.stubEnv("MAAKPAY_CLIENT_SECRET", "csecret");
    expect(getPaymentsConfig()).toMatchObject({ kind: "maakpay", live: false, apiBase: MAAKPAY_SANDBOX_BASE, endpoint: "general-link" });
  });

  it("accepts a dashboard web access token instead of client-id / client-secret", () => {
    vi.stubEnv("PAYMENTS_PROVIDER", "maakpay");
    vi.stubEnv("MAAKPAY_CLIENT_ID", "");
    vi.stubEnv("MAAKPAY_CLIENT_SECRET", "");
    vi.stubEnv("MAAKPAY_ACCESS_TOKEN", "  web-token  ");
    expect(getPaymentsConfig()).toMatchObject({ kind: "maakpay", live: false, credentials: { accessToken: "web-token" } });
    // A half-configured pair does not count; the token is used.
    vi.stubEnv("MAAKPAY_CLIENT_ID", "cid");
    expect(getPaymentsConfig()).toMatchObject({ credentials: { accessToken: "web-token" } });
    // A complete pair wins (short-lived tokens).
    vi.stubEnv("MAAKPAY_CLIENT_SECRET", "csecret");
    expect(getPaymentsConfig()).toMatchObject({ credentials: { clientId: "cid", clientSecret: "csecret" } });
    // The token does not bypass the production locks.
    vi.stubEnv("MAAKPAY_CLIENT_ID", "");
    vi.stubEnv("MAAKPAY_ENV", "production");
    expect(getPaymentsConfig()).toEqual({ kind: "disabled", reason: "live_key_not_enabled" });
    vi.stubEnv("MAAKPAY_LIVE_ENABLED", "true");
    expect(getPaymentsConfig()).toEqual({ kind: "disabled", reason: "production_base_missing" });
  });

  it("requires explicit authorisation and a confirmed URL for MaakPay production", () => {
    vi.stubEnv("PAYMENTS_PROVIDER", "maakpay");
    vi.stubEnv("MAAKPAY_CLIENT_ID", "cid");
    vi.stubEnv("MAAKPAY_CLIENT_SECRET", "csecret");
    vi.stubEnv("MAAKPAY_ENV", "production");
    expect(getPaymentsConfig()).toEqual({ kind: "disabled", reason: "live_key_not_enabled" });
    vi.stubEnv("MAAKPAY_LIVE_ENABLED", "true");
    expect(getPaymentsConfig()).toEqual({ kind: "disabled", reason: "production_base_missing" });
    vi.stubEnv("MAAKPAY_API_BASE", "https://api.example-confirmed.com/v3");
    expect(getPaymentsConfig()).toMatchObject({ kind: "maakpay", live: true });
  });

  it("configures deema independently, sandbox by default", () => {
    vi.stubEnv("DEEMA_API_KEY", "");
    expect(getDeemaConfig()).toEqual({ kind: "disabled", reason: "not_configured" });
    vi.stubEnv("DEEMA_API_KEY", "k");
    expect(getDeemaConfig()).toMatchObject({ kind: "deema", live: false, apiBase: "https://sandbox-api.deema.me" });
    vi.stubEnv("DEEMA_ENV", "production");
    expect(getDeemaConfig()).toEqual({ kind: "disabled", reason: "live_key_not_enabled" });
    vi.stubEnv("DEEMA_LIVE_ENABLED", "true");
    expect(getDeemaConfig()).toMatchObject({ kind: "deema", live: true, apiBase: "https://api.deema.me" });
  });

  it("summarises status without secrets", () => {
    expect(providerStatus({ kind: "disabled", reason: "not_configured" })).toEqual({ status: "not_configured" });
    expect(providerStatus({ kind: "maakpay", live: false })).toEqual({ status: "sandbox" });
    expect(providerStatus({ kind: "disabled", reason: "production_base_missing" })).toEqual({ status: "blocked", reason: "production_base_missing" });
  });
});

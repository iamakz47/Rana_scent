import { describe, expect, it } from "vitest";
import { classifyResendError, parseRetryAfter, sanitizeError, sendViaResend, type SendInput } from "./resend";

const input: SendInput = {
  to: "owner@example.com",
  subject: "New order",
  html: "<p>Hi</p>",
  text: "Hi",
  idempotencyKey: "rana-scent/00000000-0000-4000-8000-000000000001/1",
  tags: { outbox_id: "00000000-0000-4000-8000-000000000001", kind: "owner_new_order", "bad tag!": "x" },
};

function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const send = (impl: typeof fetch, timeoutMs?: number) => sendViaResend({ apiKey: "re_test_key_123456789", from: "Rana Scent <orders@example.com>", fetchImpl: impl, timeoutMs }, input);

describe("sendViaResend", () => {
  it("sends with the idempotency key, plain text and valid tags only", async () => {
    const { impl, calls } = fakeFetch(200, { id: "email_123" }, { "x-resend-daily-quota": "4", "x-resend-monthly-quota": "120" });
    const outcome = await send(impl);
    expect(outcome).toMatchObject({ ok: true, messageId: "email_123", quota: { daily: 4, monthly: 120 } });
    const headers = calls[0].init.headers as Record<string, string>;
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    expect(headers["Idempotency-Key"]).toBe(input.idempotencyKey);
    expect(headers.Authorization).toBe("Bearer re_test_key_123456789");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({ to: ["owner@example.com"], text: "Hi", html: "<p>Hi</p>" });
    expect(body.tags).toEqual([
      { name: "outbox_id", value: "00000000-0000-4000-8000-000000000001" },
      { name: "kind", value: "owner_new_order" },
    ]);
  });

  it("treats a 2xx without an id as ambiguous", async () => {
    const outcome = await send(fakeFetch(200, {}).impl);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.failure).toMatchObject({ code: "malformed_response", ambiguous: true });
  });

  it("treats network errors and timeouts as ambiguous transient failures", async () => {
    const network = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const a = await send(network);
    expect(!a.ok && a.failure).toMatchObject({ category: "transient", code: "network_error", ambiguous: true });

    const hang = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as unknown as typeof fetch;
    const b = await send(hang, 20);
    expect(!b.ok && b.failure).toMatchObject({ category: "transient", code: "timeout", ambiguous: true });
  });

  it.each([
    [429, { name: "rate_limit_exceeded", message: "Too many requests" }, { "retry-after": "2" }, { category: "rate_limited", code: "rate_limited", retryAfterMs: 2000 }],
    [429, { name: "daily_quota_exceeded", message: "quota" }, {}, { category: "quota", code: "daily_quota_exceeded" }],
    [429, { name: "monthly_quota_exceeded", message: "quota" }, {}, { category: "quota", code: "monthly_quota_exceeded" }],
    [500, { name: "internal_server_error", message: "boom" }, {}, { category: "transient", code: "server_error", ambiguous: true }],
    [503, { name: "application_error", message: "down" }, {}, { category: "transient", code: "service_unavailable", ambiguous: true }],
    [401, { name: "missing_api_key", message: "Missing API key" }, {}, { category: "config", code: "missing_api_key" }],
    [403, { name: "invalid_api_key", message: "API key is invalid" }, {}, { category: "config", code: "invalid_api_key" }],
    [403, { name: "restricted_api_key", message: "This API key is restricted to only send emails" }, {}, { category: "config", code: "restricted_api_key" }],
    [403, { name: "validation_error", message: "The example.com domain is not verified. Please, add and verify your domain." }, {}, { category: "config", code: "domain_not_verified" }],
    [403, { name: "validation_error", message: "You can only send testing emails to your own email address" }, {}, { category: "config", code: "domain_not_verified" }],
    [422, { name: "invalid_from_address", message: "Invalid `from` field" }, {}, { category: "config", code: "invalid_from_address" }],
    [422, { name: "validation_error", message: "Invalid `to` field. The email address needs to follow the format" }, {}, { category: "recipient", code: "invalid_recipient" }],
    [409, { name: "concurrent_idempotent_requests", message: "in progress" }, {}, { category: "transient", code: "idempotency_in_progress", ambiguous: true }],
    [409, { name: "invalid_idempotent_request", message: "different payload" }, {}, { category: "ambiguous", code: "idempotency_conflict", ambiguous: true }],
  ])("classifies HTTP %i %o", async (status, body, headers, expected) => {
    const outcome = await send(fakeFetch(status, body, headers).impl);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.failure).toMatchObject({ httpStatus: status, ambiguous: false, ...expected });
  });
});

describe("helpers", () => {
  it("parses Retry-After seconds and dates", () => {
    expect(parseRetryAfter(new Headers({ "retry-after": "3" }))).toBe(3000);
    const now = Date.parse("2026-12-05T10:00:00Z");
    expect(parseRetryAfter(new Headers({ "retry-after": "Sat, 05 Dec 2026 10:00:30 GMT" }), now)).toBe(30_000);
    expect(parseRetryAfter(new Headers())).toBeNull();
    expect(parseRetryAfter(new Headers({ "retry-after": "999999999" }))).toBe(24 * 3600_000);
  });

  it("removes keys, secrets and addresses from error text", () => {
    const clean = sanitizeError("key re_abcdefghijkl1234 secret whsec_abcdefghij== Bearer xyz to someone@example.com failed");
    expect(clean).not.toMatch(/re_abcdefgh|whsec_abcdefghij|xyz|someone@example\.com/);
  });

  it("never classifies unknown 4xx as retryable", () => {
    expect(classifyResendError(404, "not_found", "nope", new Headers()).category).toBe("permanent");
  });
});

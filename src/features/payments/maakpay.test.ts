import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  MaakpayProvider,
  maakpayReference,
  maakpayRefundEventStatus,
  normalizeMaakpayStatus,
  verifyMaakpayWebhook,
} from "./maakpay";
import { ProviderRequestError } from "./tap";

// MOCKED: every KlickPay response below is a canned copy of the documented
// examples (https://maakpay.com/KP-APID/ v0.6). No network request is made.
const base = "https://api.staging.klick-pay.com/v3";

function fakeFetch(routes: Record<string, { status?: number; body: unknown }>) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace(base, "");
    const route = routes[path];
    if (!route) throw new Error(`unexpected ${path}`);
    void init;
    return new Response(JSON.stringify(route.body), { status: route.status ?? 200 });
  });
}

const token = { "/auth/token": { body: { success: true, data: { access_token: "tok_123" } } } };

describe("MaakPay adapter (mocked HTTP)", () => {
  it("creates a hosted payment link with KWD amount converted from fils", async () => {
    const fetchImpl = fakeFetch({
      ...token,
      "/payments/general-link": {
        body: {
          success: true,
          code: "PAYMENT_LINK_CREATED",
          data: { payment_id: "QITMS87O8Q", payment_url: "https://pstaging.maakpay.com/checkout.php?invoice_id=QITMS87O8Q", amount: "29.000", currency: "KWD" },
        },
      },
    });
    const provider = new MaakpayProvider({ clientId: "id", clientSecret: "secret" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    const charge = await provider.createCharge({
      orderId: "00000000-0000-0000-0000-000000000001",
      orderNumber: 1042,
      amountFils: 29000,
      customer: { name: "Test", phone: "+96550000000", email: "t@example.com" },
      locale: "ar",
      redirectUrl: "https://shop.example/ar/checkout/return?provider=maakpay&order=x",
      webhookUrl: "https://shop.example/api/payments/maakpay/webhook",
    });
    expect(charge).toEqual({ chargeId: "QITMS87O8Q", paymentUrl: "https://pstaging.maakpay.com/checkout.php?invoice_id=QITMS87O8Q" });
    const [authUrl, authInit] = fetchImpl.mock.calls[0];
    expect(String(authUrl)).toBe(`${base}/auth/token`);
    expect((authInit?.headers as Record<string, string>)["client-id"]).toBe("id");
    const body = JSON.parse(String(fetchImpl.mock.calls[1][1]?.body));
    expect(body).toMatchObject({ transction_amount: 29, transction_reference: "RS-1042", client_phone: "50000000", source: "web_app" });
    expect((fetchImpl.mock.calls[1][1]?.headers as Record<string, string>).Authorization).toBe("Bearer tok_123");
  });

  it("uses a dashboard web access token directly, without calling /auth/token", async () => {
    const fetchImpl = fakeFetch({
      "/payments/status": {
        body: { success: true, data: { payment_id: "QI6781W5Y6", status: "paid", result: "CAPTURED", amount: "5.355", currency: "KWD", payment_method: "KNET" } },
      },
    });
    const provider = new MaakpayProvider({ accessToken: "web_tok" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    expect(await provider.retrieveCharge("QI6781W5Y6")).toMatchObject({ status: "CAPTURED", amountFils: 5355 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe(`${base}/payments/status`);
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer web_tok");
  });

  it("refuses a link whose amount differs from the order", async () => {
    const fetchImpl = fakeFetch({
      ...token,
      "/payments/general-link": { body: { success: true, data: { payment_id: "QI1", payment_url: "https://x", amount: "1.000" } } },
    });
    const provider = new MaakpayProvider({ clientId: "id", clientSecret: "secret" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    await expect(
      provider.createCharge({
        orderId: "o", orderNumber: 1, amountFils: 29000, customer: { name: "a", phone: "+96550000000", email: "a@b.co" },
        locale: "en", redirectUrl: "https://x", webhookUrl: "https://x",
      }),
    ).rejects.toThrow();
  });

  it("reads the payment status from the status API", async () => {
    const fetchImpl = fakeFetch({
      ...token,
      "/payments/status": {
        body: { success: true, data: { event: "payment.success", payment_id: "QI6781W5Y6", status: "paid", result: "CAPTURED", amount: "5.355", currency: "KWD", payment_method: "KNET" } },
      },
    });
    const provider = new MaakpayProvider({ clientId: "id", clientSecret: "secret" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    const charge = await provider.retrieveCharge("QI6781W5Y6");
    expect(charge).toMatchObject({ status: "CAPTURED", amountFils: 5355, currency: "KWD", method: "knet" });
  });

  it("maps documented statuses conservatively", () => {
    expect(normalizeMaakpayStatus({ status: "paid", result: "CAPTURED" })).toBe("CAPTURED");
    expect(normalizeMaakpayStatus({ event: "payment.declined", result: "NOT CAPTURED" })).toBe("DECLINED");
    expect(normalizeMaakpayStatus({ event: "payment.failed", result: "ERROR" })).toBe("FAILED");
    expect(normalizeMaakpayStatus({ event: "payment.voided" })).toBe("VOID");
    expect(normalizeMaakpayStatus({ status: "fully_refunded" })).toBe("CAPTURED");
    // Undocumented / pending: never treated as paid or failed.
    expect(normalizeMaakpayStatus({ status: "something_new" })).toBe("INITIATED");
    expect(normalizeMaakpayStatus({ status: "paid", result: "PENDING_REVIEW" })).toBe("IN_PROGRESS");
  });

  // Regression: MPGS / wallet flows report success as "SUCCESS", not
  // "CAPTURED". A paid card payment through the general-link page must not
  // stay "in progress" until the order expires.
  it("treats a paid MPGS / wallet status (result SUCCESS) as captured", async () => {
    expect(normalizeMaakpayStatus({ status: "paid", result: "SUCCESS" })).toBe("CAPTURED");
    expect(normalizeMaakpayStatus({ status: "paid", result: "success" })).toBe("CAPTURED");
    const fetchImpl = fakeFetch({
      ...token,
      "/payments/status": {
        body: { success: true, code: "PAYMENT_STATUS_RETRIEVED", data: { event: "payment.success", payment_id: "QI946F69Y1", status: "paid", result: "SUCCESS", amount: "12.013", currency: "KWD", payment_method: "MPGS" } },
      },
    });
    const provider = new MaakpayProvider({ clientId: "id", clientSecret: "secret" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    expect(await provider.retrieveCharge("QI946F69Y1")).toMatchObject({ status: "CAPTURED", amountFils: 12013, method: "mpgs" });
  });

  it("keeps a cancelled or unknown link unpaid and reachable for reconciliation", () => {
    // Redirect results such as CANCELED_BY_USER are never trusted; the status
    // API decides. A status the docs don't list stays INITIATED (not failed).
    expect(normalizeMaakpayStatus({ status: "unpaid" })).toBe("INITIATED");
    expect(normalizeMaakpayStatus({})).toBe("INITIATED");
  });

  it("records a REFUND_FAILED answer (reference in details) as failed", async () => {
    const fetchImpl = fakeFetch({
      ...token,
      "/refunds/partial": {
        status: 200,
        body: { success: false, code: "REFUND_FAILED", details: { payment_id: "QI30G278MD", refund_reference: "RFFEF898E3FDA67B311E", refund_status: "failed", refund_amount: "3.000" } },
      },
    });
    const provider = new MaakpayProvider({ clientId: "id", clientSecret: "secret" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    const refund = await provider.createRefund({ refundRequestId: "r", chargeId: "QI30G278MD", amountFils: 3000, paymentAmountFils: 9700, reason: "", orderNumber: 1, webhookUrl: "" });
    expect(refund).toMatchObject({ refundId: "RFFEF898E3FDA67B311E", status: "FAILED", amountFils: 3000 });
  });

  it("keeps the documented reference short enough for every endpoint", () => {
    expect(maakpayReference(123456)).toBe("RS-123456");
    // Google Pay: at most 25 ASCII bytes.
    expect(Buffer.byteLength(maakpayReference(Number.MAX_SAFE_INTEGER))).toBeLessThanOrEqual(25);
  });

  it("sends full or partial refunds and maps the documented codes", async () => {
    const fetchImpl = fakeFetch({
      ...token,
      "/refunds/full": { body: { success: true, code: "REFUND_SUCCESS", data: { refund_reference: "RFC1", refund_status: "success", refund_amount: "9.700", currency: "KWD" } } },
      "/refunds/partial": { status: 200, body: { success: false, code: "INSUFFICIENT_BALANCE", details: { refund_reference: "RF7", refund_status: "pending_collection", refund_amount: "3.000" } } },
    });
    const provider = new MaakpayProvider({ clientId: "id", clientSecret: "secret" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    const input = { refundRequestId: "r1", chargeId: "QI42V1VN5N", reason: "", orderNumber: 1, webhookUrl: "" };
    expect(await provider.createRefund({ ...input, amountFils: 9700, paymentAmountFils: 9700 })).toMatchObject({ refundId: "RFC1", status: "REFUNDED", amountFils: 9700 });
    expect(await provider.createRefund({ ...input, amountFils: 3000, paymentAmountFils: 9700 })).toMatchObject({ refundId: "RF7", status: "PENDING" });
    expect(JSON.parse(String(fetchImpl.mock.calls.at(-1)?.[1]?.body))).toEqual({ payment_id: "QI42V1VN5N", refund_amount: "3.000" });
  });

  // Observed on staging 2026-12-20: one refund per payment. A second refund
  // gets 409 with the FIRST refund's reference and "success"; it must not be
  // recorded as a new refund.
  it("treats REFUND_ALREADY_EXISTS as a rejection, not a refund", async () => {
    const fetchImpl = fakeFetch({
      ...token,
      "/refunds/partial": { status: 409, body: { success: false, code: "REFUND_ALREADY_EXISTS", message: "A refund request already exists for this payment.", details: { refund_reference: "RF51F1C7B5C62DB07BEB", refund_status: "success" } } },
    });
    const provider = new MaakpayProvider({ accessToken: "t" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    const error = await provider
      .createRefund({ refundRequestId: "r2", chargeId: "QI8T7725DU", amountFils: 19000, paymentAmountFils: 29000, reason: "", orderNumber: 1004, webhookUrl: "" })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ProviderRequestError);
    expect(error.status).toBe(409);
  });

  // Observed on staging: KNET refused the credit (payment auto-reversed).
  it("maps REFUND_FAILED with a reference to FAILED", async () => {
    const fetchImpl = fakeFetch({
      ...token,
      "/refunds/full": { status: 200, body: { success: false, code: "REFUND_FAILED", details: { refund_reference: "RFAFB8C97455F0AA7636", refund_status: "failed", refund_amount: "29.000" } } },
    });
    const provider = new MaakpayProvider({ accessToken: "t" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    expect(await provider.createRefund({ refundRequestId: "r1", chargeId: "QI458I7R2G", amountFils: 29000, paymentAmountFils: 29000, reason: "", orderNumber: 1001, webhookUrl: "" })).toMatchObject({ status: "FAILED" });
  });

  // Response bodies observed from api.staging.klick-pay.com on 2026-12-20
  // with deliberately invalid credentials (no real credentials exist yet).
  it("surfaces staging's INVALID_CLIENT_CREDENTIALS answer as a 401 and creates nothing", async () => {
    const fetchImpl = fakeFetch({
      "/auth/token": { status: 401, body: { success: false, code: "INVALID_CLIENT_CREDENTIALS", message: "Invalid client credentials or inactive merchant account.", request_id: "req_29dd4cd3b26ffba3" } },
    });
    const provider = new MaakpayProvider({ clientId: "bad", clientSecret: "bad" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    const error = await provider
      .createCharge({ orderId: "o", orderNumber: 1, amountFils: 1000, customer: { name: "a", phone: "+96550000000", email: "a@b.co" }, locale: "en", redirectUrl: "https://x", webhookUrl: "https://x" })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ProviderRequestError);
    expect(error.status).toBe(401);
    expect(fetchImpl).toHaveBeenCalledTimes(1); // no payment link request was sent
  });

  it("treats a rejected refund without a reference as a definitive failure", async () => {
    const fetchImpl = fakeFetch({ ...token, "/refunds/full": { status: 422, body: { success: false, code: "INVALID_REQUEST" } } });
    const provider = new MaakpayProvider({ clientId: "id", clientSecret: "secret" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    const error = await provider
      .createRefund({ refundRequestId: "r", chargeId: "QI42V1VN5N", amountFils: 1000, paymentAmountFils: 1000, reason: "", orderNumber: 1, webhookUrl: "" })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ProviderRequestError);
    expect(error.status).toBe(422);
  });
});

describe("MaakPay webhook signature", () => {
  const secret = "whsec_test";
  const now = 1_781_952_355;
  const raw = JSON.stringify({ event_type: "payment.success", payment_id: "QI42V1VN5N", invoice_id: "QI42V1VN5N", amount: "9.700", currency: "KWD" });
  const sig = createHmac("sha256", secret).update(raw).digest("hex");
  const headers = { signature: sig, timestamp: String(now), event: "payment.success" };

  it("accepts a correctly signed fresh event", () => {
    expect(verifyMaakpayWebhook(raw, headers, secret, now)).toMatchObject({ event: "payment.success", paymentId: "QI42V1VN5N" });
  });

  it("rejects bad signatures, tampered bodies, stale timestamps and missing secrets", () => {
    expect(verifyMaakpayWebhook(raw, { ...headers, signature: "0".repeat(64) }, secret, now)).toBeNull();
    expect(verifyMaakpayWebhook(raw.replace("9.700", "0.001"), headers, secret, now)).toBeNull();
    expect(verifyMaakpayWebhook(raw, headers, secret, now + 301)).toBeNull();
    expect(verifyMaakpayWebhook(raw, { ...headers, event: "payment.failed" }, secret, now)).toBeNull();
    expect(verifyMaakpayWebhook(raw, headers, "", now)).toBeNull();
  });

  it("maps refund events", () => {
    expect(maakpayRefundEventStatus("refund.success")).toBe("REFUNDED");
    expect(maakpayRefundEventStatus("refund.failed")).toBe("FAILED");
    expect(maakpayRefundEventStatus("refund.pending_balance")).toBe("PENDING");
    expect(maakpayRefundEventStatus("payment.success")).toBeNull();
  });
});

describe("MaakPay refund webhook payload", () => {
  it("extracts refund_reference and status from the documented flat refund payload", () => {
    const secret = "whsec_test";
    const now = 1_781_867_283;
    const raw = JSON.stringify({
      invoice_id: "QI42V1VN5N", payment_id: "QI42V1VN5N", result: "SUCCESS", amount: "9.700", currency: "KWD",
      payment_method: "GOOGLE_PAY", refund_reference: "RFC8823C0CB8DAA5CB75", refund_status: "success",
      refund_type: "full", refund_amount: "9.700", event_type: "refund.success", created_at: now,
    });
    const signature = createHmac("sha256", secret).update(raw).digest("hex");
    expect(verifyMaakpayWebhook(raw, { signature, timestamp: String(now), event: "refund.success" }, secret, now)).toEqual({
      event: "refund.success", paymentId: "QI42V1VN5N", refundReference: "RFC8823C0CB8DAA5CB75", refundStatus: "success",
    });
  });
});

describe("MaakPay webhook registration", () => {
  it("registers our HTTPS receiver and secret for all eight documented events", async () => {
    const fetchImpl = fakeFetch({ "/webhooks/config": { body: { success: true, code: "WEBHOOK_CONFIG_SAVED" } } });
    const provider = new MaakpayProvider({ accessToken: "web_tok" }, base, "general-link", fetchImpl as unknown as typeof fetch);
    expect(await provider.configureWebhook("https://shop.example/api/payments/maakpay/webhook", "s3cret")).toEqual({ ok: true, code: "WEBHOOK_CONFIG_SAVED" });
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(body).toMatchObject({ webhook_url: "https://shop.example/api/payments/maakpay/webhook", secret_key: "s3cret", is_active: 1 });
    expect(body.events).toHaveLength(8);
    expect(await provider.configureWebhook("http://insecure.example/hook", "s3cret")).toEqual({ ok: false, code: "INVALID_WEBHOOK_SETTINGS" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("reads the registered webhook without exposing the secret (staging answers 404 when none)", async () => {
    const none = fakeFetch({ "/webhooks/config": { status: 404, body: { success: false, code: "WEBHOOK_NOT_CONFIGURED" } } });
    const provider = new MaakpayProvider({ accessToken: "t" }, base, "general-link", none as unknown as typeof fetch);
    expect(await provider.webhookConfig()).toEqual({ configured: false, url: null, active: false });
    expect(none.mock.calls[0][1]?.method).toBe("GET");
    const some = fakeFetch({ "/webhooks/config": { body: { success: true, data: { webhook_url: "https://x/hook", is_active: 1, secret_key: "hidden" } } } });
    const provider2 = new MaakpayProvider({ accessToken: "t" }, base, "general-link", some as unknown as typeof fetch);
    expect(await provider2.webhookConfig()).toEqual({ configured: true, url: "https://x/hook", active: true });
  });

  it("treats a pending general-link status (observed on staging) as not yet paid", () => {
    expect(normalizeMaakpayStatus({ event: "payment.pending", status: "pending", result: "PENDING" })).toBe("INITIATED");
  });
});

// Answers recorded from the real KlickPay staging + KNET test gateway on 2026-12-20.
describe("MaakPay statuses observed on staging", () => {
  it("keeps a KNET session that is still open (result \"0\") unpaid and not failed", () => {
    // Customer on the KNET page, or after "Please Enter Valid Expiry Year":
    // the same payment later completed as paid / CAPTURED.
    expect(normalizeMaakpayStatus({ event: "payment.declined", status: "failed", result: "0" })).toBe("IN_PROGRESS");
    expect(normalizeMaakpayStatus({ event: "payment.declined", status: "failed", result: "" })).toBe("IN_PROGRESS");
  });

  it("treats Cancel on the KNET page as a final cancellation", () => {
    expect(normalizeMaakpayStatus({ event: "payment.declined", status: "failed", result: "CANCELED" })).toBe("CANCELLED");
  });

  it("treats a completed KNET test payment as captured", () => {
    expect(normalizeMaakpayStatus({ event: "payment.success", status: "paid", result: "CAPTURED" })).toBe("CAPTURED");
  });
});

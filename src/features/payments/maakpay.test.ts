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
    const provider = new MaakpayProvider("id", "secret", base, "general-link", fetchImpl as unknown as typeof fetch);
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

  it("refuses a link whose amount differs from the order", async () => {
    const fetchImpl = fakeFetch({
      ...token,
      "/payments/general-link": { body: { success: true, data: { payment_id: "QI1", payment_url: "https://x", amount: "1.000" } } },
    });
    const provider = new MaakpayProvider("id", "secret", base, "general-link", fetchImpl as unknown as typeof fetch);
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
    const provider = new MaakpayProvider("id", "secret", base, "general-link", fetchImpl as unknown as typeof fetch);
    const charge = await provider.retrieveCharge("QI6781W5Y6");
    expect(charge).toMatchObject({ status: "CAPTURED", amountFils: 5355, currency: "KWD", method: "knet" });
  });

  it("maps documented statuses conservatively", () => {
    expect(normalizeMaakpayStatus({ status: "paid", result: "CAPTURED" })).toBe("CAPTURED");
    expect(normalizeMaakpayStatus({ event: "payment.declined" })).toBe("DECLINED");
    expect(normalizeMaakpayStatus({ event: "payment.failed" })).toBe("FAILED");
    expect(normalizeMaakpayStatus({ event: "payment.voided" })).toBe("VOID");
    expect(normalizeMaakpayStatus({ status: "fully_refunded" })).toBe("CAPTURED");
    // Undocumented / pending: never treated as paid or failed.
    expect(normalizeMaakpayStatus({ status: "something_new" })).toBe("INITIATED");
    expect(maakpayReference(123456)).toBe("RS-123456");
  });

  it("sends full or partial refunds and maps the documented codes", async () => {
    const fetchImpl = fakeFetch({
      ...token,
      "/refunds/full": { body: { success: true, code: "REFUND_SUCCESS", data: { refund_reference: "RFC1", refund_status: "success", refund_amount: "9.700", currency: "KWD" } } },
      "/refunds/partial": { status: 200, body: { success: false, code: "INSUFFICIENT_BALANCE", details: { refund_reference: "RF7", refund_status: "pending_collection", refund_amount: "3.000" } } },
    });
    const provider = new MaakpayProvider("id", "secret", base, "general-link", fetchImpl as unknown as typeof fetch);
    const input = { refundRequestId: "r1", chargeId: "QI42V1VN5N", reason: "", orderNumber: 1, webhookUrl: "" };
    expect(await provider.createRefund({ ...input, amountFils: 9700, paymentAmountFils: 9700 })).toMatchObject({ refundId: "RFC1", status: "REFUNDED", amountFils: 9700 });
    expect(await provider.createRefund({ ...input, amountFils: 3000, paymentAmountFils: 9700 })).toMatchObject({ refundId: "RF7", status: "PENDING" });
    expect(JSON.parse(String(fetchImpl.mock.calls.at(-1)?.[1]?.body))).toEqual({ payment_id: "QI42V1VN5N", refund_amount: "3.000" });
  });

  it("treats a rejected refund without a reference as a definitive failure", async () => {
    const fetchImpl = fakeFetch({ ...token, "/refunds/full": { status: 422, body: { success: false, code: "INVALID_REQUEST" } } });
    const provider = new MaakpayProvider("id", "secret", base, "general-link", fetchImpl as unknown as typeof fetch);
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

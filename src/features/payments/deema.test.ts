import { describe, expect, it, vi } from "vitest";
import { DeemaProvider, normalizeDeemaStatus, verifyDeemaWebhookSecret } from "./deema";
import { ProviderRequestError } from "./tap";

// MOCKED: canned copies of the documented deema responses (docs.deema.me).
// No network request is made.
const base = "https://sandbox-api.deema.me";
const ref = "e13420e1-cd72-40d4-a344-870a1a902b56";

function fakeFetch(status: number, body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

describe("deema adapter (mocked HTTP)", () => {
  const input = {
    orderId: "00000000-0000-0000-0000-000000000001",
    orderNumber: 7,
    amountFils: 25500,
    customer: { name: "Test", phone: "+96550000000", email: "" },
    locale: "en" as const,
    redirectUrl: "https://shop.example/en/checkout/return?provider=deema&order=x",
    webhookUrl: "https://shop.example/api/payments/deema/webhook",
  };

  it("creates a purchase with Basic auth and a KWD amount", async () => {
    const fetchImpl = fakeFetch(200, {
      message: "Purchase created successfully",
      data: { order_reference: ref, purchase_id: 1, order_status: "pending", redirect_link: `https://staging-pay.deema.me/?order_reference=${ref}` },
    });
    const provider = new DeemaProvider("key_abc", base, fetchImpl as unknown as typeof fetch);
    expect(await provider.createCharge(input)).toEqual({ chargeId: ref, paymentUrl: `https://staging-pay.deema.me/?order_reference=${ref}` });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${base}/api/merchant/v1/purchase`);
    expect((init.headers as Record<string, string>).Authorization).toBe("Basic key_abc");
    expect(JSON.parse(String(init.body))).toMatchObject({ amount: 25.5, currency_code: "KWD", merchant_order_id: input.orderId });
  });

  it("reports a 400 (customer not eligible) as a definitive rejection", async () => {
    const provider = new DeemaProvider("k", base, fakeFetch(400, { message: "Customer is not able to purchase", data: null }) as unknown as typeof fetch);
    const error = await provider.createCharge(input).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderRequestError);
    expect(error.status).toBe(400);
  });

  it("refuses orders below deema's documented minimum of 1 KWD without calling deema", async () => {
    const fetchImpl = fakeFetch(200, {});
    const provider = new DeemaProvider("k", base, fetchImpl as unknown as typeof fetch);
    await expect(provider.createCharge({ ...input, amountFils: 999 })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reads the order status by reference", async () => {
    const provider = new DeemaProvider(
      "k",
      base,
      fakeFetch(200, { data: { order_reference: ref, merchant_order_id: input.orderId, status: "fully_captured", amount: 25.5, currency_code: "KWD" } }) as unknown as typeof fetch,
    );
    expect(await provider.retrieveCharge(ref)).toMatchObject({ status: "CAPTURED", amountFils: 25500, currency: "KWD", orderId: input.orderId });
  });

  it("refunds through the documented endpoint", async () => {
    const fetchImpl = fakeFetch(200, { message: "Refund released", data: { order_reference: ref, order_status: "partially_refunded", refunded_amount: 5 } });
    const provider = new DeemaProvider("k", base, fetchImpl as unknown as typeof fetch);
    const refund = await provider.createRefund({ refundRequestId: "11111111-1111-1111-1111-111111111111", chargeId: ref, amountFils: 5000, reason: "", orderNumber: 7, webhookUrl: "" });
    expect(refund).toMatchObject({ status: "REFUNDED", amountFils: 5000 });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${base}/api/merchant/v1/order/${ref}/refund`);
    expect(JSON.parse(String(init.body))).toMatchObject({ amount: 5, currency: "KWD", merchant_reference: "11111111-1111-1111-1111-111111111111" });
  });

  it("maps every documented status", () => {
    expect(normalizeDeemaStatus("captured")).toBe("CAPTURED");
    expect(normalizeDeemaStatus("authorized")).toBe("AUTHORIZED");
    expect(normalizeDeemaStatus("pending")).toBe("INITIATED");
    expect(normalizeDeemaStatus("expired")).toBe("CANCELLED");
    expect(normalizeDeemaStatus("payment_cancelled")).toBe("CANCELLED");
    expect(normalizeDeemaStatus("declined_by_deema")).toBe("DECLINED");
    expect(normalizeDeemaStatus("unknown_new_status")).toBe("INITIATED");
  });

  it("checks the webhook secret header in constant time", () => {
    expect(verifyDeemaWebhookSecret("s3cret", "s3cret")).toBe(true);
    expect(verifyDeemaWebhookSecret("s3creT", "s3cret")).toBe(false);
    expect(verifyDeemaWebhookSecret(null, "s3cret")).toBe(false);
    expect(verifyDeemaWebhookSecret("x", "")).toBe(false);
  });
});

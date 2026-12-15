import { timingSafeEqual } from "node:crypto";
import { filsToKwdAmount, kwdAmountToFils } from "./amount";
import { DEEMA_MIN_FILS } from "./limits";
import { ProviderRequestError } from "./tap";
import type {
  CreateChargeInput,
  CreatedCharge,
  CreateRefundInput,
  PaymentProvider,
  VerifiedCharge,
  VerifiedRefund,
} from "./types";

// deema buy-now-pay-later, implemented from the official merchant API
// documentation (docs.deema.me). Hosted checkout: the customer approves the
// instalment plan on deema's page.
//
//   POST /api/merchant/v1/purchase                                → order_reference, redirect_link
//   GET  /api/merchant/v1/purchase/{order_reference}/retrieve_by_reference → status, amount
//   POST /api/merchant/v1/order/{order_reference}/refund          → Refund released
//   Authorization: Basic <API key>  (the key as issued)
//
// Webhook bodies are hints only: the order is always re-fetched from deema.

type Envelope<T> = { message?: string; data?: T | null; success?: boolean };
type PurchaseData = { order_reference?: string; purchase_id?: number; order_status?: string; redirect_link?: string };
type OrderData = {
  order_reference?: string;
  merchant_order_id?: string;
  status?: string;
  amount?: number | string;
  currency_code?: string;
};
type RefundData = { order_reference?: string; order_status?: string; refunded_amount?: number | string };

export const DEEMA_REF = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export { DEEMA_MIN_FILS };

// deema statuses (reference/order-statuses) → record_payment_result vocabulary.
export function normalizeDeemaStatus(status: string): string {
  switch (status.toLowerCase()) {
    case "captured":
    case "fully_captured":
    // Refunded orders were paid first; refunds are tracked separately.
    case "fully_refunded":
    case "partially_refunded":
      return "CAPTURED";
    case "authorized":
    case "partially_captured":
      return "AUTHORIZED";
    case "pending":
      return "INITIATED";
    case "payment_cancelled":
    case "expired":
      return "CANCELLED";
    case "declined":
    case "declined_by_regulator":
    case "declined_by_deema":
      return "DECLINED";
    default:
      return "INITIATED";
  }
}

// deema amounts are KWD numbers; convert at the boundary only.
function toFils(amount: number | string | undefined): number {
  if (amount === undefined || amount === null) return 0;
  return kwdAmountToFils(typeof amount === "number" ? amount.toFixed(3) : String(amount));
}

export class DeemaProvider implements PaymentProvider {
  readonly name = "deema" as const;

  constructor(
    private readonly apiKey: string,
    private readonly apiBase: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json: Envelope<T> }> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiBase}/api/merchant/v1${path}`, {
        method,
        headers: { Authorization: `Basic ${this.apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ProviderRequestError(`deema ${method} ${path.split("/")[1]} got no response`, null);
    }
    let json: Envelope<T> = {};
    try {
      json = (await res.json()) as Envelope<T>;
    } catch {
      json = {};
    }
    if (!res.ok) throw new ProviderRequestError(`deema ${method} ${path.split("/")[1]} failed with ${res.status}`, res.status);
    return { status: res.status, json };
  }

  async createCharge(input: CreateChargeInput): Promise<CreatedCharge> {
    if (input.amountFils < DEEMA_MIN_FILS) throw new ProviderRequestError("deema minimum amount", 400);
    const { json } = await this.request<PurchaseData>("POST", "/purchase", {
      amount: filsToKwdAmount(input.amountFils),
      currency_code: "KWD",
      merchant_order_id: input.orderId,
      merchant_urls: { success: input.redirectUrl, failure: input.redirectUrl },
    });
    const data = json.data;
    if (!data?.order_reference || !data.redirect_link) throw new Error("deema did not return a checkout link");
    return { chargeId: data.order_reference, paymentUrl: data.redirect_link };
  }

  async retrieveCharge(chargeId: string): Promise<VerifiedCharge> {
    if (!DEEMA_REF.test(chargeId)) throw new Error("Invalid order reference");
    const { json } = await this.request<OrderData>("GET", `/purchase/${chargeId}/retrieve_by_reference`);
    const data = json.data;
    if (!data?.status) throw new Error("deema did not return the order");
    if (data.order_reference && data.order_reference !== chargeId) throw new Error("deema returned another order");
    return {
      chargeId,
      status: normalizeDeemaStatus(data.status),
      amountFils: toFils(data.amount),
      currency: String(data.currency_code ?? "").toUpperCase(),
      method: "deema",
      reference: null,
      orderId: data.merchant_order_id ?? null,
      paymentUrl: null,
      raw: { order_reference: chargeId, status: data.status, amount: data.amount, currency_code: data.currency_code },
    };
  }

  async createRefund(input: CreateRefundInput): Promise<VerifiedRefund> {
    if (!DEEMA_REF.test(input.chargeId)) throw new Error("Invalid order reference");
    const { json } = await this.request<RefundData>("POST", `/order/${input.chargeId}/refund`, {
      amount: filsToKwdAmount(input.amountFils),
      currency: "KWD",
      comment: input.reason.slice(0, 250) || `Rana Scent order #${input.orderNumber}`,
      merchant_reference: input.refundRequestId,
    });
    const data = json.data;
    const status = String(data?.order_status ?? "").toLowerCase();
    return {
      // deema identifies refunds by our merchant_reference.
      refundId: `${input.chargeId}:${input.refundRequestId}`,
      chargeId: input.chargeId,
      status: status === "fully_refunded" || status === "partially_refunded" ? "REFUNDED" : "PENDING",
      amountFils: input.amountFils,
      currency: "KWD",
      reference: input.refundRequestId,
      raw: { order_status: data?.order_status, refunded_amount: data?.refunded_amount, message: json.message },
    };
  }

  async retrieveRefund(): Promise<VerifiedRefund> {
    throw new Error("deema refunds are confirmed synchronously");
  }
}

// The deema portal lets the merchant attach a custom header (key/value) to
// webhooks; we require it, compared in constant time. The order itself is
// then re-fetched from deema, so a forged body cannot change an order.
export function verifyDeemaWebhookSecret(given: string | null, secret: string): boolean {
  if (!secret || !given) return false;
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(secret, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

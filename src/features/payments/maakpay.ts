import { createHmac, timingSafeEqual } from "node:crypto";
import { filsToKwdAmount, kwdAmountToFils } from "./amount";
import type { MaakpayCredentials, MaakpayEndpoint } from "./config";
import { ProviderRequestError } from "./tap";
import type {
  CreateChargeInput,
  CreatedCharge,
  CreateRefundInput,
  PaymentProvider,
  VerifiedCharge,
  VerifiedRefund,
} from "./types";

// MaakPay (KlickPay API v3), implemented from the official documentation at
// https://maakpay.com/KP-APID/ (v0.6). Hosted checkout only: the customer pays
// on KlickPay's page; card data never touches this site.
//
//   POST /auth/token        client-id / client-secret headers → bearer token
//                           (or a long-life dashboard "web access token" used
//                           directly as the bearer token)
//   POST /payments/{method} creates a payment link → data.payment_id, payment_url
//   POST /payments/status   { payment_id } → data.status ("paid"), result, amount
//   POST /refunds/full | /refunds/partial → REFUND_SUCCESS / REFUND_FAILED /
//                           INSUFFICIENT_BALANCE (pending_collection)
//   Webhooks: X-KlickPay-Signature = hex HMAC-SHA256(raw body, secret_key)
//
// Only the status API (an authenticated server-to-server call) moves an
// order to paid. Statuses the documentation does not list are treated as
// "not paid yet" and left for reconciliation: per KlickPay, a missing or
// failed status does not prove that no money was collected.

type Envelope<T> = { success?: boolean; code?: string; message?: string; data?: T; details?: T };

type LinkData = { payment_id?: string; payment_url?: string; amount?: string | number; currency?: string };
type StatusData = {
  event?: string;
  payment_id?: string;
  status?: string;
  result?: string;
  amount?: string | number;
  currency?: string;
  payment_method?: string;
};
type RefundData = {
  payment_id?: string;
  refund_reference?: string;
  refund_status?: string;
  refund_amount?: string | number;
  currency?: string;
};

export const MAAKPAY_ID = /^[A-Za-z0-9_-]{4,64}$/;

// Success results the documentation shows: CAPTURED (KNET status sample and
// payment webhook) and SUCCESS (MPGS / wallet flows: refund webhook result,
// gateway_result, and result=success on MPGS / Google Pay / Samsung Pay
// redirects). The default general-link page can settle through either.
const SUCCESS_RESULTS = new Set(["CAPTURED", "SUCCESS"]);

// Maps a documented status-API answer to record_payment_result's vocabulary.
export function normalizeMaakpayStatus(data: StatusData): string {
  const status = String(data.status ?? "").toLowerCase();
  const event = String(data.event ?? "").toLowerCase();
  const result = String(data.result ?? "").toUpperCase();
  if (status === "paid" || event === "payment.success") return result && !SUCCESS_RESULTS.has(result) ? "IN_PROGRESS" : "CAPTURED";
  // A refunded link was paid first; refunds are tracked separately.
  if (status === "fully_refunded" || status === "partially_refunded") return "CAPTURED";
  const failed = event === "payment.declined" || event === "payment.failed" || status === "declined" || status === "failed";
  if (failed) {
    // Observed on staging (2026-12-20): while the customer is still on the
    // KNET page (link opened, or an input error such as an invalid expiry),
    // the status API already answers "failed" / payment.declined with result
    // "0", and the same payment can still be completed. Only a real gateway
    // result is final; otherwise the order waits (and expires on its own).
    if (!result || result === "0") return "IN_PROGRESS";
    if (result === "CANCELED" || result === "CANCELLED" || result === "CANCELED_BY_USER") return "CANCELLED";
    return event === "payment.failed" || status === "failed" ? "FAILED" : "DECLINED";
  }
  if (event === "payment.voided" || status === "voided") return "VOID";
  return "INITIATED";
}

function refundStatus(code: string | undefined, data: RefundData | undefined): string {
  const status = String(data?.refund_status ?? "").toLowerCase();
  if (code === "REFUND_SUCCESS" || status === "success") return "REFUNDED";
  if (code === "INSUFFICIENT_BALANCE" || status === "pending_collection" || status === "pending" || status === "under_review") return "PENDING";
  return "FAILED";
}

// Google Pay limits the reference to 25 ASCII bytes; keep it short for all.
export function maakpayReference(orderNumber: number): string {
  return `RS-${orderNumber}`;
}

export class MaakpayProvider implements PaymentProvider {
  readonly name = "maakpay" as const;
  private token: { value: string; at: number } | null = null;

  constructor(
    private readonly credentials: MaakpayCredentials,
    private readonly apiBase: string,
    private readonly endpoint: MaakpayEndpoint = "general-link",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call(
    path: string,
    init: { headers: Record<string, string>; body?: unknown; method?: "GET" | "POST" },
  ): Promise<{ status: number; json: Envelope<unknown> }> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiBase}${path}`, {
        method: init.method ?? "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ProviderRequestError(`MaakPay ${path} got no response`, null);
    }
    let json: Envelope<unknown> = {};
    try {
      json = (await res.json()) as Envelope<unknown>;
    } catch {
      json = {};
    }
    return { status: res.status, json };
  }

  private async accessToken(): Promise<string> {
    if ("accessToken" in this.credentials) return this.credentials.accessToken;
    // Tokens are short-lived; reuse one for a few minutes within an instance.
    if (this.token && Date.now() - this.token.at < 5 * 60_000) return this.token.value;
    const { status, json } = await this.call("/auth/token", {
      headers: { "client-id": this.credentials.clientId, "client-secret": this.credentials.clientSecret },
    });
    // The documentation warns the key name can vary.
    const d = (json.data ?? {}) as Record<string, unknown>;
    const top = json as Record<string, unknown>;
    const value = [d.access_token, d.bearer_token, d.token, top.access_token, top.bearer_token, top.token].find(
      (v): v is string => typeof v === "string" && v.length > 0,
    );
    if (!value) throw new ProviderRequestError(`MaakPay auth failed with ${status}`, status >= 400 ? status : null);
    this.token = { value, at: Date.now() };
    return value;
  }

  private async authed<T>(path: string, body: unknown, method: "GET" | "POST" = "POST"): Promise<{ status: number; json: Envelope<T> }> {
    const token = await this.accessToken();
    const answer = await this.call(path, { headers: { Authorization: `Bearer ${token}` }, body, method });
    if (answer.status === 401) this.token = null;
    return answer as { status: number; json: Envelope<T> };
  }

  async createCharge(input: CreateChargeInput): Promise<CreatedCharge> {
    const amount = filsToKwdAmount(input.amountFils);
    const { status, json } = await this.authed<LinkData>(`/payments/${this.endpoint}`, {
      client_name: input.customer.name.slice(0, 100),
      client_email: input.customer.email,
      client_phone: input.customer.phone.replace(/^\+965/, ""),
      transction_reference: maakpayReference(input.orderNumber),
      transction_amount: Number(amount.toFixed(3)),
      success_page: input.redirectUrl,
      error_page: input.redirectUrl,
      source: "web_app",
    });
    const data = json.data;
    if (!json.success || !data?.payment_id || !data.payment_url) {
      throw new ProviderRequestError(`MaakPay payment link failed with ${status}`, status >= 400 ? status : null);
    }
    if (data.amount !== undefined && kwdAmountToFils(String(data.amount)) !== input.amountFils) {
      throw new Error("MaakPay returned a different amount");
    }
    return { chargeId: data.payment_id, paymentUrl: data.payment_url };
  }

  async retrieveCharge(chargeId: string): Promise<VerifiedCharge> {
    if (!MAAKPAY_ID.test(chargeId)) throw new Error("Invalid payment id");
    const { status, json } = await this.authed<StatusData>("/payments/status", { payment_id: chargeId });
    const data = json.data;
    if (!json.success || !data) throw new ProviderRequestError(`MaakPay status failed with ${status}`, status >= 400 ? status : null);
    if (data.payment_id && data.payment_id !== chargeId) throw new Error("MaakPay returned another payment");
    return {
      chargeId,
      status: normalizeMaakpayStatus(data),
      amountFils: data.amount === undefined ? 0 : kwdAmountToFils(String(data.amount)),
      currency: String(data.currency ?? "").toUpperCase(),
      method: data.payment_method ? data.payment_method.toLowerCase() : null,
      reference: null,
      orderId: null,
      paymentUrl: null,
      raw: { payment_id: chargeId, status: data.status, event: data.event, result: data.result, amount: data.amount, currency: data.currency },
    };
  }

  async createRefund(input: CreateRefundInput): Promise<VerifiedRefund> {
    if (!MAAKPAY_ID.test(input.chargeId)) throw new Error("Invalid payment id");
    const full = input.paymentAmountFils !== undefined && input.amountFils === input.paymentAmountFils;
    const { status, json } = await this.authed<RefundData>(
      full ? "/refunds/full" : "/refunds/partial",
      full
        ? { payment_id: input.chargeId }
        : { payment_id: input.chargeId, refund_amount: filsToKwdAmount(input.amountFils).toFixed(3) },
    );
    const data = json.data ?? json.details;
    // KlickPay allows one refund per payment. A second request is answered
    // 409 REFUND_ALREADY_EXISTS with the EARLIER refund's reference and status
    // (observed on staging): that is not a new refund, so nothing was refunded.
    if (json.code === "REFUND_ALREADY_EXISTS") {
      throw new ProviderRequestError("MaakPay refund rejected: a refund already exists for this payment", status >= 400 ? status : 409);
    }
    if (!data?.refund_reference) {
      // Rejected before a refund existed (validation, window, duplicate…).
      throw new ProviderRequestError(`MaakPay refund failed with ${status} ${json.code ?? ""}`.trim(), status >= 400 ? status : 400);
    }
    return {
      refundId: data.refund_reference,
      chargeId: input.chargeId,
      status: refundStatus(json.code, data),
      amountFils: data.refund_amount === undefined ? input.amountFils : kwdAmountToFils(String(data.refund_amount)),
      currency: String(data.currency ?? "KWD").toUpperCase(),
      reference: input.refundRequestId,
      raw: { code: json.code, refund_reference: data.refund_reference, refund_status: data.refund_status },
    };
  }

  // POST /webhooks/config: registers our receiver and signing secret for all
  // documented events. Called from the admin settings page (server-side), so
  // the secret never leaves the server.
  async configureWebhook(url: string, secret: string): Promise<{ ok: boolean; code: string }> {
    if (!/^https:\/\//.test(url) || !secret) return { ok: false, code: "INVALID_WEBHOOK_SETTINGS" };
    const { status, json } = await this.authed<unknown>("/webhooks/config", {
      webhook_url: url,
      secret_key: secret,
      events: MAAKPAY_WEBHOOK_EVENTS,
      is_active: 1,
    });
    return { ok: Boolean(json.success), code: String(json.code ?? status) };
  }

  // GET /webhooks/config: what KlickPay has on file (never the secret).
  async webhookConfig(): Promise<{ configured: boolean; url: string | null; active: boolean }> {
    const { json } = await this.authed<{ webhook_url?: string; is_active?: number | boolean }>("/webhooks/config", undefined, "GET");
    const data = json.data;
    if (!json.success || !data) return { configured: false, url: null, active: false };
    return { configured: true, url: typeof data.webhook_url === "string" ? data.webhook_url : null, active: Number(data.is_active) === 1 || data.is_active === true };
  }

  // KlickPay documents no refund-status endpoint: refund outcomes arrive
  // through signed refund webhooks (see verifyMaakpayWebhook).
  async retrieveRefund(): Promise<VerifiedRefund> {
    throw new Error("MaakPay has no refund status API");
  }
}

export const MAAKPAY_WEBHOOK_EVENTS = [
  "payment.success",
  "payment.declined",
  "payment.failed",
  "payment.voided",
  "refund.success",
  "refund.failed",
  "refund.pending_balance",
  "refund.under_review",
] as const;

export type MaakpayWebhook = {
  event: string;
  paymentId: string;
  refundReference: string | null;
  refundStatus: string | null;
};

// Verifies X-KlickPay-Signature (hex HMAC-SHA256 of the raw body) in constant
// time, rejects stale timestamps (replays) and returns the parsed event.
export function verifyMaakpayWebhook(
  rawBody: string,
  headers: { signature: string | null; timestamp: string | null; event: string | null },
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): MaakpayWebhook | null {
  if (!secret || !headers.signature) return null;
  const expected = Buffer.from(createHmac("sha256", secret).update(rawBody).digest("hex"), "utf8");
  const given = Buffer.from(headers.signature.trim().toLowerCase(), "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > 300) return null;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const event = String(body.event_type ?? headers.event ?? "");
  if (headers.event && event !== headers.event) return null;
  const paymentId = typeof body.payment_id === "string" ? body.payment_id : "";
  if (!event || !MAAKPAY_ID.test(paymentId)) return null;
  return {
    event,
    paymentId,
    refundReference: typeof body.refund_reference === "string" ? body.refund_reference : null,
    refundStatus: typeof body.refund_status === "string" ? body.refund_status : null,
  };
}

export function maakpayRefundEventStatus(event: string): string | null {
  if (event === "refund.success") return "REFUNDED";
  if (event === "refund.failed") return "FAILED";
  if (event === "refund.pending_balance" || event === "refund.under_review") return "PENDING";
  return null;
}

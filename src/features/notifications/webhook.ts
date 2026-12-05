import { createHmac, timingSafeEqual } from "node:crypto";

// Resend signs webhooks with Svix (resend.com/docs/webhooks/verify-webhooks-requests).
// This is the same algorithm as the official `svix` / `standardwebhooks`
// packages, implemented with node:crypto to avoid a runtime dependency:
//   signed content = "<svix-id>.<svix-timestamp>.<raw body>"
//   key            = base64-decode(secret without the "whsec_" prefix)
//   signature      = base64(HMAC-SHA256(key, signed content))
//   header         = space-separated "v1,<signature>" entries (key rotation)
//   timestamps more than 5 minutes old or in the future are rejected (replays).

export const WEBHOOK_TOLERANCE_SECONDS = 300;

export type WebhookHeaders = { id: string | null; timestamp: string | null; signature: string | null };

export type VerifyResult = { ok: true } | { ok: false; reason: "not_configured" | "missing_headers" | "bad_timestamp" | "bad_signature" };

function secretKey(secret: string): Buffer | null {
  const raw = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  if (!/^[A-Za-z0-9+/]+=*$/.test(raw)) return null;
  const key = Buffer.from(raw, "base64");
  return key.length >= 16 ? key : null;
}

export function signWebhook(secret: string, id: string, timestamp: number, body: string): string {
  const key = secretKey(secret);
  if (!key) throw new Error("Invalid webhook secret");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

export function verifyWebhook(secret: string | undefined, headers: WebhookHeaders, body: string, nowSeconds = Math.floor(Date.now() / 1000)): VerifyResult {
  const key = secret ? secretKey(secret) : null;
  if (!key) return { ok: false, reason: "not_configured" };
  if (!headers.id || !headers.timestamp || !headers.signature) return { ok: false, reason: "missing_headers" };
  if (!/^\d{1,12}$/.test(headers.timestamp)) return { ok: false, reason: "bad_timestamp" };
  const timestamp = Number(headers.timestamp);
  if (Math.abs(nowSeconds - timestamp) > WEBHOOK_TOLERANCE_SECONDS) return { ok: false, reason: "bad_timestamp" };
  const expected = Buffer.from(createHmac("sha256", key).update(`${headers.id}.${timestamp}.${body}`).digest("base64"));
  const match = headers.signature.split(" ").some((entry) => {
    const [version, signature] = entry.split(",", 2);
    if (version !== "v1" || !signature) return false;
    const given = Buffer.from(signature);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  return match ? { ok: true } : { ok: false, reason: "bad_signature" };
}

// The delivery events we act on. Anything else is acknowledged and ignored.
export const deliveryEvents = [
  "email.sent",
  "email.delivered",
  "email.delivery_delayed",
  "email.bounced",
  "email.complained",
  "email.suppressed",
  "email.failed",
] as const;

export type DeliveryEvent = {
  type: string;
  emailId: string;
  outboxId: string | null;
  occurredAt: string | null;
  // Only delivery facts: no subject, body or sender.
  details: Record<string, string>;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function tagValue(tags: unknown, name: string): string | null {
  if (Array.isArray(tags)) {
    const hit = tags.find((t) => t && typeof t === "object" && (t as { name?: unknown }).name === name) as { value?: unknown } | undefined;
    return typeof hit?.value === "string" ? hit.value : null;
  }
  if (tags && typeof tags === "object") {
    const value = (tags as Record<string, unknown>)[name];
    return typeof value === "string" ? value : null;
  }
  return null;
}

const text = (value: unknown, max = 300) => (typeof value === "string" ? value.slice(0, max) : "");

export function parseDeliveryEvent(payload: unknown): DeliveryEvent | null {
  if (!payload || typeof payload !== "object") return null;
  const { type, created_at: createdAt, data } = payload as { type?: unknown; created_at?: unknown; data?: Record<string, unknown> };
  if (typeof type !== "string" || !data || typeof data !== "object") return null;
  const emailId = text(data.email_id, 200);
  const outbox = tagValue(data.tags, "outbox_id");
  const details: Record<string, string> = {};
  const bounce = data.bounce as Record<string, unknown> | undefined;
  if (bounce && typeof bounce === "object") {
    details.bounce_type = text(bounce.type, 40);
    details.bounce_subtype = text(bounce.subType, 60);
    details.bounce_message = text(bounce.message, 300);
  }
  const failed = data.failed as Record<string, unknown> | undefined;
  if (failed && typeof failed === "object") details.reason = text(failed.reason, 120);
  const suppressed = data.suppressed as Record<string, unknown> | undefined;
  if (suppressed && typeof suppressed === "object") {
    details.suppressed_type = text(suppressed.type, 60);
    details.suppressed_message = text(suppressed.message, 300);
  }
  const occurred = typeof createdAt === "string" && !Number.isNaN(Date.parse(createdAt)) ? new Date(createdAt).toISOString() : null;
  return { type, emailId, outboxId: outbox && uuidPattern.test(outbox) ? outbox.toLowerCase() : null, occurredAt: occurred, details };
}

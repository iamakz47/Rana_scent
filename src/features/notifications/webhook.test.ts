import { describe, expect, it } from "vitest";
import { parseDeliveryEvent, signWebhook, verifyWebhook } from "./webhook";

const secret = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;
const other = `whsec_${Buffer.from("fedcba9876543210fedcba9876543210").toString("base64")}`;
const body = JSON.stringify({ type: "email.delivered", created_at: "2026-12-05T10:00:00.000Z", data: { email_id: "abc" } });
const now = 1_765_000_000;

describe("webhook signature", () => {
  it("accepts a valid signature", () => {
    const signature = signWebhook(secret, "msg_1", now, body);
    expect(verifyWebhook(secret, { id: "msg_1", timestamp: String(now), signature }, body, now)).toEqual({ ok: true });
  });

  it("matches the reference Svix test vector", () => {
    // From the official svix/standardwebhooks test suites.
    const ref = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
    const payload = '{"test": 2432232314}';
    expect(signWebhook(ref, "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, payload)).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("rejects tampered bodies, wrong secrets and replays", () => {
    const signature = signWebhook(secret, "msg_1", now, body);
    const headers = { id: "msg_1", timestamp: String(now), signature };
    expect(verifyWebhook(secret, headers, body.replace("delivered", "bounced"), now)).toEqual({ ok: false, reason: "bad_signature" });
    expect(verifyWebhook(other, headers, body, now)).toEqual({ ok: false, reason: "bad_signature" });
    expect(verifyWebhook(secret, { ...headers, id: "msg_2" }, body, now)).toEqual({ ok: false, reason: "bad_signature" });
    expect(verifyWebhook(secret, headers, body, now + 301)).toEqual({ ok: false, reason: "bad_timestamp" });
    expect(verifyWebhook(secret, headers, body, now - 301)).toEqual({ ok: false, reason: "bad_timestamp" });
    expect(verifyWebhook(secret, { ...headers, signature: null }, body, now)).toEqual({ ok: false, reason: "missing_headers" });
    expect(verifyWebhook(undefined, headers, body, now)).toEqual({ ok: false, reason: "not_configured" });
  });

  it("accepts any of several signatures (secret rotation)", () => {
    const good = signWebhook(secret, "msg_1", now, body);
    const old = signWebhook(other, "msg_1", now, body);
    expect(verifyWebhook(secret, { id: "msg_1", timestamp: String(now), signature: `${old} ${good}` }, body, now).ok).toBe(true);
  });
});

describe("delivery event parsing", () => {
  it("extracts the email id, our outbox id and bounce facts", () => {
    const event = parseDeliveryEvent({
      type: "email.bounced",
      created_at: "2026-12-05T10:00:00.000Z",
      data: {
        email_id: "re-id",
        subject: "secret subject",
        tags: { outbox_id: "0E8B2C8A-1111-4222-8333-444455556666", kind: "owner_new_order" },
        bounce: { type: "Permanent", subType: "General", message: "No such user" },
      },
    });
    expect(event).toEqual({
      type: "email.bounced",
      emailId: "re-id",
      outboxId: "0e8b2c8a-1111-4222-8333-444455556666",
      occurredAt: "2026-12-05T10:00:00.000Z",
      details: { bounce_type: "Permanent", bounce_subtype: "General", bounce_message: "No such user" },
    });
  });

  it("supports array tags and ignores invalid outbox ids", () => {
    expect(parseDeliveryEvent({ type: "email.sent", data: { email_id: "x", tags: [{ name: "outbox_id", value: "not-a-uuid" }] } })?.outboxId).toBeNull();
    expect(parseDeliveryEvent(null)).toBeNull();
    expect(parseDeliveryEvent({ type: "email.sent" })).toBeNull();
  });
});

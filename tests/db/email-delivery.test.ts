import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { renderOutboxMessage } from "@/features/notifications/render";
import type { Failure, SendInput, SendOutcome } from "@/features/notifications/resend";
import { transportFor as realTransportFor } from "@/features/notifications/transport";
import { idempotencyKey, runEmailWorker, type WorkerTransport } from "@/features/notifications/worker";
import { anonClient, createStaff, localEnv, serviceClient } from "./env";

// Phase 10: order notification emails end to end against the LOCAL stack:
// outbox rows created with the order, the worker (with a fake Resend),
// retries, crash recovery, webhooks and the owner's controls.

type Db = SupabaseClient<Database>;
type Actor = Awaited<ReturnType<typeof createStaff>>;

let anon: SupabaseClient;
let service: Db;
let admin: Actor;
let support: Actor;
let editor: Actor;
let variantId: string;

const uid = () => crypto.randomUUID();
const address = { governorate: "hawalli", area: "Salmiya", block: "10", street: "Salem Al Mubarak", building: "12" };
const phone = () => `9${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
const OWNER = "owner-inbox@example.test";
const PARTNER = "partner@example.test";

function payload(extra: Record<string, unknown> = {}) {
  return {
    idempotency_key: uid(),
    customer_name: "Email Test",
    phone: phone(),
    email: "",
    locale: "ar",
    payment_method: "cod",
    address,
    items: [{ variant_id: variantId, quantity: 2 }],
    customer_note: "اتصل قبل الوصول",
    ...extra,
  };
}

async function placeOrder(extra: Record<string, unknown> = {}) {
  const { data, error } = await anon.rpc("place_order", { p_payload: payload(extra) });
  expect(error).toBeNull();
  return data as { order_id: string; number: number; total_fils: number };
}

async function capture(orderId: string, amount: number, status = "CAPTURED", charge = `chg_${uid().replaceAll("-", "")}`) {
  await service.rpc("attach_payment_charge", { p_order: orderId, p_provider: "mock", p_charge_id: charge });
  const args = {
    p_provider: "mock", p_event_id: `${charge}:${status}`, p_charge_id: charge, p_status: status,
    p_amount_fils: amount, p_currency: "KWD", p_method: "knet", p_reference: "ref", p_signature_valid: true, p_payload: {},
  };
  await service.rpc("record_payment_result", args);
  return { charge, replay: () => service.rpc("record_payment_result", args) };
}

async function ownerRows(orderId: string) {
  const { data } = await service.from("email_messages").select("*").eq("order_id", orderId).eq("kind", "owner_new_order").order("created_at");
  return data ?? [];
}

const row = async (id: string) => (await service.from("email_messages").select("*").eq("id", id).single()).data!;

// Moves due-dates into the past, as if the back-off had elapsed.
const makeDue = (id: string) => service.from("email_messages").update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() }).eq("id", id);

// Settles anything other tests left due, so each run only sees its own rows.
async function drainQueue() {
  await service
    .from("email_messages")
    .update({ status: "skipped", error_code: "test_cleanup", lease_token: null, lease_expires_at: null })
    .in("status", ["pending", "retry_scheduled", "processing"]);
}

type Script = (input: SendInput, call: number) => SendOutcome | Promise<SendOutcome>;
const ok = (id = `re_${uid()}`): SendOutcome => ({ ok: true, provider: "resend", messageId: id, quota: { daily: 3, monthly: 40 } });
const fail = (failure: Partial<Failure> & Pick<Failure, "category" | "code">): SendOutcome => ({
  ok: false,
  provider: "resend",
  quota: { daily: null, monthly: null },
  failure: { httpStatus: null, ambiguous: false, retryAfterMs: null, message: `Resend error ${failure.code}`, ...failure },
});

function fakeResend(script: Script = () => ok()) {
  const calls: SendInput[] = [];
  const transport: WorkerTransport = {
    name: "resend",
    async send(input) {
      calls.push(input);
      return script(input, calls.length);
    },
  };
  return { calls, transport };
}

function worker(transport: WorkerTransport | null, extra: Partial<Parameters<typeof runEmailWorker>[0]> = {}) {
  const ctx = { origin: "https://ranascent.example", supabaseUrl: localEnv().url };
  return runEmailWorker({
    db: service,
    mode: "resend",
    transportFor: () => transport,
    render: (m) => renderOutboxMessage(service, m, ctx),
    sleep: async () => {},
    minIntervalMs: 0,
    ...extra,
  });
}

beforeAll(async () => {
  anon = anonClient();
  service = serviceClient() as unknown as Db;
  admin = await createStaff("p10-admin", "admin");
  support = await createStaff("p10-support", "support");
  editor = await createStaff("p10-editor", "editor");
  await service.from("shipping_zones").update({ is_active: true }).eq("name_en", "All of Kuwait");
  await service.from("shipping_rates").update({ is_active: true, price_fils: 2000, free_over_fils: 50000 }).eq("name_en", "Standard delivery");
  await service.from("store_settings").update({ cod_enabled: true, online_payments_enabled: true }).eq("id", 1);
  const { data: product } = await service
    .from("products")
    .insert({ slug: `p10-${uid().slice(0, 8)}`, type: "refill", name_ar: "عطر الاختبار", name_en: "Test scent", status: "draft" })
    .select("id")
    .single();
  const { data: variant } = await service
    .from("product_variants")
    .insert({ product_id: product!.id, sku: `RS-P10-${uid().slice(0, 6).toUpperCase()}`, label_ar: "100 مل", label_en: "100 ml", price_fils: 12_500 })
    .select("id")
    .single();
  variantId = variant!.id;
  await service.from("inventory").update({ on_hand: 1000, low_stock_threshold: 0 }).eq("variant_id", variantId);
  await service.from("products").update({ status: "published" }).eq("id", product!.id);
});

beforeEach(async () => {
  await service
    .from("notification_settings")
    .update({ staff_email: OWNER, extra_recipients: [], staff_locale: "ar", order_notifications_enabled: true })
    .eq("id", 1);
  await drainQueue();
});

afterAll(async () => {
  await drainQueue();
});

describe("which orders notify the owner", () => {
  it("cash on delivery: one email per recipient as soon as the order is saved", async () => {
    await service.from("notification_settings").update({ extra_recipients: [PARTNER] }).eq("id", 1);
    const order = await placeOrder();
    const rows = await ownerRows(order.order_id);
    expect(rows.map((r) => r.to_email)).toEqual([OWNER, PARTNER]);
    expect(rows.every((r) => r.status === "pending" && r.audience === "staff" && r.locale === "ar")).toBe(true);

    const { calls, transport } = fakeResend();
    const result = await worker(transport);
    expect(result.accepted).toBe(2);
    expect(calls.map((c) => c.to).sort()).toEqual([OWNER, PARTNER].sort());
    const sent = calls.find((c) => c.to === OWNER)!;
    expect(sent.subject).toContain(String(order.number));
    expect(sent.html).toContain("عرض الطلب");
    expect(sent.html).toContain(`https://ranascent.example/ar/admin/orders/${order.order_id}`);
    expect(sent.html).toContain("عطر الاختبار");
    expect(sent.html).toContain("اتصل قبل الوصول");
    expect(sent.text).toContain("× 2");
    expect(sent.tags).toEqual({ outbox_id: rows[0].id, kind: "owner_new_order" });
    expect(sent.idempotencyKey).toBe(`rana-scent/${rows[0].id}/0`);

    const after = await row(rows[0].id);
    expect(after).toMatchObject({ status: "accepted", attempts: 1, provider: "resend" });
    expect(after.provider_message_id).toMatch(/^re_/);
    expect(after.html_body).toBe(sent.html);
  });

  it("online payment: nothing while awaiting payment, one email after a verified capture, even if replayed", async () => {
    const order = await placeOrder({ payment_method: "tap", locale: "en" });
    expect(await ownerRows(order.order_id)).toHaveLength(0);
    const paid = await capture(order.order_id, order.total_fils);
    await paid.replay();
    await paid.replay();
    const rows = await ownerRows(order.order_id);
    expect(rows).toHaveLength(1);
    const { calls, transport } = fakeResend();
    await worker(transport);
    expect(calls).toHaveLength(1);
    expect(calls[0].html).toContain("KNET");
    expect(calls[0].html).toMatch(/مدفوع|Paid/);
  });

  it("failed, declined and abandoned payments never notify the owner", async () => {
    const declined = await placeOrder({ payment_method: "tap" });
    await capture(declined.order_id, declined.total_fils, "DECLINED");
    const abandoned = await placeOrder({ payment_method: "tap" });
    await service.rpc("abandon_unstarted_payment", { p_order: abandoned.order_id });
    const underpaid = await placeOrder({ payment_method: "tap" });
    await capture(underpaid.order_id, underpaid.total_fils - 1);
    for (const o of [declined, abandoned, underpaid]) expect(await ownerRows(o.order_id)).toHaveLength(0);
  });

  it("a duplicate order submission creates one order and one notification", async () => {
    const body = payload();
    const first = await anon.rpc("place_order", { p_payload: body });
    const second = await anon.rpc("place_order", { p_payload: body });
    expect(second.data.order_id).toBe(first.data.order_id);
    expect(await ownerRows(first.data.order_id)).toHaveLength(1);
  });

  it("records, but does not send, when notifications are off or no address is set", async () => {
    await service.from("notification_settings").update({ order_notifications_enabled: false }).eq("id", 1);
    const off = await placeOrder();
    expect((await ownerRows(off.order_id)).map((r) => [r.status, r.last_error])).toEqual([["skipped", "Order notifications are turned off"]]);
    await service.from("notification_settings").update({ order_notifications_enabled: true, staff_email: "" }).eq("id", 1);
    const nobody = await placeOrder();
    expect((await ownerRows(nobody.order_id)).map((r) => [r.status, r.error_code])).toEqual([["skipped", "no_recipient"]]);
  });
});

describe("reliable delivery", () => {
  it("concurrent workers never send the same message twice", async () => {
    await service.from("notification_settings").update({ extra_recipients: [PARTNER] }).eq("id", 1);
    for (let i = 0; i < 4; i++) await placeOrder();
    const { calls, transport } = fakeResend(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return ok();
    });
    const results = await Promise.all([worker(transport, { batchSize: 2 }), worker(transport, { batchSize: 2 }), worker(transport, { batchSize: 3 })]);
    expect(results.reduce((n, r) => n + r.accepted, 0)).toBe(8);
    expect(calls).toHaveLength(8);
    expect(new Set(calls.map((c) => c.idempotencyKey)).size).toBe(8);
  });

  it("an outage is retried later with the same idempotency key (it may have been received)", async () => {
    const order = await placeOrder();
    const [m] = await ownerRows(order.order_id);
    const outage = fakeResend(() => fail({ category: "transient", code: "service_unavailable", httpStatus: 503, ambiguous: true }));
    expect((await worker(outage.transport)).retried).toBe(1);
    let r = await row(m.id);
    expect(r).toMatchObject({ status: "retry_scheduled", ambiguous: true, idempotency_generation: 0, error_code: "service_unavailable" });
    expect(new Date(r.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
    // Not due yet: nothing happens.
    const recovered = fakeResend();
    await worker(recovered.transport);
    expect(recovered.calls).toHaveLength(0);
    await makeDue(m.id);
    await worker(recovered.transport);
    expect(recovered.calls[0].idempotencyKey).toBe(outage.calls[0].idempotencyKey);
    expect(recovered.calls[0].html).toBe(outage.calls[0].html);
    r = await row(m.id);
    expect(r).toMatchObject({ status: "accepted", attempts: 2, ambiguous: false });
  });

  it("a definite rejection (429) retries with a new key after Retry-After", async () => {
    const order = await placeOrder();
    const [m] = await ownerRows(order.order_id);
    const limited = fakeResend(() => fail({ category: "rate_limited", code: "rate_limited", httpStatus: 429, retryAfterMs: 2_000 }));
    await worker(limited.transport);
    const r = await row(m.id);
    expect(r).toMatchObject({ status: "retry_scheduled", ambiguous: false, idempotency_generation: 1 });
    const wait = new Date(r.next_attempt_at).getTime() - Date.now();
    expect(wait).toBeGreaterThan(500);
    expect(wait).toBeLessThan(10_000);
    await makeDue(m.id);
    const next = fakeResend();
    await worker(next.transport);
    expect(next.calls[0].idempotencyKey).toBe(`rana-scent/${m.id}/1`);
  });

  it("an invalid recipient fails permanently, without automatic retries", async () => {
    const order = await placeOrder();
    const [m] = await ownerRows(order.order_id);
    const bad = fakeResend(() => fail({ category: "recipient", code: "invalid_recipient", httpStatus: 422 }));
    await worker(bad.transport);
    expect(await row(m.id)).toMatchObject({ status: "failed", error_code: "invalid_recipient", error_category: "recipient" });
    await makeDue(m.id);
    await worker(bad.transport);
    expect(bad.calls).toHaveLength(1);
  });

  it("a configuration problem (invalid key) stops the run and keeps every email for later", async () => {
    await service.from("notification_settings").update({ extra_recipients: [PARTNER] }).eq("id", 1);
    const order = await placeOrder();
    const rows = await ownerRows(order.order_id);
    const broken = fakeResend(() => fail({ category: "config", code: "invalid_api_key", httpStatus: 403 }));
    const result = await worker(broken.transport);
    expect(broken.calls).toHaveLength(1);
    expect(result.retried).toBe(2);
    for (const m of rows) expect(await row(m.id)).toMatchObject({ status: "retry_scheduled", error_category: "config", error_code: "invalid_api_key" });
    const { data: health } = await service.from("email_service_health").select("*").eq("id", 1).single();
    expect(health).toMatchObject({ last_error_category: "config", last_error_code: "invalid_api_key" });
    expect(health!.config_error_since).not.toBeNull();
    // Fixed: the next run sends them and clears the alarm.
    for (const m of rows) await makeDue(m.id);
    const fixed = fakeResend();
    await worker(fixed.transport);
    expect(fixed.calls).toHaveLength(2);
    const { data: healed } = await service.from("email_service_health").select("config_error_since, last_accepted_at").eq("id", 1).single();
    expect(healed!.config_error_since).toBeNull();
  });

  it("missing production configuration is reported as a configuration error, not silently skipped", async () => {
    const order = await placeOrder();
    const [m] = await ownerRows(order.order_id);
    const missing = realTransportFor(OWNER, { VERCEL_ENV: "production" });
    await worker(missing, { mode: "missing" });
    expect(await row(m.id)).toMatchObject({ status: "retry_scheduled", error_code: "not_configured" });
    const { data: health } = await service.from("email_service_health").select("provider_mode").eq("id", 1).single();
    expect(health!.provider_mode).toBe("missing");
  });

  it("previews never email real people", async () => {
    const order = await placeOrder();
    const [m] = await ownerRows(order.order_id);
    await worker(null);
    expect(await row(m.id)).toMatchObject({ status: "skipped", error_code: "preview_blocked" });
  });

  it("takes over an expired lease and ignores the crashed worker's late result", async () => {
    const order = await placeOrder();
    const [m] = await ownerRows(order.order_id);
    const { data: claimed } = await service.rpc("claim_email_batch", { p_limit: 1, p_lease_seconds: 30 });
    const crashedLease = claimed![0].lease_token!;
    await service.from("email_messages").update({ lease_expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", m.id);
    const next = fakeResend();
    await worker(next.transport);
    expect(next.calls).toHaveLength(1);
    expect(next.calls[0].idempotencyKey).toBe(`rana-scent/${m.id}/0`);
    expect(await row(m.id)).toMatchObject({ status: "accepted", attempts: 2 });
    expect((await service.rpc("finish_email_attempt", { p_id: m.id, p_lease: crashedLease, p_outcome: "failed" })).data).toBe("stale");
    expect((await row(m.id)).status).toBe("accepted");
  });

  it("stops automatic retries once the idempotency window may have expired (no duplicate risk)", async () => {
    const order = await placeOrder();
    const [m] = await ownerRows(order.order_id);
    await worker(fakeResend(() => fail({ category: "transient", code: "timeout", ambiguous: true })).transport);
    await service
      .from("email_messages")
      .update({ generation_started_at: new Date(Date.now() - 24 * 3600_000).toISOString(), next_attempt_at: new Date().toISOString() })
      .eq("id", m.id);
    const later = fakeResend();
    await worker(later.transport);
    expect(later.calls).toHaveLength(0);
    expect(await row(m.id)).toMatchObject({ status: "failed", error_code: "outcome_unknown" });
  });

  it("gives up after the attempt limit", async () => {
    const order = await placeOrder();
    const [m] = await ownerRows(order.order_id);
    await service.from("email_messages").update({ max_attempts: 2 }).eq("id", m.id);
    const down = fakeResend(() => fail({ category: "transient", code: "network_error", ambiguous: true }));
    await worker(down.transport);
    await makeDue(m.id);
    await worker(down.transport);
    expect(down.calls).toHaveLength(2);
    expect(await row(m.id)).toMatchObject({ status: "failed", attempts: 2 });
  });
});

describe("owner controls", () => {
  it("manual retry: allowed for order and settings staff, with a fresh key", async () => {
    const order = await placeOrder();
    const [m] = await ownerRows(order.order_id);
    await worker(fakeResend(() => fail({ category: "recipient", code: "invalid_recipient" })).transport);
    expect((await anon.rpc("retry_email", { p_id: m.id })).error).not.toBeNull();
    expect((await editor.client.rpc("retry_email", { p_id: m.id })).error?.code).toBe("42501");
    expect((await admin.client.rpc("retry_email", { p_id: m.id })).data).toBe(true);
    // Not failed any more: a second press does nothing.
    expect((await support.client.rpc("retry_email", { p_id: m.id })).data).toBe(false);
    expect(await row(m.id)).toMatchObject({ status: "pending", attempts: 0, idempotency_generation: 1, manual_retries: 1 });
    const again = fakeResend();
    await worker(again.transport);
    expect(again.calls[0].idempotencyKey).toBe(`rana-scent/${m.id}/1`);
  });

  it("retry all failed is owner/admin only", async () => {
    const order = await placeOrder();
    await worker(fakeResend(() => fail({ category: "permanent", code: "invalid_request" })).transport);
    expect((await support.client.rpc("retry_failed_emails")).error?.code).toBe("42501");
    const { data } = await admin.client.rpc("retry_failed_emails");
    expect(data).toBeGreaterThanOrEqual(1);
    expect((await ownerRows(order.order_id))[0].status).toBe("pending");
  });

  it("test email goes to every recipient, owner/admin only, rate limited", async () => {
    await service.from("email_messages").delete().eq("kind", "owner_test");
    await service.from("notification_settings").update({ extra_recipients: [PARTNER] }).eq("id", 1);
    expect((await anon.rpc("send_test_email")).error).not.toBeNull();
    expect((await support.client.rpc("send_test_email")).error?.code).toBe("42501");
    expect((await admin.client.rpc("send_test_email")).data).toBe(2);
    const sent = fakeResend();
    await worker(sent.transport);
    expect(sent.calls.map((c) => c.to).sort()).toEqual([OWNER, PARTNER].sort());
    expect(sent.calls[0].html).toContain("#email-notifications");
    for (let i = 0; i < 4; i++) await admin.client.rpc("send_test_email");
    expect((await admin.client.rpc("send_test_email")).error?.message).toBe("test_rate_limited");
    await service.from("email_messages").delete().eq("kind", "owner_test");
    await service.from("notification_settings").update({ staff_email: "", extra_recipients: [] }).eq("id", 1);
    expect((await admin.client.rpc("send_test_email")).error?.message).toBe("no_recipients");
  });

  it("only owners/admins change recipients, and addresses are validated", async () => {
    const update = (client: SupabaseClient, values: Record<string, unknown>) =>
      client.from("notification_settings").update({ ...values, updated_by: admin.id }).eq("id", 1).select("id");
    expect((await update(support.client, { extra_recipients: ["x@example.test"] })).data ?? []).toHaveLength(0);
    expect((await update(editor.client, { staff_email: "x@example.test" })).data ?? []).toHaveLength(0);
    expect((await update(admin.client, { extra_recipients: ["a@example.test", "b@example.test"] })).data).toHaveLength(1);
    expect((await update(admin.client, { extra_recipients: ["not-an-email"] })).error?.code).toBe("23514");
    expect((await update(admin.client, { extra_recipients: ["Upper@Example.test"] })).error?.code).toBe("23514");
    expect((await update(admin.client, { extra_recipients: ["1@e.co", "2@e.co", "3@e.co", "4@e.co", "5@e.co", "6@e.co"] })).error?.code).toBe("23514");
    // Support staff read order emails; editors and customers read nothing.
    expect((await editor.client.from("email_messages").select("id").limit(1)).data).toHaveLength(0);
    expect((await anon.from("email_service_health").select("*")).data ?? []).toHaveLength(0);
    expect((await editor.client.from("email_events").select("id")).data ?? []).toHaveLength(0);
  });

  it("the worker endpoint token is checked in the database and never readable", async () => {
    expect((await service.rpc("email_worker_token_ok", { p_token: "x".repeat(40) })).data).toBe(false);
    expect((await admin.client.rpc("email_worker_token_ok", { p_token: "x".repeat(40) })).error).not.toBeNull();
  });
});

describe("delivery webhooks", () => {
  async function acceptedMessage() {
    const order = await placeOrder();
    const [m] = await ownerRows(order.order_id);
    const providerId = `re_${uid()}`;
    await worker(fakeResend(() => ok(providerId)).transport);
    return { id: m.id, providerId };
  }
  const event = (type: string, providerId: string, extra: Partial<Record<string, unknown>> = {}) =>
    service.rpc("record_email_event", { p_event_id: `msg_${uid()}`, p_type: type, p_provider_message_id: providerId, ...extra });

  it("marks delivery, ignores duplicates and never moves backwards", async () => {
    const m = await acceptedMessage();
    const delivered = { p_event_id: `msg_${uid()}`, p_type: "email.delivered", p_provider_message_id: m.providerId, p_occurred_at: new Date().toISOString() };
    expect((await service.rpc("record_email_event", delivered)).data).toBe("delivered");
    expect((await service.rpc("record_email_event", delivered)).data).toBe("duplicate");
    // A late "sent" (out of order) does not undo "delivered".
    expect((await event("email.sent", m.providerId)).data).toBe("ignored_older");
    expect((await event("email.delivery_delayed", m.providerId)).data).toBe("ignored_older");
    const r = await row(m.id);
    expect(r.status).toBe("delivered");
    expect(r.delivered_at).not.toBeNull();
    const { data: health } = await service.from("email_service_health").select("last_delivered_at, last_webhook_at").eq("id", 1).single();
    expect(health!.last_delivered_at).not.toBeNull();
  });

  it("records bounces and complaints as problems the owner sees", async () => {
    const m = await acceptedMessage();
    expect((await event("email.bounced", m.providerId, { p_details: { bounce_type: "Permanent", bounce_message: "No such user" } })).data).toBe("bounced");
    expect(await row(m.id)).toMatchObject({ status: "bounced", error_code: "bounce_permanent" });
    expect((await event("email.complained", m.providerId)).data).toBe("complained");
  });

  it("resolves an uncertain attempt using our outbox id tag", async () => {
    const order = await placeOrder();
    const [m] = await ownerRows(order.order_id);
    await worker(fakeResend(() => fail({ category: "transient", code: "timeout", ambiguous: true })).transport);
    // Resend did receive it: its webhook carries our tag.
    expect((await event("email.sent", `re_${uid()}`, { p_outbox_id: m.id })).data).toBe("accepted");
    const r = await row(m.id);
    expect(r).toMatchObject({ status: "accepted", ambiguous: false });
    // No more automatic retries: it is not due any longer.
    const after = fakeResend();
    await makeDue(m.id);
    await worker(after.transport);
    expect(after.calls).toHaveLength(0);
  });

  it("ignores unknown messages and is service-role only", async () => {
    expect((await event("email.delivered", `re_${uid()}`)).data).toBe("unmatched");
    expect((await admin.client.rpc("record_email_event", { p_event_id: "x", p_type: "email.delivered", p_provider_message_id: "y" })).error).not.toBeNull();
    expect((await anon.rpc("record_email_event", { p_event_id: "x", p_type: "email.delivered", p_provider_message_id: "y" })).error).not.toBeNull();
  });
});

it("the idempotency key format stays stable", () => {
  expect(idempotencyKey({ id: "abc", idempotency_generation: 3 })).toBe("rana-scent/abc/3");
});

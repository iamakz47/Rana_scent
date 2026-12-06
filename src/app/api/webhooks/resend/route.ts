import { NextResponse, type NextRequest } from "next/server";
import { createServiceClient, isServiceConfigured } from "@/lib/supabase/service";
import { webhookSecret } from "@/features/notifications/transport";
import { deliveryEvents, parseDeliveryEvent, verifyWebhook } from "@/features/notifications/webhook";

// Resend delivery webhook (email.sent, delivered, delivery_delayed, bounced,
// complained, suppressed, failed). Every request must carry a valid Svix
// signature made with RESEND_WEBHOOK_SECRET over the raw body, within five
// minutes; anything else is refused before the body is even parsed.
//
// Duplicates (Resend retries and replays) are recorded once, keyed by the
// svix-id. Out-of-order events can only move a message forward
// (sent → delayed → delivered → bounced/complained), never back. Payloads are
// not echoed or logged; only the delivery facts are stored.
const MAX_BODY = 256 * 1024;

export async function POST(request: NextRequest) {
  const secret = webhookSecret();
  if (!secret || !isServiceConfigured()) return NextResponse.json({ ok: false }, { status: 503 });

  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY) return NextResponse.json({ ok: false }, { status: 413 });
  const body = await request.text();
  if (body.length > MAX_BODY) return NextResponse.json({ ok: false }, { status: 413 });

  const id = request.headers.get("svix-id");
  const verified = verifyWebhook(secret, {
    id,
    timestamp: request.headers.get("svix-timestamp"),
    signature: request.headers.get("svix-signature"),
  }, body);
  if (!verified.ok) return NextResponse.json({ ok: false }, { status: 401 });

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const event = parseDeliveryEvent(payload);
  if (!event || !(deliveryEvents as readonly string[]).includes(event.type)) {
    // Signed but not a delivery event we track: acknowledge so Resend stops.
    return NextResponse.json({ ok: true, ignored: true });
  }

  const { data, error } = await createServiceClient().rpc("record_email_event", {
    p_event_id: id!.slice(0, 200),
    p_type: event.type,
    p_provider_message_id: event.emailId,
    p_outbox_id: event.outboxId ?? undefined,
    p_occurred_at: event.occurredAt ?? undefined,
    p_details: event.details,
  });
  // A database error: let Resend retry later (its schedule spans ~1 day).
  if (error) return NextResponse.json({ ok: false }, { status: 500 });
  return NextResponse.json({ ok: true, outcome: data });
}

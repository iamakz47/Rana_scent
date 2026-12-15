import { NextResponse, type NextRequest } from "next/server";
import { getMaakpayConfig } from "@/features/payments/config";
import { maakpayRefundEventStatus, verifyMaakpayWebhook } from "@/features/payments/maakpay";
import { recordChargeById, recordRefundByReference } from "@/features/payments/service";

// MaakPay (KlickPay) webhook. The X-KlickPay-Signature HMAC over the raw body
// and the timestamp are verified first; unsigned or stale requests are
// rejected. Payment events then re-check the payment with the status API, so
// only KlickPay's own records can mark an order paid. Duplicates and
// out-of-order events are harmless (each status is recorded once and a
// settled payment never moves backwards).
export async function POST(request: NextRequest) {
  const config = getMaakpayConfig();
  if (config.kind !== "maakpay" || !config.webhookSecret) return NextResponse.json({ ok: false }, { status: 404 });

  const raw = await request.text();
  if (raw.length > 100_000) return NextResponse.json({ ok: false }, { status: 413 });
  const event = verifyMaakpayWebhook(
    raw,
    {
      signature: request.headers.get("x-klickpay-signature"),
      timestamp: request.headers.get("x-klickpay-timestamp"),
      event: request.headers.get("x-klickpay-event"),
    },
    config.webhookSecret,
  );
  if (!event) return NextResponse.json({ ok: false }, { status: 401 });

  try {
    if (event.event.startsWith("refund.")) {
      const status = maakpayRefundEventStatus(event.event);
      if (!status || !event.refundReference) return NextResponse.json({ ok: true, ignored: true });
      const outcome = await recordRefundByReference(event.refundReference, status);
      return NextResponse.json({ ok: true, outcome });
    }
    if (!event.event.startsWith("payment.")) return NextResponse.json({ ok: true, ignored: true });
    const outcome = await recordChargeById("maakpay", event.paymentId);
    return NextResponse.json({ ok: true, outcome });
  } catch {
    // Let KlickPay retry; nothing was recorded.
    return NextResponse.json({ ok: false }, { status: 502 });
  }
}

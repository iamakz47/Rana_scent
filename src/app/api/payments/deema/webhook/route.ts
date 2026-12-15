import { NextResponse, type NextRequest } from "next/server";
import { getDeemaConfig } from "@/features/payments/config";
import { DEEMA_REF, verifyDeemaWebhookSecret } from "@/features/payments/deema";
import { recordChargeById } from "@/features/payments/service";

// deema post-checkout webhook. Requires the secret header configured on the
// deema merchant portal, then re-fetches the order from deema with the API
// key: the body itself never changes an order. Retries and duplicates are
// harmless.
export async function POST(request: NextRequest) {
  const config = getDeemaConfig();
  if (config.kind !== "deema" || !config.webhookSecret) return NextResponse.json({ ok: false }, { status: 404 });
  if (!verifyDeemaWebhookSecret(request.headers.get(config.webhookHeader), config.webhookSecret)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const raw = await request.text();
  if (raw.length > 100_000) return NextResponse.json({ ok: false }, { status: 413 });
  let body: { order_ref?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const ref = typeof body.order_ref === "string" ? body.order_ref : "";
  if (!DEEMA_REF.test(ref)) return NextResponse.json({ ok: true, ignored: true });
  try {
    const outcome = await recordChargeById("deema", ref);
    return NextResponse.json({ ok: true, outcome });
  } catch {
    return NextResponse.json({ ok: false }, { status: 502 });
  }
}

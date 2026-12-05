import { connection, NextResponse } from "next/server";
import { createServiceClient, isServiceConfigured } from "@/lib/supabase/service";
import { evaluateEmailHealth, loadEmailHealthFacts } from "@/features/notifications/health";
import { emailMode, isProductionDeployment, webhookSecret } from "@/features/notifications/transport";

// Public, minimal health check for an external uptime monitor (for example a
// free UptimeRobot or Better Stack check). It answers 200 when order emails
// are working and 503 when the owner needs to look at Admin → Settings →
// Email notifications. It reveals no addresses, counts or error details.
export async function GET() {
  // Always evaluated at request time, never prerendered.
  await connection();
  if (!isServiceConfigured()) return NextResponse.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  try {
    const facts = await loadEmailHealthFacts(createServiceClient(), {
      mode: emailMode(),
      production: isProductionDeployment(),
      webhookConfigured: Boolean(webhookSecret()),
    });
    const { level } = evaluateEmailHealth(facts);
    return NextResponse.json({ ok: level !== "error", status: level }, { status: level === "error" ? 503 : 200, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createServiceClient, isServiceConfigured } from "@/lib/supabase/service";
import { dispatchEmails } from "@/features/notifications/dispatch";

// The email worker endpoint. Supabase Cron calls it every minute while any
// email is due (see supabase/migrations/20261205090000_*). It is protected by
// a random token kept in Supabase Vault ("email_worker_token"), checked by
// the database itself, so the token is never stored in Vercel or in code.
// The CRON_SECRET bearer is accepted too (manual runs, other schedulers).
// Safe to call repeatedly or concurrently: messages are claimed with leases.
export const maxDuration = 60;

function bearer(request: NextRequest): string {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

function matchesCronSecret(token: string): boolean {
  const secret = process.env.CRON_SECRET ?? "";
  if (secret.length < 16) return false;
  const given = Buffer.from(token);
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function authorized(request: NextRequest): Promise<boolean> {
  const token = bearer(request);
  if (token.length < 32 || token.length > 256) return matchesCronSecret(token);
  if (matchesCronSecret(token)) return true;
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return false;
  try {
    const { data } = await createServiceClient().rpc("email_worker_token_ok", { p_token: token });
    return data === true;
  } catch {
    return false;
  }
}

async function handle(request: NextRequest) {
  if (!isServiceConfigured()) return NextResponse.json({ ok: false, reason: "not_configured" }, { status: 503 });
  if (!(await authorized(request))) return NextResponse.json({ ok: false }, { status: 401 });
  const result = await dispatchEmails({ maxMessages: 40, timeBudgetMs: 40_000 });
  return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
}

export const POST = handle;
export const GET = handle;

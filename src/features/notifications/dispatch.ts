import "server-only";
import { after } from "next/server";
import { getSupabaseEnv } from "@/lib/env";
import { createServiceClient, isServiceConfigured } from "@/lib/supabase/service";
import { appOrigin } from "@/features/admin/auth/origin";
import { renderOutboxMessage } from "./render";
import { emailMode, transportFor } from "./transport";
import { runEmailWorker, type WorkerResult } from "./worker";

// Server entry points for sending queued emails. Delivery has two
// independent triggers, so a lost one never loses an email:
//   1. right after the request that queued it (Next.js after()), and
//   2. the scheduled worker (Supabase Cron → /api/notifications/worker every
//      minute while anything is due, plus the daily Vercel cron).
// Neither can fail or delay an order: the email row was committed with the
// order, and these functions never throw.

const empty: WorkerResult = { claimed: 0, accepted: 0, retried: 0, failed: 0, skipped: 0, stale: 0, errors: 0 };

export async function dispatchEmails(options: { maxMessages?: number; timeBudgetMs?: number } = {}): Promise<WorkerResult> {
  if (!isServiceConfigured()) return empty;
  try {
    const db = createServiceClient();
    const origin = await appOrigin();
    const supabaseUrl = getSupabaseEnv().url;
    return await runEmailWorker({
      db,
      mode: emailMode(),
      transportFor: (to) => transportFor(to),
      render: (m) => renderOutboxMessage(db, m, { origin, supabaseUrl }),
      maxMessages: options.maxMessages,
      timeBudgetMs: options.timeBudgetMs,
    });
  } catch {
    // Outbox unreachable: messages stay queued for the next run.
    return empty;
  }
}

// Sends queued emails after the current response, without delaying it. If
// the function is stopped first, the scheduled worker finishes the job.
export function scheduleEmailDispatch(): void {
  try {
    after(() => dispatchEmails({ maxMessages: 10, timeBudgetMs: 20_000 }).then(() => undefined));
  } catch {
    // Outside a request scope (tests): the scheduled worker picks them up.
  }
}

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import type { Failure, Quota, SendInput, SendOutcome } from "./resend";
import type { OutboxMessage } from "./render";
import { retryDelayMs } from "./retry-policy";
import type { RenderedEmail } from "./templates";

// The email worker: drains due messages from the outbox.
//
// Safe to run many times at once (the cron job, the "send right after the
// order" hook and a manual retry can overlap): each message is claimed with
// a lease using FOR UPDATE SKIP LOCKED, and only the holder of the current
// lease may record its result. If a run dies mid-send, the lease expires
// and the next run takes the message over with the SAME idempotency key, so
// Resend does not send it twice within its 24-hour key retention.
//
// Never throws: email problems must not affect orders or payments.

type Db = SupabaseClient<Database>;

export type WorkerTransport = { name: string; send(input: SendInput): Promise<SendOutcome> };

export type WorkerDeps = {
  db: Db;
  // "resend" | "test" | "missing" — reported to the admin health panel.
  mode: string;
  // null = must not be sent from this deployment (recorded as skipped).
  transportFor(to: string): WorkerTransport | null;
  render(message: OutboxMessage): Promise<RenderedEmail | null>;
  now?: () => number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  // Upper bounds for one run (a serverless invocation).
  maxMessages?: number;
  timeBudgetMs?: number;
  batchSize?: number;
  leaseSeconds?: number;
  // Spacing between Resend calls: 150 ms keeps one worker under ~7 requests/s,
  // below Resend's default 10 requests/s per team.
  minIntervalMs?: number;
};

export type WorkerResult = {
  claimed: number;
  accepted: number;
  retried: number;
  failed: number;
  skipped: number;
  stale: number;
  errors: number;
};

export function idempotencyKey(m: Pick<OutboxMessage, "id" | "idempotency_generation">): string {
  return `rana-scent/${m.id}/${m.idempotency_generation}`;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function runEmailWorker(deps: WorkerDeps): Promise<WorkerResult> {
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  const sleep = deps.sleep ?? realSleep;
  const maxMessages = deps.maxMessages ?? 40;
  const budget = deps.timeBudgetMs ?? 40_000;
  const batchSize = deps.batchSize ?? 5;
  const minInterval = deps.minIntervalMs ?? 150;
  const started = now();
  const result: WorkerResult = { claimed: 0, accepted: 0, retried: 0, failed: 0, skipped: 0, stale: 0, errors: 0 };
  let nextSendAt = 0;
  // A system-level problem (configuration, quota, rate limit, outage) seen in this run.
  let systemFailure: Failure | null = null;
  // Stop sending for the rest of the run (configuration or quota problem).
  let halt: Failure | null = null;
  const quota: Quota = { daily: null, monthly: null };

  const finish = async (m: OutboxMessage, args: Partial<Database["public"]["Functions"]["finish_email_attempt"]["Args"]> & { p_outcome: string }) => {
    const { data, error } = await deps.db.rpc("finish_email_attempt", { p_id: m.id, p_lease: m.lease_token!, ...args });
    if (error) {
      // Leave it: the lease expires and the message is retried (same key).
      result.errors++;
      return;
    }
    if (data === "accepted") result.accepted++;
    else if (data === "retry_scheduled") result.retried++;
    else if (data === "failed") result.failed++;
    else if (data === "skipped") result.skipped++;
    else if (data === "stale") result.stale++;
  };

  const recordFailure = async (m: OutboxMessage, failure: Failure, provider: string) => {
    const delay = retryDelayMs(failure, m.attempts, now(), random);
    await finish(m, {
      p_outcome: delay === null ? "failed" : "retry",
      p_provider: provider,
      p_error_category: failure.category,
      p_error_code: failure.code,
      p_error: failure.message,
      p_retry_at: delay === null ? undefined : new Date(now() + delay).toISOString(),
      p_ambiguous: failure.ambiguous,
    });
  };

  const processOne = async (m: OutboxMessage) => {
    if (halt) {
      // Not attempted in this run: reschedule without calling Resend.
      await recordFailure(m, { ...halt, ambiguous: false }, "resend");
      return;
    }
    // 1. The frozen email (rendered once, on the first attempt).
    let content: RenderedEmail | null =
      m.html_body != null ? { subject: m.subject, html: m.html_body, text: m.text_body ?? "" } : null;
    if (!content) {
      const rendered = await deps.render(m);
      if (!rendered) {
        await finish(m, {
          p_outcome: "failed",
          p_error_category: "permanent",
          p_error_code: "render_failed",
          p_error: m.order_id ? "The order for this email could not be found" : "Unknown email type",
        });
        return;
      }
      const { data: stored, error } = await deps.db.rpc("store_email_render", {
        p_id: m.id,
        p_lease: m.lease_token!,
        p_subject: rendered.subject,
        p_html: rendered.html,
        p_text: rendered.text,
      });
      const row = Array.isArray(stored) ? stored[0] : null;
      if (error || !row?.html_body) {
        result.errors++;
        return;
      }
      content = { subject: row.subject, html: row.html_body, text: row.text_body ?? "" };
    }

    // 2. Who may receive it from this deployment.
    const transport = deps.transportFor(m.to_email);
    if (!transport) {
      await finish(m, {
        p_outcome: "skipped",
        p_error_category: "preview",
        p_error_code: "preview_blocked",
        p_error: "Not sent: this deployment only emails addresses on EMAIL_TEST_ALLOWLIST",
      });
      return;
    }

    // 3. Pace requests under Resend's per-team rate limit.
    const wait = nextSendAt - now();
    if (wait > 0) await sleep(wait);
    nextSendAt = now() + minInterval;

    const outcome = await transport.send({
      to: m.to_email,
      subject: content.subject,
      html: content.html,
      text: content.text,
      idempotencyKey: idempotencyKey(m),
      tags: { outbox_id: m.id, kind: m.kind },
    });
    if (outcome.quota.daily !== null) quota.daily = outcome.quota.daily;
    if (outcome.quota.monthly !== null) quota.monthly = outcome.quota.monthly;

    if (outcome.ok) {
      await finish(m, { p_outcome: "accepted", p_provider: outcome.provider, p_provider_message_id: outcome.messageId });
      return;
    }
    const failure = outcome.failure;
    if (failure.category !== "recipient" && failure.category !== "permanent") systemFailure = failure;
    if (failure.category === "config" || failure.category === "quota") halt = failure;
    if (failure.category === "rate_limited") {
      // Honour Retry-After before the next call; give up the run if it is long.
      const backoff = Math.max(1_000, failure.retryAfterMs ?? 1_000);
      if (backoff > 5_000) halt = failure;
      else nextSendAt = now() + backoff;
    }
    await recordFailure(m, failure, outcome.provider);
  };

  try {
    while (result.claimed < maxMessages && now() - started < budget) {
      const { data, error } = await deps.db.rpc("claim_email_batch", {
        p_limit: Math.min(batchSize, maxMessages - result.claimed),
        p_lease_seconds: deps.leaseSeconds ?? 120,
      });
      if (error) {
        result.errors++;
        break;
      }
      const batch = (data ?? []) as OutboxMessage[];
      if (!batch.length) break;
      result.claimed += batch.length;
      for (const m of batch) {
        try {
          await processOne(m);
        } catch {
          // Unexpected: the lease expires and the message is taken over later.
          result.errors++;
        }
      }
      if (halt) break;
    }
  } catch {
    result.errors++;
  }

  try {
    const failure = systemFailure as Failure | null;
    await deps.db.rpc("report_email_worker_run", {
      p_mode: deps.mode,
      p_accepted: result.accepted,
      p_error_category: failure?.category ?? "",
      p_error_code: failure?.code ?? "",
      p_error_message: failure?.message ?? "",
      p_quota_daily: quota.daily ?? undefined,
      p_quota_monthly: quota.monthly ?? undefined,
    });
  } catch {
    // Health reporting is best effort.
  }
  return result;
}

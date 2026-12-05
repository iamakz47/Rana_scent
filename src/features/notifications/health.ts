import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

// Email service health, shown persistently in the admin (it does not rely on
// email to report email problems). evaluateEmailHealth is pure and tested;
// loadEmailHealthFacts reads the facts with whichever client it is given
// (the staff member's own session in the admin, so RLS applies).

export type HealthIssue =
  | "not_configured"
  | "test_mode"
  | "no_recipient"
  | "notifications_off"
  | "config_error"
  | "quota"
  | "outage"
  | "rate_limited"
  | "failed"
  | "recipient_problem"
  | "stuck"
  | "scheduler_down"
  | "webhook_missing"
  | "awaiting_confirmation";

export type HealthLevel = "ok" | "warning" | "error";

export type HealthFacts = {
  mode: "resend" | "test" | "missing";
  production: boolean;
  webhookConfigured: boolean;
  recipients: number;
  orderNotificationsEnabled: boolean;
  health: Database["public"]["Tables"]["email_service_health"]["Row"] | null;
  failed: number;
  recipientProblems: number;
  oldestDueAt: string | null;
  awaitingConfirmation: number;
};

const severity: Record<HealthIssue, Exclude<HealthLevel, "ok">> = {
  not_configured: "error",
  test_mode: "warning",
  no_recipient: "error",
  notifications_off: "warning",
  config_error: "error",
  quota: "error",
  outage: "warning",
  rate_limited: "warning",
  failed: "error",
  recipient_problem: "error",
  stuck: "warning",
  scheduler_down: "warning",
  webhook_missing: "warning",
  awaiting_confirmation: "warning",
};

const MIN = 60_000;
const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : Number.NaN);

export function evaluateEmailHealth(f: HealthFacts, now = Date.now()): { level: HealthLevel; issues: HealthIssue[] } {
  const issues: HealthIssue[] = [];
  const h = f.health;
  if (f.mode === "missing") issues.push("not_configured");
  if (f.mode === "test" && f.production) issues.push("test_mode");
  if (f.recipients === 0) issues.push("no_recipient");
  if (!f.orderNotificationsEnabled) issues.push("notifications_off");

  const lastError = ms(h?.last_error_at);
  const lastAccepted = ms(h?.last_accepted_at);
  const errorIsCurrent = Number.isFinite(lastError) && !(lastAccepted > lastError);
  if (h?.config_error_since || (errorIsCurrent && h?.last_error_category === "config" && f.mode !== "missing")) {
    if (f.mode !== "missing") issues.push("config_error");
  } else if (errorIsCurrent && h?.last_error_category === "quota" && now - lastError < 26 * 60 * MIN) {
    issues.push("quota");
  } else if (errorIsCurrent && h?.last_error_category === "transient" && now - lastError < 2 * 60 * MIN) {
    issues.push("outage");
  } else if (errorIsCurrent && h?.last_error_category === "rate_limited" && now - lastError < 30 * MIN) {
    issues.push("rate_limited");
  }

  if (f.failed > 0) issues.push("failed");
  if (f.recipientProblems > 0) issues.push("recipient_problem");
  if (f.oldestDueAt && now - ms(f.oldestDueAt) > 10 * MIN) issues.push("stuck");
  // The once-a-minute Supabase Cron job writes this; silence means no automatic recovery.
  if (f.mode !== "test" && (!h?.scheduler_tick_at || now - ms(h.scheduler_tick_at) > 10 * MIN)) issues.push("scheduler_down");
  if (f.mode === "resend" && !f.webhookConfigured) issues.push("webhook_missing");
  if (f.webhookConfigured && f.awaitingConfirmation > 0) issues.push("awaiting_confirmation");

  const level: HealthLevel = issues.some((i) => severity[i] === "error") ? "error" : issues.length ? "warning" : "ok";
  return { level, issues };
}

export function issueSeverity(issue: HealthIssue) {
  return severity[issue];
}

type Db = SupabaseClient<Database>;

export async function loadEmailHealthFacts(
  db: Db,
  env: Pick<HealthFacts, "mode" | "production" | "webhookConfigured">,
  now = Date.now(),
): Promise<HealthFacts> {
  const week = new Date(now - 7 * 24 * 60 * MIN).toISOString();
  const twoHours = new Date(now - 2 * 60 * MIN).toISOString();
  const staffProblem = (statuses: string[]) =>
    db.from("email_messages").select("id", { count: "exact", head: true }).eq("audience", "staff").in("status", statuses).gte("created_at", week);
  const [settings, health, failed, problems, oldest, awaiting] = await Promise.all([
    db.from("notification_settings").select("staff_email, extra_recipients, order_notifications_enabled").eq("id", 1).maybeSingle(),
    db.from("email_service_health").select("*").eq("id", 1).maybeSingle(),
    staffProblem(["failed"]),
    staffProblem(["bounced", "complained", "suppressed"]),
    db.from("email_messages").select("next_attempt_at").in("status", ["pending", "retry_scheduled", "processing"])
      .lte("next_attempt_at", new Date(now).toISOString()).order("next_attempt_at").limit(1),
    db.from("email_messages").select("id", { count: "exact", head: true }).eq("status", "accepted").eq("provider", "resend")
      .lt("accepted_at", twoHours).gte("created_at", week),
  ]);
  const s = settings.data;
  const recipients = new Set([s?.staff_email ?? "", ...(s?.extra_recipients ?? [])].map((e) => e.trim().toLowerCase()).filter(Boolean)).size;
  return {
    ...env,
    recipients,
    orderNotificationsEnabled: s?.order_notifications_enabled ?? true,
    health: health.data ?? null,
    failed: failed.count ?? 0,
    recipientProblems: problems.count ?? 0,
    oldestDueAt: oldest.data?.[0]?.next_attempt_at ?? null,
    awaitingConfirmation: awaiting.count ?? 0,
  };
}

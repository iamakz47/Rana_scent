import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { evaluateEmailHealth, loadEmailHealthFacts, type HealthFacts, type HealthIssue, type HealthLevel } from "./health";
import { emailMode, isProductionDeployment, webhookSecret } from "./transport";

// Admin-side view of the email service: reads deployment configuration
// (never the secrets themselves, only whether they are present) plus the
// health facts the staff member's own session may read.

export type EmailHealthView = { level: HealthLevel; issues: HealthIssue[]; facts: HealthFacts };

export async function getEmailHealth(db: SupabaseClient<Database>, now = Date.now()): Promise<EmailHealthView> {
  const facts = await loadEmailHealthFacts(
    db,
    { mode: emailMode(), production: isProductionDeployment(), webhookConfigured: Boolean(webhookSecret()) },
    now,
  );
  return { ...evaluateEmailHealth(facts, now), facts };
}

// Pure helpers that turn an outbox row into what staff see. Shared by the
// settings page and the order page.

export type Tone = "neutral" | "gold" | "success" | "warning" | "danger";

export type NotifyCopy = {
  statuses: Record<string, string>;
  errors: Record<string, string>;
  notSentReasons: Record<string, string>;
  kinds: Record<string, string>;
};

export type EmailRowView = {
  status: string;
  error_code: string | null;
  last_error: string | null;
};

export function emailStatusTone(status: string): Tone {
  if (status === "delivered") return "success";
  if (status === "accepted") return "gold";
  if (status === "failed" || status === "bounced" || status === "complained" || status === "suppressed") return "danger";
  if (status === "retry_scheduled" || status === "delayed") return "warning";
  return "neutral";
}

// Statuses a person may send again (the database enforces the same rule).
export function canRetryEmail(status: string, kind: string): boolean {
  if (kind === "account_verification" || kind === "password_reset" || kind === "account_exists") return false;
  return status === "failed" || status === "bounced" || status === "suppressed";
}

// A human explanation, or null for healthy rows. Raw provider messages are
// shown only as a last resort (they are sanitised before being stored).
export function emailProblemText(row: EmailRowView, copy: NotifyCopy): string | null {
  if (row.status === "accepted" || row.status === "delivered" || row.status === "pending" || row.status === "processing") return null;
  if (row.error_code && copy.errors[row.error_code]) return copy.errors[row.error_code];
  if (row.error_code?.startsWith("provider_") && copy.errors.provider_failed) return copy.errors.provider_failed;
  if (row.last_error && copy.notSentReasons[row.last_error]) return copy.notSentReasons[row.last_error];
  if (row.status === "complained") return copy.errors.complaint ?? null;
  if (row.status === "suppressed") return copy.errors.suppressed ?? null;
  if (row.status === "delayed") return copy.errors.delivery_delayed ?? null;
  return row.last_error || null;
}

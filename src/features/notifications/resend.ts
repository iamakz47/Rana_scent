// Resend REST client (POST https://api.resend.com/emails) with error
// classification. Pure: no framework imports, so it is unit-tested with a
// mocked fetch. Uses the documented behaviour (resend.com/docs, Dec 2026):
//   * Idempotency-Key header, up to 256 characters, kept for 24 hours; a
//     reused key with a different body is rejected (409
//     invalid_idempotent_request); a key still in flight gives 409
//     concurrent_idempotent_requests.
//   * 429 rate_limit_exceeded (10 requests/second per team by default) with a
//     retry-after header; 429 daily_quota_exceeded / monthly_quota_exceeded,
//     which Resend does not queue or retry.
//   * 401/403 for missing, invalid, restricted or suspended keys and for an
//     unverified sending domain; 400/422 validation errors; 5xx outages.
//   * x-resend-daily-quota / x-resend-monthly-quota report usage.

export type FailureCategory = "transient" | "rate_limited" | "quota" | "config" | "recipient" | "permanent" | "ambiguous";

export type Failure = {
  category: FailureCategory;
  // Stable machine code; the admin shows a translated, human message for it.
  code: string;
  httpStatus: number | null;
  // The request may have reached Resend: keep the same idempotency key.
  ambiguous: boolean;
  // Provider-requested wait (Retry-After), if any.
  retryAfterMs: number | null;
  // Sanitised, short English summary for the log (never the API key or body).
  message: string;
};

export type Quota = { daily: number | null; monthly: number | null };

export type SendInput = {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
  tags?: Record<string, string>;
};

export type SendOutcome = ({ ok: true; messageId: string } | { ok: false; failure: Failure }) & {
  provider: string;
  quota: Quota;
};

export type ResendOptions = {
  apiKey: string;
  from: string;
  replyTo?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  endpoint?: string;
};

const DEFAULT_ENDPOINT = "https://api.resend.com/emails";

// Header values are seconds; Retry-After may also be an HTTP date.
export function parseRetryAfter(headers: Headers, now = Date.now()): number | null {
  const raw = headers.get("retry-after") ?? headers.get("ratelimit-reset");
  if (!raw) return null;
  const seconds = Number(raw.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 24 * 3600_000);
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, Math.min(date - now, 24 * 3600_000)) : null;
}

function quotaFrom(headers: Headers | null): Quota {
  const num = (name: string) => {
    const value = headers?.get(name);
    if (value == null || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  };
  return { daily: num("x-resend-daily-quota"), monthly: num("x-resend-monthly-quota") };
}

// Never let an address, key or token leak into the stored error text.
export function sanitizeError(text: string): string {
  return text
    .replace(/re_[A-Za-z0-9_]{8,}/g, "re_***")
    .replace(/whsec_[A-Za-z0-9+/=]{8,}/g, "whsec_***")
    .replace(/Bearer\s+\S+/gi, "Bearer ***")
    .replace(/[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"',;)]+/g, "<address>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

export function classifyResendError(status: number, name: string, message: string, headers: Headers): Failure {
  const retryAfterMs = parseRetryAfter(headers);
  const clean = sanitizeError(message || name || `HTTP ${status}`);
  const lower = `${name} ${message}`.toLowerCase();
  const failure = (category: FailureCategory, code: string, ambiguous = false, retry: number | null = null): Failure => ({
    category,
    code,
    httpStatus: status,
    ambiguous,
    retryAfterMs: retry,
    message: `Resend ${status} ${name || ""}: ${clean}`.replace(/\s+/g, " ").slice(0, 300),
  });

  if (status === 429) {
    if (name === "daily_quota_exceeded") return failure("quota", "daily_quota_exceeded");
    if (name === "monthly_quota_exceeded") return failure("quota", "monthly_quota_exceeded");
    return failure("rate_limited", "rate_limited", false, retryAfterMs);
  }
  if (status === 409) {
    if (name === "concurrent_idempotent_requests") return failure("transient", "idempotency_in_progress", true, retryAfterMs);
    if (name === "invalid_idempotent_request") return failure("ambiguous", "idempotency_conflict", true);
    return failure("transient", "conflict", true, retryAfterMs);
  }
  if (status >= 500) {
    // The request may have been processed before the error: same key next time.
    return failure("transient", status === 503 ? "service_unavailable" : "server_error", true, retryAfterMs);
  }
  if (status === 401 || status === 403) {
    if (name === "missing_api_key") return failure("config", "missing_api_key");
    if (name === "restricted_api_key" && /not active/.test(lower)) return failure("config", "inactive_api_key");
    if (name === "restricted_api_key") return failure("config", "restricted_api_key");
    if (name === "suspended_api_key") return failure("config", "suspended_api_key");
    if (/api key/.test(lower)) return failure("config", "invalid_api_key");
    if (/testing emails to your own email/.test(lower)) return failure("config", "domain_not_verified");
    if (/domain/.test(lower) && /not verified|verify/.test(lower)) return failure("config", "domain_not_verified");
    return failure("config", "not_authorized");
  }
  if (status === 400 || status === 422) {
    if (name === "invalid_idempotency_key") return failure("permanent", "invalid_idempotency_key");
    if (name === "invalid_from_address" || /`from`|from address|from field/.test(lower)) return failure("config", "invalid_from_address");
    if (/`to`|recipient|to field|invalid email|email address/.test(lower)) return failure("recipient", "invalid_recipient");
    return failure("permanent", "invalid_request");
  }
  if (status === 408) return failure("transient", "timeout", true, retryAfterMs);
  return failure("permanent", `http_${status}`);
}

export async function sendViaResend(options: ResendOptions, input: SendInput): Promise<SendOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const tags = Object.entries(input.tags ?? {})
    .filter(([name, value]) => /^[A-Za-z0-9_-]{1,256}$/.test(name) && /^[A-Za-z0-9_-]{1,256}$/.test(value))
    .map(([name, value]) => ({ name, value }));
  let res: Response;
  try {
    res = await fetchImpl(options.endpoint ?? DEFAULT_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": input.idempotencyKey.slice(0, 256),
        "User-Agent": "rana-scent-notifications/1.0",
      },
      body: JSON.stringify({
        from: options.from,
        to: [input.to],
        subject: input.subject,
        html: input.html,
        text: input.text,
        ...(options.replyTo ? { reply_to: options.replyTo } : {}),
        ...(tags.length ? { tags } : {}),
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      cache: "no-store",
    });
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      provider: "resend",
      quota: quotaFrom(null),
      failure: {
        category: "transient",
        code: timeout ? "timeout" : "network_error",
        httpStatus: null,
        // We cannot know whether Resend received it.
        ambiguous: true,
        retryAfterMs: null,
        message: timeout ? "No answer from Resend within 10 seconds" : `Network error reaching Resend (${error instanceof Error ? error.name : "unknown"})`,
      },
    };
  }

  const quota = quotaFrom(res.headers);
  const body = (await res.json().catch(() => null)) as { id?: unknown; name?: unknown; message?: unknown } | null;
  if (res.ok) {
    const id = typeof body?.id === "string" ? body.id : "";
    if (id) return { ok: true, provider: "resend", quota, messageId: id };
    // 2xx without an id: probably sent, but unconfirmed.
    return {
      ok: false,
      provider: "resend",
      quota,
      failure: { category: "transient", code: "malformed_response", httpStatus: res.status, ambiguous: true, retryAfterMs: null, message: "Resend answered without a message id" },
    };
  }
  const name = typeof body?.name === "string" ? body.name : "";
  const message = typeof body?.message === "string" ? body.message : "";
  return { ok: false, provider: "resend", quota, failure: classifyResendError(res.status, name, message, res.headers) };
}

import "server-only";
import { sendViaResend, type SendInput, type SendOutcome } from "./resend";

// Email delivery configuration. Server-only; the API key never reaches the
// browser, the database or the admin pages.
//
//   RESEND_API_KEY        Resend API key (a "Sending access" key restricted to
//                         the sending domain is enough).
//   EMAIL_FROM            e.g. "Rana Scent <orders@mail.example.com>", on a
//                         domain verified in Resend. RESEND_FROM_EMAIL and
//                         ORDER_EMAIL_FROM are accepted as aliases.
//   EMAIL_REPLY_TO        optional reply-to address.
//   RESEND_WEBHOOK_SECRET signing secret of the Resend webhook (whsec_…).
//   EMAIL_TEST_ALLOWLIST  outside the production deployment, real sending is
//                         limited to these addresses or "@domain" entries, so
//                         previews and tests can never email real customers.
//   EMAIL_PROVIDER=test   forces the test adapter (ignored in production).
//
// Production without a key or sender is a configuration ERROR (visible in
// the admin and retried later), never a silent "test" send. Elsewhere the
// test adapter records emails without sending them.

export type Transport = { name: string; send(input: SendInput): Promise<SendOutcome> };

export type EmailConfig =
  | { mode: "resend"; apiKey: string; from: string; replyTo?: string }
  | { mode: "test" }
  | { mode: "missing"; missing: Array<"RESEND_API_KEY" | "EMAIL_FROM"> };

type Env = Record<string, string | undefined>;

export function isProductionDeployment(env: Env = process.env): boolean {
  return env.VERCEL_ENV === "production";
}

export function fromAddress(env: Env = process.env): string {
  return (env.EMAIL_FROM || env.RESEND_FROM_EMAIL || env.ORDER_EMAIL_FROM || "").trim();
}

export function emailConfig(env: Env = process.env): EmailConfig {
  const production = isProductionDeployment(env);
  if (env.EMAIL_PROVIDER === "test" && !production) return { mode: "test" };
  const apiKey = (env.RESEND_API_KEY ?? "").trim();
  const from = fromAddress(env);
  const fromValid = /^[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+$|^[^<>]*<[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+>$/.test(from);
  if (apiKey && fromValid) return { mode: "resend", apiKey, from, replyTo: env.EMAIL_REPLY_TO?.trim() || undefined };
  if (!production) return { mode: "test" };
  return {
    mode: "missing",
    missing: [...(apiKey ? [] : ["RESEND_API_KEY" as const]), ...(fromValid ? [] : ["EMAIL_FROM" as const])],
  };
}

export function emailMode(env: Env = process.env): EmailConfig["mode"] {
  return emailConfig(env).mode;
}

export function webhookSecret(env: Env = process.env): string | undefined {
  const secret = (env.RESEND_WEBHOOK_SECRET ?? "").trim();
  return secret.startsWith("whsec_") ? secret : undefined;
}

export function recipientAllowed(to: string, env: { production: boolean; allowlist: string }): boolean {
  if (env.production) return true;
  const address = to.trim().toLowerCase();
  return env.allowlist
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) => (entry.startsWith("@") ? address.endsWith(entry) : address === entry));
}

export const sentInTest: SendInput[] = [];

export const testTransport: Transport = {
  name: "test",
  async send(input) {
    sentInTest.push(input);
    if (sentInTest.length > 200) sentInTest.shift();
    return { ok: true, provider: "test", messageId: `test_${input.idempotencyKey.replace(/[^A-Za-z0-9_-]/g, "_")}`, quota: { daily: null, monthly: null } };
  },
};

function missingTransport(missing: string[]): Transport {
  return {
    name: "resend",
    async send() {
      return {
        ok: false,
        provider: "resend",
        quota: { daily: null, monthly: null },
        failure: {
          category: "config",
          code: "not_configured",
          httpStatus: null,
          ambiguous: false,
          retryAfterMs: null,
          message: `Email is not configured on the server (missing ${missing.join(", ")})`,
        },
      };
    },
  };
}

export function resendTransport(config: { apiKey: string; from: string; replyTo?: string }, fetchImpl?: typeof fetch): Transport {
  return { name: "resend", send: (input) => sendViaResend({ ...config, fetchImpl }, input) };
}

// The transport for one recipient, applying the non-production guard.
// null = must not be sent from this deployment (recorded as skipped).
export function transportFor(to: string, env: Env = process.env): Transport | null {
  const config = emailConfig(env);
  if (config.mode === "test") return testTransport;
  if (config.mode === "missing") return missingTransport(config.missing);
  const allowed = recipientAllowed(to, { production: isProductionDeployment(env), allowlist: env.EMAIL_TEST_ALLOWLIST ?? "" });
  return allowed ? resendTransport(config) : null;
}

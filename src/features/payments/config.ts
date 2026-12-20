import "server-only";

// Payment configuration (server-only; nothing here reaches the browser).
//
// Online card/KNET payment (one provider at a time):
//   PAYMENTS_PROVIDER        "maakpay" | "tap" | "mock". Unset = unavailable.
//                            When "maakpay", Tap takes no new payments (its
//                            historical payments and refunds keep working).
//
//   MaakPay (KlickPay API v3, https://maakpay.com/KP-APID/):
//   MAAKPAY_CLIENT_ID        client-id issued by KlickPay.
//   MAAKPAY_CLIENT_SECRET    client-secret issued by KlickPay.
//   MAAKPAY_ACCESS_TOKEN     alternative to the two above: a long-life "web
//                            access token" generated in the KlickPay merchant
//                            dashboard (Account → Generate Access Token), sent
//                            as the bearer token. Used only when no client-id /
//                            client-secret pair is set. Server-side only.
//   MAAKPAY_WEBHOOK_SECRET   the secret_key registered with POST /webhooks/config.
//   MAAKPAY_ENV              "sandbox" (default) | "production".
//   MAAKPAY_API_BASE         sandbox default https://api.staging.klick-pay.com/v3.
//                            Production has no published URL: it must be set
//                            explicitly, as confirmed in writing by KlickPay.
//   MAAKPAY_LIVE_ENABLED     must be "true" before production is used.
//   MAAKPAY_PAYMENT_ENDPOINT "general-link" (default: hosted page with every
//                            method enabled on the account) | "knet" | "mpgs"
//                            | "apple-pay" | "google-pay" | "samsung-pay".
//
//   Tap (historical provider):
//   TAP_SECRET_KEY / TAP_LIVE_ENABLED / TAP_SOURCE_ID / TAP_API_BASE.
//
// Buy now, pay later (independent of the above):
//   DEEMA_API_KEY            merchant API key (sent as "Authorization: Basic <key>").
//   DEEMA_ENV                "sandbox" (default) | "production".
//   DEEMA_LIVE_ENABLED       must be "true" before production is used.
//   DEEMA_WEBHOOK_SECRET     value of the custom header configured on the
//                            Deema merchant portal webhook.
//   DEEMA_WEBHOOK_HEADER     name of that header (default x-rana-webhook-secret).
//
// The mock provider is for local development, CI and preview testing. It is
// refused on the Vercel production deployment, always.

export type DisabledReason =
  | "not_configured"
  | "live_key_not_enabled"
  | "mock_in_production"
  | "invalid_key"
  | "production_base_missing";

export const maakpayEndpoints = ["general-link", "knet", "mpgs", "apple-pay", "google-pay", "samsung-pay"] as const;
export type MaakpayEndpoint = (typeof maakpayEndpoints)[number];

export const MAAKPAY_SANDBOX_BASE = "https://api.staging.klick-pay.com/v3";

export type MaakpayCredentials = { clientId: string; clientSecret: string } | { accessToken: string };

export type MaakpayConfig = {
  kind: "maakpay";
  credentials: MaakpayCredentials;
  webhookSecret: string;
  live: boolean;
  apiBase: string;
  endpoint: MaakpayEndpoint;
};

export type PaymentsConfig =
  | { kind: "disabled"; reason: DisabledReason }
  | { kind: "tap"; secretKey: string; live: boolean; sourceId: string; apiBase: string }
  | MaakpayConfig
  | { kind: "mock" };

export type DeemaConfig =
  | { kind: "disabled"; reason: DisabledReason }
  | { kind: "deema"; apiKey: string; live: boolean; apiBase: string; webhookSecret: string; webhookHeader: string };

export function isProductionDeployment(): boolean {
  return process.env.VERCEL_ENV === "production";
}

const clean = (value: string | undefined) => (value ?? "").trim();

function getTapConfig(): PaymentsConfig {
  const secretKey = process.env.TAP_SECRET_KEY ?? "";
  const live = secretKey.startsWith("sk_live_");
  if (!secretKey.startsWith("sk_test_") && !live) return { kind: "disabled", reason: "invalid_key" };
  if (live && process.env.TAP_LIVE_ENABLED !== "true") return { kind: "disabled", reason: "live_key_not_enabled" };
  const sourceId = process.env.TAP_SOURCE_ID || "src_all";
  const apiBase = (process.env.TAP_API_BASE || "https://api.tap.company/v2").replace(/\/$/, "");
  return { kind: "tap", secretKey, live, sourceId, apiBase };
}

export function getMaakpayConfig(): MaakpayConfig | { kind: "disabled"; reason: DisabledReason } {
  const clientId = clean(process.env.MAAKPAY_CLIENT_ID);
  const clientSecret = clean(process.env.MAAKPAY_CLIENT_SECRET);
  const accessToken = clean(process.env.MAAKPAY_ACCESS_TOKEN);
  const webhookSecret = clean(process.env.MAAKPAY_WEBHOOK_SECRET);
  // The client-id / client-secret pair (short-lived tokens) wins when both are set.
  const credentials: MaakpayCredentials | null =
    clientId && clientSecret ? { clientId, clientSecret } : accessToken ? { accessToken } : null;
  if (!credentials) return { kind: "disabled", reason: "not_configured" };
  const live = clean(process.env.MAAKPAY_ENV) === "production";
  let apiBase = clean(process.env.MAAKPAY_API_BASE).replace(/\/$/, "");
  if (live) {
    if (process.env.MAAKPAY_LIVE_ENABLED !== "true") return { kind: "disabled", reason: "live_key_not_enabled" };
    // No published production URL: never fall back to a guessed one.
    if (!apiBase || apiBase === MAAKPAY_SANDBOX_BASE) return { kind: "disabled", reason: "production_base_missing" };
  } else {
    apiBase ||= MAAKPAY_SANDBOX_BASE;
  }
  if (!/^https:\/\//.test(apiBase)) return { kind: "disabled", reason: "invalid_key" };
  const requested = clean(process.env.MAAKPAY_PAYMENT_ENDPOINT) as MaakpayEndpoint;
  const endpoint = maakpayEndpoints.includes(requested) ? requested : "general-link";
  return { kind: "maakpay", credentials, webhookSecret, live, apiBase, endpoint };
}

// The provider used for new online (card/KNET) payments.
export function getPaymentsConfig(): PaymentsConfig {
  const provider = process.env.PAYMENTS_PROVIDER;
  if (provider === "mock") {
    return isProductionDeployment() ? { kind: "disabled", reason: "mock_in_production" } : { kind: "mock" };
  }
  if (provider === "maakpay") return getMaakpayConfig();
  if (provider === "tap") return getTapConfig();
  return { kind: "disabled", reason: "not_configured" };
}

// Tap stays reachable for historical charges/refunds even when it no longer
// takes new payments.
export function getTapConfigForExisting(): PaymentsConfig {
  return process.env.TAP_SECRET_KEY ? getTapConfig() : { kind: "disabled", reason: "not_configured" };
}

export function onlinePaymentsAvailable(): boolean {
  return getPaymentsConfig().kind !== "disabled";
}

export function getDeemaConfig(): DeemaConfig {
  const apiKey = clean(process.env.DEEMA_API_KEY);
  if (!apiKey) return { kind: "disabled", reason: "not_configured" };
  const live = clean(process.env.DEEMA_ENV) === "production";
  if (live && process.env.DEEMA_LIVE_ENABLED !== "true") return { kind: "disabled", reason: "live_key_not_enabled" };
  return {
    kind: "deema",
    apiKey,
    live,
    apiBase: live ? "https://api.deema.me" : "https://sandbox-api.deema.me",
    webhookSecret: clean(process.env.DEEMA_WEBHOOK_SECRET),
    webhookHeader: clean(process.env.DEEMA_WEBHOOK_HEADER).toLowerCase() || "x-rana-webhook-secret",
  };
}

export function deemaAvailable(): boolean {
  return getDeemaConfig().kind === "deema";
}

// Safe summary for the admin settings page: never includes a secret.
export type ProviderStatus = "not_configured" | "sandbox" | "production" | "blocked";
export function providerStatus(config: { kind: string; live?: boolean } & Partial<{ reason: DisabledReason }>): {
  status: ProviderStatus;
  reason?: DisabledReason;
} {
  if (config.kind === "disabled") {
    return config.reason === "not_configured" ? { status: "not_configured" } : { status: "blocked", reason: config.reason };
  }
  return { status: config.live ? "production" : "sandbox" };
}

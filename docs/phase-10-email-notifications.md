# Phase 10 — Order email notifications (Resend)

_Written 2026-12-05. Technical handover. The owner's plain-language guide is
`docs/email-notifications-owner-guide.md`._

The store owner gets an email for every **confirmed** order:

- **Cash on delivery:** as soon as the order is saved.
- **Online payment (Tap):** only after the payment provider has **verified** the
  capture server-side and the amount matched (`record_payment_result`). Never
  for unpaid, declined, cancelled, expired or abandoned checkouts, and never twice
  for repeated payment webhooks or a double-submitted checkout.

Email can never block or slow down an order: the email is a database row
written in the same transaction as the order, and sending happens afterwards.

![Arabic order email](email-notifications/email-owner-ar-desktop.png)

More previews: `docs/email-notifications/` (English desktop, Arabic and English
mobile with a paid order, and the test email).

## Architecture

```
place_order / record_payment_result (one transaction)
  └─ trigger private.order_email_events
       └─ private.enqueue_email → public.email_messages   (one row per recipient)
                                     │
   ┌─────────────────────────────────┼───────────────────────────────────────┐
   │ 1. right after the request:  after() → dispatchEmails()                 │
   │ 2. every minute: Supabase Cron → private.email_scheduler_tick()         │
   │      → (only if something is due) pg_net POST /api/notifications/worker │
   │ 3. daily backstop: Vercel cron /api/cron/reconcile                      │
   └─────────────────────────────────┬───────────────────────────────────────┘
                                     ▼
   runEmailWorker: claim_email_batch (lease, SKIP LOCKED)
     → render once, freeze html/text in the row (store_email_render)
     → POST api.resend.com/emails with Idempotency-Key + tags {outbox_id, kind}
     → finish_email_attempt (accepted | retry_scheduled | failed | skipped)
                                     ▼
   Resend webhook → /api/webhooks/resend (Svix signature) → record_email_event
     → delivered / delayed / bounced / complained / suppressed / failed
```

| Piece | File |
| --- | --- |
| Database: states, leases, events, health, scheduler, retention | `supabase/migrations/20261205090000_email_delivery_reliability.sql` |
| API grants | `supabase/migrations/20261205090100_email_delivery_api_grants.sql` |
| Read-only checks (CI) | `supabase/verify/phase10_verify.sql` |
| Resend HTTP client + error classification | `src/features/notifications/resend.ts` |
| Back-off policy | `src/features/notifications/retry-policy.ts` |
| Worker (claim → render → send → record) | `src/features/notifications/worker.ts` |
| Configuration, preview guard | `src/features/notifications/transport.ts` |
| Order snapshot loader / owner email | `order-snapshot.ts`, `owner-email.ts`, `render.ts` |
| Webhook verification and parsing | `src/features/notifications/webhook.ts` |
| Health rules | `health.ts`, `admin-status.ts`, `admin-view.ts` |
| Routes | `src/app/api/notifications/worker`, `src/app/api/webhooks/resend`, `src/app/api/notifications/health` |
| Admin | `src/features/admin/notifications/*`, settings page, dashboard banner, order page |

### The email content

Built from the order **snapshot** (order lines, variant labels, free
fragrances per device, offer/bundle components with colours, discount code,
totals in fils), not from the live catalogue. The only live read is a product
photo for the thumbnail (JPEG/PNG preferred for Outlook; https only; alt text;
a "No photo" box when missing or blocked). Customer text is HTML-escaped;
links are https only; no card data or payment tokens exist in the database
to leak. HTML uses tables and inline styles (Gmail, Outlook, Apple Mail),
`dir="rtl"`/`lang` for Arabic, a plain-text part, a preheader and a
bullet-proof button. Kuwait time (`Asia/Kuwait`).

The owner's language (Arabic default, or English) is chosen in the admin.

## Reliability

**States:** `pending` → `processing` → `accepted` (Resend took it) →
`delivered` (recipient's server confirmed, via webhook). Problems:
`retry_scheduled`, `delayed`, `bounced`, `complained`, `suppressed`, `failed`,
`skipped` (intentionally not sent, e.g. notifications off, preview site).

**Exactly-once is not possible over a network; this is what is guaranteed:**

- Each recipient's email is one row, unique per order + recipient
  (`email_messages_owner_order_once`), so a repeated payment webhook or a
  double-submitted checkout cannot create a second email.
- Each attempt sends `Idempotency-Key: rana-scent/<row id>/<generation>`.
  Resend keeps keys for **24 hours**: a retry with the same key within that
  window returns the original result instead of sending again.
- The generation only changes when we **know** the previous attempt was not
  sent (4xx rejection, 429, quota). After an **ambiguous** outcome (timeout,
  network error, 5xx, crash mid-send, 409 "in progress") the same key is
  reused.
- If an ambiguous message still isn't confirmed after **23 hours** (just
  before Resend forgets the key), automatic retries stop and it is marked
  `failed / outcome_unknown` for a human to decide, instead of risking a
  duplicate. The Resend `email.sent` webhook carries our `outbox_id` tag, so it
  usually resolves an ambiguous attempt long before that.
- The rendered email is frozen on the first attempt, so a retry is
  byte-identical (Resend rejects a reused key with a different body).

**Leases:** a worker claims rows with `FOR UPDATE SKIP LOCKED` and a 120 s
lease. Only the current lease holder may record the result; a crashed
worker's row is taken over after the lease expires (marked ambiguous, same
key). Any number of workers can run at once.

**Back-off** (`retry-policy.ts`), at most 12 attempts and a 22-hour deadline:

| Problem | Next try |
| --- | --- |
| Network, timeout, 5xx | 30 s × 2ⁿ⁻¹, capped at 2 h, 50–100 % jitter, never sooner than `Retry-After` |
| 429 rate limit | `Retry-After` + ≤1 s jitter (the run stops if it is longer than 5 s) |
| Daily quota | just after midnight UTC (03:00 Kuwait) |
| Monthly quota | every ~6 h until the deadline |
| Configuration (key, domain, sender) | 10 min × 2ⁿ⁻¹, capped at 4 h; the run stops after the first such error so a broken setup is not hammered |
| Invalid recipient, other 4xx, idempotency conflict | never automatically — shown to the owner with a Retry button |

Manual retry (owner/admin, or staff who manage orders) starts a new
generation and attempt count; limited to 20 manual retries per email.

**Scheduler.** Vercel Hobby crons run once a day, so the per-minute schedule
lives in the database: Supabase Cron job `rana-email-worker` (`* * * * *`)
records a heartbeat and, **only when something is due**, calls the worker URL
with `pg_net`. The URL and a random token are stored in **Supabase Vault**
(`email_worker_url`, `email_worker_token`); the worker asks the database to
check the token (`email_worker_token_ok`), so the token is never in Vercel or
in code. Without the Vault secrets the system still works (send-after-order
plus the daily Vercel cron), only slower to recover.

**Retention** (daily, `rana-email-retention`): frozen bodies cleared 30 days
after a message settles; webhook events kept 180 days; outbox rows kept 13
months. Orders, payments and their history are never touched.

## Webhook

`POST /api/webhooks/resend`. Verifies the Svix signature
(`svix-id`, `svix-timestamp`, `svix-signature`; HMAC-SHA256 over
`id.timestamp.body`, key rotation supported, 5-minute replay window) on the
raw body before parsing; 256 KB limit. Duplicates are recorded once (keyed by
`svix-id`); events can only move a message forward (sent → delayed →
delivered → bounced/complained), so out-of-order delivery is safe. A
database error returns 500 so Resend retries. Only delivery facts are stored
(type, Resend id, bounce type/message), not subjects or bodies.

## Admin

Settings → **Email notifications** (owner and admin only):
service status with plain-language problems, last confirmed delivery, last
email sent, automatic-retry heartbeat, delivery tracking, monthly usage;
on/off; main address + up to 5 more (validated, lower-cased, no duplicates —
also enforced by a database check); email language; customer emails and
low-stock alerts; **Send test email** (10 per 10 minutes); recent
notifications with status, next retry time, human explanation and **Retry** /
**Retry all failed**. The dashboard shows a red banner when email needs
attention. Each order page lists its emails with the same statuses. All of it
in Arabic and English. Secrets are never shown; the page only says whether
they are set.

`GET /api/notifications/health` returns only `{ ok, status }` (for an uptime
monitor), never details.

## Configuration (one-time, by whoever owns the accounts)

Server-only environment variables in **Vercel → Project → Settings →
Environment Variables** (Production):

| Name | Value |
| --- | --- |
| `RESEND_API_KEY` | A Resend API key with **Sending access**, restricted to the store's domain |
| `EMAIL_FROM` | e.g. `Rana Scent <orders@send.<your-domain>>` on the verified domain (`RESEND_FROM_EMAIL` is accepted too) |
| `RESEND_WEBHOOK_SECRET` | The webhook's signing secret (`whsec_…`) |
| `EMAIL_REPLY_TO` | Optional: where replies go |
| `EMAIL_TEST_ALLOWLIST` | Optional, previews only: addresses/`@domains` a preview may email |
| `CRON_SECRET` | Already used by the daily reconcile cron |

None of these use the `NEXT_PUBLIC_` prefix, so they never reach the browser.
In production, a missing key or sender is shown in the admin as "not
configured" and emails wait (they are retried once it is fixed); outside
production, emails are recorded without being sent.

**Resend (account owned by the business, not a developer):**

1. Create the account with a business email; enable 2FA.
2. Domains → add a subdomain of the business's own domain (e.g.
   `send.ranascent.com`), add the DKIM, SPF (MX + TXT) records at the DNS
   provider, wait for **Verified**. Add DMARC on the main domain
   (`_dmarc` TXT, start with `p=none; rua=mailto:...`).
   `ranascent.vercel.app` cannot be used — Resend needs a domain you control.
3. API Keys → create key, permission **Sending access**, domain = that domain.
4. Webhooks → add `https://<production-domain>/api/webhooks/resend`, events:
   `email.sent`, `email.delivered`, `email.delivery_delayed`,
   `email.bounced`, `email.complained`, `email.suppressed`, `email.failed`.
   Copy the signing secret.

**Database (after this PR is approved and merged):**

1. Apply `20261205090000_email_delivery_reliability.sql` and
   `20261205090100_email_delivery_api_grants.sql` (Supabase MCP
   `apply_migration` or `supabase db push`). Safe on a live database: older
   code keeps working through compatibility wrappers.
2. Scheduler secrets, in the Supabase SQL editor (the token is generated in
   the database and never displayed):
   ```sql
   select vault.create_secret('https://<production-domain>/api/notifications/worker', 'email_worker_url');
   select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'email_worker_token');
   ```
3. Check: `select * from cron.job;` shows `rana-email-worker`; after a minute
   `select scheduler_tick_at from email_service_health;` is recent.

**Then:** set the Vercel variables, redeploy, open Admin → Settings → Email
notifications, enter the owner's address, press **Send test email**, and
confirm the status becomes **Delivered** and the email is in the inbox.

## Costs (checked 2026-12-05 on resend.com/pricing — recheck before buying)

Resend: **Free** 3,000 emails/month and **100/day**; **Pro $20/month**
50,000/month, no daily limit; Scale from $90. Each recipient counts as one
email. Overage on paid plans is optional (off by default) at $0.90 per 1,000.

Emails per order: 1 per owner recipient, plus customer emails if turned on
(confirmation/payment, processing, ready, out for delivery, delivered —
about 5 when the customer gave an email).

| Orders / month | Owner only (1 recipient) | Owner + customer emails (~6/order) |
| --- | --- | --- |
| 100 | 100 → Free | ~600 → Free |
| 500 | 500 → Free | ~3,000 → at the Free limit, and busy days exceed 100/day → **Pro $20** |
| 1,000 | 1,000 → Free (watch the 100/day cap on sale days) | ~6,000 → **Pro $20** |
| 5,000 | 5,000 → **Pro $20** | ~30,000 → **Pro $20** |

**Recommendation:** Resend Pro ($20/month) once customer emails are on or
from launch if budget allows — the Free plan's 100/day cap is easy to hit on a
promotion day. When a quota is reached nothing is lost: emails wait and are
sent when the quota resets (daily) or for up to ~26 hours (monthly), the admin
shows "quota used up", and anything still unsent can be retried after
upgrading.

Related platform costs: Supabase **Free pauses a project after a week of no
activity** and has no backups — use **Pro ($25/month)** for a live store.
Vercel's Hobby plan is for non-commercial use; a selling store should be on
Pro. (The plans currently in use could not be checked from here.)

## Monitoring

- Admin dashboard banner + settings status (the owner sees problems without
  relying on email).
- `GET /api/notifications/health` for an external uptime monitor (alert on 503).
- Resend dashboard → Emails / Logs for individual messages.
- `select * from email_service_health;` and
  `select status, count(*) from email_messages group by 1;` in Supabase.

## Troubleshooting

| Symptom (admin) | Fix |
| --- | --- |
| "Not set up on the server" | Set `RESEND_API_KEY` and `EMAIL_FROM` in Vercel, redeploy |
| "Domain isn't verified" | Resend → Domains: fix DNS records; `EMAIL_FROM` must use that domain |
| "API key is invalid" | Create a new Sending-access key, update Vercel, redeploy, delete the old key |
| "Quota used up" | Wait for the reset, or upgrade the Resend plan, then **Retry all failed** |
| "Automatic retries not running" | Check `cron.job` and the Vault secrets; the worker URL must be the production domain |
| "Delivery confirmation is off" | Add the Resend webhook and `RESEND_WEBHOOK_SECRET` |
| Bounced / suppressed | Correct the address; remove it from Resend → Suppressions only if the mailbox is fixed |
| "Unclear whether it was sent" | Check Resend → Emails for that time; retry only if it isn't there |

**Key rotation:** create the new key, update Vercel, redeploy, then delete the
old key in Resend. **Webhook secret rotation:** Resend → Webhooks → rotate;
update `RESEND_WEBHOOK_SECRET` and redeploy. **Worker token rotation:**
`select vault.update_secret((select id from vault.secrets where name='email_worker_token'), encode(extensions.gen_random_bytes(32),'hex'));`
— nothing else needs changing.

**Renewals to keep in someone's calendar:** the domain registration (if it
lapses, email stops), the Resend plan, Supabase and Vercel plans.

## Tests

- Unit (`npm test`): Resend client and error classification with a mocked
  `fetch` (200, 429 with Retry-After, daily/monthly quota, 500/503, timeout,
  network error, 401/403 key and domain errors, 422 recipient, 409s), back-off
  bounds, Svix signatures (official test vector, tampering, wrong secret,
  replay, rotation), owner email in Arabic/English (totals, variants, free
  fragrances, bundles, colours, escaping, https-only images, Kuwait time,
  no card data), health rules, configuration, admin wording.
- Database (`npm run test:db`, `tests/db/email-delivery.test.ts`): COD and
  verified online payment notify; declined/abandoned/under-paid don't;
  duplicate payment webhooks and duplicate checkout give one email; per-
  recipient fan-out; notifications off / no recipient; concurrent workers
  never double-send; outage retried with the same key; 429 with a new key;
  invalid recipient fails permanently; invalid key halts the run and recovers;
  missing production config; preview guard; crash/lease takeover with a late
  stale result ignored; 23-hour ambiguity stop; attempt limit; manual retry
  and permissions; retry-all; test email fan-out, rate limit and permissions;
  recipient validation and RLS; webhook delivered/duplicate/out-of-order/
  bounce/complaint/outbox-tag resolution/unmatched/service-only.
- Admin end-to-end (`npm run test:e2e:admin`, `e2e-admin/email-notifications.spec.ts`):
  settings form, validation, test email sent, failed email explained and
  retried, dashboard banner, Arabic RTL, support role denied, worker endpoint
  auth, public health, signed webhook.
- Verified locally: the per-minute Supabase Cron job runs and, with Vault
  secrets set, queues the authenticated `pg_net` call to the worker.

**Not verified:** real delivery through Resend. It needs the business's
domain, Resend account, key and webhook secret (see Configuration). Until an
email has actually arrived from production, delivery is unverified.

# Rana Scent — owner handover guide

The one practical guide for running the store. Details live in the linked
documents; this page tells you where to go. **No passwords or keys are
written here, and none ever should be.**

- Store: https://ranascent.vercel.app (Arabic `/ar`, English `/en`)
- Admin: https://ranascent.vercel.app/ar/admin/login

## 1. Admin access

- Staff sign in at `/ar/admin/login` (or `/en/admin/login`) with email and password.
- Roles: **Owner** (everything), **Manager**, **Editor** (products, photos,
  content), **Support** (orders and messages). Only the owner manages staff,
  settings, policies and email notifications.
- Add staff: Admin → Staff. Remove people who leave on the same day.
- Lost owner access: a developer can restore it from the Supabase SQL editor
  with `select private.bootstrap_owner('<user id>', '<name>');`
  (see `docs/phase-2-database.md`).

## 2. Products and photographs

- Admin → **Products**: create, edit, publish/unpublish. A product is only
  visible to customers when **Published**.
- Admin → **Media**: upload JPG/PNG/WebP photos (transparent PNGs are kept
  transparent). Each upload is automatically resized for phones and
  computers. Fill in the Arabic and English description (alt text).
- A photo that is used by a product shows **In use** and cannot be deleted.
  Deleting an unused photo also removes all its resized copies.
- Colour versions: each colour can have its own photos; the gallery switches
  with the colour. Details: `docs/phase-6-product-editor.md`.

## 3. Inventory and pricing

- Prices are entered in KWD with 3 decimals (e.g. `29.000`). The server always
  recalculates prices; what the browser shows is never trusted.
- Stock is per product/colour/size in the product editor. Low-stock alerts use
  the threshold in Admin → Settings (default 5).
- Bundle and offer stock is limited by the stock of the items inside them.
- **Complimentary fragrances**: each diffuser gives 0–4 free bottles (product
  editor → *Free fragrances*), in the 170 ml or 500 ml size you choose. When an
  order is placed, every free bottle is taken from the stock of the exact
  fragrance and size the customer picked (example: 500 ml stock 20, one diffuser
  with 4 × 500 ml free → 16). Free and paid bottles share the same stock, so a
  fragrance can't be oversold; cancelling an unpaid or cancelled order returns
  them once. Orders placed before this change are not touched.
- **Recommended spaces** (diffusers only): tick the spaces in the product editor;
  only the ticked ones appear on the product page under *Ideal spaces*. Nothing
  is ticked automatically.

## Delivery fees

- Any order containing a diffuser (also inside an offer) ships **free**.
- Otherwise delivery is free when the items total **after discounts is over
  KWD 20.000** (exactly 20.000 still pays the normal fee).
- Otherwise the fee set in Admin → Settings → Delivery applies.
- The rule is enforced by the database for both the checkout summary and the
  order; the product pages show the matching message.

## 4. Orders

- Admin → **Orders**: every order with status, payment, customer, address and
  email history. Move orders through *processing → ready → out for delivery →
  delivered*, or cancel.
- **Checkout is currently closed.** Cash on delivery and online payment are
  both **off** (Admin → Settings → Commerce). Do not turn them on until the
  launch checklist below is complete and you have approved it.
- Online payment (MaakPay; Tap for older orders) and deema are only marked
  *paid* after the server re-checks the payment with the provider and the
  amount and currency match the order exactly. A browser redirect never counts.
- Payment switches (Admin → Settings → Payments): **online payment**, **deema**
  and **cash on delivery** are independent and all **off**. The same page shows
  each provider's state (Not configured / Sandbox configured / Production
  configured / Enabled / Disabled) without ever showing a key.

## 5. Offers

Admin → **Offers**: bundles and free-fragrance offers with their own price,
dates and photos. Details: `docs/phase-7-offers-bundles.md`.

## 6. Policies

- Admin → **Policies** (owner only). Published: *Privacy and terms*,
  *Returns and exchanges*, *Delivery and shipping* — the official Arabic text
  from the signed company document. The **Arabic is authoritative**.
- The English translations carry a note that they are pending your approval.
  Read them, edit if needed, delete the note and click **Publish**.
- Refunds, Warranty and a separate Terms policy are not published; their pages
  show "not found" and `/terms` opens the combined privacy and terms page.
- Points in the policy text for you to decide (the text was **not** changed):
  company name differs from the letterhead (رنا سنت لحلول التعطير الذكية vs
  رنا سينت للعطور والبخور); 3-day return window and bank-only refunds; the
  24-hour delivery promise; the address/courier clause appears in two policies.

## 7. Email notifications

- You receive an email for every confirmed order (cash on delivery: at once;
  online: only after verified payment). Never duplicates, never for failed
  payments.
- Admin → Settings → **Email notifications**: main address, up to 5 more,
  language, on/off, **Send test email**, delivery status, retry.
- Full owner guide (Arabic/English): `docs/email-notifications-owner-guide.md`.
  Technical: `docs/phase-10-email-notifications.md`.
- **Not active yet:** needs the business's own Resend account and domain
  (checklist below). Until then order emails wait safely in the queue.

## 8. Hosting, subscriptions and monthly costs

| Service | What it does | Plan now | Cost |
| --- | --- | --- | --- |
| Vercel | Hosts the website | Hobby (free) | $0 — see note |
| Supabase | Database, logins, photo storage | Free | $0 |
| Resend | Sends order emails | Free (once created) | $0 — 3,000 emails/month, 100/day, 1 domain |
| GitHub | Source code | Free | $0 |
| Domain name | e.g. ranascent.com / .com.kw | Not bought | yearly fee at the registrar (typically ~$10–20/yr for .com; .kw domains cost more) |
| MaakPay (KlickPay) | KNET / cards / Apple Pay / Google Pay / Samsung Pay | Not contracted | fees under your MaakPay contract (customer pays no fee) |
| deema | Buy now, pay later | Not contracted | fees under your deema contract |
| Tap Payments | Previous provider (kept for old orders) | Not contracted | — |

Notes (prices as published by each provider; recheck before buying):

- **Vercel Hobby is for personal, non-commercial use** under Vercel's terms.
  A selling store should move to **Vercel Pro ($20/month per member)** before
  taking orders. This is the only recurring cost required for a compliant
  launch. Not upgraded — needs your approval.
- **Supabase Free pauses a project after about 7 days with no activity** and
  has no daily backups (500 MB database, 1 GB file storage). A live store with
  regular visitors stays active. Pro is $25/month if you later want backups
  and no pausing. Not upgraded.
- **Resend Free** is enough for owner order emails (100/day). Pro is $20/month.

## 9. Account ownership (make sure the business owns everything)

| Account | Current owner | Action |
| --- | --- | --- |
| Supabase organisation "Rana Scent" | organisation exists | Add the business email as **Owner**, enable 2FA |
| Vercel project `rana_scent` | team "ahmed-alzabadia-s-projects" (a personal account) | Transfer the project to a team owned by the business email, or add the business as owner |
| GitHub repository `iamakz47/Rana_scent` | personal account `iamakz47` | Transfer to a business GitHub account/organisation (Settings → Transfer) |
| Resend | not created | Create with the business email, enable 2FA |
| Domain registrar | not bought | Buy in the business's name, enable auto-renew and registrar lock |
| MaakPay / deema | not created | Merchant accounts in the company's name (commercial licence needed) |

Use a shared business mailbox (e.g. `admin@<domain>`) for all accounts and
keep 2FA recovery codes in a safe place.

## 10. Domain renewal

- Turn on **auto-renew** at the registrar and keep a valid card on file.
- If the domain expires, the website, order emails (Resend) and payment
  return pages all stop working.
- Calendar reminder: 30 days before the expiry date.

## 11. Basic troubleshooting

| Problem | What to do |
| --- | --- |
| Site shows old content after an edit | Pages refresh within about an hour; re-publishing the item refreshes it at once |
| Product not visible | Is it **Published**, with a price and stock, and is its category published? |
| Photo won't delete | It is **In use**: remove it from the product/offer first |
| Red email banner in admin | Open Email notifications, read the reason; orders are never affected |
| Site down / "project paused" | Supabase dashboard → project → **Restore** (free plan pause) |
| Can't sign in to admin | Use "forgot password"; if the owner is locked out, see section 1 |
| Payment marked unpaid but customer paid | Do not mark it paid by hand; the daily reconcile job re-checks Tap; contact the developer with the order number |

## 12. Demo catalogue cleanup (when real products are ready)

The current 33 demo products, offers and photos stay published until you
provide the official names, prices, specifications and stock. Then:

1. Send the official list (name AR/EN, price, specs, colours, stock) per product.
2. For each real product, **edit the matching demo product** (keeps its
   photos and gallery) or create a new one and pick existing photos from the
   Media library. Do not re-upload photos that are already there.
3. Set every demo product and offer that is not real to **Archived** (not
   deleted), check the shop, then wait a week.
4. In Media, photos showing **Unused** that are not real product photos can
   then be deleted (their resized copies go with them). Real photographs must
   be kept even if unused.
5. Delete archived demo products only after step 4, if at all.

## 13. Launch checklist (everything still needed from the business)

Tick in order. Nothing here requires a developer except where marked.

**A. Decisions and information**
- [ ] Approve the English policy translations (Admin → Policies).
- [ ] Confirm the company name and policy points in section 6.
- [ ] Official product list: names, prices, specs, colours, stock.
- [ ] Store contact email, phone and WhatsApp (Admin → Settings; currently empty).
- [ ] Owner notification email address (Admin → Settings → Email notifications; currently empty).
- [ ] Approve Vercel Pro ($20/month) for commercial use, or accept the Hobby-plan risk.

**B. Domain** (buy in the business's name; no purchase has been made)
- [ ] Register the domain, enable auto-renew and lock.
- [ ] Vercel → Project → Settings → Domains → add `<domain>` and `www.<domain>`;
      create the A/CNAME records **exactly as Vercel shows** at the registrar.
- [ ] Vercel → Environment Variables (Production): `NEXT_PUBLIC_SITE_URL=https://<domain>`, then redeploy.
      Tap payment return and webhook URLs follow this value automatically.
- [ ] Supabase → Authentication → URL Configuration: Site URL `https://<domain>`;
      add `https://<domain>/**` to Redirect URLs (keep the vercel.app entry until the switch is verified).
- [ ] Developer: update the scheduler URL in Supabase Vault (`email_worker_url`) to
      `https://<domain>/api/notifications/worker`.

**C. Resend (free plan)**
- [ ] Create the account with the business email; enable 2FA.
- [ ] Domains → add `send.<domain>`; add the DKIM, SPF (MX + TXT) records it shows;
      add `_dmarc.<domain>` TXT `v=DMARC1; p=none;`. Wait for **Verified**.
- [ ] API key with **Sending access** for that domain → Vercel variable `RESEND_API_KEY`.
- [ ] Vercel variable `EMAIL_FROM` = `Rana Scent <orders@send.<domain>>`.
- [ ] Webhooks → `https://<domain>/api/webhooks/resend`, events: sent, delivered,
      delivery_delayed, bounced, complained, suppressed, failed → signing secret
      into Vercel variable `RESEND_WEBHOOK_SECRET`. Redeploy.
- [ ] Admin → Settings → Email notifications → **Send test email** → confirm it
      arrives and shows **Delivered**. Only then is email considered working.
- Already done: database migrations, scheduler secrets in Vault and the
  per-minute scheduler (Supabase Cron) are live.

**D. MaakPay (online payment)**: verified on the KlickPay **staging** gateway (sandbox,
no real money) on 2026-12-20, using a staging **Web Access Token** from
`merchant.staging.klick-pay.com` (Settings → Web Access Token). Either credential
works: `MAAKPAY_ACCESS_TOKEN`, or `MAAKPAY_CLIENT_ID` + `MAAKPAY_CLIENT_SECRET`
(the pair wins when both are set). Server-side variables only.

What the staging tests showed (KNET test card 8888 8800 0000 0001, 09/30, PIN 0000):
- Paid, cancelled (KNET **Cancel** button), retry after cancel, duplicate returns
  and duplicate/forged webhooks all behave correctly; stock is deducted on order and
  restored on cancel or expiry (30 min; also cleared whenever an order is placed).
- The sandbox **cannot simulate a decline**: a wrong PIN or card number is still paid.
  An invalid expiry keeps the shopper on the KNET page; the order stays awaiting
  payment and can still be paid there.
- Payment links are **one-time**: a retry is a new order.
- Use the default `general-link` endpoint. `/payments/knet` links report "declined"
  before the shopper pays, so `MAAKPAY_PAYMENT_ENDPOINT=knet` must not be used.
- KlickPay only redirects shoppers back to **https** sites. If the return fails,
  KNET may auto-reverse the payment while KlickPay still reports it paid; a later
  refund then fails with "prior auto-reversal". Never test with an http return URL.
- **Refunds: one refund per payment.** Refund the whole intended amount in one
  request; a second request is rejected (shown as failed, nothing refunded).
  A partial refund must leave enough to cover KlickPay's fees. Without wallet
  balance a refund is accepted as *pending collection* (shown as "with provider").

- [ ] Merchant account in the company's name. Still to ask KlickPay / MaakPay:
  1. A **declined KNET test card** (the sandbox accepts every card).
  2. The **MPGS test cards and 3-DS values** for their staging gateway.
  3. In writing, the **production API base URL** (it is not published).
  4. The production Web Access Token or client credentials (only when going live).
- [ ] **Testers-only sandbox checkout on the live site** (owner authorised 2026-12-20).
      Vercel → Environment Variables → **Production**: `PAYMENTS_PROVIDER=maakpay`,
      `MAAKPAY_ENV=sandbox`, `MAAKPAY_ACCESS_TOKEN=<staging web token>`,
      `MAAKPAY_WEBHOOK_SECRET=<long random value>`, `CHECKOUT_TESTERS_ONLY=true`;
      redeploy. With a sandbox provider on Production, checkout is automatically
      limited to signed-in staff, and each order gets a "TEST ORDER" note.
      Customers see "Checkout opens soon". Deema and cash on delivery stay off.
- [ ] Admin → Settings → **Register webhook with MaakPay** (registers
      `https://<site>/api/payments/maakpay/webhook` with all 8 events).
- [ ] After testing: developer removes test orders and restores stock; switch online
      payment off and remove the sandbox variables before launch.
- [ ] Live (only after your written approval): `MAAKPAY_ENV=production`,
      `MAAKPAY_API_BASE=<URL confirmed by KlickPay>`, `MAAKPAY_LIVE_ENABLED=true`
      and production keys on Production, then switch on online payment.
      Optional: `MAAKPAY_PAYMENT_ENDPOINT` (default `general-link` = KlickPay page
      with every method enabled on your account).
- Tap: when `PAYMENTS_PROVIDER=maakpay`, Tap takes no new payments. Keep
  `TAP_SECRET_KEY` only if old Tap payments need refunds.

**D2. deema (buy now, pay later)** — code ready, not verified with real credentials.
MaakPay's documentation does not include deema, so deema is connected directly.
- [ ] deema merchant approval; sandbox API key from the deema merchant portal.
- [ ] Vercel variables on **Preview**: `DEEMA_API_KEY`, `DEEMA_ENV=sandbox`,
      `DEEMA_WEBHOOK_SECRET` (random value), optional `DEEMA_WEBHOOK_HEADER`
      (default `x-rana-webhook-secret`).
- [ ] deema portal → Webhooks: URL `https://<domain>/api/payments/deema/webhook`,
      custom header = `DEEMA_WEBHOOK_HEADER` with value `DEEMA_WEBHOOK_SECRET`.
- [ ] deema go-live checklist: sandbox success, cancel and refund tests (developer),
      plus the deema promotional widget if deema requires it (public widget key).
- [ ] Live (after your written approval): `DEEMA_ENV=production`,
      `DEEMA_LIVE_ENABLED=true`, production key, then switch on deema in
      Admin → Settings. deema decides eligibility; the minimum order is KWD 1.000.

**E. Ownership**
- [ ] Complete the transfers in section 9.

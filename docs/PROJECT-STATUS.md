# Rana Scent — project status and handover

_Last updated: 2026-12-05._

## Overview

A bilingual (Arabic RTL default, English LTR) e-commerce site for Rana Scent
(Kuwait): electronic scent diffusers, fragrance refills (aroma oils), sets
and accessories. Prices in Kuwaiti dinar (KWD), stored as integer fils.

- **Repository:** `iamakz47/Rana_scent` (public). Work happens on branch
  `claude/rana-scent-env-verify-6prcez`.
- **Merged:** PR #3 (Phase 0–1), PR #4 (Phase 2), PR #5 (Phase 3, `f83b9cc`). Phase 4 is on the
  working branch, awaiting review; it is not merged or deployed.
- **Hosting:** Vercel. Production `ranascent.vercel.app` builds from `main`;
  PR #3 has an automatic preview deployment.
- **Database:** Supabase project "Rana scent" (`fquqotnpvftmxgvmlqby`).
  Environment variables `NEXT_PUBLIC_SUPABASE_URL` and
  `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are set in Vercel and verified.
  Phase 2 and Phase 3 migrations are applied in production; the owner account
  is active. Production still uses the preview catalogue, with checkout closed.

## Stack

- Next.js 16.4 (App Router, Cache Components, Turbopack), React 19.3, TypeScript
- Tailwind CSS v4 with semantic design tokens in `src/app/globals.css`
- Motion for React, GSAP + ScrollTrigger, React `<ViewTransition>`, a small WebGL mist
- `@supabase/ssr` (browser, server and proxy clients ready; publishable key only)
- Zod for all untrusted input; Vitest unit tests; Playwright + axe end-to-end tests
- GitHub Actions CI: lint, types, unit, build, e2e

## Done

### Phase 0: foundations
- Project setup, security headers, locale routing (`/ar`, `/en`) via `src/proxy.ts`.
- Vetted agent skills saved in `.claude/skills/` (Anthropic frontend-design,
  Vercel React/Next, Supabase, GSAP).
- Tests: 18 unit and 39 end-to-end. These cover 7 screen widths × 2 languages for
  layout overflow, the axe accessibility audit, cart, filters, wishlist, the hero
  slider, header stability and the mobile menu.

### Phase 1: storefront prototype (sample data, real photos)
- **Design:** warm luxury palette (ivory `#F8F5EF`, beige, sand, espresso
  `#352A24`, muted gold `#B69A65`), with `.theme-dark` espresso sections. Fonts:
  Bodoni Moda (English display), Reem Kufi (Arabic display), Readex Pro (body).
  Documented in `docs/design-system.md`.
- **Header:** sticky and always visible. The earlier disappearing-header bug was
  caused by auto-hide on scroll plus a view-transition cross-fade; it's fixed.
- **Homepage order:** header → hero slider → categories → featured products →
  fragrance collections → scent experience → find your diffuser → brand story →
  featured sets → footer.
- **Hero slider:** admin-ready data model in `src/features/merchandising/hero-slides.ts`.
  Zod schemas; slides have position, enabled, draft/published, Arabic/English
  copy, CTA links (internal paths only) and desktop/mobile images. The autoplay
  interval is set in seconds (default 4). The carousel is accessible: pause/play,
  dots, swipe, RTL-aware, and no autoplay under reduced motion. The accessories
  slide is disabled until accessory photos exist.
- **Categories:** Electronic Diffusers (الفواحات الإلكترونية), Fragrance Refills
  (عبوات العطر), Diffuser Accessories (إكسسوارات الفواحات). The model has image,
  position, enabled and `showOnHome`.
- **Pages:** shop (search, filters, sort in the URL), collections, product pages
  (gallery, variants, stock, compatibility, fragrance notes, provisional specs,
  related products, JSON-LD), cart drawer, cart page, wishlist (stored locally),
  about, contact, FAQ, shipping, privacy, terms (marked drafts), 404.
- **Images:** only real Rana Scent photos, in `public/images/products/`. Anything
  without a photo shows a "Photo coming soon" panel.

### Phase 2: database and admin foundation (branch `claude/rana-scent-env-verify-6prcez`)
- Supabase migrations with RLS on every table, staff roles and permissions,
  escalation guard, owner bootstrap, audit log, atomic inventory, media bucket.
  **Tested locally only; not yet applied to the hosted project.**
- Secure admin at `/ar/admin` (`/en/admin`): sign-in, sign-out, password
  recovery, no public sign-up; dashboard with real figures; products,
  categories, inventory, homepage slider (interval stored in Supabase),
  sections, media library, staff, settings; honest pending pages for orders,
  customers, promotions and finance.
- Storefront reads Supabase when `CATALOG_SOURCE=supabase`; until then it keeps
  the preview catalog.
- Details, go-live steps and owner bootstrap: `docs/phase-2-database.md`.

### Phase 2 handover: remaining steps (needs database access)
State on 2026-11-10: the six Phase 2 migrations are live on `fquqotnpvftmxgvmlqby`;
PR #4 is green and unmerged; `20261107090000_explicit_api_grants.sql` is pending.
A session with the Supabase connector authorised for the Rana Scent
organisation (never MicroLine, `dvbkboovmuhrwpgfdhez`) should:
1. `list_projects` and confirm `fquqotnpvftmxgvmlqby` before every write.
2. `list_migrations`: expect the six Phase 2 versions and not `20261103090500`.
3. Apply only `20261107090000_explicit_api_grants.sql` (grants/revokes only).
4. Run `supabase/verify/phase2_verify.sql`; all 23 rows must be `ok = true`.
5. Repeat the public anonymous checks (catalog readable, private tables refused).
6. Merge PR #4 (owner-approved once checks pass); confirm Vercel serves
   `/ar/admin/login` and the storefront in both languages.
7. Owner: the owner signs in or is invited under Authentication → Users and
   confirms the email; look up that confirmed user by email, show the
   owner the id and email, and only after their explicit approval run
   `select private.bootstrap_owner('<id>', '<name>');`.

### Phase 3: checkout, orders, payments, delivery (PR pending)
Guest checkout (Arabic/English, mobile-first), server-side pricing, stock
reservation without overselling, discount codes, Kuwait delivery zones and
fees, cash on delivery, Tap hosted payments with verified webhooks, order
confirmation and tracking pages, and admin orders, customers, discounts,
delivery, payments settings and finance. Details and go-live steps:
`docs/phase-3-commerce.md`. Not applied to production yet.

### Phase 7: Offers & Bundles (PR pending)
The owner builds a bundle offer (pick existing products and quantities,
optionally lock a colour, type one final price) in the admin; customers
browse and buy it as one cart line with correct colours, free fragrances,
pricing and stock, built on the Phase 2 `bundle_items` table. Full details:
`docs/phase-7-offers-bundles.md`. Not applied to production yet.

### Phase 4: accounts, email, refunds, launch readiness (awaiting review)
- Customer accounts:
  - sign-up with email verification, sign-in, password reset (bilingual
    emails), and no account enumeration;
  - rate-limited auth forms;
  - profile, saved addresses, order history and tracking;
  - explicit, secure linking of guest orders;
  - account deletion requests reviewed by staff.
- Email outbox, queued inside the order transaction: idempotent, with retries
  and an audit history per order.
  - 10 customer emails, 3 account emails and 5 staff alerts in Arabic and
    English.
  - The Resend adapter only emails real recipients on the production
    deployment; otherwise a test adapter records emails without sending.
- Refunds through the payment provider: full and partial, never sent twice,
  with failed refunds retryable by finance.
  - Cancelling a paid order opens a refund request automatically.
- Payment reconciliation job for missed webhooks; unpaid-order expiry and
  email dispatch run on the same schedule.
- Live-catalogue fixes:
  - stock cache refreshed after orders;
  - a dead "Sets" link fixed;
  - real 404 status for unknown or unpublished products;
  - cart prices synced from the server.
- Forms keep what customers typed when the server rejects a submission.
- Full details and the go-live checklist: `docs/phase-4-launch-readiness.md`.

### Phase 10: order email notifications (awaiting review)
- The owner is emailed about every confirmed order: cash on delivery when
  placed, online orders only after the payment provider verified the capture.
  Never for unpaid/failed/abandoned checkouts, never twice.
- Arabic (default) or English email built from the order snapshot: customer,
  address, items with thumbnails, colours, sizes, free fragrances, bundles,
  discount, delivery, total, payment status, note and a "View order" button.
- Durable outbox with leases, Resend idempotency keys, back-off with jitter,
  per-minute Supabase Cron recovery, signed Resend delivery webhooks, and
  honest handling of uncertain outcomes (no duplicate risk after 24 h).
- Admin: recipients (main + up to 5), language, on/off, test email, service
  status, failed list with Retry, dashboard warning; order page delivery status.
- Not applied to production yet. Needs the business's own domain verified in
  Resend, `RESEND_API_KEY`, `EMAIL_FROM`, `RESEND_WEBHOOK_SECRET` in Vercel and
  two Vault secrets. Real delivery is not verified yet.
- Details: `docs/phase-10-email-notifications.md`; owner guide:
  `docs/email-notifications-owner-guide.md`.

## Sample data (provisional, replace with real details)

Data lives in `src/features/catalog/sample-data.ts`.

| Product | Photo | Price (KWD) |
| --- | --- | --- |
| Rana Tower (floor tower, black & bronze) | yes | 119.000 |
| Rana Majlis (black LCD large-space unit) | yes | 79.000 |
| Rana Aura (champagne plug-in, touch panel) | yes (2) | 29.000 |
| Rana Mini (white plug-in) | yes | 15.000 |
| Rana Drive (car) | no | 39.000 |
| 6 aroma oil refills (Oud Royale, Midnight Musk, White Jasmine, Damask Rose, Sea Salt Vetiver, Cedar Smoke) | shared bottle photo | 200 ml / 500 ml |
| 2 sets, 2 accessories | no | — |

Device specifications are assumptions and are labelled "provisional" on the site.

## Still needed from Rana Scent
- The official logo file. The header shows a text placeholder; the slot is
  `src/components/brand/logo.tsx`.
- Real product names, prices, specifications, scents and refill sizes.
- Photos of the car diffuser, accessories and sets, plus more angles of each product.
- Contact details and policy text for the draft pages.

## Next phases (planned)
2. ~~Supabase schema and admin~~ (built in Phase 2; awaiting approval to apply).
3. ~~Catalog on Supabase data~~ (built; switch with `CATALOG_SOURCE=supabase`).
4. Cart and checkout (server-side price recalculation), customer accounts, guest checkout.
5. Admin: order workflow, customers, promotions and finance screens.
6. Payments: Tap Payments (KNET, Visa/Mastercard, Apple Pay), using a mock provider
   first, verified server-side with webhooks. Never trust the redirect.
7. Marketing, content, finance, analytics.
8. Launch hardening: Content-Security-Policy, performance, set `SITE_INDEXING=true`.

## Working rules
- Never trust client prices; money is integer fils (`src/lib/money.ts`).
- Use logical CSS properties so RTL mirrors automatically; every string goes in
  both `ar.json` and `en.json`.
- Before a PR: `npm run check`, `npm run build`, `npm run test:e2e`; for
  database or admin changes also `npm run test:db` and `npm run test:e2e:admin`
  against the local stack.
- Don't touch the MicroLine Supabase project or other projects.

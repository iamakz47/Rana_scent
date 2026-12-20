# Admin acceptance test — 20 December 2026

Hands-on browser acceptance of every admin module, after the owner's report
that saving **Rana Cube** failed with "Something went wrong. Nothing was
changed." and that the library photo picker was too small to use.

**How it was tested.** Destructive work ran only on an isolated local
Supabase stack (all 31 migrations, local accounts, a copy of the Rana Cube
shape) with the app in dev mode. Production (`fquqotnpvftmxgvmlqby`) was only
**read**: product rows, audit log, Postgres/API logs and store settings. No
production order, customer, product, stock or setting was created or changed;
checkout, COD and online payments stay **off** in production (verified).

Screenshots: `docs/screenshots/admin-acceptance/`.

## Summary

| | Result |
| --- | --- |
| Confirmed defects found | 4 (all fixed, each with a regression test) |
| Usability problems fixed | library picker redesigned; save errors made specific |
| Page views crawled (14 modules, EN/AR × desktop/phone) | 104, 1 layout defect (fixed) |
| Existing admin e2e suite | 109 tests + 5 new — see "Checks" |
| Owner action needed | set the complimentary bottle size on 7 diffusers (below) |

## Issue 2 — Rana Cube save failure: root cause

Evidence, in order:

1. **Logs.** In the window of the owner's test (20 Dec, 13:26–13:30 UTC) the
   API logs show two `save_product` calls, both HTTP 200, and no failed
   request. The audit log shows they changed **Rana Tower** (one update,
   13:28:56, setting its complimentary bottle size to 170 ml). Rana Cube has
   no audit entry and is unchanged since 5 December. So the Cube save never
   reached the database: it was refused inside the server action.
2. **Data.** Rana Cube has `free_fragrances = 1` and
   `free_fragrance_size_ml = NULL`. So do 6 other diffusers (Breeze, Mini,
   Pod, Tower Max, Vision, Wall). Only Tower has a size — the one the owner
   set in the save that worked.
3. **Code.** `readProductDetails` (`src/features/admin/products/details-schema.ts`)
   refuses a diffuser with a complimentary count but no bottle size (a rule
   added on 8 December; these products were saved before it). The action then
   returned only the generic `common.error` text to the sticky Save bar; the
   real reason was shown only under the size field in section 5, far
   off-screen (`before-fix-generic-error.jpg`).
4. **Reproduced** in the isolated stack with the same shape (4 colours, 9
   photos linked per colour, count 1, no size): removing Walnut and Pearl,
   editing Noir/Ice White, adding library photos and saving gave exactly
   "Something went wrong. Nothing was changed." Choosing a size and saving
   again stored everything (2 colours, new price, stock 18, 7 Noir photos).

Nothing in `save_product`, the database constraints, colour removal or photo
selection failed. The rule itself is intended (the size is never guessed), so
it was kept; what was wrong is that the owner couldn't tell why.

**Fix.** Every refused save now lists each problem with its section and field
(and the colour's name for colour problems), in Arabic and English; the first
field to fix is scrolled into view and focused (Advanced settings open
themselves when needed); and products missing the size show a notice at the
top before any save. Database refusals map to safe explanations (SKU or page
address already used, a photo/category deleted meanwhile, product changed
elsewhere, no permission, temporary problem) and are logged by error code and
constraint name only. Unsaved changes were already kept after a refusal; the
new tests confirm it.

## Module results

Legend: ✅ passed · 🛠 failed, fixed and re-tested · ➖ not applicable.
"Suite" = existing admin e2e tests; "New" = `e2e-admin/owner-workflows.spec.ts`;
"Hands-on" = scripted browser walkthrough this session.

| # | Module | Operations tested | Result |
| --- | --- | --- | --- |
| 1 | Products | Create, edit, duplicate, publish/unpublish, archive, search (suite). In one save: make another colour the default, swap and remove colour photos, add a colour with its own price and stock, change base price and stock; reload and check every value and photo order in the database (new). Remove two colours + edit + multi-select library photos (new, Cube regression). Duplicate SKU (new). | 🛠 Cube save (above). ✅ the rest. |
| 2 | Fragrances | Create 170/500 ml bottles with family and notes (suite). Edit both sizes' price and quantity, change family and complimentary eligibility in one save, EN desktop and AR phone, reload (hands-on). | 🛠 Unticking "Can be chosen as a free fragrance" was silently ignored (below). ✅ the rest. |
| 3 | Media library | Upload (named from file, 5 sizes generated), attach through the new picker, replace a photo used by a product — product link kept, delete refused while in use, delete when unused (hands-on). Background cleanup, review, keep original / use cleaned (suite: `cutout.spec`). | ✅ |
| 4 | Categories & inventory | Create, edit, reorder, hide/show (suite); change category image through the new single-photo picker, persisted (hands-on). Stock adjustments with reasons, never negative, thresholds, history, role limits (suite). | ✅ |
| 5 | Offers & bundles | Create, publish, edit, duplicate, delete draft, price validation, storefront and checkout (suite). | ✅ |
| 6 | Orders | Fulfilment flow, payment decline, search/filters (suite). Cancel an order holding 2 devices + 2 complimentary bottles: both stocks restored once, cancel no longer offered (new). Phone layout (crawl). | 🛠 Order page scrolled sideways on phones (below). ✅ the rest. |
| 7 | Customers & messages | Customer search, accounts, message read/reply/archive, role limits (suite). | ✅ |
| 8 | Discount codes | Minimum order, expiry, usage limit at checkout, role limits (suite). | ✅ |
| 9 | Homepage & content | Slides: draft/publish, interval validation, reorder (suite); both slide photo pickers open the new window, Escape closes (hands-on). FAQ and About pages (suite). | ✅ |
| 10 | Finance & expenses | Record an expense, role limits (suite). | ✅ |
| 11 | Settings & policies | Checkout value validation, delivery zone and rate (suite). Policy draft/preview/publish, role limits (suite). | ✅ |
| 12 | Staff & access | Role change, deactivation revokes access, reactivation, managers can't edit staff, editors can't reach owner sections, sign-out (suite). | ✅ |
| 13 | Email notifications | Recipients, test email, failure explanation and retry, Arabic layout, webhook signature, worker secret (suite). | ✅ |
| 14 | Payment configuration | Settings screen reviewed in both languages; provider status shown; production flags read: online, COD, deema all **off**. Nothing switched on. | ✅ |

Every module was also opened in English and Arabic on desktop (1440 px) and
phone (390 px): status, direction (RTL in Arabic), page errors, console
errors, server errors and horizontal overflow — 104 page views, one defect.

## Defects fixed

| Defect | Root cause | Fix | Regression test |
| --- | --- | --- | --- |
| Product save says only "Something went wrong" (Rana Cube) | Missing complimentary bottle size refused in validation; only the generic text reached the Save bar | Specific bilingual problem list, focus on the field, notice on load | `owner-workflows.spec.ts` (EN + AR); `save-errors.test.ts` |
| Fragrance can't be excluded from free choices | Unticked checkbox posts nothing; server read "nothing" as "eligible" | Hidden "shown" marker; unticked now means not eligible | `save-errors.test.ts` (eligibility) |
| Order page scrolls sideways on phones (149 px) | Grid column sized to the items table's minimum width | Columns may shrink; the table scrolls inside its panel | crawl check (EN/AR phone: 0 px) |
| Product photos older than the newest 200 library photos would be dropped on save (latent; 40 photos today) | Editor only kept photos present in the loaded library list | Library raised to 500 and the product's own photos always loaded | covered by `owner-workflows.spec.ts` saves |

## Issue 1 — media picker

Large modal (full screen on phones): big thumbnails (small derivatives, not
originals), names (description in the admin's language, then the other
language, then file name), search across Arabic/English descriptions and file
name, multiple selection numbered in click order, clear selected state,
large preview with previous/next (arrow keys mirror in Arabic), "Use N
selected" / Cancel / Escape. Used by product, colour, offer, category and
slide pickers. Screenshots: `picker-*.jpg`, `category-picker-single.jpg`.

## Owner action needed

1. **Set the complimentary bottle size (170 ml or 500 ml)** on Rana Breeze,
   Rana Cube, Rana Mini, Rana Pod, Rana Tower Max, Rana Vision and Rana Wall.
   Until then they can't be saved with other changes (the editor now says so
   at the top), and their complimentary choice can't be offered at checkout.
   Production data was not changed for you, by design.
2. All 19 fragrances are currently "Can be chosen as a free fragrance". If you
   tried to exclude any before this fix, untick it again after deployment.

## Remaining limitations (documented, not changed)

- After **Cancel order** no "Status updated" message appears (the cancel
  control disappears with the change); the status and timeline update.
- Two older admin tests (orders search, customer search) assume earlier tests
  created orders; on an empty database run alone they fail. Test ordering
  only, not an app defect.
- The pickers load the newest 500 photos; search is within those (the
  product's own photos are always included). Offer, category and slide
  pickers don't yet add their own older photos the same way.
- Vercel runtime logs were not inspected (no Vercel access in this session);
  Supabase API, Postgres and audit logs were.

## Checks

- `npm run check` (lint, typecheck, unit): passed — 209 unit tests.
- `npm run build`: passed.
- `npm run test:db`: 187/187.
- `npm run test:e2e` (storefront): 39/39.
- `npm run test:e2e:admin` (114 tests, incl. the 5 new owner-workflow tests): 113 passed in the full run; the one failure was a 60 s page-load timeout on `/en/admin/media` while the dev server compiled, and that test passed when rerun on its own.

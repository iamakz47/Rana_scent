@AGENTS.md

# Rana Scent

- Next.js 16 App Router with Cache Components; read `node_modules/next/dist/docs/` before using framework APIs.
- Money is integer fils (`src/lib/money.ts`). Never use floats or trust client prices.
- All routes live under `src/app/[lang]`; storefront pages under `(store)`. Use logical CSS properties so RTL works.
- Design rules: `docs/design-system.md`. Vetted agent skills: `.claude/skills/` (see its README).
- Before a PR: `npm run check`, `npm run build`, `npm run test:e2e`.
- Owner handover and launch checklist: `docs/OWNER-HANDOVER.md`.
- Payments: provider adapters in `src/features/payments` (MaakPay/KlickPay v3, deema, Tap legacy, mock). Statuses are normalised into `record_payment_result`; only provider re-checks mark orders paid. MaakPay production URL is unpublished: never guess it.
- Delivery rule (`private.free_delivery_reason`): free with any diffuser, else free when subtotal − discount > 20.000 KWD. Complimentary bottles (0–4 per diffuser) deduct stock at placement (`private.reserve_complimentary`).

## Working rules (owner's standing instructions)

- Work autonomously from start to finish; do not ask whether to continue or confirm routine authorized operations.
- Do not ask the owner to run Terminal commands. Keep progress reports minimal.
- Batch related SQL into safe transactions; minimize SQL approval requests; avoid redundant queries and repeated testing.
- Reuse existing code, documentation and verified test results.
- Respect mandatory security approvals; never request excessive credentials to avoid permission prompts.
- Only access Rana Scent infrastructure (Supabase `fquqotnpvftmxgvmlqby`, repo `iamakz47/Rana_scent`, Vercel `rana_scent`). Never access MicroLine, Levant, R9 or unrelated projects.
- Interrupt the owner only for genuine blockers; consolidate external configuration needs into one checklist.
- Fix only launch-blocking bugs; document minor issues instead of implementing improvements. Stop when the assigned work is complete.
- Keep Supabase and Resend on free plans; no subscription upgrades or purchases without the owner's approval.
- Keep checkout, live payments and COD disabled until the owner explicitly authorizes them.

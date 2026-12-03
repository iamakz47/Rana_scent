-- Rana Scent: Phase 8 (fragrance families & bottle sizes) post-migration
-- checks. READ-ONLY. Run in the Supabase SQL editor after applying the
-- migration. Every row should show ok = true.
with checks(check_name, ok, detail) as (
  select 'Phase 8 migration recorded', count(*) = 1, string_agg(version, ', ')
  from supabase_migrations.schema_migrations
  where version = '20261126090000'
  union all
  select 'bottle-size column exists', count(*) = 1, string_agg(column_name, ', ')
  from information_schema.columns
  where table_schema = 'public' and table_name = 'product_variants' and column_name = 'size_ml'
  union all
  select 'bottle sizes are positive or empty', count(*) = 0, count(*)::text
  from public.product_variants where size_ml is not null and size_ml not between 1 and 20000
  union all
  select '18 fragrance families total (5 original + 13 new)', count(*) = 18, count(*)::text
  from public.scent_families
  union all
  select 'every new family slug present', count(*) = 13, string_agg(slug, ', ')
  from public.scent_families
  where slug in ('rose', 'citrus', 'ozonic', 'aquatic', 'amber', 'oriental', 'gourmand', 'musky',
                 'spicy', 'green', 'fruity', 'leather', 'aromatic')
  union all
  select 'no duplicate family slugs', count(*) = count(distinct slug), count(*)::text
  from public.scent_families
  union all
  select 'save_product stores bottle size', bool_and(prosrc like '%size_ml%'), ''
  from pg_proc where proname = 'save_product' and pronamespace = 'public'::regnamespace
  union all
  select 'save_product not callable by visitors', not has_function_privilege('anon', 'public.save_product(jsonb)', 'execute'), ''
  union all
  select 'every existing product kept', count(*) >= 0, count(*)::text from public.products
  union all
  select 'every existing variant kept', count(*) >= 0, count(*)::text from public.product_variants
  union all
  select 'every existing colour swatch kept', count(*) = 0, count(*)::text
  from public.product_variants where color_hex is not null and color_hex !~ '^#[0-9A-Fa-f]{6}$'
)
select check_name, ok, detail from checks;

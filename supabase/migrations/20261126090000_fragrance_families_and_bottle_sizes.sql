-- Rana Scent: the full fragrance-family palette and fragrance-bottle sizes.
--
--   * scent_families: 13 additional families (Rose, Citrus, Ozonic, Aquatic,
--     Amber, Oriental, Gourmand, Musky, Spicy, Green, Fruity, Leather,
--     Aromatic) alongside the five already seeded (Oud, Musk, Floral, Fresh,
--     Woody). Their Arabic/English labels and hex colours are the single
--     source of truth in src/components/brand/scent-colors.ts (scentHex) and
--     src/features/catalog/types.ts (scentFamilies) — keep both in sync with
--     this list. The owner picks a family by name only; no hex entry.
--   * product_variants.size_ml: the bottle size of a fragrance (refill)
--     variant, in millilitres. Reuses the existing variant/option model (the
--     same one used for device colours) instead of a new table. NULL for
--     variants that aren't sized (devices, accessories).
-- Additive and non-destructive: no existing rows are changed in a way that
-- loses data; no columns or tables are dropped.

insert into public.scent_families (slug, name_ar, name_en, notes_ar, notes_en, position) values
  ('rose',     'وردي',        'Rose',     'رومانسي، بودري، أنثوي', 'Romantic, powdery, feminine', 5),
  ('citrus',   'حمضي',        'Citrus',   'حيوي، متلألئ، منشط',     'Zesty, sparkling, energizing', 6),
  ('ozonic',   'أوزوني',      'Ozonic',   'هوائي، نقي، منتعش',      'Airy, crisp, clean', 7),
  ('aquatic',  'مائي',        'Aquatic',  'بارد، بحري، منعش',       'Cool, marine, breezy', 8),
  ('amber',    'عنبري',       'Amber',    'دافئ، راتنجي، حسي',      'Warm, resinous, sensual', 9),
  ('oriental', 'شرقي',        'Oriental', 'غني، شرقي، فاخر',        'Rich, exotic, opulent', 10),
  ('gourmand', 'غورماند',     'Gourmand', 'حلو، جاذب، مريح',        'Sweet, inviting, comforting', 11),
  ('musky',    'مسكي',        'Musky',    'ناعم، مخملي، حميم',      'Soft, velvety, intimate', 12),
  ('spicy',    'حار / بهاري', 'Spicy',    'دافئ، جريء، حار',        'Warm, bold, piquant', 13),
  ('green',    'أخضر',        'Green',    'طبيعي، نباتي، منتعش',    'Crisp, leafy, natural', 14),
  ('fruity',   'فاكهي',       'Fruity',   'منعش، فاكهي، مشرق',      'Juicy, playful, vibrant', 15),
  ('leather',  'جلدي',        'Leather',  'جريء، دخاني، مميز',      'Bold, smoky, distinctive', 16),
  ('aromatic', 'عطري عشبي',   'Aromatic', 'عشبي، منعش، خالد',       'Herbal, fresh, timeless', 17)
on conflict (slug) do nothing;

alter table public.product_variants
  add column if not exists size_ml smallint check (size_ml is null or size_ml between 1 and 20000);

-- save_product: also stores a variant's bottle size (ml). Otherwise
-- identical to the Phase 6 (colour variants) version.
create or replace function public.save_product(payload jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  pid uuid := nullif(payload ->> 'id', '')::uuid;
  v jsonb;
  vid uuid;
  keep uuid[] := '{}';
begin
  if pid is null then
    insert into public.products (
      slug, type, name_ar, name_en, short_description_ar, short_description_en,
      description_ar, description_en, notes, specs, specs_confirmed, spaces,
      is_featured, is_new, position, seo_title_ar, seo_title_en, seo_description_ar, seo_description_en
    ) values (
      payload ->> 'slug', (payload ->> 'type')::public.product_type,
      payload ->> 'name_ar', payload ->> 'name_en',
      coalesce(payload ->> 'short_description_ar', ''), coalesce(payload ->> 'short_description_en', ''),
      coalesce(payload ->> 'description_ar', ''), coalesce(payload ->> 'description_en', ''),
      nullif(payload -> 'notes', 'null'::jsonb), coalesce(payload -> 'specs', '[]'::jsonb),
      coalesce((payload ->> 'specs_confirmed')::boolean, false),
      coalesce(array(select jsonb_array_elements_text(payload -> 'spaces')), '{}'),
      coalesce((payload ->> 'is_featured')::boolean, false), coalesce((payload ->> 'is_new')::boolean, false),
      coalesce((payload ->> 'position')::integer, 0),
      coalesce(payload ->> 'seo_title_ar', ''), coalesce(payload ->> 'seo_title_en', ''),
      coalesce(payload ->> 'seo_description_ar', ''), coalesce(payload ->> 'seo_description_en', '')
    )
    returning id into pid;
  else
    update public.products set
      slug = payload ->> 'slug',
      type = (payload ->> 'type')::public.product_type,
      name_ar = payload ->> 'name_ar',
      name_en = payload ->> 'name_en',
      short_description_ar = coalesce(payload ->> 'short_description_ar', ''),
      short_description_en = coalesce(payload ->> 'short_description_en', ''),
      description_ar = coalesce(payload ->> 'description_ar', ''),
      description_en = coalesce(payload ->> 'description_en', ''),
      notes = nullif(payload -> 'notes', 'null'::jsonb),
      specs = coalesce(payload -> 'specs', '[]'::jsonb),
      specs_confirmed = coalesce((payload ->> 'specs_confirmed')::boolean, false),
      spaces = coalesce(array(select jsonb_array_elements_text(payload -> 'spaces')), '{}'),
      is_featured = coalesce((payload ->> 'is_featured')::boolean, false),
      is_new = coalesce((payload ->> 'is_new')::boolean, false),
      position = coalesce((payload ->> 'position')::integer, 0),
      seo_title_ar = coalesce(payload ->> 'seo_title_ar', ''),
      seo_title_en = coalesce(payload ->> 'seo_title_en', ''),
      seo_description_ar = coalesce(payload ->> 'seo_description_ar', ''),
      seo_description_en = coalesce(payload ->> 'seo_description_en', '')
    where id = pid;
    if not found then
      raise exception 'Product not found or not editable' using errcode = 'P0002';
    end if;
  end if;

  -- Phase 5: device details, information sections and free fragrances.
  update public.products set
    free_fragrances = case when type = 'diffuser' then nullif(nullif(payload ->> 'free_fragrances', ''), '0')::smallint end,
    free_fragrance_eligible = coalesce((payload ->> 'free_fragrance_eligible')::boolean, true),
    device_specs = coalesce(nullif(payload -> 'device_specs', 'null'::jsonb), '{}'::jsonb),
    info_sections = coalesce(nullif(payload -> 'info_sections', 'null'::jsonb), '{}'::jsonb)
  where id = pid;

  -- Variants: update or insert those sent, then remove the rest. Variants
  -- with stock history are deactivated instead of deleted.
  for v in select value from jsonb_array_elements(coalesce(payload -> 'variants', '[]'::jsonb)) loop
    vid := nullif(v ->> 'id', '')::uuid;
    if vid is null then
      insert into public.product_variants (product_id, sku, label_ar, label_en, price_fils, compare_at_fils, position, is_active, color_hex, size_ml)
      values (
        pid, v ->> 'sku', v ->> 'label_ar', v ->> 'label_en', (v ->> 'price_fils')::integer,
        nullif(v ->> 'compare_at_fils', '')::integer, coalesce((v ->> 'position')::smallint, 0),
        coalesce((v ->> 'is_active')::boolean, true), nullif(v ->> 'color_hex', ''),
        nullif(v ->> 'size_ml', '')::smallint
      )
      returning id into vid;
    else
      update public.product_variants set
        sku = v ->> 'sku',
        label_ar = v ->> 'label_ar',
        label_en = v ->> 'label_en',
        price_fils = (v ->> 'price_fils')::integer,
        compare_at_fils = nullif(v ->> 'compare_at_fils', '')::integer,
        position = coalesce((v ->> 'position')::smallint, 0),
        is_active = coalesce((v ->> 'is_active')::boolean, true),
        color_hex = nullif(v ->> 'color_hex', ''),
        size_ml = nullif(v ->> 'size_ml', '')::smallint
      where id = vid and product_id = pid;
      if not found then
        raise exception 'Variant does not belong to this product' using errcode = 'P0002';
      end if;
    end if;
    keep := keep || vid;
  end loop;

  update public.product_variants pv set is_active = false
  where pv.product_id = pid and not (pv.id = any (keep))
    and exists (select 1 from public.inventory_movements m where m.variant_id = pv.id);
  delete from public.product_variants pv
  where pv.product_id = pid and not (pv.id = any (keep))
    and not exists (select 1 from public.inventory_movements m where m.variant_id = pv.id);

  delete from public.product_media where product_id = pid;
  insert into public.product_media (product_id, media_id, position)
  select pid, e.value::uuid, (e.ordinality - 1)::smallint
  from jsonb_array_elements_text(coalesce(payload -> 'media', '[]'::jsonb)) with ordinality as e (value, ordinality);

  -- Phase 6: photos that belong to one colour (variant), matched by SKU so
  -- colours created in this same save can be referenced.
  update public.product_media pm set variant_id = pv.id
  from jsonb_array_elements(coalesce(payload -> 'media_variants', '[]'::jsonb)) as e (value)
  join public.product_variants pv on pv.product_id = pid and pv.sku = upper(e.value ->> 'variant_sku')
  where pm.product_id = pid and pm.media_id = (e.value ->> 'media_id')::uuid;

  delete from public.product_categories where product_id = pid;
  if nullif(payload ->> 'category_id', '') is not null then
    insert into public.product_categories (product_id, category_id, is_primary)
    values (pid, (payload ->> 'category_id')::uuid, true);
  end if;

  delete from public.product_scents where product_id = pid;
  insert into public.product_scents (product_id, scent_family_id, position)
  select pid, e.value::uuid, (e.ordinality - 1)::smallint
  from jsonb_array_elements_text(coalesce(payload -> 'scents', '[]'::jsonb)) with ordinality as e (value, ordinality);

  delete from public.device_compatibility where product_id = pid;
  insert into public.device_compatibility (product_id, compatible_product_id)
  select pid, e.value::uuid
  from jsonb_array_elements_text(coalesce(payload -> 'compatible', '[]'::jsonb)) as e (value)
  where e.value::uuid <> pid;

  return pid;
end;
$$;
revoke all on function public.save_product(jsonb) from public, anon;
grant execute on function public.save_product(jsonb) to authenticated;

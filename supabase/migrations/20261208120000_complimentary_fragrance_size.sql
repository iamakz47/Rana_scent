-- Rana Scent: admin-configurable complimentary fragrance bottle size.
--
--   * products.free_fragrance_size_ml: the bottle size (170 or 500 ml) of the
--     complimentary fragrances a diffuser includes. NULL until the owner
--     configures it. A diffuser with free_fragrances set but no configured
--     size has nothing eligible to offer (list_free_fragrances returns none
--     for its size, and the server rejects a checkout attempt for it) rather
--     than guessing a commercial size.
--   * order_item_fragrances.size_ml / order_item_component_fragrances.size_ml:
--     the configured size at the moment of purchase, stored alongside each
--     chosen fragrance so the order record and emails show it even if the
--     product's configuration changes later.
-- Additive and non-destructive: existing rows, orders and functions keep
-- working; free_fragrance_size_ml starts NULL for every existing diffuser,
-- so the owner must set it before those diffusers' free-fragrance choices
-- become available again.

alter table public.products
  add column if not exists free_fragrance_size_ml smallint check (free_fragrance_size_ml in (170, 500));

alter table public.order_item_fragrances
  add column if not exists size_ml smallint;

alter table public.order_item_component_fragrances
  add column if not exists size_ml smallint;

-- A product that stops being a diffuser, or loses its free-fragrance count,
-- also loses its configured size: there is nothing left for it to describe.
create or replace function private.clear_free_fragrances()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.type <> 'diffuser' then
    new.free_fragrances := null;
  end if;
  if new.free_fragrances is null then
    new.free_fragrance_size_ml := null;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Eligibility, now scoped to the device's configured size
-- ---------------------------------------------------------------------------

-- A fragrance (refill product) eligible at exactly one size: published,
-- eligible, with an active in-stock variant of that size. A null size never
-- matches anything, so an unconfigured diffuser has nothing eligible.
create or replace function private.fragrance_is_eligible(p_product uuid, p_size_ml smallint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_size_ml is not null and exists (
    select 1 from public.products p
    where p.id = p_product and p.type = 'refill' and p.status = 'published' and p.free_fragrance_eligible
      and exists (
        select 1 from public.product_variants v join public.inventory i on i.variant_id = v.id
        where v.product_id = p.id and v.is_active and v.size_ml = p_size_ml
          and (i.on_hand > 0 or not i.track_inventory)
      )
  )
$$;
revoke all on function private.fragrance_is_eligible(uuid, smallint) from public;
drop function if exists private.fragrance_is_eligible(uuid);

-- Fragrances customers can choose from (for the storefront): every eligible
-- refill, with the sizes it is actually eligible at right now. A diffuser's
-- product page / cart / offer line filters this catalogue down to its own
-- configured size; a size with nothing in stock at it is simply excluded.
drop function if exists public.list_free_fragrances();
create function public.list_free_fragrances()
returns table (id uuid, slug text, name_ar text, name_en text, sizes_ml smallint[])
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.slug, p.name_ar, p.name_en,
    array(
      select distinct v.size_ml
      from public.product_variants v join public.inventory i on i.variant_id = v.id
      where v.product_id = p.id and v.is_active and v.size_ml is not null
        and (i.on_hand > 0 or not i.track_inventory)
      order by v.size_ml
    ) as sizes_ml
  from public.products p
  where p.type = 'refill' and p.status = 'published' and p.free_fragrance_eligible
    and exists (
      select 1 from public.product_variants v join public.inventory i on i.variant_id = v.id
      where v.product_id = p.id and v.is_active and v.size_ml is not null
        and (i.on_hand > 0 or not i.track_inventory)
    )
  order by p.position, p.name_en
$$;
revoke all on function public.list_free_fragrances() from public;
grant execute on function public.list_free_fragrances() to anon, authenticated, service_role;

-- Validates one standalone line's free-fragrance choices against its own
-- product's configured count AND size. Returns a distinct error when the
-- count is set but the size is not, rather than silently treating every
-- choice as unavailable.
create or replace function private.free_fragrance_problem(p_items jsonb)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  e jsonb;
  v_expected integer;
  v_size smallint;
  v_choices jsonb;
  v_ids uuid[];
  v_allow_dupes boolean;
  v_id uuid;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    return null;
  end if;
  select coalesce(s.free_fragrance_allow_duplicates, true) into v_allow_dupes from public.store_settings s where s.id = 1;
  for e in select value from jsonb_array_elements(p_items) loop
    select coalesce(p.free_fragrances, 0), p.free_fragrance_size_ml into v_expected, v_size
    from public.product_variants v join public.products p on p.id = v.product_id
    where v.id = (e ->> 'variant_id')::uuid;
    if not found then
      continue; -- unknown variants are reported by the pricing step
    end if;
    v_choices := coalesce(e -> 'fragrances', '[]'::jsonb);
    if jsonb_typeof(v_choices) <> 'array' then
      return 'fragrance_invalid';
    end if;
    if jsonb_array_length(v_choices) <> v_expected then
      return case when v_expected > 0 then 'fragrance_selection_required' else 'fragrance_invalid' end;
    end if;
    if v_expected = 0 then
      continue;
    end if;
    if v_size is null then
      return 'fragrance_size_not_configured';
    end if;
    v_ids := array(select (x)::uuid from jsonb_array_elements_text(v_choices) x);
    foreach v_id in array v_ids loop
      if not private.fragrance_is_eligible(v_id, v_size) then
        return 'fragrance_unavailable';
      end if;
    end loop;
    if not v_allow_dupes and (select count(distinct x) from unnest(v_ids) x) < array_length(v_ids, 1) then
      return 'fragrance_duplicate';
    end if;
  end loop;
  return null;
exception
  when invalid_text_representation then
    return 'fragrance_invalid';
end;
$$;
revoke all on function private.free_fragrance_problem(jsonb) from public;

-- Same rules, for one included product of an offer bundle.
create or replace function private.component_fragrance_problem(p_item_product_id uuid, p_fragrances jsonb)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_expected integer;
  v_size smallint;
  v_ids uuid[];
  v_allow_dupes boolean;
  v_id uuid;
begin
  select coalesce(free_fragrances, 0), free_fragrance_size_ml into v_expected, v_size
  from public.products where id = p_item_product_id;
  if jsonb_array_length(coalesce(p_fragrances, '[]'::jsonb)) <> coalesce(v_expected, 0) then
    return case when coalesce(v_expected, 0) > 0 then 'fragrance_selection_required' else 'fragrance_invalid' end;
  end if;
  if coalesce(v_expected, 0) = 0 then
    return null;
  end if;
  if v_size is null then
    return 'fragrance_size_not_configured';
  end if;
  select coalesce(free_fragrance_allow_duplicates, true) into v_allow_dupes from public.store_settings where id = 1;
  v_ids := array(select (x)::uuid from jsonb_array_elements_text(p_fragrances) x);
  foreach v_id in array v_ids loop
    if not private.fragrance_is_eligible(v_id, v_size) then
      return 'fragrance_unavailable';
    end if;
  end loop;
  if not v_allow_dupes and (select count(distinct x) from unnest(v_ids) x) < array_length(v_ids, 1) then
    return 'fragrance_duplicate';
  end if;
  return null;
exception
  when invalid_text_representation then
    return 'fragrance_invalid';
end;
$$;
revoke all on function private.component_fragrance_problem(uuid, jsonb) from public;

-- Saves the validated choices of every standalone cart line, now with the
-- device's configured size recorded alongside each one.
create or replace function private.save_free_fragrances(p_order uuid, p_items jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  e jsonb;
  v_item uuid;
  v_qty integer;
  v_size smallint;
  v_next integer;
  v_device integer;
  v_slot integer;
  v_choice uuid;
begin
  for e in select value from jsonb_array_elements(p_items) loop
    if jsonb_array_length(coalesce(e -> 'fragrances', '[]'::jsonb)) = 0 then
      continue;
    end if;
    select i.id into v_item from public.order_items i
    where i.order_id = p_order and i.variant_id = (e ->> 'variant_id')::uuid;
    select p.free_fragrance_size_ml into v_size
    from public.product_variants v join public.products p on p.id = v.product_id
    where v.id = (e ->> 'variant_id')::uuid;
    v_qty := (e ->> 'quantity')::integer;
    select coalesce(max(f.device_no), 0) into v_next from public.order_item_fragrances f where f.order_item_id = v_item;
    for v_device in 1 .. v_qty loop
      v_slot := 0;
      for v_choice in select (x)::uuid from jsonb_array_elements_text(e -> 'fragrances') x loop
        v_slot := v_slot + 1;
        insert into public.order_item_fragrances (order_item_id, device_no, slot, fragrance_product_id, name_ar, name_en, size_ml)
        select v_item, v_next + v_device, v_slot, p.id, p.name_ar, p.name_en, v_size
        from public.products p where p.id = v_choice;
      end loop;
    end loop;
  end loop;
end;
$$;
revoke all on function private.save_free_fragrances(uuid, jsonb) from public;

-- ---------------------------------------------------------------------------
-- save_product: also stores the configured complimentary fragrance size.
-- Otherwise identical to the Phase 6 (fragrance bottle sizes) version.
-- ---------------------------------------------------------------------------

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

  -- Phase 5 + complimentary fragrance size: device details, information
  -- sections and free fragrances (count and bottle size).
  update public.products set
    free_fragrances = case when type = 'diffuser' then nullif(nullif(payload ->> 'free_fragrances', ''), '0')::smallint end,
    free_fragrance_eligible = coalesce((payload ->> 'free_fragrance_eligible')::boolean, true),
    free_fragrance_size_ml = case when type = 'diffuser' then nullif(payload ->> 'free_fragrance_size_ml', '')::smallint end,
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

-- ---------------------------------------------------------------------------
-- place_order: records the configured size with each bundle component's
-- saved free-fragrance choices too. Otherwise identical to the Offers
-- (Phase 7) version.
-- ---------------------------------------------------------------------------

create or replace function public.place_order(p_payload jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_settings record;
  v_key uuid;
  v_existing record;
  v_method text := coalesce(p_payload ->> 'payment_method', 'tap');
  v_name text := btrim(coalesce(p_payload ->> 'customer_name', ''));
  v_phone text := regexp_replace(coalesce(p_payload ->> 'phone', ''), '[^0-9+]', '', 'g');
  v_email text := lower(btrim(coalesce(p_payload ->> 'email', '')));
  v_addr jsonb := p_payload -> 'address';
  v_gov text := p_payload -> 'address' ->> 'governorate';
  v_items jsonb := p_payload -> 'items';
  v_plain_items jsonb;
  v_bundle_entries jsonb;
  v_line record;
  v_subtotal integer := 0;
  v_requested integer := 0;
  v_priced integer := 0;
  v_discount_id uuid;
  v_discount integer;
  v_problem text;
  v_rate uuid;
  v_shipping integer;
  v_order record;
  v_entry jsonb;
  v_entry_qty integer;
  v_bundle_id uuid;
  v_bundle_sku text;
  v_bundle_name_ar text;
  v_bundle_name_en text;
  v_bundle_price integer;
  v_expected_count integer;
  v_order_item_id uuid;
  v_order_item_component_id bigint;
  v_any_no_stack boolean := false;
  v_comp record;
  v_comp_size smallint;
  v_device integer;
  v_slot integer;
  v_choice uuid;
begin
  -- Idempotency: the same checkout submitted twice returns the same order.
  v_key := nullif(p_payload ->> 'idempotency_key', '')::uuid;
  if v_key is null then
    raise exception 'idempotency_missing' using errcode = '22023';
  end if;
  select o.id, o.number, o.access_token, o.total_fils, o.payment_method, o.status into v_existing
  from public.orders o where o.idempotency_key = v_key;
  if found then
    return jsonb_build_object('order_id', v_existing.id, 'number', v_existing.number,
      'access_token', v_existing.access_token, 'total_fils', v_existing.total_fils,
      'payment_method', v_existing.payment_method, 'status', v_existing.status, 'duplicate', true);
  end if;

  perform private.expire_unpaid_orders();
  select * into v_settings from public.store_settings where id = 1;

  -- Customer and address
  if char_length(v_name) < 2 or char_length(v_name) > 120 then
    raise exception 'name_invalid' using errcode = '22023';
  end if;
  if v_phone ~ '^\+965' then
    v_phone := substr(v_phone, 5);
  elsif v_phone ~ '^00965' then
    v_phone := substr(v_phone, 6);
  elsif v_phone ~ '^965[0-9]{8}$' then
    v_phone := substr(v_phone, 4);
  end if;
  if v_phone !~ '^[2569][0-9]{7}$' then
    raise exception 'phone_invalid' using errcode = '22023';
  end if;
  v_phone := '+965' || v_phone;
  if v_email <> '' and (v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(v_email) > 254) then
    raise exception 'email_invalid' using errcode = '22023';
  end if;
  if v_addr is null or jsonb_typeof(v_addr) <> 'object'
     or coalesce(v_gov, '') not in ('capital', 'hawalli', 'farwaniya', 'ahmadi', 'jahra', 'mubarak_al_kabeer')
     or char_length(btrim(coalesce(v_addr ->> 'area', ''))) not between 1 and 80
     or char_length(btrim(coalesce(v_addr ->> 'block', ''))) not between 1 and 20
     or char_length(btrim(coalesce(v_addr ->> 'street', ''))) not between 1 and 80
     or char_length(btrim(coalesce(v_addr ->> 'building', ''))) not between 1 and 40
     or char_length(coalesce(v_addr ->> 'avenue', '')) > 40
     or char_length(coalesce(v_addr ->> 'floor', '')) > 10
     or char_length(coalesce(v_addr ->> 'apartment', '')) > 20 then
    raise exception 'address_invalid' using errcode = '22023';
  end if;
  if char_length(coalesce(p_payload ->> 'delivery_instructions', '')) > 300
     or char_length(coalesce(p_payload ->> 'customer_note', '')) > 500 then
    raise exception 'note_too_long' using errcode = '22023';
  end if;

  if v_method not in ('tap', 'cod')
     or (v_method = 'tap' and not v_settings.online_payments_enabled)
     or (v_method = 'cod' and not v_settings.cod_enabled) then
    raise exception 'payment_method_unavailable' using errcode = '22023';
  end if;

  -- Basic abuse limit: at most 5 unpaid online orders per phone per hour.
  if (select count(*) from public.orders o
      where o.phone = v_phone and o.status = 'awaiting_payment'
        and o.created_at > now() - interval '1 hour') >= 5 then
    raise exception 'too_many_orders' using errcode = '22023';
  end if;

  if v_items is null or jsonb_typeof(v_items) <> 'array' then
    raise exception 'cart_empty' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(v_items) e
             where coalesce((e ->> 'quantity')::integer, 0) not between 1 and 20) then
    raise exception 'quantity_invalid' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(e.value), '[]'::jsonb) into v_plain_items
    from jsonb_array_elements(v_items) e where not (e.value ? 'bundle');
  select coalesce(jsonb_agg(e.value), '[]'::jsonb) into v_bundle_entries
    from jsonb_array_elements(v_items) e where e.value ? 'bundle';
  if jsonb_array_length(v_plain_items) = 0 and jsonb_array_length(v_bundle_entries) = 0 then
    raise exception 'cart_empty' using errcode = '22023';
  end if;

  -- Lock the stock rows of every variant this checkout can possibly touch,
  -- in one fixed order: plain lines, every offer's own placeholder variant,
  -- every component variant the customer chose, and every locked colour of
  -- an offer in the cart. Concurrent checkouts for the same item wait.
  perform 1 from public.inventory i
  where i.variant_id in (
    select (e ->> 'variant_id')::uuid from jsonb_array_elements(v_plain_items) e
    union
    select (e ->> 'variant_id')::uuid from jsonb_array_elements(v_bundle_entries) e
    union
    select (c ->> 'variant_id')::uuid
    from jsonb_array_elements(v_bundle_entries) e,
         jsonb_array_elements(coalesce(e -> 'bundle' -> 'components', '[]'::jsonb)) c
    where nullif(c ->> 'variant_id', '') is not null
    union
    select bi.locked_variant_id
    from jsonb_array_elements(v_bundle_entries) e
    join public.product_variants v on v.id = (e ->> 'variant_id')::uuid
    join public.bundle_items bi on bi.bundle_id = v.product_id and bi.locked_variant_id is not null
  )
  order by i.variant_id
  for update;

  drop table if exists pg_temp.checkout_lines;
  create temporary table checkout_lines on commit drop as
    select * from private.price_cart(v_plain_items);
  if jsonb_array_length(v_plain_items) > 0 then
    select count(distinct (e ->> 'variant_id')) into v_requested from jsonb_array_elements(v_plain_items) e;
    select count(*), coalesce(sum(c.unit_price_fils * c.quantity), 0) into v_priced, v_subtotal
    from pg_temp.checkout_lines c;
    if v_priced <> v_requested then
      raise exception 'item_unavailable' using errcode = '22023';
    end if;
    if exists (select 1 from pg_temp.checkout_lines c where c.quantity > c.on_hand and c.track_inventory) then
      raise exception 'out_of_stock' using errcode = '22023';
    end if;
  end if;

  -- Free-fragrance choices of plain lines (count per device, eligibility, stock).
  v_problem := private.free_fragrance_problem(v_plain_items);
  if v_problem is not null then
    raise exception '%', v_problem using errcode = '22023';
  end if;

  -- Offers: each cart line is resolved and validated on its own, so two
  -- lines of the same offer with different colours are never merged.
  for v_entry in select value from jsonb_array_elements(v_bundle_entries) loop
    v_entry_qty := coalesce((v_entry ->> 'quantity')::integer, 0);
    v_bundle_id := null;
    select h.bundle_id, h.sku, h.name_ar, h.name_en, h.price_fils
      into v_bundle_id, v_bundle_sku, v_bundle_name_ar, v_bundle_name_en, v_bundle_price
    from private.bundle_header((v_entry ->> 'variant_id')::uuid) h;
    if v_bundle_id is null then
      raise exception 'item_unavailable' using errcode = '22023';
    end if;

    select count(*) into v_expected_count from public.bundle_items where bundle_id = v_bundle_id;

    drop table if exists pg_temp.bundle_components;
    create temporary table bundle_components on commit drop as
      select * from private.price_bundle(v_bundle_id, v_entry_qty, v_entry -> 'bundle' -> 'components');

    if (select count(*) from pg_temp.bundle_components) <> v_expected_count then
      raise exception 'item_unavailable' using errcode = '22023';
    end if;
    if exists (select 1 from pg_temp.bundle_components where quantity > on_hand and track_inventory) then
      raise exception 'out_of_stock' using errcode = '22023';
    end if;
    for v_comp in select * from pg_temp.bundle_components loop
      v_problem := private.component_fragrance_problem(v_comp.item_product_id, v_comp.fragrances);
      if v_problem is not null then
        raise exception '%', v_problem using errcode = '22023';
      end if;
    end loop;

    if not coalesce((select allow_discount_stacking from public.products where id = v_bundle_id), false) then
      v_any_no_stack := true;
    end if;
    v_subtotal := v_subtotal + v_bundle_price * v_entry_qty;

    -- This pass only validates and prices (so a bad line fails before any
    -- order or payment is created); the matching order_items and
    -- order_item_components rows are inserted in the second pass below,
    -- once v_order.id exists.
  end loop;

  -- Discount (lock the code row so its redemption limit can't be overshot).
  -- An offer that does not allow stacking blocks a discount code entirely,
  -- since there is one discount slot for the whole order, not per line.
  if v_any_no_stack and btrim(coalesce(p_payload ->> 'discount_code', '')) <> '' then
    raise exception 'discount_blocked_by_offer' using errcode = '22023';
  end if;
  if btrim(coalesce(p_payload ->> 'discount_code', '')) <> '' then
    perform 1 from public.discount_codes dc where dc.code = upper(btrim(p_payload ->> 'discount_code')) for update;
  end if;
  select d.discount_id, d.discount_fils, d.problem into v_discount_id, v_discount, v_problem
  from private.discount_for(p_payload ->> 'discount_code', v_subtotal) d;
  if v_problem is not null then
    raise exception '%', v_problem using errcode = '22023';
  end if;

  select x.rate_id, x.shipping_fils into v_rate, v_shipping
  from private.delivery_for(v_gov, v_addr ->> 'area', v_subtotal - v_discount) x;
  if v_rate is null then
    raise exception 'delivery_unavailable' using errcode = '22023';
  end if;

  insert into public.orders (
    user_id, email, phone, customer_name, locale, status, subtotal_fils, discount_fils, shipping_fils, total_fils,
    discount_code_id, shipping_rate_id, shipping_address, customer_note, delivery_instructions, payment_method,
    idempotency_key, placed_at, expires_at
  ) values (
    (select pr.id from public.profiles pr where pr.id = (select auth.uid())),
    v_email, v_phone, v_name,
    case when p_payload ->> 'locale' = 'en' then 'en' else 'ar' end,
    (case when v_method = 'tap' then 'awaiting_payment' else 'pending' end)::public.order_status,
    v_subtotal, v_discount, v_shipping, v_subtotal - v_discount + v_shipping,
    v_discount_id, v_rate,
    jsonb_build_object(
      'governorate', v_gov,
      'area', btrim(v_addr ->> 'area'), 'block', btrim(v_addr ->> 'block'), 'street', btrim(v_addr ->> 'street'),
      'avenue', btrim(coalesce(v_addr ->> 'avenue', '')), 'building', btrim(v_addr ->> 'building'),
      'floor', btrim(coalesce(v_addr ->> 'floor', '')), 'apartment', btrim(coalesce(v_addr ->> 'apartment', ''))
    ),
    btrim(coalesce(p_payload ->> 'customer_note', '')), btrim(coalesce(p_payload ->> 'delivery_instructions', '')),
    v_method, v_key, now(),
    case when v_method = 'tap' then now() + make_interval(mins => v_settings.order_expiry_minutes) end
  )
  returning id, number, access_token, total_fils, status into v_order;

  -- Plain lines: unchanged from the original checkout.
  for v_line in select * from pg_temp.checkout_lines loop
    insert into public.order_items (order_id, product_id, variant_id, sku, name_ar, name_en,
      variant_label_ar, variant_label_en, unit_price_fils, quantity, line_total_fils)
    values (v_order.id, v_line.product_id, v_line.variant_id, v_line.sku, v_line.name_ar, v_line.name_en,
      v_line.label_ar, v_line.label_en, v_line.unit_price_fils, v_line.quantity,
      v_line.unit_price_fils * v_line.quantity);

    if v_line.track_inventory then
      update public.inventory i set on_hand = i.on_hand - v_line.quantity where i.variant_id = v_line.variant_id;
      insert into public.inventory_movements (variant_id, quantity_change, quantity_after, reason, note, order_id)
      values (v_line.variant_id, -v_line.quantity, v_line.on_hand - v_line.quantity, 'sale',
              'Reserved for order #' || v_order.number, v_order.id);
    end if;
  end loop;

  -- Offer lines: insert the bundle's own order_items row (billing) plus one
  -- order_item_components row per included product (the real breakdown),
  -- and reserve stock against those real components, not the offer itself.
  for v_entry in select value from jsonb_array_elements(v_bundle_entries) loop
    v_entry_qty := coalesce((v_entry ->> 'quantity')::integer, 0);
    v_bundle_id := null;
    select h.bundle_id, h.sku, h.name_ar, h.name_en, h.price_fils
      into v_bundle_id, v_bundle_sku, v_bundle_name_ar, v_bundle_name_en, v_bundle_price
    from private.bundle_header((v_entry ->> 'variant_id')::uuid) h;
    if v_bundle_id is null then
      raise exception 'item_unavailable' using errcode = '22023';
    end if;

    insert into public.order_items (order_id, product_id, variant_id, sku, name_ar, name_en,
      variant_label_ar, variant_label_en, unit_price_fils, quantity, line_total_fils)
    values (v_order.id, v_bundle_id, (v_entry ->> 'variant_id')::uuid, v_bundle_sku, v_bundle_name_ar, v_bundle_name_en,
      'الحزمة', 'Bundle', v_bundle_price, v_entry_qty, v_bundle_price * v_entry_qty)
    returning id into v_order_item_id;

    for v_comp in
      select * from private.price_bundle(v_bundle_id, v_entry_qty, v_entry -> 'bundle' -> 'components')
      order by item_product_id
    loop
      insert into public.order_item_components (order_item_id, item_product_id, variant_id, sku, name_ar, name_en,
        variant_label_ar, variant_label_en, color_hex, unit_price_fils, quantity, position)
      values (v_order_item_id, v_comp.item_product_id, v_comp.variant_id, v_comp.sku, v_comp.name_ar, v_comp.name_en,
        v_comp.variant_label_ar, v_comp.variant_label_en, v_comp.color_hex, v_comp.unit_price_fils, v_comp.quantity, 0)
      returning id into v_order_item_component_id;

      if v_comp.track_inventory then
        update public.inventory i set on_hand = i.on_hand - v_comp.quantity where i.variant_id = v_comp.variant_id;
        insert into public.inventory_movements (variant_id, quantity_change, quantity_after, reason, note, order_id)
        values (v_comp.variant_id, -v_comp.quantity, v_comp.on_hand - v_comp.quantity, 'sale',
                'Reserved for order #' || v_order.number || ' (offer)', v_order.id);
      end if;

      if jsonb_array_length(coalesce(v_comp.fragrances, '[]'::jsonb)) > 0 then
        select free_fragrance_size_ml into v_comp_size from public.products where id = v_comp.item_product_id;
        for v_device in 1 .. v_comp.quantity loop
          v_slot := 0;
          for v_choice in select (x)::uuid from jsonb_array_elements_text(v_comp.fragrances) x loop
            v_slot := v_slot + 1;
            insert into public.order_item_component_fragrances
              (order_item_component_id, device_no, slot, fragrance_product_id, name_ar, name_en, size_ml)
            select v_order_item_component_id, v_device, v_slot, p.id, p.name_ar, p.name_en, v_comp_size
            from public.products p where p.id = v_choice;
          end loop;
        end loop;
      end if;
    end loop;
  end loop;

  -- Free-fragrance preferences of plain lines.
  perform private.save_free_fragrances(v_order.id, v_plain_items);

  if v_discount_id is not null then
    update public.discount_codes dc set redemptions_count = dc.redemptions_count + 1 where dc.id = v_discount_id;
  end if;

  if v_method = 'tap' then
    insert into public.payments (order_id, provider, status, amount_fils, currency)
    values (v_order.id, 'tap', 'initiated', v_order.total_fils, 'KWD');
  end if;

  return jsonb_build_object('order_id', v_order.id, 'number', v_order.number,
    'access_token', v_order.access_token, 'total_fils', v_order.total_fils,
    'payment_method', v_method, 'status', v_order.status, 'duplicate', false);
exception
  when invalid_text_representation then
    raise exception 'cart_invalid' using errcode = '22023';
end;
$$;
revoke all on function public.place_order(jsonb) from public;
grant execute on function public.place_order(jsonb) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Guest order confirmation: show each fragrance's size, and a bundle
-- component's own free-fragrance choices (never shown before).
-- ---------------------------------------------------------------------------

create or replace function public.get_order_for_customer(order_number bigint, token uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'number', o.number, 'status', o.status, 'payment_method', o.payment_method,
    'customer_name', o.customer_name, 'phone', o.phone, 'email', o.email, 'locale', o.locale,
    'subtotal_fils', o.subtotal_fils, 'discount_fils', o.discount_fils, 'shipping_fils', o.shipping_fils,
    'total_fils', o.total_fils, 'refunded_fils', o.refunded_fils, 'shipping_address', o.shipping_address,
    'placed_at', o.placed_at, 'expires_at', o.expires_at, 'tracking_number', o.tracking_number,
    'courier', o.courier, 'estimated_delivery', o.estimated_delivery,
    'delivery_instructions', o.delivery_instructions, 'has_account', o.user_id is not null,
    'items', (select coalesce(jsonb_agg(jsonb_build_object(
                'name', jsonb_build_object('ar', i.name_ar, 'en', i.name_en),
                'label', jsonb_build_object('ar', i.variant_label_ar, 'en', i.variant_label_en),
                'quantity', i.quantity, 'unit_price_fils', i.unit_price_fils, 'line_total_fils', i.line_total_fils,
                'free_fragrances', (select coalesce(jsonb_agg(jsonb_build_object('device', f.device_no, 'slot', f.slot,
                    'name', jsonb_build_object('ar', f.name_ar, 'en', f.name_en), 'size_ml', f.size_ml)
                    order by f.device_no, f.slot), '[]'::jsonb)
                  from public.order_item_fragrances f where f.order_item_id = i.id),
                'components', (select coalesce(jsonb_agg(jsonb_build_object(
                                 'name', jsonb_build_object('ar', c.name_ar, 'en', c.name_en),
                                 'label', jsonb_build_object('ar', c.variant_label_ar, 'en', c.variant_label_en),
                                 'color_hex', c.color_hex, 'quantity', c.quantity,
                                 'free_fragrances', (select coalesce(jsonb_agg(jsonb_build_object(
                                     'device', cf.device_no, 'slot', cf.slot,
                                     'name', jsonb_build_object('ar', cf.name_ar, 'en', cf.name_en), 'size_ml', cf.size_ml)
                                     order by cf.device_no, cf.slot), '[]'::jsonb)
                                   from public.order_item_component_fragrances cf where cf.order_item_component_id = c.id))
                                 order by c.position), '[]'::jsonb)
                               from public.order_item_components c where c.order_item_id = i.id))
                order by i.name_en), '[]'::jsonb)
              from public.order_items i where i.order_id = o.id),
    'timeline', (select coalesce(jsonb_agg(jsonb_build_object('status', h.to_status, 'at', h.created_at)
                order by h.created_at), '[]'::jsonb)
              from public.order_status_history h where h.order_id = o.id),
    'payment_status', (select p.status from public.payments p where p.order_id = o.id
                       order by p.created_at desc limit 1)
  )
  from public.orders o
  where o.number = order_number and o.access_token = token
$$;
revoke all on function public.get_order_for_customer(bigint, uuid) from public;
grant execute on function public.get_order_for_customer(bigint, uuid) to anon, authenticated, service_role;

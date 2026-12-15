-- Rana Scent: final client adjustments.
--
--   1. Complimentary fragrances: 0–4 bottles per diffuser (was 0–2), and
--      complimentary bottles now come out of the stock of the exact
--      fragrance variant (170 or 500 ml) the customer chose. Purchased and
--      complimentary bottles share one stock figure; the combined demand of
--      a checkout (plain lines, offer components and complimentary bottles)
--      is checked under row locks, deducted once at order placement and
--      restored once when the order is cancelled or expires
--      (orders.stock_released guards the release, as before).
--   2. Recommended spaces: three more stable identifiers (hall, bathroom,
--      small_room) for the existing products.spaces classification shared by
--      the homepage space finder and the product editor. No product is changed.
--   3. Free delivery: any cart containing a diffuser (directly or inside an
--      offer) is delivered free; otherwise orders whose merchandise subtotal
--      after discounts exceeds 20.000 KWD are delivered free. Everything
--      else pays the configured rate, unchanged.
--   4. Payment providers: 'maakpay' (online card/KNET payments) and 'deema'
--      (buy now, pay later) join 'tap' and 'cod'. Historical rows are kept.
--      deema has its own switch (store_settings.deema_enabled, off).
-- Additive: widened checks, new nullable columns, replaced functions. No
-- existing row is modified or deleted.

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------

alter table public.products drop constraint if exists products_free_fragrances_check;
alter table public.products add constraint products_free_fragrances_check
  check (free_fragrances between 1 and 4);

alter table public.products drop constraint if exists products_spaces_check;
alter table public.products add constraint products_spaces_check
  check (spaces <@ array['majlis', 'living', 'bedroom', 'office', 'car', 'hall', 'bathroom', 'small_room']::text[]);

alter table public.order_item_fragrances drop constraint if exists order_item_fragrances_slot_check;
alter table public.order_item_fragrances add constraint order_item_fragrances_slot_check check (slot between 1 and 4);
alter table public.order_item_component_fragrances drop constraint if exists order_item_component_fragrances_slot_check;
alter table public.order_item_component_fragrances add constraint order_item_component_fragrances_slot_check
  check (slot between 1 and 4);

-- The fragrance variant a complimentary bottle was taken from, and whether
-- stock was actually deducted for it (false for untracked variants and for
-- every order placed before this migration, which never deducted).
alter table public.order_item_fragrances
  add column if not exists fragrance_variant_id uuid references public.product_variants (id) on delete set null,
  add column if not exists stock_reserved boolean not null default false;
alter table public.order_item_component_fragrances
  add column if not exists fragrance_variant_id uuid references public.product_variants (id) on delete set null,
  add column if not exists stock_reserved boolean not null default false;
create index if not exists order_item_fragrances_variant_idx on public.order_item_fragrances (fragrance_variant_id);
create index if not exists order_item_component_fragrances_variant_idx
  on public.order_item_component_fragrances (fragrance_variant_id);

alter table public.orders drop constraint if exists orders_payment_method_check;
alter table public.orders add constraint orders_payment_method_check
  check (payment_method in ('tap', 'cod', 'maakpay', 'deema'));
alter table public.payments drop constraint if exists payments_provider_check;
alter table public.payments add constraint payments_provider_check
  check (provider in ('tap', 'cod', 'mock', 'maakpay', 'deema'));
alter table public.payment_events drop constraint if exists payment_events_provider_check;
alter table public.payment_events add constraint payment_events_provider_check
  check (provider in ('tap', 'mock', 'maakpay', 'deema'));

alter table public.store_settings
  add column if not exists deema_enabled boolean not null default false;

-- ---------------------------------------------------------------------------
-- Complimentary bottles: which variant, and the combined stock demand
-- ---------------------------------------------------------------------------

-- The active variant of a fragrance (refill) at one bottle size. Duplicate
-- sizes are prevented by the editor; the lowest position wins regardless.
create or replace function private.fragrance_variant(p_product uuid, p_size_ml smallint)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select v.id from public.product_variants v
  join public.products p on p.id = v.product_id and p.type = 'refill'
  where v.product_id = p_product and v.is_active and p_size_ml is not null and v.size_ml = p_size_ml
  order by v.position, v.id
  limit 1
$$;
revoke all on function private.fragrance_variant(uuid, smallint) from public;

-- Everything a checkout takes out of stock, per variant: purchased plain
-- lines, offer components, and one complimentary bottle per device per
-- chosen fragrance (plain diffusers and diffusers inside offers).
create or replace function private.checkout_demand(p_plain jsonb, p_bundles jsonb)
returns table (variant_id uuid, quantity integer, complimentary integer)
language sql
stable
security definer
set search_path = ''
as $$
  with plain as (
    select (e ->> 'variant_id')::uuid as vid, (e ->> 'quantity')::integer as qty,
           coalesce(e -> 'fragrances', '[]'::jsonb) as fr
    from jsonb_array_elements(coalesce(p_plain, '[]'::jsonb)) e
  ),
  comps as (
    select b.variant_id as vid, b.quantity as qty, b.item_product_id, b.fragrances as fr
    from jsonb_array_elements(coalesce(p_bundles, '[]'::jsonb)) e
    cross join lateral private.bundle_header((e ->> 'variant_id')::uuid) h
    cross join lateral private.price_bundle(h.bundle_id, (e ->> 'quantity')::integer, e -> 'bundle' -> 'components') b
  ),
  gifts as (
    select private.fragrance_variant(x::uuid, p.free_fragrance_size_ml) as vid, pl.qty
    from plain pl
    join public.product_variants v on v.id = pl.vid
    join public.products p on p.id = v.product_id and p.type = 'diffuser'
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(pl.fr) = 'array' then pl.fr else '[]'::jsonb end) x
    where x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    union all
    select private.fragrance_variant(x::uuid, p.free_fragrance_size_ml), c.qty
    from comps c
    join public.products p on p.id = c.item_product_id and p.type = 'diffuser'
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(c.fr) = 'array' then c.fr else '[]'::jsonb end) x
    where x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  everything as (
    select vid, qty, 0 as gift from plain
    union all select vid, qty, 0 from comps
    union all select vid, qty, qty from gifts where vid is not null
  )
  select vid, sum(qty)::integer, sum(gift)::integer from everything where vid is not null group by vid
$$;
revoke all on function private.checkout_demand(jsonb, jsonb) from public;

-- 'fragrance_out_of_stock' when complimentary bottles push a fragrance
-- variant past its stock, 'out_of_stock' when purchases alone do, else null.
create or replace function private.checkout_stock_problem(p_plain jsonb, p_bundles jsonb)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when bool_or(d.quantity - d.complimentary > i.on_hand) then 'out_of_stock'
    when bool_or(d.quantity > i.on_hand) then 'fragrance_out_of_stock'
  end
  from private.checkout_demand(p_plain, p_bundles) d
  join public.inventory i on i.variant_id = d.variant_id and i.track_inventory
$$;
revoke all on function private.checkout_stock_problem(jsonb, jsonb) from public;

-- Deducts the complimentary bottles of one order, once, right after they
-- are recorded. Called by place_order under the same row locks that
-- checked the combined demand, so stock cannot go below zero.
create or replace function private.reserve_complimentary(p_order uuid, p_number bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  item record;
begin
  update public.order_item_fragrances f set stock_reserved = true
  from public.order_items oi, public.inventory i
  where oi.id = f.order_item_id and oi.order_id = p_order and i.variant_id = f.fragrance_variant_id
    and i.track_inventory and not f.stock_reserved;
  update public.order_item_component_fragrances f set stock_reserved = true
  from public.order_item_components c, public.order_items oi, public.inventory i
  where c.id = f.order_item_component_id and oi.id = c.order_item_id and oi.order_id = p_order
    and i.variant_id = f.fragrance_variant_id and i.track_inventory and not f.stock_reserved;

  for item in
    select x.variant_id, count(*)::integer as qty from (
      select f.fragrance_variant_id as variant_id from public.order_item_fragrances f
      join public.order_items oi on oi.id = f.order_item_id
      where oi.order_id = p_order and f.stock_reserved
      union all
      select f.fragrance_variant_id from public.order_item_component_fragrances f
      join public.order_item_components c on c.id = f.order_item_component_id
      join public.order_items oi on oi.id = c.order_item_id
      where oi.order_id = p_order and f.stock_reserved
    ) x group by x.variant_id order by x.variant_id
  loop
    update public.inventory set on_hand = on_hand - item.qty where variant_id = item.variant_id;
    insert into public.inventory_movements (variant_id, quantity_change, quantity_after, reason, note, order_id)
    select item.variant_id, -item.qty, i.on_hand, 'sale', 'Complimentary for order #' || p_number, p_order
    from public.inventory i where i.variant_id = item.variant_id;
  end loop;
end;
$$;
revoke all on function private.reserve_complimentary(uuid, bigint) from public;

-- Saves the validated choices of every standalone cart line with the
-- configured size and the exact fragrance variant (stock is deducted by
-- private.reserve_complimentary).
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
        insert into public.order_item_fragrances
          (order_item_id, device_no, slot, fragrance_product_id, name_ar, name_en, size_ml, fragrance_variant_id)
        select v_item, v_next + v_device, v_slot, p.id, p.name_ar, p.name_en, v_size,
               private.fragrance_variant(p.id, v_size)
        from public.products p where p.id = v_choice;
      end loop;
    end loop;
  end loop;
end;
$$;
revoke all on function private.save_free_fragrances(uuid, jsonb) from public;

-- Returns reserved stock (purchased lines, offer components and
-- complimentary bottles) and the discount redemption exactly once.
create or replace function private.release_order(target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  o record;
  item record;
begin
  select * into o from public.orders where id = target for update;
  if not found or o.stock_released then
    return;
  end if;
  for item in
    select i.variant_id, sum(i.quantity)::integer as qty
    from public.order_items i
    join public.product_variants v on v.id = i.variant_id
    join public.products p on p.id = v.product_id
    where i.order_id = target and i.variant_id is not null and p.type <> 'bundle'
    group by i.variant_id order by i.variant_id
  loop
    update public.inventory set on_hand = on_hand + item.qty where variant_id = item.variant_id;
    if found then
      insert into public.inventory_movements (variant_id, quantity_change, quantity_after, reason, note, order_id)
      select item.variant_id, item.qty, i.on_hand, 'return', 'Released from order #' || o.number, target
      from public.inventory i where i.variant_id = item.variant_id;
    end if;
  end loop;

  for item in
    select c.variant_id, sum(c.quantity)::integer as qty
    from public.order_item_components c
    join public.order_items i on i.id = c.order_item_id
    where i.order_id = target and c.variant_id is not null
    group by c.variant_id order by c.variant_id
  loop
    update public.inventory set on_hand = on_hand + item.qty where variant_id = item.variant_id;
    if found then
      insert into public.inventory_movements (variant_id, quantity_change, quantity_after, reason, note, order_id)
      select item.variant_id, item.qty, i.on_hand, 'return', 'Released from order #' || o.number || ' (offer)', target
      from public.inventory i where i.variant_id = item.variant_id;
    end if;
  end loop;

  -- Complimentary bottles that were actually deducted.
  for item in
    select x.variant_id, count(*)::integer as qty from (
      select f.fragrance_variant_id as variant_id from public.order_item_fragrances f
      join public.order_items oi on oi.id = f.order_item_id
      where oi.order_id = target and f.stock_reserved and f.fragrance_variant_id is not null
      union all
      select f.fragrance_variant_id from public.order_item_component_fragrances f
      join public.order_item_components c on c.id = f.order_item_component_id
      join public.order_items oi on oi.id = c.order_item_id
      where oi.order_id = target and f.stock_reserved and f.fragrance_variant_id is not null
    ) x group by x.variant_id order by x.variant_id
  loop
    update public.inventory set on_hand = on_hand + item.qty where variant_id = item.variant_id;
    if found then
      insert into public.inventory_movements (variant_id, quantity_change, quantity_after, reason, note, order_id)
      select item.variant_id, item.qty, i.on_hand, 'return', 'Released from order #' || o.number || ' (complimentary)', target
      from public.inventory i where i.variant_id = item.variant_id;
    end if;
  end loop;

  if o.discount_code_id is not null then
    update public.discount_codes set redemptions_count = greatest(redemptions_count - 1, 0)
    where id = o.discount_code_id;
  end if;
  update public.orders set stock_released = true where id = target;
end;
$$;
revoke all on function private.release_order(uuid) from public;

-- Storefront fragrance catalogue, now with the stock available at each size
-- (999 for untracked variants) so the picker never offers more repeats of a
-- fragrance than can be delivered. The server re-checks at checkout.
drop function if exists public.list_free_fragrances();
create function public.list_free_fragrances()
returns table (id uuid, slug text, name_ar text, name_en text, sizes_ml smallint[], stock jsonb)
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
    ) as sizes_ml,
    (select coalesce(jsonb_object_agg(s.size_ml::text, s.available), '{}'::jsonb) from (
       select v.size_ml, max(case when i.track_inventory then least(i.on_hand, 999) else 999 end) as available
       from public.product_variants v join public.inventory i on i.variant_id = v.id
       where v.product_id = p.id and v.is_active and v.size_ml is not null
         and (i.on_hand > 0 or not i.track_inventory)
       group by v.size_ml
     ) s) as stock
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

-- ---------------------------------------------------------------------------
-- Free delivery rules
-- ---------------------------------------------------------------------------

-- True when the cart contains a diffuser, directly or inside an offer.
create or replace function private.cart_has_diffuser(p_plain jsonb, p_bundles jsonb)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from jsonb_array_elements(coalesce(p_plain, '[]'::jsonb)) e
    join public.product_variants v on v.id = (e ->> 'variant_id')::uuid
    join public.products p on p.id = v.product_id and p.type = 'diffuser'
  ) or exists (
    select 1 from jsonb_array_elements(coalesce(p_bundles, '[]'::jsonb)) e
    join public.product_variants v on v.id = (e ->> 'variant_id')::uuid
    join public.bundle_items bi on bi.bundle_id = v.product_id
    join public.products p on p.id = bi.item_product_id and p.type = 'diffuser'
  )
$$;
revoke all on function private.cart_has_diffuser(jsonb, jsonb) from public;

-- Why an order is delivered free, or null. p_amount is the merchandise
-- subtotal after discounts, excluding delivery. Strictly more than 20.000 KWD.
create or replace function private.free_delivery_reason(p_amount integer, p_has_diffuser boolean)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_has_diffuser then 'diffuser' when p_amount > 20000 then 'threshold' end
$$;
revoke all on function private.free_delivery_reason(integer, boolean) from public;

-- The existing zone/rate lookup with the free-delivery rules applied on top.
-- Orders that do not qualify pay the configured rate (including any
-- per-rate free_over_fils threshold the owner set), exactly as before.
create or replace function private.delivery_quote(p_governorate text, p_area text, p_amount integer, p_has_diffuser boolean)
returns table (rate_id uuid, shipping_fils integer, min_days smallint, max_days smallint)
language sql
stable
security definer
set search_path = ''
as $$
  select d.rate_id,
         case when private.free_delivery_reason(p_amount, p_has_diffuser) is not null then 0 else d.shipping_fils end,
         d.min_days, d.max_days
  from private.delivery_for(p_governorate, p_area, p_amount) d
$$;
revoke all on function private.delivery_quote(text, text, integer, boolean) from public;

-- ---------------------------------------------------------------------------
-- Payment providers: maakpay and deema alongside tap
-- ---------------------------------------------------------------------------

create or replace function private.after_order_status_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  pay record;
  open_total integer;
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    perform private.release_order(new.id);
    select * into pay from public.payments p
    where p.order_id = new.id and p.status = 'captured' and p.provider in ('tap', 'mock', 'maakpay', 'deema')
    order by p.created_at desc limit 1;
    if found then
      select coalesce(sum(r.amount_fils), 0) into open_total from public.refund_requests r
      where r.order_id = new.id and r.status in ('requested', 'processing', 'processed');
      if pay.amount_fils - open_total > 0 then
        insert into public.refund_requests (order_id, payment_id, amount_fils, reason, requested_by)
        values (new.id, pay.id, pay.amount_fils - open_total, 'Paid order cancelled', (select auth.uid()));
      end if;
    end if;
  end if;
  if new.status = 'delivered' and new.payment_method = 'cod' and old.status <> 'delivered' then
    insert into public.payments (order_id, provider, method, status, amount_fils, currency, raw_status)
    values (new.id, 'cod', 'cash', 'captured', new.total_fils, 'KWD', 'COLLECTED');
  end if;
  return null;
end;
$$;
revoke all on function private.after_order_status_change() from public;

create or replace function public.approve_refund(p_request uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  pay record;
begin
  if not private.has_permission('finance.write') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  select * into r from public.refund_requests rr where rr.id = p_request for update;
  if not found or r.status <> 'requested' then
    raise exception 'refund_not_open' using errcode = '22023';
  end if;
  select * into pay from public.payments p where p.id = r.payment_id;
  if not found or pay.provider not in ('tap', 'mock', 'maakpay', 'deema') or pay.provider_charge_id is null
     or pay.status not in ('captured', 'refunded') then
    raise exception 'refund_manual_only' using errcode = '22023';
  end if;
  update public.refund_requests
     set status = 'processing', approved_by = (select auth.uid()), approved_at = now(), last_error = ''
   where id = r.id;
  return jsonb_build_object('refund_id', r.id, 'order_id', r.order_id, 'provider', pay.provider,
    'charge_id', pay.provider_charge_id, 'amount_fils', r.amount_fils, 'currency', pay.currency,
    'reason', r.reason, 'order_number', (select o.number from public.orders o where o.id = r.order_id),
    'payment_amount_fils', pay.amount_fils);
end;
$$;
revoke all on function public.approve_refund(uuid) from public, anon;
grant execute on function public.approve_refund(uuid) to authenticated;

create or replace function public.payments_to_reconcile(p_min_age_seconds integer default 120, p_limit integer default 50)
returns table (kind text, provider text, provider_id text, refund_id uuid, order_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  (select 'charge', p.provider, p.provider_charge_id, null::uuid, p.order_id
   from public.payments p join public.orders o on o.id = p.order_id
   where p.status in ('initiated', 'authorized') and p.provider in ('tap', 'mock', 'maakpay', 'deema')
     and p.provider_charge_id is not null
     and p.created_at < now() - make_interval(secs => greatest(p_min_age_seconds, 0))
     and o.status in ('awaiting_payment', 'cancelled')
     and p.created_at > now() - interval '7 days'
   order by p.created_at
   limit greatest(1, least(p_limit, 200)))
  union all
  (select 'refund', p.provider, r.provider_refund_id, r.id, r.order_id
   from public.refund_requests r join public.payments p on p.id = r.payment_id
   where r.status = 'processing' and r.provider_refund_id is not null
     and r.approved_at < now() - make_interval(secs => greatest(p_min_age_seconds, 0))
   order by r.approved_at
   limit greatest(1, least(p_limit, 200)))
$$;
revoke all on function public.payments_to_reconcile(integer, integer) from public, anon, authenticated;
grant execute on function public.payments_to_reconcile(integer, integer) to service_role;

-- The owner notification now names the actual provider of a paid order.
create or replace function private.order_email_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_last_payment text;
begin
  if tg_op = 'INSERT' then
    if new.payment_method = 'cod' then
      perform private.enqueue_email('order_confirmation', 'customer', 'order:' || new.id || ':confirmation', new.id);
      perform private.enqueue_email('owner_new_order', 'staff', 'owner:' || new.id || ':new_order', new.id,
        null, jsonb_build_object('payment_method', 'cod'));
    end if;
    return null;
  end if;

  if new.status is not distinct from old.status then
    return null;
  end if;

  if new.status = 'paid' then
    perform private.enqueue_email('payment_succeeded', 'customer', 'order:' || new.id || ':paid', new.id);
    perform private.enqueue_email('owner_new_order', 'staff', 'owner:' || new.id || ':new_order', new.id,
      null, jsonb_build_object('payment_method', new.payment_method));
  elsif new.status in ('processing', 'ready_for_delivery', 'out_for_delivery', 'delivered') then
    perform private.enqueue_email('order_' || new.status::text, 'customer',
      'order:' || new.id || ':' || new.status::text, new.id);
  elsif new.status = 'cancelled' then
    if old.status = 'awaiting_payment' then
      select p.raw_status into v_last_payment from public.payments p where p.order_id = new.id
      order by p.created_at desc limit 1;
      perform private.enqueue_email('payment_failed', 'customer', 'order:' || new.id || ':payment_failed', new.id,
        null, jsonb_build_object('expired', coalesce(v_last_payment, '') = 'EXPIRED'));
    else
      perform private.enqueue_email('order_cancelled', 'customer', 'order:' || new.id || ':cancelled', new.id);
    end if;
  end if;
  return null;
end;
$$;
revoke all on function private.order_email_events() from public;

-- ---------------------------------------------------------------------------
-- Checkout: quote and order with the new stock, delivery and provider rules.
-- Otherwise identical to the complimentary-fragrance-size versions.
-- ---------------------------------------------------------------------------

create or replace function public.quote_order(p_items jsonb, p_governorate text DEFAULT NULL::text, p_area text DEFAULT ''::text, p_discount_code text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v_plain_items jsonb;
  v_bundle_entries jsonb;
  v_lines jsonb;
  v_subtotal integer;
  v_short jsonb;
  v_requested integer := 0;
  v_discount_id uuid;
  v_discount integer;
  v_problem text;
  v_rate uuid;
  v_shipping integer;
  v_min smallint;
  v_max smallint;
  v_fragrance text;
  v_entry jsonb;
  v_entry_qty integer;
  v_bundle_id uuid;
  v_bundle_sku text;
  v_bundle_name_ar text;
  v_bundle_name_en text;
  v_bundle_price integer;
  v_expected_count integer;
  v_actual_count integer;
  v_bundle_lines jsonb := '[]'::jsonb;
  v_bundle_subtotal integer := 0;
  v_unavailable integer := 0;
  v_any_no_stack boolean := false;
  v_comp record;
  v_has_diffuser boolean;
  v_stock text;
begin
  select coalesce(jsonb_agg(e.value), '[]'::jsonb) into v_plain_items
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e where not (e.value ? 'bundle');
  select coalesce(jsonb_agg(e.value), '[]'::jsonb) into v_bundle_entries
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) e where e.value ? 'bundle';
  if jsonb_array_length(v_plain_items) = 0 and jsonb_array_length(v_bundle_entries) = 0 then
    raise exception 'cart_empty' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'variant_id', c.variant_id, 'sku', c.sku, 'name', jsonb_build_object('ar', c.name_ar, 'en', c.name_en),
           'label', jsonb_build_object('ar', c.label_ar, 'en', c.label_en),
           'unit_price_fils', c.unit_price_fils, 'quantity', c.quantity,
           'line_total_fils', c.unit_price_fils * c.quantity, 'available', c.on_hand)), '[]'::jsonb),
         coalesce(sum(c.unit_price_fils * c.quantity), 0)::integer,
         coalesce(jsonb_agg(c.variant_id) filter (where c.quantity > c.on_hand and c.track_inventory), '[]'::jsonb)
    into v_lines, v_subtotal, v_short
  from private.price_cart(v_plain_items) c;
  v_lines := coalesce(v_lines, '[]'::jsonb);
  v_subtotal := coalesce(v_subtotal, 0);
  v_short := coalesce(v_short, '[]'::jsonb);

  if jsonb_array_length(v_plain_items) > 0 then
    select count(distinct (e ->> 'variant_id')) into v_requested from jsonb_array_elements(v_plain_items) e;
    v_unavailable := greatest(v_requested - jsonb_array_length(v_lines), 0);
  end if;

  v_fragrance := private.free_fragrance_problem(v_plain_items);

  for v_entry in select value from jsonb_array_elements(v_bundle_entries) loop
    v_entry_qty := coalesce((v_entry ->> 'quantity')::integer, 0);
    v_bundle_id := null;
    select h.bundle_id, h.sku, h.name_ar, h.name_en, h.price_fils
      into v_bundle_id, v_bundle_sku, v_bundle_name_ar, v_bundle_name_en, v_bundle_price
    from private.bundle_header((v_entry ->> 'variant_id')::uuid) h;

    if v_bundle_id is null then
      v_unavailable := v_unavailable + 1;
      continue;
    end if;

    select count(*) into v_expected_count from public.bundle_items where bundle_id = v_bundle_id;
    select count(*) into v_actual_count
    from private.price_bundle(v_bundle_id, v_entry_qty, v_entry -> 'bundle' -> 'components');
    if v_actual_count <> v_expected_count then
      v_unavailable := v_unavailable + 1;
      continue;
    end if;

    if exists (
      select 1 from private.price_bundle(v_bundle_id, v_entry_qty, v_entry -> 'bundle' -> 'components') b
      where b.quantity > b.on_hand and b.track_inventory
    ) then
      v_short := v_short || jsonb_build_array((v_entry ->> 'variant_id')::text);
    end if;

    if v_fragrance is null then
      for v_comp in select * from private.price_bundle(v_bundle_id, v_entry_qty, v_entry -> 'bundle' -> 'components') loop
        if v_fragrance is null then
          v_fragrance := private.component_fragrance_problem(v_comp.item_product_id, v_comp.fragrances);
        end if;
      end loop;
    end if;

    if not coalesce((select allow_discount_stacking from public.products where id = v_bundle_id), false) then
      v_any_no_stack := true;
    end if;

    v_bundle_subtotal := v_bundle_subtotal + v_bundle_price * v_entry_qty;
    v_bundle_lines := v_bundle_lines || jsonb_build_array(jsonb_build_object(
      'variant_id', v_entry ->> 'variant_id', 'sku', v_bundle_sku,
      'name', jsonb_build_object('ar', v_bundle_name_ar, 'en', v_bundle_name_en),
      'label', jsonb_build_object('ar', 'الحزمة', 'en', 'Bundle'),
      'unit_price_fils', v_bundle_price, 'quantity', v_entry_qty,
      'line_total_fils', v_bundle_price * v_entry_qty, 'available', 9999));
  end loop;

  v_lines := v_lines || v_bundle_lines;
  v_subtotal := v_subtotal + v_bundle_subtotal;

  select d.discount_id, d.discount_fils, d.problem into v_discount_id, v_discount, v_problem
  from private.discount_for(p_discount_code, v_subtotal) d;
  if v_any_no_stack and btrim(coalesce(p_discount_code, '')) <> '' then
    v_discount := 0;
    v_problem := 'discount_blocked_by_offer';
  end if;
  v_has_diffuser := private.cart_has_diffuser(v_plain_items, v_bundle_entries);
  -- Complimentary bottles count against the same fragrance stock.
  v_stock := private.checkout_stock_problem(v_plain_items, v_bundle_entries);
  if v_fragrance is null and v_stock = 'fragrance_out_of_stock' then
    v_fragrance := v_stock;
  end if;
  if p_governorate is not null then
    select x.rate_id, x.shipping_fils, x.min_days, x.max_days into v_rate, v_shipping, v_min, v_max
    from private.delivery_quote(p_governorate, p_area, v_subtotal - v_discount, v_has_diffuser) x;
  end if;

  return jsonb_build_object(
    'lines', v_lines,
    'unavailable_count', v_unavailable,
    'short_stock', v_short,
    'subtotal_fils', v_subtotal,
    'discount_fils', v_discount,
    'discount_problem', v_problem,
    'delivery_available', v_rate is not null,
    'shipping_fils', coalesce(v_shipping, 0),
    'delivery_days', case when v_rate is null then null else jsonb_build_object('min', v_min, 'max', v_max) end,
    'total_fils', v_subtotal - v_discount + coalesce(v_shipping, 0),
    'fragrance_problem', v_fragrance,
    'has_diffuser', v_has_diffuser,
    'free_delivery', private.free_delivery_reason(v_subtotal - v_discount, v_has_diffuser),
    'free_delivery_threshold_fils', 20000
  );
exception
  when invalid_text_representation then
    raise exception 'cart_invalid' using errcode = '22023';
end;
$$;

create or replace function public.place_order(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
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

  if v_method not in ('tap', 'maakpay', 'deema', 'cod')
     or (v_method in ('tap', 'maakpay') and not v_settings.online_payments_enabled)
     or (v_method = 'deema' and not v_settings.deema_enabled)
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
    union
    -- complimentary bottles share the stock of the fragrance variants
    select d.variant_id from private.checkout_demand(v_plain_items, v_bundle_entries) d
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

  -- Purchased and complimentary bottles share stock: check the combined
  -- demand of every line, offer component and complimentary bottle.
  v_problem := private.checkout_stock_problem(v_plain_items, v_bundle_entries);
  if v_problem is not null then
    raise exception '%', v_problem using errcode = '22023';
  end if;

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
  from private.delivery_quote(v_gov, v_addr ->> 'area', v_subtotal - v_discount,
    private.cart_has_diffuser(v_plain_items, v_bundle_entries)) x;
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
    (case when v_method <> 'cod' then 'awaiting_payment' else 'pending' end)::public.order_status,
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
    case when v_method <> 'cod' then now() + make_interval(mins => v_settings.order_expiry_minutes) end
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
              (order_item_component_id, device_no, slot, fragrance_product_id, name_ar, name_en, size_ml,
               fragrance_variant_id)
            select v_order_item_component_id, v_device, v_slot, p.id, p.name_ar, p.name_en, v_comp_size,
                   private.fragrance_variant(p.id, v_comp_size)
            from public.products p where p.id = v_choice;
          end loop;
        end loop;
      end if;
    end loop;
  end loop;

  -- Free-fragrance preferences of plain lines.
  perform private.save_free_fragrances(v_order.id, v_plain_items);
  -- Complimentary bottles leave the stock of the chosen fragrance variant.
  perform private.reserve_complimentary(v_order.id, v_order.number);

  if v_discount_id is not null then
    update public.discount_codes dc set redemptions_count = dc.redemptions_count + 1 where dc.id = v_discount_id;
  end if;

  if v_method <> 'cod' then
    insert into public.payments (order_id, provider, status, amount_fils, currency)
    values (v_order.id, v_method, 'initiated', v_order.total_fils, 'KWD');
  end if;

  return jsonb_build_object('order_id', v_order.id, 'number', v_order.number,
    'access_token', v_order.access_token, 'total_fils', v_order.total_fils,
    'payment_method', v_method, 'status', v_order.status, 'duplicate', false);
exception
  when invalid_text_representation then
    raise exception 'cart_invalid' using errcode = '22023';
end;
$$;

-- Customer order view: adds the payment method detail (e.g. knet).
create or replace function public.get_order_for_customer(order_number bigint, token uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $$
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
                       order by p.created_at desc limit 1),
    'payment_detail', (select p.method from public.payments p where p.order_id = o.id
                       order by p.created_at desc limit 1)
  )
  from public.orders o
  where o.number = order_number and o.access_token = token
$$;

-- Rana Scent: restrict fragrance refill bottles to 170 ml / 500 ml, and stop
-- a fragrance from ever holding two variants of the same bottle size.
--
-- Investigation (2026-12-09): a fragrance product (peach-nectar) ended up
-- with two size_ml = 500 variants (one left inactive, one active) and a
-- stale "100 مل / 100 ml" label on a variant whose size_ml had been changed
-- to 170, because the admin editor let a bottle size be typed freely with no
-- duplicate check, and a variant's label was only auto-filled when empty
-- (never forced to match its actual size). The application layer (product
-- editor + productFormSchema) now fixes both; this migration adds the same
-- two rules at the database level, as the last line of defence.
--
-- Both rules are enforced only going forward (on insert, or when size_ml is
-- actually changed), never retroactively: the live catalogue already has
-- refill variants at 100 ml, 200 ml and 250 ml (set before this restriction
-- existed) and, on peach-nectar, the one genuine existing duplicate. None of
-- that is touched here — existing rows keep saving as they are until the
-- owner deliberately changes a size through the editor's picker.

create or replace function private.enforce_refill_variant_size()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_type public.product_type;
  v_changed boolean;
begin
  if new.size_ml is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    v_changed := true;
  else
    v_changed := new.size_ml is distinct from old.size_ml;
  end if;
  if not v_changed then
    return new;
  end if;

  select type into v_type from public.products where id = new.product_id;
  if v_type is distinct from 'refill' then
    return new;
  end if;

  if new.size_ml not in (170, 500) then
    raise exception 'Fragrance refill bottles must be 170 ml or 500 ml'
      using errcode = 'P0003';
  end if;

  if exists (
    select 1 from public.product_variants v
    where v.product_id = new.product_id and v.size_ml = new.size_ml and v.id <> new.id
  ) then
    raise exception 'This fragrance already has a % ml bottle', new.size_ml
      using errcode = 'P0004';
  end if;

  return new;
end;
$$;

drop trigger if exists enforce_refill_variant_size on public.product_variants;
create trigger enforce_refill_variant_size
  before insert or update on public.product_variants
  for each row execute function private.enforce_refill_variant_size();

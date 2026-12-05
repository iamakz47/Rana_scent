-- Rana Scent: reliable transactional email delivery.
--
-- Builds on the Phase 4 outbox (public.email_messages), which is already
-- filled by triggers INSIDE the transaction that commits an order or payment
-- change. This migration makes delivery durable and self-recovering:
--
--   * Explicit delivery states: pending -> processing -> accepted (by Resend)
--     -> delivered, plus retry_scheduled, delayed, bounced, complained,
--     suppressed, failed and skipped.
--   * Leases: a worker claims a message for a short time. If it crashes, the
--     lease expires and another worker takes over, re-using the SAME Resend
--     idempotency key (the earlier attempt may have reached Resend).
--   * Idempotency-key generations: a key is only replaced after a definite
--     "not sent" answer. Resend keeps keys for 24 hours, so a message whose
--     outcome is still uncertain after 23 hours is not resent automatically
--     (it is marked failed / outcome_unknown and the owner decides).
--   * The rendered email is frozen on the first attempt: Resend rejects a
--     reused key whose body changed, and the owner's notification must show
--     the order as it was placed.
--   * Owner order notifications ("owner_new_order") go to every configured
--     recipient, one row per recipient, unique per order and recipient.
--   * Resend webhook events (signature-verified by the server) are stored
--     once each and move a message forward only (out-of-order safe).
--   * A once-a-minute Supabase Cron job wakes the server worker whenever
--     anything is due, and a daily job applies the retention policy.
--
-- Additive: no order, payment or customer data is changed or removed.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

-- ---------------------------------------------------------------------------
-- Recipients and settings
-- ---------------------------------------------------------------------------

create or replace function private.valid_email_list(p_list text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(cardinality(p_list), 0) <= 5
     and not exists (
       select 1 from unnest(coalesce(p_list, '{}'::text[])) e
       where e is null or char_length(e) > 254 or e <> lower(e)
          or e !~ '^[^@\s<>,;"]+@[^@\s<>,;"]+\.[^@\s<>,;"]+$'
     )
$$;
revoke all on function private.valid_email_list(text[]) from public;
-- The check constraint below runs with the privileges of whoever writes the
-- row (the owner's session in the admin), so they must be able to call it.
grant execute on function private.valid_email_list(text[]) to authenticated, service_role;

alter table public.notification_settings
  add column if not exists order_notifications_enabled boolean not null default true,
  add column if not exists extra_recipients text[] not null default '{}';
alter table public.notification_settings drop constraint if exists notification_settings_extra_recipients_check;
alter table public.notification_settings add constraint notification_settings_extra_recipients_check
  check (private.valid_email_list(extra_recipients));

-- Primary address first, then the additional ones, without duplicates.
create or replace function private.notification_recipients()
returns table (email text)
language sql
stable
security definer
set search_path = ''
as $$
  select r.email from (
    select lower(trim(e.value)) as email, min(e.ordinality) as pos
    from public.notification_settings s,
         unnest(array[s.staff_email] || s.extra_recipients) with ordinality as e(value, ordinality)
    where s.id = 1 and trim(coalesce(e.value, '')) <> ''
    group by 1
  ) r
  order by r.pos
$$;
revoke all on function private.notification_recipients() from public;

-- ---------------------------------------------------------------------------
-- Outbox columns and states
-- ---------------------------------------------------------------------------

alter table public.email_messages drop constraint if exists email_messages_status_check;
update public.email_messages set status = case status
  when 'queued' then 'pending'
  when 'sending' then 'retry_scheduled'
  when 'sent' then 'accepted'
  else status end
where status in ('queued', 'sending', 'sent');
alter table public.email_messages alter column status set default 'pending';
alter table public.email_messages add constraint email_messages_status_check check (status in (
  'pending', 'processing', 'retry_scheduled', 'accepted', 'delayed', 'delivered',
  'bounced', 'complained', 'suppressed', 'failed', 'skipped'));
alter table public.email_messages alter column max_attempts set default 12;

alter table public.email_messages
  add column if not exists lease_token uuid,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists first_attempt_at timestamptz,
  add column if not exists last_attempt_at timestamptz,
  -- Resend idempotency key = "<id>/<generation>".
  add column if not exists idempotency_generation smallint not null default 0,
  add column if not exists generation_started_at timestamptz,
  -- An attempt with this key may have reached Resend (timeout, 5xx, crash).
  add column if not exists ambiguous boolean not null default false,
  add column if not exists give_up_at timestamptz not null default (now() + interval '22 hours'),
  add column if not exists manual_retries smallint not null default 0,
  add column if not exists error_category text not null default '' check (char_length(error_category) <= 40),
  add column if not exists error_code text not null default '' check (char_length(error_code) <= 80),
  add column if not exists accepted_at timestamptz,
  add column if not exists delivered_at timestamptz,
  add column if not exists last_event_type text not null default '' check (char_length(last_event_type) <= 40),
  add column if not exists last_event_at timestamptz,
  -- Frozen rendering (cleared by the retention job).
  add column if not exists html_body text check (html_body is null or char_length(html_body) <= 500000),
  add column if not exists text_body text check (text_body is null or char_length(text_body) <= 200000);

-- sent_at keeps its meaning for existing readers: when Resend accepted it.
update public.email_messages set accepted_at = sent_at where accepted_at is null and sent_at is not null;

drop index if exists public.email_messages_due_idx;
create index if not exists email_messages_due_idx on public.email_messages (next_attempt_at)
  where status in ('pending', 'retry_scheduled');
create index if not exists email_messages_lease_idx on public.email_messages (lease_expires_at)
  where status = 'processing';
create index if not exists email_messages_provider_id_idx on public.email_messages (provider_message_id)
  where provider_message_id <> '';
create index if not exists email_messages_status_idx on public.email_messages (status, created_at desc);
-- Belt and braces on top of dedupe_key: one owner notification per order and recipient.
create unique index if not exists email_messages_owner_order_once on public.email_messages (order_id, to_email)
  where kind = 'owner_new_order' and to_email <> '';

drop policy if exists "Order staff read email history" on public.email_messages;
create policy "Order and settings staff read email history" on public.email_messages
  for select to authenticated
  using ((select private.has_permission('orders.read')) or (select private.has_permission('settings.write')));

-- ---------------------------------------------------------------------------
-- Provider webhook events and service health
-- ---------------------------------------------------------------------------

create table if not exists public.email_events (
  id bigint generated always as identity primary key,
  provider text not null default 'resend',
  provider_event_id text not null unique check (char_length(provider_event_id) between 1 and 200),
  event_type text not null check (char_length(event_type) <= 60),
  provider_message_id text not null default '' check (char_length(provider_message_id) <= 200),
  message_id uuid references public.email_messages (id) on delete cascade,
  outcome text not null default '' check (char_length(outcome) <= 40),
  occurred_at timestamptz,
  -- Only the delivery facts (bounce/failure/suppression reasons), never the body.
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  received_at timestamptz not null default now()
);
create index if not exists email_events_message_idx on public.email_events (message_id, received_at);
create index if not exists email_events_received_idx on public.email_events (received_at);
alter table public.email_events enable row level security;
create policy "Settings staff read email events" on public.email_events
  for select to authenticated using ((select private.has_permission('settings.write')));

create table if not exists public.email_service_health (
  id smallint primary key default 1 check (id = 1),
  scheduler_tick_at timestamptz,
  worker_run_at timestamptz,
  provider_mode text not null default '' check (char_length(provider_mode) <= 20),
  last_accepted_at timestamptz,
  last_delivered_at timestamptz,
  last_webhook_at timestamptz,
  last_error_at timestamptz,
  last_error_category text not null default '' check (char_length(last_error_category) <= 40),
  last_error_code text not null default '' check (char_length(last_error_code) <= 80),
  last_error_message text not null default '' check (char_length(last_error_message) <= 300),
  config_error_since timestamptz,
  quota_daily_used integer,
  quota_monthly_used integer,
  quota_seen_at timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.email_service_health (id) values (1) on conflict (id) do nothing;
alter table public.email_service_health enable row level security;
create policy "Order and settings staff read email health" on public.email_service_health
  for select to authenticated
  using ((select private.has_permission('orders.read')) or (select private.has_permission('settings.write')));

-- ---------------------------------------------------------------------------
-- Enqueueing (replaces the Phase 4 versions)
-- ---------------------------------------------------------------------------

create or replace function private.enqueue_email(
  p_kind text, p_audience text, p_dedupe text, p_order uuid default null,
  p_refund uuid default null, p_payload jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s record;
  o record;
  r record;
  v_to text := '';
  v_locale text := 'ar';
  v_status text := 'pending';
  v_reason text := '';
  v_count integer := 0;
begin
  select * into s from public.notification_settings where id = 1;

  if p_audience = 'staff' then
    v_locale := coalesce(s.staff_locale, 'ar');
    if p_kind = 'owner_new_order' and s.order_notifications_enabled is false then
      v_status := 'skipped';
      v_reason := 'Order notifications are turned off';
    end if;
    for r in select * from private.notification_recipients() loop
      v_count := v_count + 1;
      insert into public.email_messages (dedupe_key, kind, audience, to_email, locale, order_id, refund_id, payload,
        status, last_error)
      values (p_dedupe || ':' || r.email, p_kind, 'staff', r.email, v_locale, p_order, p_refund,
        coalesce(p_payload, '{}'::jsonb), v_status, v_reason)
      on conflict do nothing;
    end loop;
    if v_count = 0 then
      -- Keep a visible record so a missing recipient is never silent.
      insert into public.email_messages (dedupe_key, kind, audience, to_email, locale, order_id, refund_id, payload,
        status, last_error, error_code)
      values (p_dedupe, p_kind, 'staff', '', v_locale, p_order, p_refund, coalesce(p_payload, '{}'::jsonb),
        'skipped', 'No recipient', 'no_recipient')
      on conflict do nothing;
    end if;
    return;
  end if;

  select od.email, od.locale, od.user_id into o from public.orders od where od.id = p_order;
  v_locale := coalesce(o.locale, 'ar');
  v_to := coalesce(nullif(o.email, ''),
    (select u.email from auth.users u where u.id = o.user_id and u.email_confirmed_at is not null), '');
  if s.customer_emails_enabled is false then
    v_status := 'skipped';
    v_reason := 'Customer emails are turned off';
  end if;
  if v_to = '' then
    v_status := 'skipped';
    v_reason := 'No recipient';
  end if;
  insert into public.email_messages (dedupe_key, kind, audience, to_email, locale, order_id, refund_id, payload,
    status, last_error, error_code)
  values (p_dedupe, p_kind, p_audience, lower(v_to), v_locale, p_order, p_refund, coalesce(p_payload, '{}'::jsonb),
    v_status, v_reason, case when v_to = '' then 'no_recipient' else '' end)
  on conflict do nothing;
end;
$$;
revoke all on function private.enqueue_email(text, text, text, uuid, uuid, jsonb) from public;

-- Order placed / status changed. The owner is notified exactly when an order
-- is a real sale: a cash-on-delivery order once it is committed, or an online
-- order once the payment provider's verified, amount-matched capture moves it
-- to 'paid' (record_payment_result is the only path to 'paid'). Failed,
-- abandoned and expired payments never notify the owner.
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
      null, jsonb_build_object('payment_method', 'tap'));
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
-- Worker API (service role only)
-- ---------------------------------------------------------------------------

-- Claims due messages with a lease. Also gives up, visibly, on messages whose
-- outcome is uncertain and whose idempotency key may no longer protect a
-- resend (older than 23 hours).
drop function if exists public.claim_email_batch(integer);
create or replace function public.claim_email_batch(p_limit integer default 10, p_lease_seconds integer default 120)
returns setof public.email_messages
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.email_messages m
     set status = 'failed', error_category = 'ambiguous', error_code = 'outcome_unknown',
         last_error = 'Delivery could not be confirmed and automatic retries stopped to avoid a duplicate.',
         lease_token = null, lease_expires_at = null
   where ((m.status = 'retry_scheduled' and m.ambiguous)
          or (m.status = 'processing' and m.lease_expires_at < now()))
     and (m.generation_started_at < now() - interval '23 hours'
          or (m.status = 'processing' and m.attempts >= m.max_attempts));

  return query
  update public.email_messages m
     set status = 'processing',
         attempts = m.attempts + 1,
         -- Taking over an expired lease: the crashed attempt may have reached Resend.
         ambiguous = m.ambiguous or m.status = 'processing',
         lease_token = gen_random_uuid(),
         lease_expires_at = now() + make_interval(secs => greatest(30, least(coalesce(p_lease_seconds, 120), 600))),
         last_attempt_at = now(),
         first_attempt_at = coalesce(m.first_attempt_at, now()),
         generation_started_at = coalesce(m.generation_started_at, now())
   where m.id in (
     select e.id from public.email_messages e
     where ((e.status in ('pending', 'retry_scheduled') and e.next_attempt_at <= now())
            or (e.status = 'processing' and e.lease_expires_at < now()))
       and e.attempts < e.max_attempts
     order by e.next_attempt_at
     limit greatest(1, least(coalesce(p_limit, 10), 50))
     for update skip locked
   )
  returning m.*;
end;
$$;
revoke all on function public.claim_email_batch(integer, integer) from public, anon, authenticated;
grant execute on function public.claim_email_batch(integer, integer) to service_role;

-- Freezes the rendered email on the first attempt and returns the frozen copy.
create or replace function public.store_email_render(p_id uuid, p_lease uuid, p_subject text, p_html text, p_text text)
returns table (subject text, html_body text, text_body text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.email_messages m
     set subject = left(coalesce(p_subject, ''), 300), html_body = p_html, text_body = p_text
   where m.id = p_id and m.lease_token = p_lease and m.status = 'processing' and m.html_body is null;
  return query select m.subject, m.html_body, m.text_body from public.email_messages m where m.id = p_id;
end;
$$;
revoke all on function public.store_email_render(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.store_email_render(uuid, uuid, text, text, text) to service_role;

-- Records the result of one attempt. p_outcome: accepted | retry | failed | skipped.
-- The retry time (back-off with jitter, Retry-After) is computed by the server;
-- the database enforces the bounds, the attempt limit and the deadline.
create or replace function public.finish_email_attempt(
  p_id uuid,
  p_lease uuid,
  p_outcome text,
  p_provider text default '',
  p_provider_message_id text default '',
  p_error_category text default '',
  p_error_code text default '',
  p_error text default '',
  p_retry_at timestamptz default null,
  p_ambiguous boolean default false
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  m record;
  v_ambiguous boolean;
  v_deadline timestamptz;
begin
  select * into m from public.email_messages e where e.id = p_id for update;
  if not found then
    return 'missing';
  end if;

  if m.status <> 'processing' or m.lease_token is distinct from p_lease then
    -- A webhook or a newer lease got there first: never overwrite it, but keep
    -- the provider id if Resend accepted this attempt.
    if p_outcome = 'accepted' and coalesce(p_provider_message_id, '') <> '' and m.provider_message_id = '' then
      update public.email_messages e
         set provider_message_id = left(p_provider_message_id, 200), provider = left(coalesce(p_provider, ''), 40),
             accepted_at = coalesce(e.accepted_at, now()), sent_at = coalesce(e.sent_at, now())
       where e.id = p_id;
    end if;
    return 'stale';
  end if;

  if p_outcome = 'accepted' then
    update public.email_messages e
       set status = 'accepted', provider = left(coalesce(p_provider, ''), 40),
           provider_message_id = left(coalesce(p_provider_message_id, ''), 200),
           accepted_at = coalesce(e.accepted_at, now()), sent_at = coalesce(e.sent_at, now()),
           last_error = '', error_category = '', error_code = '', ambiguous = false,
           lease_token = null, lease_expires_at = null
     where e.id = p_id;
    return 'accepted';
  end if;

  if p_outcome = 'skipped' then
    update public.email_messages e
       set status = 'skipped', provider = left(coalesce(p_provider, ''), 40),
           error_category = left(coalesce(p_error_category, ''), 40), error_code = left(coalesce(p_error_code, ''), 80),
           last_error = left(coalesce(p_error, ''), 500), lease_token = null, lease_expires_at = null
     where e.id = p_id;
    return 'skipped';
  end if;

  v_ambiguous := m.ambiguous or coalesce(p_ambiguous, false);
  -- A quota stop is certain to have sent nothing, so waiting for the daily
  -- reset (midnight UTC) may run past the usual deadline.
  v_deadline := case when p_error_category = 'quota' and not v_ambiguous
                     then greatest(m.give_up_at, now() + interval '26 hours') else m.give_up_at end;
  if p_outcome = 'retry' and m.attempts < m.max_attempts
     and coalesce(p_retry_at, now()) <= v_deadline
     and not (v_ambiguous and m.generation_started_at < now() - interval '23 hours') then
    update public.email_messages e
       set status = 'retry_scheduled', provider = left(coalesce(p_provider, ''), 40),
           next_attempt_at = greatest(now() + interval '5 seconds',
                                      least(coalesce(p_retry_at, now() + interval '1 minute'), now() + interval '24 hours')),
           error_category = left(coalesce(p_error_category, ''), 40), error_code = left(coalesce(p_error_code, ''), 80),
           last_error = left(coalesce(p_error, ''), 500),
           ambiguous = v_ambiguous,
           give_up_at = v_deadline,
           -- Definitely not sent: the next attempt may use a fresh key.
           idempotency_generation = case when v_ambiguous then e.idempotency_generation else e.idempotency_generation + 1 end,
           generation_started_at = case when v_ambiguous then e.generation_started_at else null end,
           lease_token = null, lease_expires_at = null
     where e.id = p_id;
    return 'retry_scheduled';
  end if;

  update public.email_messages e
     set status = 'failed', provider = left(coalesce(p_provider, ''), 40),
         error_category = left(coalesce(nullif(p_error_category, ''), 'exhausted'), 40),
         error_code = left(coalesce(p_error_code, ''), 80),
         last_error = left(coalesce(nullif(p_error, ''), 'Unknown error'), 500),
         ambiguous = v_ambiguous, lease_token = null, lease_expires_at = null
   where e.id = p_id;
  return 'failed';
end;
$$;
revoke all on function public.finish_email_attempt(uuid, uuid, text, text, text, text, text, text, timestamptz, boolean)
  from public, anon, authenticated;
grant execute on function public.finish_email_attempt(uuid, uuid, text, text, text, text, text, text, timestamptz, boolean)
  to service_role;

-- Phase 4 entry point, kept so an older deployment keeps working while this
-- migration is live. New code uses finish_email_attempt.
create or replace function public.finish_email(
  p_id uuid, p_ok boolean, p_provider text, p_provider_message_id text, p_subject text, p_error text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.email_messages m
     set status = case when p_ok then 'accepted'
                       when m.attempts >= m.max_attempts then 'failed' else 'retry_scheduled' end,
         sent_at = case when p_ok then now() else m.sent_at end,
         accepted_at = case when p_ok then now() else m.accepted_at end,
         provider = left(coalesce(p_provider, ''), 40),
         provider_message_id = left(coalesce(p_provider_message_id, ''), 200),
         subject = left(coalesce(nullif(p_subject, ''), m.subject), 300),
         last_error = case when p_ok then '' else left(coalesce(p_error, 'Unknown error'), 500) end,
         next_attempt_at = case when p_ok then m.next_attempt_at
                                else now() + make_interval(mins => power(2, greatest(m.attempts - 1, 0))::integer) end,
         lease_token = null, lease_expires_at = null
   where m.id = p_id and m.status = 'processing';
end;
$$;
revoke all on function public.finish_email(uuid, boolean, text, text, text, text) from public, anon, authenticated;
grant execute on function public.finish_email(uuid, boolean, text, text, text, text) to service_role;

create or replace function public.log_account_email(
  p_kind text, p_to text, p_locale text, p_ok boolean, p_provider text, p_provider_message_id text, p_error text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.email_messages (dedupe_key, kind, audience, to_email, locale, status, attempts, provider,
    provider_message_id, last_error, sent_at, accepted_at)
  values ('account:' || gen_random_uuid(), p_kind, 'customer', lower(coalesce(p_to, '')),
    case when p_locale = 'en' then 'en' else 'ar' end,
    case when p_ok then 'accepted' else 'failed' end, 1, left(coalesce(p_provider, ''), 40),
    left(coalesce(p_provider_message_id, ''), 200), left(coalesce(p_error, ''), 500),
    case when p_ok then now() end, case when p_ok then now() end);
end;
$$;
revoke all on function public.log_account_email(text, text, text, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.log_account_email(text, text, text, boolean, text, text, text) to service_role;

-- Worker run summary for the admin health panel.
create or replace function public.report_email_worker_run(
  p_mode text,
  p_accepted integer,
  p_error_category text default '',
  p_error_code text default '',
  p_error_message text default '',
  p_quota_daily integer default null,
  p_quota_monthly integer default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.email_service_health h
     set worker_run_at = now(),
         provider_mode = left(coalesce(p_mode, ''), 20),
         last_accepted_at = case when coalesce(p_accepted, 0) > 0 then now() else h.last_accepted_at end,
         last_error_at = case when coalesce(p_error_category, '') <> '' then now() else h.last_error_at end,
         last_error_category = case when coalesce(p_error_category, '') <> '' then left(p_error_category, 40) else h.last_error_category end,
         last_error_code = case when coalesce(p_error_category, '') <> '' then left(coalesce(p_error_code, ''), 80) else h.last_error_code end,
         last_error_message = case when coalesce(p_error_category, '') <> '' then left(coalesce(p_error_message, ''), 300) else h.last_error_message end,
         config_error_since = case
           when p_error_category = 'config' then coalesce(h.config_error_since, now())
           when coalesce(p_accepted, 0) > 0 then null
           else h.config_error_since end,
         quota_daily_used = coalesce(p_quota_daily, h.quota_daily_used),
         quota_monthly_used = coalesce(p_quota_monthly, h.quota_monthly_used),
         quota_seen_at = case when p_quota_daily is not null or p_quota_monthly is not null then now() else h.quota_seen_at end,
         updated_at = now()
   where h.id = 1;
end;
$$;
revoke all on function public.report_email_worker_run(text, integer, text, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.report_email_worker_run(text, integer, text, text, text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Resend delivery events (called by the signature-verified webhook route)
-- ---------------------------------------------------------------------------

-- Later stages win; an event can never move a message backwards.
create or replace function private.email_stage(p_status text, p_error_code text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when p_status = 'accepted' then 10
    when p_status = 'delayed' then 20
    when p_status = 'delivered' then 30
    when p_status in ('bounced', 'suppressed') then 40
    when p_status = 'failed' and coalesce(p_error_code, '') like 'provider_%' then 40
    when p_status = 'complained' then 50
    else 0
  end
$$;
revoke all on function private.email_stage(text, text) from public;

create or replace function public.record_email_event(
  p_event_id text,
  p_type text,
  p_provider_message_id text,
  p_outbox_id uuid default null,
  p_occurred_at timestamptz default null,
  p_details jsonb default '{}'::jsonb
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  ev bigint;
  m record;
  v_new text;
  v_code text := '';
  v_error text := '';
  v_reason text := coalesce(p_details ->> 'reason', '');
  v_at timestamptz := coalesce(p_occurred_at, now());
begin
  insert into public.email_events (provider_event_id, event_type, provider_message_id, occurred_at, details)
  values (left(p_event_id, 200), left(coalesce(p_type, ''), 60), left(coalesce(p_provider_message_id, ''), 200),
          v_at, coalesce(p_details, '{}'::jsonb))
  on conflict (provider_event_id) do nothing
  returning id into ev;
  if ev is null then
    return 'duplicate';
  end if;
  update public.email_service_health set last_webhook_at = now() where id = 1;

  if coalesce(p_provider_message_id, '') <> '' then
    select * into m from public.email_messages e where e.provider_message_id = p_provider_message_id
    order by e.created_at limit 1 for update;
  end if;
  if m.id is null and p_outbox_id is not null then
    select * into m from public.email_messages e where e.id = p_outbox_id for update;
  end if;
  if m.id is null then
    update public.email_events set outcome = 'unmatched' where id = ev;
    return 'unmatched';
  end if;
  update public.email_events set message_id = m.id where id = ev;

  -- Always keep the facts, even when the event arrives late.
  if p_type = 'email.delivered' then
    update public.email_service_health set last_delivered_at = greatest(coalesce(last_delivered_at, v_at), v_at) where id = 1;
  end if;
  update public.email_messages e
     set provider_message_id = case when e.provider_message_id = '' then left(coalesce(p_provider_message_id, ''), 200) else e.provider_message_id end,
         accepted_at = case when p_type in ('email.sent', 'email.delivered', 'email.delivery_delayed', 'email.bounced', 'email.complained')
                            then coalesce(e.accepted_at, v_at) else e.accepted_at end,
         sent_at = case when p_type in ('email.sent', 'email.delivered') then coalesce(e.sent_at, v_at) else e.sent_at end,
         delivered_at = case when p_type = 'email.delivered' then coalesce(e.delivered_at, v_at) else e.delivered_at end
   where e.id = m.id;

  if m.status = 'skipped' then
    update public.email_events set outcome = 'ignored' where id = ev;
    return 'ignored';
  end if;

  v_new := case p_type
    when 'email.sent' then 'accepted'
    when 'email.delivered' then 'delivered'
    when 'email.delivery_delayed' then 'delayed'
    when 'email.bounced' then 'bounced'
    when 'email.complained' then 'complained'
    when 'email.suppressed' then 'suppressed'
    when 'email.failed' then 'failed'
    else null end;
  if v_new is null then
    update public.email_events set outcome = 'ignored' where id = ev;
    return 'ignored';
  end if;

  if v_new = 'bounced' then
    v_code := 'bounce_' || lower(coalesce(nullif(p_details ->> 'bounce_type', ''), 'unknown'));
    v_error := coalesce(nullif(p_details ->> 'bounce_message', ''), 'The recipient''s mail server rejected the email.');
  elsif v_new = 'complained' then
    v_code := 'complaint';
    v_error := 'The recipient marked the email as spam.';
  elsif v_new = 'suppressed' then
    v_code := 'suppressed';
    v_error := coalesce(nullif(p_details ->> 'suppressed_message', ''), 'The address is on the Resend suppression list.');
  elsif v_new = 'failed' then
    v_code := 'provider_' || left(regexp_replace(lower(coalesce(nullif(v_reason, ''), 'failed')), '[^a-z0-9_]', '_', 'g'), 60);
    v_error := 'Resend could not send the email' || case when v_reason <> '' then ' (' || left(v_reason, 120) || ')' else '' end || '.';
  elsif v_new = 'delayed' then
    v_code := 'delivery_delayed';
    v_error := 'Delivery is temporarily delayed; Resend keeps trying.';
  end if;

  if private.email_stage(v_new, v_code) <= private.email_stage(m.status, m.error_code) then
    update public.email_events set outcome = 'ignored_older' where id = ev;
    return 'ignored_older';
  end if;

  -- Resend stopped on a quota: nothing was sent, so try again later with a new key.
  if v_new = 'failed' and v_reason ~* 'quota' and m.manual_retries < 20 then
    update public.email_messages e
       set status = 'retry_scheduled', next_attempt_at = now() + interval '1 hour',
           give_up_at = greatest(e.give_up_at, now() + interval '26 hours'),
           attempts = least(e.attempts, e.max_attempts - 1),
           idempotency_generation = e.idempotency_generation + 1, generation_started_at = null, ambiguous = false,
           error_category = 'quota', error_code = v_code, last_error = v_error,
           last_event_type = left(p_type, 40), last_event_at = v_at, lease_token = null, lease_expires_at = null
     where e.id = m.id;
    update public.email_events set outcome = 'retry_scheduled' where id = ev;
    return 'retry_scheduled';
  end if;

  update public.email_messages e
     set status = v_new,
         error_category = case when v_new in ('accepted', 'delivered') then '' when v_new = 'delayed' then 'delayed' else 'recipient' end,
         error_code = v_code,
         last_error = v_error,
         ambiguous = false,
         last_event_type = left(p_type, 40), last_event_at = v_at,
         lease_token = null, lease_expires_at = null
   where e.id = m.id;
  update public.email_events set outcome = v_new where id = ev;
  return v_new;
end;
$$;
revoke all on function public.record_email_event(text, text, text, uuid, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.record_email_event(text, text, text, uuid, timestamptz, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Owner actions
-- ---------------------------------------------------------------------------

-- Manual retry: a deliberate human decision, so it uses a fresh idempotency key.
drop function if exists public.retry_email(uuid);
create or replace function public.retry_email(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not (private.has_permission('orders.write') or private.has_permission('settings.write')) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  update public.email_messages m
     set status = 'pending', attempts = 0, next_attempt_at = now(), give_up_at = now() + interval '22 hours',
         idempotency_generation = m.idempotency_generation + 1, generation_started_at = null, ambiguous = false,
         last_error = '', error_code = '', error_category = '', lease_token = null, lease_expires_at = null,
         manual_retries = m.manual_retries + 1
   where m.id = p_id
     and m.status in ('failed', 'bounced', 'suppressed')
     and m.to_email <> ''
     -- Account emails carry a one-time link that is never stored.
     and m.dedupe_key not like 'account:%'
     and m.manual_retries < 20;
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;
revoke all on function public.retry_email(uuid) from public, anon;
grant execute on function public.retry_email(uuid) to authenticated;

-- Retries every failed owner/staff notification of the last 7 days.
create or replace function public.retry_failed_emails()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not private.has_permission('settings.write') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  update public.email_messages m
     set status = 'pending', attempts = 0, next_attempt_at = now(), give_up_at = now() + interval '22 hours',
         idempotency_generation = m.idempotency_generation + 1, generation_started_at = null, ambiguous = false,
         last_error = '', error_code = '', error_category = '', lease_token = null, lease_expires_at = null,
         manual_retries = m.manual_retries + 1
   where m.status = 'failed' and m.audience = 'staff' and m.to_email <> ''
     and m.created_at > now() - interval '7 days' and m.manual_retries < 20;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.retry_failed_emails() from public, anon;
grant execute on function public.retry_failed_emails() to authenticated;

-- Queues a test email to every configured recipient (owner/admin only).
create or replace function public.send_test_email()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  s record;
  r record;
  v_key text := 'test:' || gen_random_uuid();
  v_count integer := 0;
begin
  if not private.has_permission('settings.write') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if (select count(*) from public.email_messages e
      where e.kind = 'owner_test' and e.created_at > now() - interval '10 minutes') >= 10 then
    raise exception 'test_rate_limited' using errcode = 'P0001';
  end if;
  select * into s from public.notification_settings where id = 1;
  for r in select * from private.notification_recipients() loop
    v_count := v_count + 1;
    insert into public.email_messages (dedupe_key, kind, audience, to_email, locale, payload)
    values (v_key || ':' || r.email, 'owner_test', 'staff', r.email, coalesce(s.staff_locale, 'ar'),
            jsonb_build_object('requested_by', (select auth.uid())));
  end loop;
  if v_count = 0 then
    raise exception 'no_recipients' using errcode = 'P0001';
  end if;
  return v_count;
end;
$$;
revoke all on function public.send_test_email() from public, anon;
grant execute on function public.send_test_email() to authenticated;

-- ---------------------------------------------------------------------------
-- Scheduler: Supabase Cron wakes the server worker when something is due
-- ---------------------------------------------------------------------------

-- The worker URL and a random token live in Supabase Vault
-- (names 'email_worker_url' and 'email_worker_token'); the token never
-- leaves the database. The server checks a presented token here.
create or replace function public.email_worker_token_ok(p_token text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select char_length(s.decrypted_secret) >= 32
       and extensions.digest(s.decrypted_secret, 'sha256') = extensions.digest(coalesce(p_token, ''), 'sha256')
    from vault.decrypted_secrets s
    where s.name = 'email_worker_token'
    limit 1
  ), false)
$$;
revoke all on function public.email_worker_token_ok(text) from public, anon, authenticated;
grant execute on function public.email_worker_token_ok(text) to service_role;

create or replace function private.email_scheduler_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_token text;
begin
  update public.email_service_health set scheduler_tick_at = now() where id = 1;
  if not exists (
    select 1 from public.email_messages e
    where (e.status in ('pending', 'retry_scheduled') and e.next_attempt_at <= now())
       or (e.status = 'processing' and e.lease_expires_at < now())
  ) then
    return;
  end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'email_worker_url' limit 1;
  select s.decrypted_secret into v_token from vault.decrypted_secrets s where s.name = 'email_worker_token' limit 1;
  if coalesce(v_url, '') !~ '^https://' or coalesce(char_length(v_token), 0) < 32 then
    return;
  end if;
  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_token, 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
end;
$$;
revoke all on function private.email_scheduler_tick() from public;

-- ---------------------------------------------------------------------------
-- Retention (orders, payments and their history are never touched)
-- ---------------------------------------------------------------------------
--   * frozen email bodies: cleared 30 days after the message settled;
--   * provider webhook events: kept 180 days;
--   * outbox rows: kept 13 months, then deleted.
create or replace function private.purge_email_history()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  update public.email_messages m set html_body = null, text_body = null
   where (m.html_body is not null or m.text_body is not null)
     and m.status not in ('pending', 'processing', 'retry_scheduled')
     and m.updated_at < now() - interval '30 days';
  delete from public.email_events e where e.received_at < now() - interval '180 days';
  delete from public.email_messages m
   where m.created_at < now() - interval '13 months'
     and m.status not in ('pending', 'processing', 'retry_scheduled');
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;
revoke all on function private.purge_email_history() from public;

do $$
begin
  perform cron.schedule('rana-email-worker', '* * * * *', 'select private.email_scheduler_tick()');
  perform cron.schedule('rana-email-retention', '23 2 * * *', 'select private.purge_email_history()');
  perform cron.schedule('rana-cron-history-cleanup', '41 2 * * *',
    $job$delete from cron.job_run_details where end_time < now() - interval '7 days'$job$);
end;
$$;

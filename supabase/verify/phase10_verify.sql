-- Rana Scent: reliable email delivery, post-migration checks.
-- READ-ONLY. Every row should show ok = true.
with checks(check_name, ok, detail) as (
  select 'email delivery migrations recorded (2)', count(*) = 2, string_agg(version, ', ' order by version)
  from supabase_migrations.schema_migrations where version in ('20261205090000', '20261205090100')
  union all
  select 'tables exist with RLS', count(*) = 4 and bool_and(c.relrowsecurity), string_agg(c.relname, ', ')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname in ('email_messages', 'email_events', 'email_service_health', 'notification_settings')
  union all
  select 'visitors cannot read email history, events, health or settings',
    not (has_table_privilege('anon', 'public.email_messages', 'select')
      or has_table_privilege('anon', 'public.email_events', 'select')
      or has_table_privilege('anon', 'public.email_service_health', 'select')
      or has_table_privilege('anon', 'public.notification_settings', 'select')), ''
  union all
  select 'signed-in users cannot write the outbox or events directly',
    not (has_table_privilege('authenticated', 'public.email_messages', 'insert')
      or has_table_privilege('authenticated', 'public.email_messages', 'update')
      or has_table_privilege('authenticated', 'public.email_events', 'insert')
      or has_table_privilege('authenticated', 'public.email_service_health', 'update')), ''
  union all
  select 'worker functions are service-role only',
    not (has_function_privilege('anon', 'public.claim_email_batch(integer, integer)', 'execute')
      or has_function_privilege('authenticated', 'public.claim_email_batch(integer, integer)', 'execute')
      or has_function_privilege('authenticated', 'public.finish_email_attempt(uuid, uuid, text, text, text, text, text, text, timestamptz, boolean)', 'execute')
      or has_function_privilege('authenticated', 'public.record_email_event(text, text, text, uuid, timestamptz, jsonb)', 'execute')
      or has_function_privilege('authenticated', 'public.email_worker_token_ok(text)', 'execute')
      or has_function_privilege('anon', 'public.email_worker_token_ok(text)', 'execute'))
    and has_function_privilege('service_role', 'public.claim_email_batch(integer, integer)', 'execute'), ''
  union all
  select 'owner actions need a signed-in user',
    not (has_function_privilege('anon', 'public.send_test_email()', 'execute')
      or has_function_privilege('anon', 'public.retry_email(uuid)', 'execute')
      or has_function_privilege('anon', 'public.retry_failed_emails()', 'execute')), ''
  union all
  select 'status values are the delivery states', pg_get_constraintdef(c.oid) like '%retry_scheduled%delivered%complained%',
    pg_get_constraintdef(c.oid)
  from pg_constraint c where c.conname = 'email_messages_status_check'
  union all
  select 'one owner notification per order and recipient', count(*) = 1, ''
  from pg_indexes where schemaname = 'public' and indexname = 'email_messages_owner_order_once'
  union all
  select 'admins can save recipients (check-constraint function callable)',
    has_function_privilege('authenticated', 'private.valid_email_list(text[])', 'execute')
    and not has_function_privilege('anon', 'private.valid_email_list(text[])', 'execute'), ''
  union all
  select 'health row exists', count(*) = 1, '' from public.email_service_health
  union all
  select 'scheduled jobs exist (worker, retention, cron cleanup)', count(*) = 3, string_agg(jobname, ', ' order by jobname)
  from cron.job where jobname in ('rana-email-worker', 'rana-email-retention', 'rana-cron-history-cleanup')
  union all
  select 'elevated functions pin search_path', bool_and(p.proconfig::text like '%search_path=%'), string_agg(p.proname, ', ')
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private') and p.proname in ('claim_email_batch', 'store_email_render', 'finish_email_attempt',
    'record_email_event', 'report_email_worker_run', 'retry_email', 'retry_failed_emails', 'send_test_email',
    'email_worker_token_ok', 'email_scheduler_tick', 'purge_email_history', 'enqueue_email', 'notification_recipients')
)
select check_name, ok, detail from checks;

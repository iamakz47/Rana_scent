-- Rana Scent: explicit Data API privileges for reliable email delivery.
-- Production does not grant table privileges to the API roles
-- automatically. Idempotent; grants only (RLS still decides rows).
revoke all on public.email_events, public.email_service_health from anon;
grant select on public.email_events, public.email_service_health to authenticated;
grant all on public.email_events, public.email_service_health to service_role;
-- The server (service role) renders the owner's order email from the order
-- snapshot: items, free-fragrance choices, offer breakdown, thumbnails and
-- the discount code.
grant select on public.order_item_fragrances, public.order_item_components, public.order_item_component_fragrances,
  public.product_media, public.media_assets, public.discount_codes to service_role;

-- Responsive image pipeline: each upload keeps its original file plus
-- pre-generated WebP + fallback derivatives at a few breakpoints, so the
-- storefront never depends on Vercel's (quota-limited, billed) image
-- optimizer. Derivatives are named "<id>-<width>.<ext>", alongside the
-- original "<id>.<ext>" in the same storage folder.

alter table public.media_assets
  add column variant_widths integer[],
  add column has_alpha boolean not null default false;

comment on column public.media_assets.variant_widths is
  'Ascending widths (px) of pre-generated derivatives, named "<id>-<width>.webp" and "<id>-<width>.<ext>" next to the original. Null/empty means only the original file exists (not yet processed).';
comment on column public.media_assets.has_alpha is
  'True when the source has an alpha channel, so fallback derivatives are PNG rather than JPEG.';

-- Allow the width-suffixed derivative filenames the responsive image
-- pipeline writes alongside each original (e.g. "library/<uuid>-640.webp"),
-- without loosening which folders, roles or permission the existing policy
-- already requires.
drop policy "Media editors upload media objects" on storage.objects;
create policy "Media editors upload media objects" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'media'
    and private.has_permission('media.write')
    and name ~ '^(products|categories|hero|library)/[0-9a-f-]{36}(-[0-9]{1,5})?\.(jpg|jpeg|png|webp|avif)$'
  );

drop policy "Media editors update media objects" on storage.objects;
create policy "Media editors update media objects" on storage.objects
  for update to authenticated
  using (bucket_id = 'media' and private.has_permission('media.write'))
  with check (
    bucket_id = 'media'
    and private.has_permission('media.write')
    and name ~ '^(products|categories|hero|library)/[0-9a-f-]{36}(-[0-9]{1,5})?\.(jpg|jpeg|png|webp|avif)$'
  );

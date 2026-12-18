-- Background cleanup for uploaded product photos. Each upload keeps its
-- original file untouched; the admin can make a transparent cut-out of it
-- (product + natural contact shadow, studio removed) that sits seamlessly on
-- the beige product stage, review it, and choose which one the site shows.
--
--   cutout_path    lossless WebP master of the cut-out, "<folder>/<uuid>.webp"
--   cutout_widths  widths of its WebP derivatives "<folder>/<uuid>-<w>.webp"
--   use_cutout     true when the site shows the cut-out instead of the original
--
-- Additive and nullable: existing rows keep showing their original photo.

alter table public.media_assets
  add column cutout_path text,
  add column cutout_widths integer[],
  add column use_cutout boolean not null default false,
  add constraint media_assets_cutout_path_check
    check (cutout_path is null or cutout_path ~ '^(products|categories|hero|library)/[0-9a-f-]{36}\.webp$'),
  add constraint media_assets_use_cutout_check
    check (not use_cutout or (cutout_path is not null and cardinality(cutout_widths) > 0));

comment on column public.media_assets.cutout_path is
  'Background-cleaned cut-out (lossless WebP with alpha) made from the original; null when none was made. The original file at "path" is never modified.';
comment on column public.media_assets.cutout_widths is
  'Ascending widths (px) of the cut-out''s WebP derivatives, named "<uuid>-<width>.webp" next to cutout_path.';
comment on column public.media_assets.use_cutout is
  'True when the storefront shows the cut-out instead of the original photo (the admin''s review choice).';

-- Site photography (bucket "static", shipped in /public) has no uploaded
-- original to clean, so it never carries a cut-out.
create or replace function private.guard_media_assets()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null then
    if tg_op = 'INSERT' then
      new.created_by := (select auth.uid());
    else
      -- The bucket never changes and site photography is fixed. An upload
      -- may be replaced (new file at a new path, same asset id), so every
      -- product, category and slide using it updates at once.
      new.bucket := old.bucket;
      if old.bucket = 'static' then
        new.path := old.path;
        new.mime_type := old.mime_type;
        new.size_bytes := old.size_bytes;
        new.width := old.width;
        new.height := old.height;
      end if;
      new.created_by := old.created_by;
      new.created_at := old.created_at;
    end if;
  end if;
  if new.bucket = 'static' then
    new.cutout_path := null;
    new.cutout_widths := null;
    new.use_cutout := false;
  end if;
  return new;
end;
$$;

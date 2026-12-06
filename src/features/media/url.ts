import { getSupabaseEnv, isSupabaseConfigured } from "@/lib/env";

export type MediaRef = { bucket: string; path: string };

// Public URL for a media asset. "static" assets ship in /public; uploads are
// served from the public Supabase Storage bucket "media".
export function mediaUrl(asset: MediaRef): string {
  if (asset.bucket === "static") return `/${asset.path}`;
  if (!isSupabaseConfigured()) return "";
  // The configured base URL may carry a trailing slash (seen on production);
  // joining it with a leading-slash path would otherwise double the slash,
  // which Supabase Storage tolerates but Vercel's image optimizer rejects
  // outright (400 INVALID_IMAGE_OPTIMIZE_REQUEST), breaking every photo.
  const base = getSupabaseEnv().url.replace(/\/+$/, "");
  return `${base}/storage/v1/object/public/media/${asset.path}`;
}

// True for a file shipped in /public (served as-is, already sized and
// compressed by hand). Vercel's Image Optimization API has nothing to gain
// by re-transforming these on every deployment, so callers skip it
// (`unoptimized`) and reserve that budget for real, variable-sized uploads.
export function isLocalMedia(src: string): boolean {
  return src.startsWith("/");
}

export type ImageVariant = { width: number; webp: string; fallback: string };

// Width-suffixed derivatives generated alongside an asset's original file
// (see features/admin/media/process.ts), named "<id>-<width>.<ext>" next to
// the original "<id>.<ext>" in the same storage folder. Returns [] for a
// static asset or an original that hasn't been processed into variants yet
// (pre-pipeline uploads): callers then fall back to the single original
// file, never to Vercel's image optimizer.
export function mediaVariants(
  asset: MediaRef,
  variantWidths: readonly number[] | null | undefined,
  hasAlpha: boolean,
): ImageVariant[] {
  if (asset.bucket === "static" || !variantWidths?.length || !isSupabaseConfigured()) return [];
  const base = getSupabaseEnv().url.replace(/\/+$/, "");
  const dot = asset.path.lastIndexOf(".");
  const prefix = dot === -1 ? asset.path : asset.path.slice(0, dot);
  const fallbackExt = hasAlpha ? "png" : "jpg";
  return variantWidths.map((width) => ({
    width,
    webp: `${base}/storage/v1/object/public/media/${prefix}-${width}.webp`,
    fallback: `${base}/storage/v1/object/public/media/${prefix}-${width}.${fallbackExt}`,
  }));
}

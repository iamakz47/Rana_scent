import { getSupabaseEnv, isSupabaseConfigured } from "@/lib/env";
import { PREVIEW_MEDIA_WIDTHS, previewMediaId } from "./preview-media";

export type MediaRef = { bucket: string; path: string };

// Public URL for a media asset. "static" assets ship in /public; uploads are
// served from the public Supabase Storage bucket "media".
export function mediaUrl(asset: MediaRef): string {
  if (asset.bucket === "static") return `/${asset.path}`;
  const preview = previewMediaId(asset.path); // PREVIEW ONLY
  if (preview) return `/preview-media/${preview}-2048.webp`;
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
  const preview = asset.bucket === "static" ? undefined : previewMediaId(asset.path); // PREVIEW ONLY
  if (preview) {
    return PREVIEW_MEDIA_WIDTHS.map((width) => {
      const file = `/preview-media/${preview}-${width}.webp`;
      return { width, webp: file, fallback: file };
    });
  }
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

// A transparent cut-out: a product photo whose studio background was
// removed (alpha channel; contact shadow kept as semi-transparent shading).
// Uploads with alpha get PNG fallbacks (see features/admin/media/process.ts),
// so the fallback (or, without variants, the file itself) says which it is.
// Cut-outs sit on the stage as they are; opaque studio shots on white need
// the multiply blend to lose their white instead.
export function isCutout(src: string, variants?: readonly ImageVariant[]): boolean {
  const file = variants?.length ? variants[variants.length - 1].fallback : src;
  return /\.(png|webp)(\?|$)/i.test(file);
}

// Background-cleanup columns (supabase/migrations/20261217090000), read
// defensively: rows from a database without them simply show the original.
export type CutoutCols = { cutout_path?: string | null; cutout_widths?: number[] | null; use_cutout?: boolean };

// The photo the storefront shows for an asset: its reviewed cut-out when
// the admin chose "Use cleaned photo", otherwise the original upload.
// Cut-out derivatives are WebP only (with alpha), so they serve as their
// own fallback.
export function shownMedia(
  asset: MediaRef & { variant_widths: readonly number[] | null; has_alpha: boolean } & CutoutCols,
): { src: string; variants: ImageVariant[] } {
  const widths = asset.cutout_widths ?? [];
  if (asset.bucket === "media" && asset.use_cutout && asset.cutout_path && widths.length && isSupabaseConfigured()) {
    const cutout = { bucket: "media", path: asset.cutout_path };
    const base = getSupabaseEnv().url.replace(/\/+$/, "");
    const prefix = asset.cutout_path.slice(0, asset.cutout_path.lastIndexOf("."));
    return {
      src: mediaUrl(cutout),
      variants: widths.map((width) => {
        const file = `${base}/storage/v1/object/public/media/${prefix}-${width}.webp`;
        return { width, webp: file, fallback: file };
      }),
    };
  }
  return { src: mediaUrl(asset), variants: mediaVariants(asset, asset.variant_widths, asset.has_alpha) };
}

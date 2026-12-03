import { getSupabaseEnv, isSupabaseConfigured } from "@/lib/env";

export type MediaRef = { bucket: string; path: string };

// Public URL for a media asset. "static" assets ship in /public; uploads are
// served from the public Supabase Storage bucket "media".
export function mediaUrl(asset: MediaRef): string {
  if (asset.bucket === "static") return `/${asset.path}`;
  if (!isSupabaseConfigured()) return "";
  return `${getSupabaseEnv().url}/storage/v1/object/public/media/${asset.path}`;
}

// True for a file shipped in /public (served as-is, already sized and
// compressed by hand). Vercel's Image Optimization API has nothing to gain
// by re-transforming these on every deployment, so callers skip it
// (`unoptimized`) and reserve that budget for real, variable-sized uploads.
export function isLocalMedia(src: string): boolean {
  return src.startsWith("/");
}

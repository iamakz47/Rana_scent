import type { Locale } from "@/i18n/config";
import { mediaUrl, mediaVariants } from "@/features/media/url";
import type { PickerAsset } from "./media-picker";

// Columns the library pickers read for each photo.
export const pickerColumns = "id, bucket, path, alt_ar, alt_en, width, height, variant_widths, has_alpha, created_at";

type Row = {
  id: string;
  bucket: string;
  path: string;
  alt_ar: string;
  alt_en: string;
  width: number | null;
  height: number | null;
  variant_widths?: number[] | null;
  has_alpha?: boolean | null;
  created_at?: string | null;
};

// The file name without folder (e.g. "rana-tower.jpg"), used when a photo
// has no description yet.
export function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

// A library photo as the pickers need it: its name in the admin's language
// (the description, else the other language's, else the file name), both
// descriptions for searching, and a small derivative as the thumbnail so a
// large grid doesn't download every original.
export function toPickerAsset(row: Row, locale: Locale): PickerAsset {
  const own = locale === "ar" ? row.alt_ar : row.alt_en;
  const other = locale === "ar" ? row.alt_en : row.alt_ar;
  const variants = mediaVariants(row, row.variant_widths, Boolean(row.has_alpha));
  const thumb = variants.find((v) => v.width >= 480) ?? variants[variants.length - 1];
  return {
    id: row.id,
    url: mediaUrl(row),
    thumb: thumb?.webp,
    alt: own || other || fileName(row.path),
    name: own || other || fileName(row.path),
    search: [row.alt_ar, row.alt_en, fileName(row.path)].join(" ").toLowerCase(),
    width: row.width,
    height: row.height,
    createdAt: row.created_at ?? undefined,
  };
}

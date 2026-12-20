import "server-only";
import type { Locale } from "@/i18n/config";
import { pickerColumns, toPickerAsset } from "@/features/admin/media/picker-asset";
import { createClient } from "@/lib/supabase/server";
import type { PickerAsset } from "@/features/admin/media/media-picker";
import type { CategoryValues } from "./category-form";

export async function getMediaLibrary(locale: Locale): Promise<PickerAsset[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("media_assets")
    .select(pickerColumns)
    .order("created_at", { ascending: false })
    .limit(500);
  return (data ?? []).map((asset) => toPickerAsset(asset, locale));
}

export const emptyCategory: CategoryValues = {
  slug: "",
  product_type: "",
  name_ar: "",
  name_en: "",
  description_ar: "",
  description_en: "",
  image_id: "",
  position: 0,
  is_visible: true,
  show_on_home: true,
  seo_title_ar: "",
  seo_title_en: "",
  seo_description_ar: "",
  seo_description_en: "",
  archived: false,
};

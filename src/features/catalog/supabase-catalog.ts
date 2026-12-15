import { cacheLife, cacheTag } from "next/cache";
import { parseDeviceSpecs, parseInfoSections } from "./product-details";
import { createPublicClient } from "@/lib/supabase/public";
import { mediaUrl, mediaVariants } from "@/features/media/url";
import { CATALOG_TAG } from "./cache-tags";
import {
  isFreeFragranceCount,
  scentFamilies,
  spaces as allSpaces,
  type Category,
  type Product,
  type ScentFamily,
  type Space,
} from "./types";

// Published catalog read from Supabase with the anonymous key, so RLS limits
// it to what shoppers may see. Cached across requests and refreshed by the
// admin through updateTag(CATALOG_TAG).

type Pair = { ar?: string; en?: string };
const pair = (value: Pair | undefined) => ({ ar: value?.ar ?? "", en: value?.en ?? "" });

type MediaAssetCols = {
  bucket: string;
  path: string;
  alt_ar: string;
  alt_en: string;
  variant_widths: number[] | null;
  has_alpha: boolean;
};
type MediaRow = { position: number; media_assets: MediaAssetCols | null };

// Columns added by the colour-variant migration are read defensively, so the
// catalogue still loads against a database that hasn't been updated yet.
const variantOf = (row: object) => ((row as { variant_id?: string | null }).variant_id ?? null);
const colorOf = (row: object) => {
  const hex = (row as { color_hex?: string | null }).color_hex;
  return hex && /^#[0-9A-Fa-f]{6}$/.test(hex) ? hex : undefined;
};
const sizeMlOf = (row: object) => {
  const ml = (row as { size_ml?: number | null }).size_ml;
  return typeof ml === "number" && ml > 0 ? ml : undefined;
};
// Read defensively, so the catalogue still loads against a database that
// hasn't had the complimentary-fragrance-size migration applied yet.
const freeFragranceSizeMlOf = (row: object) => {
  const ml = (row as { free_fragrance_size_ml?: number | null }).free_fragrance_size_ml;
  return ml === 170 || ml === 500 ? ml : undefined;
};

function photos(rows: MediaRow[], product: { name_ar: string; name_en: string }) {
  return [...rows]
    .sort((a, b) => a.position - b.position)
    .filter((m) => m.media_assets)
    .map((m) => {
      const asset = m.media_assets!;
      return {
        src: mediaUrl(asset),
        alt: { ar: asset.alt_ar || product.name_ar, en: asset.alt_en || product.name_en },
        variants: mediaVariants(asset, asset.variant_widths, asset.has_alpha),
      };
    });
}

export type CatalogData = { products: Product[]; categories: Category[] };

export async function loadSupabaseCatalog(): Promise<CatalogData> {
  "use cache";
  cacheTag(CATALOG_TAG);
  cacheLife("hours");

  const supabase = createPublicClient();
  const [products, categories, compat, bundles] = await Promise.all([
    supabase
      .from("products")
      .select(
        `id, slug, type, name_ar, name_en, short_description_ar, short_description_en, description_ar, description_en,
         notes, specs, specs_confirmed, spaces, is_featured, is_new, position, published_at,
         device_specs, info_sections, free_fragrances, free_fragrance_eligible, free_fragrance_size_ml,
         product_variants(*, inventory(on_hand)),
         product_media(*, media_assets(bucket, path, alt_ar, alt_en, variant_widths, has_alpha)),
         product_scents(position, scent_families(slug)),
         product_categories(is_primary, categories(slug))`,
      )
      .eq("status", "published")
      .order("position")
      .order("published_at"),
    supabase
      .from("categories")
      .select(
        "slug, product_type, name_ar, name_en, description_ar, description_en, position, is_visible, show_on_home, media_assets(bucket, path, alt_ar, alt_en, variant_widths, has_alpha)",
      )
      .eq("is_visible", true)
      .is("archived_at", null)
      .order("position"),
    supabase.from("device_compatibility").select("source:products!device_compatibility_product_id_fkey(slug), target:products!device_compatibility_compatible_product_id_fkey(slug)"),
    supabase.from("bundle_items").select("quantity, position, bundle:products!bundle_items_bundle_id_fkey(slug), item:products!bundle_items_item_product_id_fkey(slug)"),
  ]);

  // An error (for example, migrations not applied yet) yields an empty
  // catalog: never a fallback to sample merchandise.
  if (products.error || categories.error) {
    console.error("Supabase catalog unavailable", products.error?.message ?? categories.error?.message);
    return { products: [], categories: [] };
  }

  const links = new Map<string, Set<string>>();
  const link = (from?: string, to?: string) => {
    if (!from || !to) return;
    links.set(from, (links.get(from) ?? new Set()).add(to));
  };
  for (const row of compat.data ?? []) {
    link(row.source?.slug, row.target?.slug);
    link(row.target?.slug, row.source?.slug);
  }
  const contents = new Map<string, Array<{ slug: string; quantity: number; position: number }>>();
  for (const row of bundles.data ?? []) {
    if (!row.bundle?.slug || !row.item?.slug) continue;
    contents.set(row.bundle.slug, [...(contents.get(row.bundle.slug) ?? []), { slug: row.item.slug, quantity: row.quantity, position: row.position }]);
  }

  const mapped: Product[] = products.data.map((row) => {
    const notes = row.notes as { top?: Pair; heart?: Pair; base?: Pair } | null;
    const family = [...row.product_scents]
      .sort((a, b) => a.position - b.position)
      .map((s) => s.scent_families?.slug)
      .find((slug): slug is ScentFamily => (scentFamilies as readonly string[]).includes(slug ?? ""));
    const specs = Array.isArray(row.specs) ? (row.specs as Array<{ label?: Pair; value?: Pair }>) : [];
    return {
      id: row.id,
      slug: row.slug,
      type: row.type,
      name: { ar: row.name_ar, en: row.name_en },
      tagline: { ar: row.short_description_ar, en: row.short_description_en },
      description: { ar: row.description_ar, en: row.description_en },
      scentFamily: family,
      notes: notes ? { top: pair(notes.top), heart: pair(notes.heart), base: pair(notes.base) } : undefined,
      bundleContents: contents
        .get(row.slug)
        ?.sort((a, b) => a.position - b.position)
        .map(({ slug, quantity }) => ({ slug, quantity })),
      specs: specs.map((s) => ({ label: pair(s.label), value: pair(s.value) })),
      specsConfirmed: row.specs_confirmed,
      deviceSpecs: parseDeviceSpecs(row.device_specs),
      info: parseInfoSections(row.info_sections),
      freeFragrances: row.type === "diffuser" && isFreeFragranceCount(row.free_fragrances) ? row.free_fragrances : undefined,
      freeFragranceSizeMl: row.type === "diffuser" ? freeFragranceSizeMlOf(row) : undefined,
      freeFragranceEligible: row.free_fragrance_eligible,
      compatibleWith: [...(links.get(row.slug) ?? [])],
      spaces: row.spaces.filter((s): s is Space => (allSpaces as readonly string[]).includes(s)),
      categories: row.product_categories.map((c) => c.categories?.slug).filter((s): s is string => Boolean(s)),
      // Shared photos (no colour); colour photos are attached to their variant.
      images: photos(row.product_media.filter((m) => !variantOf(m)), row),
      variants: [...row.product_variants]
        .filter((v) => v.is_active)
        .sort((a, b) => a.position - b.position)
        .map((v) => ({
          id: v.id,
          sku: v.sku,
          label: { ar: v.label_ar, en: v.label_en },
          priceFils: v.price_fils,
          compareAtFils: v.compare_at_fils ?? undefined,
          stock: v.inventory?.on_hand ?? 0,
          colorHex: colorOf(v),
          sizeMl: sizeMlOf(v),
          images: photos(row.product_media.filter((m) => variantOf(m) === v.id), row),
        })),
      featured: row.is_featured,
      isNew: row.is_new,
      isSample: false,
    };
  });

  return {
    // A product without an available variant can't be shown or bought.
    products: mapped.filter((product) => product.variants.length > 0),
    categories: categories.data.map((row) => ({
      slug: row.slug,
      type: row.product_type ?? undefined,
      name: { ar: row.name_ar, en: row.name_en },
      description: { ar: row.description_ar, en: row.description_en },
      image: row.media_assets
        ? {
            src: mediaUrl(row.media_assets),
            alt: { ar: row.media_assets.alt_ar || row.name_ar, en: row.media_assets.alt_en || row.name_en },
            variants: mediaVariants(row.media_assets, row.media_assets.variant_widths, row.media_assets.has_alpha),
          }
        : undefined,
      position: row.position,
      enabled: row.is_visible,
      showOnHome: row.show_on_home,
    })),
  };
}

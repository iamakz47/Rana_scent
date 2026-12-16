import type { Category, Product, ProductImage, ProductType } from "./types";
import type { CatalogData } from "./supabase-catalog";

// Device photography is shown full-frame, exactly as shot (studio background,
// shadows and colours kept); fragrance bottles keep the seamless beige stage.
const fullFrameTypes: readonly ProductType[] = ["diffuser", "accessory"];

// Marks every photo of a diffuser or accessory as full-frame, wherever it
// appears: on that product, and on any bundle, offer or category that reuses
// the same photo (a bundle showing a diffuser photo is framed; one showing a
// refill bottle stays on the stage). Uses only existing product types: no
// stored setting. Returns new objects; the cached catalogue is not mutated.
export function applyPhotoTreatment(data: CatalogData): CatalogData {
  const framed = new Set<string>();
  for (const product of data.products) {
    if (!fullFrameTypes.includes(product.type)) continue;
    for (const image of allImages(product)) framed.add(image.src);
  }
  const mark = (image: ProductImage): ProductImage =>
    framed.has(image.src) ? { ...image, fullFrame: true } : image;

  return {
    products: data.products.map((product) => ({
      ...product,
      images: product.images.map(mark),
      variants: product.variants.map((variant) =>
        variant.images ? { ...variant, images: variant.images.map(mark) } : variant,
      ),
    })),
    categories: data.categories.map((category): Category =>
      category.image && (framed.has(category.image.src) || (category.type && fullFrameTypes.includes(category.type)))
        ? { ...category, image: { ...category.image, fullFrame: true } }
        : category,
    ),
  };
}

function allImages(product: Product): ProductImage[] {
  return [...product.images, ...product.variants.flatMap((variant) => variant.images ?? [])];
}

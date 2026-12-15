import { filterProducts, type CatalogFilter } from "./filters";
import { loadCatalog } from "./source";
import { fragrancesForSize, type Category, type FreeFragrance, type Product } from "./types";

export { catalogFilterSchema, filterProducts, parseCatalogFilter, sortOptions } from "./filters";
export type { CatalogFilter, SortOption } from "./filters";
// Re-exported for existing server-side callers; client components should
// import these directly from ./types instead (see the comment there).
export { fragrancesForSize };
export type { FreeFragrance };

// Catalog read API. The source (Phase 1 sample data or published Supabase
// rows) is chosen in ./source; these signatures stay the same either way.

export async function listProducts(
  filter?: Partial<CatalogFilter> & { category?: string },
): Promise<Product[]> {
  const { products } = await loadCatalog();
  const { category, ...rest } = filter ?? {};
  // Offers have their own dedicated listing (/offers) and purchase flow;
  // they never appear in the regular shop grid.
  const base = products.filter((product) => product.type !== "bundle");
  const scoped = category ? base.filter((product) => product.categories?.includes(category)) : base;
  return filterProducts(scoped, { type: [], family: [], inStock: false, ...rest });
}

export async function getProduct(slug: string): Promise<Product | undefined> {
  const { products } = await loadCatalog();
  return products.find((product) => product.slug === slug);
}

export async function getProductsBySlug(slugs: readonly string[]): Promise<Product[]> {
  const { products } = await loadCatalog();
  return slugs
    .map((slug) => products.find((product) => product.slug === slug))
    .filter((product): product is Product => Boolean(product));
}

// Enabled categories in admin-defined order.
export async function listCategories(): Promise<Category[]> {
  const { categories } = await loadCatalog();
  return categories.filter((category) => category.enabled).sort((a, b) => a.position - b.position);
}

export async function listHomeCategories(): Promise<Category[]> {
  return (await listCategories()).filter((category) => category.showOnHome);
}

// Fragrances a customer can choose for free with a diffuser: refills that are
// published, eligible and in stock, with the sizes they're eligible at right
// now. The server re-checks every choice.
export async function listFreeFragrances(): Promise<FreeFragrance[]> {
  const { products } = await loadCatalog();
  return products
    .filter((p) => p.type === "refill" && p.freeFragranceEligible !== false && p.variants.some((v) => v.stock > 0 && v.sizeMl))
    .map((p) => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      family: p.scentFamily,
      sizes: [...new Set(p.variants.filter((v) => v.stock > 0 && v.sizeMl).map((v) => v.sizeMl!))],
      stock: Object.fromEntries(p.variants.filter((v) => v.stock > 0 && v.sizeMl).map((v) => [v.sizeMl!, v.stock])),
    }));
}

export async function getCategory(slug: string): Promise<Category | undefined> {
  const { categories } = await loadCatalog();
  return categories.find((category) => category.slug === slug && category.enabled);
}

export async function getRelatedProducts(product: Product, limit = 4): Promise<Product[]> {
  const score = (candidate: Product) =>
    (candidate.scentFamily && candidate.scentFamily === product.scentFamily ? 3 : 0) +
    (product.compatibleWith.includes(candidate.slug) ? 2 : 0) +
    (candidate.type === product.type ? 1 : 0) +
    candidate.spaces.filter((space) => product.spaces.includes(space)).length * 0.1;

  const { products } = await loadCatalog();
  return products
    .filter((candidate) => candidate.id !== product.id && candidate.type !== "bundle")
    .map((candidate) => ({ candidate, value: score(candidate) }))
    .sort((a, b) => b.value - a.value)
    .slice(0, limit)
    .map(({ candidate }) => candidate);
}

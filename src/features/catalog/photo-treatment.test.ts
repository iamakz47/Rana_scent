import { describe, expect, it } from "vitest";
import { toCartLine } from "@/features/cart/to-cart-line";
import { applyPhotoTreatment } from "./photo-treatment";
import type { Category, Product, ProductType } from "./types";

const photo = (src: string) => ({ src, alt: { ar: "", en: "" } });

function product(slug: string, type: ProductType, shared: string[], colour: string[] = []): Product {
  return {
    slug,
    type,
    images: shared.map(photo),
    variants: [{ id: `${slug}-v`, sku: slug, label: { ar: "", en: "" }, priceFils: 1000, stock: 1, images: colour.map(photo) }],
  } as unknown as Product;
}

describe("applyPhotoTreatment", () => {
  const data = applyPhotoTreatment({
    products: [
      product("cube", "diffuser", ["/cube.jpg"], ["/cube-black.jpg"]),
      product("cap", "accessory", ["/cap.jpg"]),
      product("oud", "refill", ["/bottle.jpg"]),
      product("duo", "bundle", ["/cube-black.jpg"]),
      product("set", "bundle", ["/bottle.jpg"]),
    ],
    categories: [
      { slug: "devices", type: "diffuser", image: photo("/devices.jpg") },
      { slug: "refills", type: "refill", image: photo("/bottle.jpg") },
    ] as unknown as Category[],
  });
  const bySlug = (slug: string) => data.products.find((p) => p.slug === slug)!;

  it("frames diffuser and accessory photos, shared and per colour", () => {
    expect(bySlug("cube").images[0].fullFrame).toBe(true);
    expect(bySlug("cube").variants[0].images?.[0].fullFrame).toBe(true);
    expect(bySlug("cap").images[0].fullFrame).toBe(true);
  });

  it("keeps fragrance bottles on the beige stage", () => {
    expect(bySlug("oud").images[0].fullFrame).toBeUndefined();
  });

  it("bundles follow the product their photo belongs to", () => {
    expect(bySlug("duo").images[0].fullFrame).toBe(true);
    expect(bySlug("set").images[0].fullFrame).toBeUndefined();
  });

  it("frames device categories only", () => {
    expect(data.categories[0].image?.fullFrame).toBe(true);
    expect(data.categories[1].image?.fullFrame).toBeUndefined();
  });

  it("carries the treatment into cart lines", () => {
    expect(toCartLine(bySlug("cube"), bySlug("cube").variants[0]).imageFullFrame).toBe(true);
    expect(toCartLine(bySlug("oud"), bySlug("oud").variants[0]).imageFullFrame).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { availableStock, bundleAvailableQuantity, reservedQuantity } from "./availability";
import type { BundleComponentLine, CartLine } from "./store";

const plainLine = (variantId: string, quantity: number): CartLine => ({
  variantId,
  productSlug: variantId,
  name: { ar: variantId, en: variantId },
  variantLabel: { ar: "", en: "" },
  unitPriceFils: 1000,
  quantity,
});

const bundleLine = (offerId: string, quantity: number, components: BundleComponentLine[]): CartLine => ({
  variantId: `offer-${offerId}`,
  productSlug: offerId,
  name: { ar: offerId, en: offerId },
  variantLabel: { ar: "", en: "" },
  unitPriceFils: 1000,
  quantity,
  bundle: { offerId, components },
});

const component = (variantId: string, quantity = 1): BundleComponentLine => ({
  itemProductId: variantId,
  variantId,
  name: { ar: variantId, en: variantId },
  variantLabel: { ar: "", en: "" },
  quantity,
});

describe("reservedQuantity", () => {
  it("is zero with an empty cart", () => {
    expect(reservedQuantity([], "royal-oud-500")).toBe(0);
  });

  it("counts a direct line's own quantity", () => {
    const lines = [plainLine("royal-oud-500", 3)];
    expect(reservedQuantity(lines, "royal-oud-500")).toBe(3);
  });

  it("counts a variant used inside a bundle, weighted by the bundle's quantity and lines", () => {
    const lines = [bundleLine("large-spaces-set", 2, [component("royal-oud-500", 1), component("noir-leather-250", 1)])];
    expect(reservedQuantity(lines, "royal-oud-500")).toBe(2);
  });

  it("sums a shared variant across a direct line and a bundle line", () => {
    const lines = [plainLine("royal-oud-500", 5), bundleLine("large-spaces-set", 2, [component("royal-oud-500", 1)])];
    expect(reservedQuantity(lines, "royal-oud-500")).toBe(7);
  });

  it("multiplies by a component's per-bundle quantity when it needs more than one", () => {
    const lines = [bundleLine("double-set", 3, [component("royal-oud-500", 2)])];
    expect(reservedQuantity(lines, "royal-oud-500")).toBe(6);
  });

  it("ignores lines that do not reference the variant", () => {
    const lines = [plainLine("other-variant", 10)];
    expect(reservedQuantity(lines, "royal-oud-500")).toBe(0);
  });
});

describe("availableStock", () => {
  it("returns full stock when nothing is reserved", () => {
    expect(availableStock(8, [], "royal-oud-500")).toBe(8);
  });

  it("subtracts what the cart already reserves", () => {
    const lines = [plainLine("royal-oud-500", 5)];
    expect(availableStock(8, lines, "royal-oud-500")).toBe(3);
  });

  it("never goes negative", () => {
    const lines = [plainLine("royal-oud-500", 20)];
    expect(availableStock(8, lines, "royal-oud-500")).toBe(0);
  });
});

describe("bundleAvailableQuantity", () => {
  it("is zero for a bundle with no components", () => {
    expect(bundleAvailableQuantity([], [])).toBe(0);
  });

  it("caps at the most constrained component's raw stock with an empty cart", () => {
    const components = [
      { variantId: "rana-tower", stock: 20, perBundleQuantity: 1 },
      { variantId: "royal-oud-500", stock: 8, perBundleQuantity: 1 },
      { variantId: "noir-leather-250", stock: 15, perBundleQuantity: 1 },
    ];
    expect(bundleAvailableQuantity(components, [])).toBe(8);
  });

  it("is reduced by an existing plain-product cart line sharing a component variant", () => {
    const components = [
      { variantId: "rana-tower", stock: 20, perBundleQuantity: 1 },
      { variantId: "royal-oud-500", stock: 8, perBundleQuantity: 1 },
    ];
    const lines = [plainLine("royal-oud-500", 6)];
    expect(bundleAvailableQuantity(components, lines)).toBe(2);
  });

  it("is reduced by another bundle's cart line sharing a component variant", () => {
    const components = [
      { variantId: "rana-tower", stock: 20, perBundleQuantity: 1 },
      { variantId: "royal-oud-500", stock: 8, perBundleQuantity: 1 },
    ];
    const lines = [bundleLine("another-set", 5, [component("royal-oud-500", 1)])];
    expect(bundleAvailableQuantity(components, lines)).toBe(3);
  });

  it("divides remaining stock by a component's per-bundle quantity", () => {
    const components = [{ variantId: "royal-oud-500", stock: 9, perBundleQuantity: 2 }];
    expect(bundleAvailableQuantity(components, [])).toBe(4);
  });

  it("is zero when any required component has none left", () => {
    const components = [
      { variantId: "rana-tower", stock: 20, perBundleQuantity: 1 },
      { variantId: "royal-oud-500", stock: 0, perBundleQuantity: 1 },
    ];
    expect(bundleAvailableQuantity(components, [])).toBe(0);
  });

  it("is zero once the cart already reserves all of a component's stock", () => {
    const components = [{ variantId: "royal-oud-500", stock: 8, perBundleQuantity: 1 }];
    const lines = [plainLine("royal-oud-500", 8)];
    expect(bundleAvailableQuantity(components, lines)).toBe(0);
  });

  it("recalculates when a different component variant is selected", () => {
    const componentsBlack = [{ variantId: "tower-black", stock: 3, perBundleQuantity: 1 }];
    const componentsBronze = [{ variantId: "tower-bronze", stock: 10, perBundleQuantity: 1 }];
    const lines = [plainLine("tower-black", 2)];
    expect(bundleAvailableQuantity(componentsBlack, lines)).toBe(1);
    expect(bundleAvailableQuantity(componentsBronze, lines)).toBe(10);
  });
});

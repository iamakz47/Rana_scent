import { describe, expect, it } from "vitest";
import { persistedCartSchema, type CartLine } from "./store";
import { MAX_FREE_FRAGRANCES } from "@/features/catalog/types";

const choice = (n: number) => ({ id: `f${n}`, name: { ar: `عطر ${n}`, en: `Scent ${n}` }, sizeMl: 500 });
const choices = (count: number) => Array.from({ length: count }, (_, i) => choice(i + 1));

const diffuser = (fragranceCount: number): CartLine => ({
  variantId: "v-diffuser",
  productSlug: "diffuser",
  name: { ar: "جهاز", en: "Diffuser" },
  variantLabel: { ar: "أسود", en: "Black" },
  unitPriceFils: 45000,
  fragrances: choices(fragranceCount),
  freeFragranceSizeMl: 500,
  quantity: 1,
});

// Mirrors what the persistent store does on a full page load.
const rehydrate = (lines: CartLine[]) => persistedCartSchema.safeParse(JSON.parse(JSON.stringify(lines)));

describe("persisted cart rehydration", () => {
  it("allows the configured maximum of four free fragrances", () => {
    expect(MAX_FREE_FRAGRANCES).toBe(4);
  });

  it.each([0, 1, 2, 3, 4])("keeps a diffuser line with %i fragrance choices", (count) => {
    const lines = [diffuser(count)];
    const result = rehydrate(lines);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(lines);
  });

  it("keeps an offer component with four fragrance choices", () => {
    const line: CartLine = {
      ...diffuser(0),
      bundle: {
        offerId: "offer-1",
        components: [
          { itemProductId: "p1", variantId: "v1", name: { ar: "أ", en: "A" }, variantLabel: { ar: "", en: "" }, fragrances: choices(4) },
        ],
      },
    };
    expect(rehydrate([line]).success).toBe(true);
  });

  it("rejects more choices than any diffuser can include", () => {
    expect(rehydrate([diffuser(MAX_FREE_FRAGRANCES + 1)]).success).toBe(false);
  });
});

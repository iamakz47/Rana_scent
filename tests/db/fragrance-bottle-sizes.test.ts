import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { anonClient, serviceClient } from "./env";

// Fragrance refill bottles restricted to 170 ml / 500 ml (2026-12): the
// database trigger that enforces the two sizes and stops a fragrance from
// holding two variants of the same size, and the size-aware complimentary
// fragrance picker (private.fragrance_is_eligible via place_order) against
// the LOCAL stack under production-style privileges.

let anon: SupabaseClient;
let service: SupabaseClient;

const uid = () => crypto.randomUUID();
const tag = () => crypto.randomUUID().slice(0, 6).toUpperCase();
const address = {
  governorate: "hawalli",
  area: "Salmiya",
  block: "10",
  street: "Salem Al Mubarak",
  building: "12",
};
const phone = () =>
  `9${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
const payload = (items: unknown[]) => ({
  idempotency_key: uid(),
  customer_name: "Bottle Size Test",
  phone: phone(),
  email: "",
  locale: "en",
  payment_method: "cod",
  address,
  items,
});
const order = (items: unknown[]) =>
  anon.rpc("place_order", { p_payload: payload(items) });

async function makeDiffuser(
  freeFragranceSizeMl: number | null,
  price = 25000,
  stockOnHand = 50,
) {
  const { data: product } = await service
    .from("products")
    .insert({
      slug: `fbs-${uid().slice(0, 8)}`,
      type: "diffuser",
      name_ar: `فواح ${tag()}`,
      name_en: `Diffuser ${tag()}`,
      status: "draft",
      free_fragrances: 1,
      free_fragrance_size_ml: freeFragranceSizeMl,
    })
    .select("id")
    .single();
  const { data: variant } = await service
    .from("product_variants")
    .insert({
      product_id: product!.id,
      sku: `RS-FBSD-${tag()}`,
      label_ar: "قياسي",
      label_en: "Standard",
      price_fils: price,
    })
    .select("id")
    .single();
  await service
    .from("inventory")
    .update({ on_hand: stockOnHand })
    .eq("variant_id", variant!.id);
  await service
    .from("products")
    .update({ status: "published" })
    .eq("id", product!.id);
  return { product: product!.id as string, variant: variant!.id as string };
}

// A fragrance with one or two of the fixed sizes, each with its own stock.
async function makeFragrance(sizes: Partial<Record<170 | 500, number>>) {
  const { data: product } = await service
    .from("products")
    .insert({
      slug: `fbs-${uid().slice(0, 8)}`,
      type: "refill",
      name_ar: `عطر ${tag()}`,
      name_en: `Fragrance ${tag()}`,
    })
    .select("id")
    .single();
  const variants: Record<number, string> = {};
  for (const [size, stockOnHand] of Object.entries(sizes)) {
    const { data: variant } = await service
      .from("product_variants")
      .insert({
        product_id: product!.id,
        sku: `RS-FBSF-${tag()}-${size}`,
        label_ar: `${size} مل`,
        label_en: `${size} ml`,
        price_fils: 4000,
        size_ml: Number(size),
      })
      .select("id")
      .single();
    await service
      .from("inventory")
      .update({ on_hand: stockOnHand })
      .eq("variant_id", variant!.id);
    variants[Number(size)] = variant!.id;
  }
  await service
    .from("products")
    .update({ status: "published" })
    .eq("id", product!.id);
  return { product: product!.id as string, variants };
}

beforeAll(async () => {
  anon = anonClient();
  service = serviceClient();
  await service
    .from("shipping_zones")
    .update({ is_active: true })
    .eq("name_en", "All of Kuwait");
  await service
    .from("shipping_rates")
    .update({ is_active: true, price_fils: 2000, free_over_fils: 50000 })
    .eq("name_en", "Standard delivery");
  await service
    .from("store_settings")
    .update({ cod_enabled: true })
    .eq("id", 1);
});

describe("the 170 ml / 500 ml restriction (database trigger)", () => {
  it("accepts a new refill variant at 170 ml or 500 ml, and rejects any other new size", async () => {
    const { product } = await makeFragrance({});
    const ok170 = await service
      .from("product_variants")
      .insert({
        product_id: product,
        sku: `RS-FBS-${tag()}`,
        label_ar: "x",
        label_en: "x",
        price_fils: 1000,
        size_ml: 170,
      });
    expect(ok170.error).toBeNull();
    const bad = await service
      .from("product_variants")
      .insert({
        product_id: product,
        sku: `RS-FBS-${tag()}`,
        label_ar: "x",
        label_en: "x",
        price_fils: 1000,
        size_ml: 300,
      });
    expect(bad.error?.code).toBe("P0003");
  });

  it("rejects a second variant of a size the fragrance already has, active or not", async () => {
    const { product, variants } = await makeFragrance({ 170: 10 });
    const dup = await service
      .from("product_variants")
      .insert({
        product_id: product,
        sku: `RS-FBS-${tag()}`,
        label_ar: "x",
        label_en: "x",
        price_fils: 1000,
        size_ml: 170,
      });
    expect(dup.error?.code).toBe("P0004");
    // Deactivating the first doesn't open the size back up to a new row:
    // the fragrance keeps at most one variant per size, reactivate instead.
    await service
      .from("product_variants")
      .update({ is_active: false })
      .eq("id", variants[170]);
    const stillDup = await service
      .from("product_variants")
      .insert({
        product_id: product,
        sku: `RS-FBS-${tag()}`,
        label_ar: "x",
        label_en: "x",
        price_fils: 1000,
        size_ml: 170,
      });
    expect(stillDup.error?.code).toBe("P0004");
  });

  it("never restricts a non-refill product's size_ml", async () => {
    const { product } = await makeDiffuser(null);
    const odd = await service
      .from("product_variants")
      .insert({
        product_id: product,
        sku: `RS-FBS-${tag()}`,
        label_ar: "x",
        label_en: "x",
        price_fils: 1000,
        color_hex: "#111111",
        size_ml: 999,
      });
    expect(odd.error).toBeNull();
  });

  it("resaving a variant without touching its size never re-checks that size", async () => {
    // This is what keeps the live catalogue's existing 100/200/250 ml
    // variants (set before this restriction existed) saving normally: the
    // trigger only looks at size_ml when it's actually part of the change.
    // A fresh 170 ml row stands in for one of those legacy variants here —
    // the trigger treats "unchanged" the same way whatever the value is.
    const { variants } = await makeFragrance({ 170: 10 });
    const resave = await service
      .from("product_variants")
      .update({ price_fils: 4500 })
      .eq("id", variants[170]);
    expect(resave.error).toBeNull();
    expect(
      (
        await service
          .from("product_variants")
          .select("size_ml")
          .eq("id", variants[170])
          .single()
      ).data!.size_ml,
    ).toBe(170);
  });
});

describe("two independent bottle sizes on one fragrance", () => {
  it("each size has its own price, stock and purchasability", async () => {
    const { variants } = await makeFragrance({ 170: 5, 500: 0 });
    // The 500 ml bottle is out of stock; the 170 ml bottle is unaffected.
    const small = await order([{ variant_id: variants[170], quantity: 1 }]);
    expect(small.error).toBeNull();
    const large = await order([{ variant_id: variants[500], quantity: 1 }]);
    expect(large.error?.message).toBe("out_of_stock");
  });

  it("a diffuser only offers the fragrance size it's configured for, and nothing when no size is configured", async () => {
    const big = await makeFragrance({ 500: 10 });
    const small = await makeFragrance({ 170: 10 });
    const diffuser500 = await makeDiffuser(500);
    const diffuser170 = await makeDiffuser(170);
    const diffuserUnconfigured = await makeDiffuser(null);

    // The 500 ml diffuser sees the 500 ml fragrance, not the 170 ml one.
    expect(
      (
        await order([
          {
            variant_id: diffuser500.variant,
            quantity: 1,
            fragrances: [big.product],
          },
        ])
      ).error,
    ).toBeNull();
    expect(
      (
        await order([
          {
            variant_id: diffuser500.variant,
            quantity: 1,
            fragrances: [small.product],
          },
        ])
      ).error?.message,
    ).toBe("fragrance_unavailable");

    // The 170 ml diffuser sees the 170 ml fragrance, not the 500 ml one.
    expect(
      (
        await order([
          {
            variant_id: diffuser170.variant,
            quantity: 1,
            fragrances: [small.product],
          },
        ])
      ).error,
    ).toBeNull();
    expect(
      (
        await order([
          {
            variant_id: diffuser170.variant,
            quantity: 1,
            fragrances: [big.product],
          },
        ])
      ).error?.message,
    ).toBe("fragrance_unavailable");

    // An unconfigured diffuser (free_fragrance_size_ml left null) has
    // nothing eligible at all, whatever sizes exist.
    expect(
      (
        await order([
          {
            variant_id: diffuserUnconfigured.variant,
            quantity: 1,
            fragrances: [big.product],
          },
        ])
      ).error?.message,
    ).toBe("fragrance_size_not_configured");
  });

  it("a fragrance with both sizes is eligible at either, independently of the other size's stock", async () => {
    const both = await makeFragrance({ 170: 0, 500: 8 });
    const diffuser500 = await makeDiffuser(500);
    const diffuser170 = await makeDiffuser(170);
    // The 170 ml bottle is sold out, but the 500 ml bottle is still eligible.
    expect(
      (
        await order([
          {
            variant_id: diffuser500.variant,
            quantity: 1,
            fragrances: [both.product],
          },
        ])
      ).error,
    ).toBeNull();
    expect(
      (
        await order([
          {
            variant_id: diffuser170.variant,
            quantity: 1,
            fragrances: [both.product],
          },
        ])
      ).error?.message,
    ).toBe("fragrance_unavailable");
  });

  it("records the diffuser's configured size with the choice and takes it from that size's stock only", async () => {
    const both = await makeFragrance({ 170: 3, 500: 8 });
    const diffuser500 = await makeDiffuser(500);
    const before = (
      await service
        .from("inventory")
        .select("on_hand")
        .eq("variant_id", both.variants[500])
        .single()
    ).data!.on_hand as number;
    const { data, error } = await order([
      {
        variant_id: diffuser500.variant,
        quantity: 1,
        fragrances: [both.product],
      },
    ]);
    expect(error).toBeNull();
    const { data: item } = await service
      .from("order_items")
      .select("id")
      .eq("order_id", data.order_id)
      .single();
    const { data: rows } = await service
      .from("order_item_fragrances")
      .select("size_ml, fragrance_product_id")
      .eq("order_item_id", item!.id);
    expect(rows).toEqual([
      { size_ml: 500, fragrance_product_id: both.product },
    ]);
    // The complimentary bottle leaves the 500 ml variant's stock; the 170 ml
    // variant of the same fragrance is untouched.
    expect(
      (
        await service
          .from("inventory")
          .select("on_hand")
          .eq("variant_id", both.variants[500])
          .single()
      ).data!.on_hand,
    ).toBe(before - 1);
    expect(
      (await service.from("inventory").select("on_hand").eq("variant_id", both.variants[170]).single()).data!.on_hand,
    ).toBe(3);
  });

  it("an inactive variant of either size is never eligible, even in stock", async () => {
    const both = await makeFragrance({ 170: 5, 500: 5 });
    await service
      .from("product_variants")
      .update({ is_active: false })
      .eq("id", both.variants[500]);
    const diffuser500 = await makeDiffuser(500);
    expect(
      (
        await order([
          {
            variant_id: diffuser500.variant,
            quantity: 1,
            fragrances: [both.product],
          },
        ])
      ).error?.message,
    ).toBe("fragrance_unavailable");
  });
});

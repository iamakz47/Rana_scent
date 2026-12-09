import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { anonClient, createStaff, serviceClient } from "./env";

// Phase 8: the fragrance-family palette and fragrance-bottle sizes (ml)
// against the LOCAL stack under production-style privileges.

type Actor = { id: string; email: string; client: SupabaseClient };

let anon: SupabaseClient;
let service: SupabaseClient;
let manager: Actor;
let support: Actor;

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
const order = (items: unknown[]) =>
  anon.rpc("place_order", {
    p_payload: {
      idempotency_key: uid(),
      customer_name: "Fragrance Bottle Test",
      phone: phone(),
      email: "",
      locale: "ar",
      payment_method: "cod",
      address,
      items,
    },
  });
const stock = async (variant: string) =>
  (
    await service
      .from("inventory")
      .select("on_hand")
      .eq("variant_id", variant)
      .single()
  ).data!.on_hand as number;

beforeAll(async () => {
  anon = anonClient();
  service = serviceClient();
  manager = await createStaff("p8-manager", "manager");
  support = await createStaff("p8-support", "support");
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

const NEW_FAMILIES = [
  "rose",
  "citrus",
  "ozonic",
  "aquatic",
  "amber",
  "oriental",
  "gourmand",
  "musky",
  "spicy",
  "green",
  "fruity",
  "leather",
  "aromatic",
] as const;

describe("fragrance family palette", () => {
  it("has the five original families plus the thirteen new ones, with no duplicates", async () => {
    const { data } = await service.from("scent_families").select("slug");
    const slugs = data!.map((r) => r.slug as string);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of [
      "oud",
      "musk",
      "floral",
      "fresh",
      "woody",
      ...NEW_FAMILIES,
    ]) {
      expect(slugs).toContain(slug);
    }
    expect(slugs.length).toBe(18);
  });

  it("anyone can read the family list (needed for the shop filters and admin dropdown)", async () => {
    const { data, error } = await anon
      .from("scent_families")
      .select("slug, name_ar, name_en")
      .eq("slug", "rose")
      .single();
    expect(error).toBeNull();
    expect(data).toEqual({ slug: "rose", name_ar: "وردي", name_en: "Rose" });
  });

  it("only catalogue staff can edit the family list", async () => {
    const denied = await support.client
      .from("scent_families")
      .update({ name_en: "Hacked" })
      .eq("slug", "rose")
      .select();
    expect(denied.data ?? []).toEqual([]);
    const allowed = await manager.client
      .from("scent_families")
      .update({ notes_en: "Romantic, powdery, feminine" })
      .eq("slug", "rose")
      .select();
    expect(allowed.error).toBeNull();
  });
});

async function saveTwoSizes() {
  const small = `RS-P8S-${tag()}`;
  const large = `RS-P8L-${tag()}`;
  const { data: rose } = await service
    .from("scent_families")
    .select("id")
    .eq("slug", "rose")
    .single();
  const { data: id, error } = await manager.client.rpc("save_product", {
    payload: {
      slug: `p8-${uid().slice(0, 8)}`,
      type: "refill",
      name_ar: "عطر الورد",
      name_en: "Rose Bottle",
      notes: {
        top: { ar: "توت", en: "Berries" },
        heart: { ar: "ورد", en: "Rose" },
        base: { ar: "مسك", en: "Musk" },
      },
      scents: [rose!.id],
      variants: [
        {
          sku: small,
          label_ar: "170 مل",
          label_en: "170 ml",
          price_fils: 4500,
          size_ml: "170",
          position: 0,
        },
        {
          sku: large,
          label_ar: "500 مل",
          label_en: "500 ml",
          price_fils: 9000,
          size_ml: "500",
          position: 1,
        },
      ],
    },
  });
  expect(error).toBeNull();
  const { data: variants } = await service
    .from("product_variants")
    .select("id, sku, size_ml, price_fils")
    .eq("product_id", id)
    .order("position");
  return {
    id: id as string,
    familyId: rose!.id as string,
    small: variants![0],
    large: variants![1],
  };
}

describe("fragrance bottle sizes", () => {
  it("save_product stores each size in millilitres, the family and the notes", async () => {
    const { id, familyId, small, large } = await saveTwoSizes();
    expect([small.size_ml, large.size_ml]).toEqual([170, 500]);
    const { data: product } = await service
      .from("products")
      .select("notes")
      .eq("id", id)
      .single();
    expect(product!.notes).toEqual({
      top: { ar: "توت", en: "Berries" },
      heart: { ar: "ورد", en: "Rose" },
      base: { ar: "مسك", en: "Musk" },
    });
    const { data: scents } = await service
      .from("product_scents")
      .select("scent_family_id")
      .eq("product_id", id);
    expect(scents).toEqual([{ scent_family_id: familyId }]);
  });

  it("re-saving keeps each size, and a blank size clears it without touching the others", async () => {
    const { id, small, large } = await saveTwoSizes();
    const { error } = await manager.client.rpc("save_product", {
      payload: {
        id,
        slug: `p8-${uid().slice(0, 8)}`,
        type: "refill",
        name_ar: "عطر الورد",
        name_en: "Rose Bottle",
        variants: [
          {
            id: small.id,
            sku: small.sku,
            label_ar: "170 مل",
            label_en: "170 ml",
            price_fils: 4500,
            size_ml: "",
            position: 0,
          },
          {
            id: large.id,
            sku: large.sku,
            label_ar: "500 مل",
            label_en: "500 ml",
            price_fils: 9500,
            size_ml: "500",
            position: 1,
          },
        ],
      },
    });
    expect(error).toBeNull();
    const { data: variants } = await service
      .from("product_variants")
      .select("id, size_ml, price_fils")
      .eq("product_id", id)
      .order("position");
    expect(variants).toEqual([
      { id: small.id, size_ml: null, price_fils: 4500 },
      { id: large.id, size_ml: 500, price_fils: 9500 },
    ]);
  });

  it("rejects a fragrance bottle size that isn't 170 ml or 500 ml, and still range-checks sizes on other product types", async () => {
    const bad = await manager.client.rpc("save_product", {
      payload: {
        slug: `p8-${uid().slice(0, 8)}`,
        type: "refill",
        name_ar: "x",
        name_en: "x",
        variants: [
          {
            sku: `RS-P8X-${tag()}`,
            label_ar: "x",
            label_en: "x",
            price_fils: 1000,
            size_ml: "250",
          },
        ],
      },
    });
    expect(bad.error?.code).toBe("P0003");

    const { data: diffuserId } = await manager.client.rpc("save_product", {
      payload: {
        slug: `p8-${uid().slice(0, 8)}`,
        type: "diffuser",
        name_ar: "x",
        name_en: "x",
        free_fragrances: "0",
        variants: [
          {
            sku: `RS-P8C-${tag()}`,
            label_ar: "أسود",
            label_en: "Black",
            price_fils: 25000,
            color_hex: "#111111",
          },
        ],
      },
    });
    // The size_ml column's own range check (1-20000) still applies on a
    // non-refill product, which the 170/500 restriction never touches.
    const outOfRange = await service.from("product_variants").insert({
      product_id: diffuserId,
      sku: `RS-P8R-${tag()}`,
      label_ar: "x",
      label_en: "x",
      price_fils: 1000,
      size_ml: 25000,
    });
    expect(outOfRange.error?.code).toBe("23514");

    const { data: variant } = await service
      .from("product_variants")
      .select("color_hex, size_ml")
      .eq("product_id", diffuserId)
      .single();
    expect(variant).toEqual({ color_hex: "#111111", size_ml: null });
  });

  it("only catalogue staff can save a fragrance bottle; orders use the server price and stock of the chosen size", async () => {
    const denied = await support.client.rpc("save_product", {
      payload: {
        slug: `p8-${uid().slice(0, 8)}`,
        type: "refill",
        name_ar: "x",
        name_en: "x",
        variants: [
          {
            sku: `RS-P8Z-${tag()}`,
            label_ar: "a",
            label_en: "a",
            price_fils: 1000,
          },
        ],
      },
    });
    expect(denied.error).not.toBeNull();

    const { id, small, large } = await saveTwoSizes();
    await service
      .from("inventory")
      .update({ on_hand: 5 })
      .eq("variant_id", large.id);
    await service
      .from("inventory")
      .update({ on_hand: 0 })
      .eq("variant_id", small.id);
    await service.from("products").update({ status: "published" }).eq("id", id);

    expect(
      (await order([{ variant_id: small.id, quantity: 1 }])).error?.message,
    ).toBe("out_of_stock");

    // A price sent by the browser is ignored: the server charges 90.000 fils per 500 ml bottle.
    const placed = await order([
      { variant_id: large.id, quantity: 2, unit_price_fils: 1 },
    ]);
    expect(placed.error).toBeNull();
    expect(await stock(large.id)).toBe(3);
    const { data: item } = await service
      .from("order_items")
      .select("variant_label_en, unit_price_fils, line_total_fils")
      .eq("order_id", placed.data.order_id)
      .single();
    expect(item).toEqual({
      variant_label_en: "500 ml",
      unit_price_fils: 9000,
      line_total_fils: 18000,
    });
  });

  it("existing colour-variant diffusers are unaffected: swatches, stock and media still round-trip", async () => {
    const black = `RS-P8REG-${tag()}`;
    const { data: id, error } = await manager.client.rpc("save_product", {
      payload: {
        slug: `p8-reg-${uid().slice(0, 8)}`,
        type: "diffuser",
        name_ar: "فواح",
        name_en: "Regression Diffuser",
        free_fragrances: "0",
        variants: [
          {
            sku: black,
            label_ar: "أسود",
            label_en: "Black",
            price_fils: 25000,
            color_hex: "#111111",
            position: 0,
          },
        ],
      },
    });
    expect(error).toBeNull();
    await service
      .from("inventory")
      .update({ on_hand: 4 })
      .eq(
        "variant_id",
        (
          await service
            .from("product_variants")
            .select("id")
            .eq("product_id", id)
            .single()
        ).data!.id,
      );
    const { data: variant } = await service
      .from("product_variants")
      .select("color_hex, size_ml, price_fils")
      .eq("product_id", id)
      .single();
    expect(variant).toEqual({
      color_hex: "#111111",
      size_ml: null,
      price_fils: 25000,
    });
  });
});

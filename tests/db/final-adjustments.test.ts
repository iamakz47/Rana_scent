import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { anonClient, createStaff, serviceClient } from "./env";

// Final client adjustments (2026-12) against the LOCAL stack:
//   * complimentary fragrances 0–4 per diffuser, taken from the stock of the
//     exact fragrance variant and restored exactly once;
//   * the recommended-spaces identifiers;
//   * free delivery (any diffuser, or more than 20.000 KWD after discounts);
//   * the maakpay / deema providers and their switches.

type Actor = Awaited<ReturnType<typeof createStaff>>;

let anon: SupabaseClient;
let service: SupabaseClient;
let manager: Actor;
let support: Actor;
let finance: Actor;

const uid = () => crypto.randomUUID();
const tag = () => crypto.randomUUID().slice(0, 6).toUpperCase();
const address = { governorate: "hawalli", area: "Salmiya", block: "10", street: "Salem Al Mubarak", building: "12" };
const phone = () => `9${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
const payload = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  idempotency_key: uid(), customer_name: "Final Adjustments", phone: phone(), email: "", locale: "en",
  payment_method: "cod", address, items, ...extra,
});
const order = (items: unknown[], extra: Record<string, unknown> = {}) =>
  anon.rpc("place_order", { p_payload: payload(items, extra) });
const quote = (items: unknown[], code = "") =>
  anon.rpc("quote_order", { p_items: items, p_governorate: "hawalli", p_area: "Salmiya", p_discount_code: code });
const stock = async (variant: string) =>
  (await service.from("inventory").select("on_hand").eq("variant_id", variant).single()).data!.on_hand as number;

async function makeProduct(type: "diffuser" | "refill" | "accessory", price: number, onHand: number, extra: Record<string, unknown> = {}) {
  const { data: product, error } = await service
    .from("products")
    .insert({ slug: `fa-${uid().slice(0, 8)}`, type, name_ar: `اختبار ${tag()}`, name_en: `Final ${tag()}`, status: "draft", ...extra })
    .select("id")
    .single();
  if (error) throw error;
  const { data: variant } = await service
    .from("product_variants")
    .insert({ product_id: product.id, sku: `RS-FA-${tag()}`, label_ar: "قياسي", label_en: "Standard", price_fils: price })
    .select("id")
    .single();
  await service.from("inventory").update({ on_hand: onHand }).eq("variant_id", variant!.id);
  await service.from("products").update({ status: "published" }).eq("id", product.id);
  return { product: product.id as string, variant: variant!.id as string };
}

async function makeFragrance(s170: number, s500: number) {
  const { data: product } = await service
    .from("products")
    .insert({ slug: `fa-${uid().slice(0, 8)}`, type: "refill", name_ar: `عطر ${tag()}`, name_en: `Scent ${tag()}` })
    .select("id")
    .single();
  const variants: Record<170 | 500, string> = { 170: "", 500: "" };
  for (const [size, onHand] of [[170, s170], [500, s500]] as const) {
    const { data: v } = await service
      .from("product_variants")
      .insert({ product_id: product!.id, sku: `RS-FAF-${tag()}-${size}`, label_ar: `${size} مل`, label_en: `${size} ml`, price_fils: 6000, size_ml: size })
      .select("id")
      .single();
    await service.from("inventory").update({ on_hand: onHand }).eq("variant_id", v!.id);
    variants[size] = v!.id;
  }
  await service.from("products").update({ status: "published" }).eq("id", product!.id);
  return { product: product!.id as string, variants };
}

async function makeOffer(items: Array<{ item_product_id: string; quantity: number }>, price: number) {
  const { data: offerId, error } = await manager.client.rpc("save_offer", {
    payload: { name_ar: `عرض ${tag()}`, name_en: `Offer ${tag()}`, price_fils: price, items },
  });
  if (error) throw error;
  await manager.client.from("products").update({ status: "published" }).eq("id", offerId);
  const { data } = await service.from("product_variants").select("id").eq("product_id", offerId).single();
  return data!.id as string;
}

beforeAll(async () => {
  anon = anonClient();
  service = serviceClient();
  manager = await createStaff("fa-manager", "manager");
  support = await createStaff("fa-support", "support");
  finance = await createStaff("fa-finance", "finance");
  await service.from("shipping_zones").update({ is_active: true }).eq("name_en", "All of Kuwait");
  // No per-rate threshold: the store-wide rules alone decide free delivery.
  await service.from("shipping_rates").update({ is_active: true, price_fils: 2000, free_over_fils: null }).eq("name_en", "Standard delivery");
  await service.from("store_settings").update({ cod_enabled: true, free_fragrance_allow_duplicates: true }).eq("id", 1);
});

describe("complimentary fragrance quantity 0–4", () => {
  it("accepts 1 to 4 bottles (0 = none) and rejects 5", async () => {
    const d = await makeProduct("diffuser", 25000, 5);
    for (const n of [1, 2, 3, 4]) {
      expect((await service.from("products").update({ free_fragrances: n, free_fragrance_size_ml: 500 }).eq("id", d.product)).error).toBeNull();
    }
    expect((await service.from("products").update({ free_fragrances: 5 }).eq("id", d.product)).error).not.toBeNull();
    expect((await service.from("products").update({ free_fragrances: 0 }).eq("id", d.product)).error).not.toBeNull();
  });

  it("the product editor stores 3 and 4 (and 0 as none)", async () => {
    const d = await makeProduct("diffuser", 25000, 5);
    const { data: row } = await service.from("products").select("*, product_variants(*)").eq("id", d.product).single();
    const save = (free: string) =>
      manager.client.rpc("save_product", {
        payload: {
          id: d.product, slug: row!.slug, type: "diffuser", name_ar: row!.name_ar, name_en: row!.name_en,
          free_fragrances: free, free_fragrance_size_ml: "500",
          variants: row!.product_variants.map((v: Record<string, unknown>) => ({ id: v.id, sku: v.sku, label_ar: v.label_ar, label_en: v.label_en, price_fils: v.price_fils, is_active: true })),
        },
      });
    for (const n of ["3", "4"]) {
      expect((await save(n)).error).toBeNull();
      expect((await service.from("products").select("free_fragrances").eq("id", d.product).single()).data!.free_fragrances).toBe(Number(n));
    }
    expect((await save("0")).error).toBeNull();
    expect((await service.from("products").select("free_fragrances").eq("id", d.product).single()).data!.free_fragrances).toBeNull();
  });

  it("four 500 ml bottles leave the 500 ml stock only, cost nothing, and come back once on cancel", async () => {
    const scent = await makeFragrance(20, 20);
    const d = await makeProduct("diffuser", 30000, 10, { free_fragrances: 4, free_fragrance_size_ml: 500 });
    const placed = await order([{ variant_id: d.variant, quantity: 1, fragrances: Array(4).fill(scent.product) }]);
    expect(placed.error).toBeNull();
    expect(placed.data.total_fils).toBe(30000); // diffuser price only, free delivery
    expect(await stock(scent.variants[500])).toBe(16);
    expect(await stock(scent.variants[170])).toBe(20);

    const { data: rows } = await service.from("order_item_fragrances")
      .select("slot, size_ml, fragrance_variant_id, stock_reserved, order_items!inner(order_id)")
      .eq("order_items.order_id", placed.data.order_id).order("slot");
    expect(rows!.map((r) => r.slot)).toEqual([1, 2, 3, 4]);
    expect(rows!.every((r) => r.size_ml === 500 && r.fragrance_variant_id === scent.variants[500] && r.stock_reserved)).toBe(true);

    expect((await support.client.from("orders").update({ status: "cancelled" }).eq("id", placed.data.order_id)).error).toBeNull();
    expect(await stock(scent.variants[500])).toBe(20);
    // A second release (e.g. a repeated status change) never restores twice.
    await service.rpc("expire_unpaid_orders");
    expect(await stock(scent.variants[500])).toBe(20);
  });

  it("multiplies by device quantity and mixes fragrances: 3 devices × 3 bottles", async () => {
    const a = await makeFragrance(10, 10);
    const b = await makeFragrance(10, 10);
    const d = await makeProduct("diffuser", 25000, 10, { free_fragrances: 3, free_fragrance_size_ml: 170 });
    const placed = await order([{ variant_id: d.variant, quantity: 3, fragrances: [a.product, a.product, b.product] }]);
    expect(placed.error).toBeNull();
    expect(await stock(a.variants[170])).toBe(4);
    expect(await stock(b.variants[170])).toBe(7);
    expect(await stock(a.variants[500])).toBe(10);
  });

  it("purchased and complimentary bottles share one stock figure (no overselling)", async () => {
    const scent = await makeFragrance(0, 5);
    const d = await makeProduct("diffuser", 25000, 10, { free_fragrances: 4, free_fragrance_size_ml: 500 });
    // 2 bought + 4 free = 6 > 5.
    const over = await order([
      { variant_id: scent.variants[500], quantity: 2 },
      { variant_id: d.variant, quantity: 1, fragrances: Array(4).fill(scent.product) },
    ]);
    expect(over.error?.message).toBe("fragrance_out_of_stock");
    const q = await quote([
      { variant_id: scent.variants[500], quantity: 2 },
      { variant_id: d.variant, quantity: 1, fragrances: Array(4).fill(scent.product) },
    ]);
    expect(q.data.fragrance_problem).toBe("fragrance_out_of_stock");
    expect(await stock(scent.variants[500])).toBe(5);

    // 1 bought + 4 free = 5: exactly fits, stock reaches zero.
    const ok = await order([
      { variant_id: scent.variants[500], quantity: 1 },
      { variant_id: d.variant, quantity: 1, fragrances: Array(4).fill(scent.product) },
    ]);
    expect(ok.error).toBeNull();
    expect(await stock(scent.variants[500])).toBe(0);
    // Sold out at 500 ml: no longer offered as a complimentary choice.
    const { data: list } = await anon.rpc("list_free_fragrances");
    const entry = (list as Array<{ id: string; sizes_ml: number[]; stock: Record<string, number> }>).find((f) => f.id === scent.product);
    expect(entry).toBeUndefined();
  });

  it("lists the stock available at each size for the picker", async () => {
    const scent = await makeFragrance(3, 7);
    const { data: list } = await anon.rpc("list_free_fragrances");
    const entry = (list as Array<{ id: string; sizes_ml: number[]; stock: Record<string, number> }>).find((f) => f.id === scent.product)!;
    expect(entry.sizes_ml).toEqual([170, 500]);
    expect(entry.stock).toEqual({ "170": 3, "500": 7 });
  });

  it("offers: an included diffuser's complimentary bottles are deducted per offer quantity", async () => {
    const scent = await makeFragrance(10, 10);
    const d = await makeProduct("diffuser", 25000, 10, { free_fragrances: 2, free_fragrance_size_ml: 500 });
    const offer = await makeOffer([{ item_product_id: d.product, quantity: 1 }], 22000);
    const placed = await order([{
      variant_id: offer, quantity: 2,
      bundle: { components: [{ item_product_id: d.product, variant_id: d.variant, fragrances: [scent.product, scent.product] }] },
    }]);
    expect(placed.error).toBeNull();
    expect(await stock(scent.variants[500])).toBe(6);
    expect(await stock(d.variant)).toBe(8);
    expect((await support.client.from("orders").update({ status: "cancelled" }).eq("id", placed.data.order_id)).error).toBeNull();
    expect(await stock(scent.variants[500])).toBe(10);
    expect(await stock(d.variant)).toBe(10);
  });
});

describe("recommended spaces", () => {
  it("accepts the new stable identifiers and rejects unknown ones", async () => {
    const d = await makeProduct("diffuser", 25000, 1);
    const all = ["hall", "living", "office", "bathroom", "small_room", "bedroom", "majlis", "car"];
    expect((await service.from("products").update({ spaces: all }).eq("id", d.product)).error).toBeNull();
    expect((await service.from("products").select("spaces").eq("id", d.product).single()).data!.spaces).toEqual(all);
    expect((await service.from("products").update({ spaces: ["garden"] }).eq("id", d.product)).error).not.toBeNull();
  });
});

describe("free delivery", () => {
  let diffuserCheap: { variant: string };
  let diffuserDear: { variant: string };
  let refill: { variant: string };
  let accessory: { variant: string };

  beforeAll(async () => {
    diffuserCheap = await makeProduct("diffuser", 12000, 50);
    diffuserDear = await makeProduct("diffuser", 35000, 50);
    refill = await makeProduct("refill", 5000, 200);
    accessory = await makeProduct("accessory", 4000, 200);
  });

  const cases: Array<[string, () => unknown[], number, string | null]> = [
    ["diffuser below 20 KWD", () => [{ variant_id: diffuserCheap.variant, quantity: 1 }], 0, "diffuser"],
    ["diffuser above 20 KWD", () => [{ variant_id: diffuserDear.variant, quantity: 1 }], 0, "diffuser"],
    ["multiple diffusers", () => [{ variant_id: diffuserCheap.variant, quantity: 3 }], 0, "diffuser"],
    ["fragrances below 20 KWD", () => [{ variant_id: refill.variant, quantity: 3 }], 2000, null],
    ["fragrances exactly 20 KWD", () => [{ variant_id: refill.variant, quantity: 4 }], 2000, null],
    ["fragrances above 20 KWD", () => [{ variant_id: refill.variant, quantity: 5 }], 0, "threshold"],
    ["accessories only", () => [{ variant_id: accessory.variant, quantity: 2 }], 2000, null],
    ["fragrance + accessory over 20", () => [{ variant_id: refill.variant, quantity: 3 }, { variant_id: accessory.variant, quantity: 2 }], 0, "threshold"],
    ["diffuser + fragrance + accessory", () => [
      { variant_id: diffuserCheap.variant, quantity: 1 }, { variant_id: refill.variant, quantity: 1 }, { variant_id: accessory.variant, quantity: 1 },
    ], 0, "diffuser"],
  ];

  for (const [name, items, shipping, reason] of cases) {
    it(`${name}: quote and order agree`, async () => {
      const q = await quote(items());
      expect(q.error).toBeNull();
      expect(q.data.shipping_fils).toBe(shipping);
      expect(q.data.free_delivery).toBe(reason);
      const placed = await order(items());
      expect(placed.error).toBeNull();
      expect(placed.data.total_fils).toBe(q.data.total_fils);
      const { data: row } = await service.from("orders").select("shipping_fils").eq("id", placed.data.order_id).single();
      expect(row!.shipping_fils).toBe(shipping);
    });
  }

  it("bundles: by their components (diffuser → free, otherwise the threshold)", async () => {
    const d = await makeProduct("diffuser", 12000, 20);
    const r = await makeProduct("refill", 4000, 20);
    const withDiffuser = await makeOffer([{ item_product_id: d.product, quantity: 1 }], 10000);
    const fragranceOnly = await makeOffer([{ item_product_id: r.product, quantity: 2 }], 7000);
    const a = await quote([{ variant_id: withDiffuser, quantity: 1, bundle: { components: [{ item_product_id: d.product, variant_id: d.variant }] } }]);
    expect(a.data).toMatchObject({ shipping_fils: 0, free_delivery: "diffuser", total_fils: 10000 });
    const b = await quote([{ variant_id: fragranceOnly, quantity: 1, bundle: { components: [{ item_product_id: r.product, variant_id: r.variant }] } }]);
    expect(b.data).toMatchObject({ shipping_fils: 2000, free_delivery: null, total_fils: 9000 });
    const c = await quote([{ variant_id: fragranceOnly, quantity: 3, bundle: { components: [{ item_product_id: r.product, variant_id: r.variant }] } }]);
    expect(c.data).toMatchObject({ shipping_fils: 0, free_delivery: "threshold", total_fils: 21000 });
  });

  it("a discount that brings the order to 20 KWD or less removes free delivery", async () => {
    const code = `FA${tag()}`;
    await service.from("discount_codes").insert({ code, kind: "fixed", value: 6000, is_active: true });
    const items = [{ variant_id: refill.variant, quantity: 5 }]; // 25.000
    expect((await quote(items)).data).toMatchObject({ shipping_fils: 0, total_fils: 25000 });
    const discounted = await quote(items, code); // 19.000 after discount
    expect(discounted.data).toMatchObject({ discount_fils: 6000, shipping_fils: 2000, total_fils: 21000, free_delivery: null });
    const placed = await order(items, { discount_code: code });
    expect(placed.data.total_fils).toBe(21000);
  });
});

describe("payment providers", () => {
  it("each online method needs its own switch; the payment row names the provider", async () => {
    const item = [{ variant_id: (await makeProduct("accessory", 5000, 20)).variant, quantity: 1 }];
    await service.from("store_settings").update({ online_payments_enabled: false, deema_enabled: false }).eq("id", 1);
    for (const method of ["maakpay", "deema", "tap"]) {
      expect((await order(item, { payment_method: method })).error?.message).toBe("payment_method_unavailable");
    }
    expect((await order(item, { payment_method: "paypal" })).error?.message).toBe("payment_method_unavailable");

    await service.from("store_settings").update({ online_payments_enabled: true }).eq("id", 1);
    const maak = await order(item, { payment_method: "maakpay" });
    expect(maak.data).toMatchObject({ status: "awaiting_payment", payment_method: "maakpay" });
    expect((await order(item, { payment_method: "deema" })).error?.message).toBe("payment_method_unavailable");

    await service.from("store_settings").update({ deema_enabled: true }).eq("id", 1);
    const deema = await order(item, { payment_method: "deema" });
    expect(deema.data).toMatchObject({ status: "awaiting_payment", payment_method: "deema" });
    const { data: pay } = await service.from("payments").select("provider, status").eq("order_id", deema.data.order_id).single();
    expect(pay).toEqual({ provider: "deema", status: "initiated" });
    await service.from("store_settings").update({ online_payments_enabled: false, deema_enabled: false }).eq("id", 1);
  });

  it("a verified capture marks the order paid once, notifies the owner once, and rejects a wrong amount", async () => {
    await service.from("store_settings").update({ online_payments_enabled: true }).eq("id", 1);
    const variant = (await makeProduct("accessory", 7000, 20)).variant;
    const placed = await order([{ variant_id: variant, quantity: 1 }], { payment_method: "maakpay" });
    expect(placed.error).toBeNull();
    const charge = `QI${tag()}`;
    expect((await service.rpc("attach_payment_charge", { p_order: placed.data.order_id, p_provider: "maakpay", p_charge_id: charge })).error).toBeNull();
    const record = (status: string, amount: number) =>
      service.rpc("record_payment_result", {
        p_provider: "maakpay", p_event_id: `${charge}:${status}`, p_charge_id: charge, p_status: status,
        p_amount_fils: amount, p_currency: "KWD", p_method: "knet", p_reference: "", p_signature_valid: true, p_payload: {},
      });
    expect((await record("CAPTURED", placed.data.total_fils)).data).toBe("captured");
    expect((await record("CAPTURED", placed.data.total_fils)).data).toBe("duplicate");
    expect((await record("FAILED", placed.data.total_fils)).data).toBe("ignored_settled");
    const { data: o } = await service.from("orders").select("status").eq("id", placed.data.order_id).single();
    expect(o!.status).toBe("paid");
    const { data: emails } = await service.from("email_messages").select("kind, payload").eq("order_id", placed.data.order_id).eq("kind", "owner_new_order");
    expect(emails).toHaveLength(1);
    expect(emails![0].payload).toMatchObject({ payment_method: "maakpay" });

    const second = await order([{ variant_id: variant, quantity: 1 }], { payment_method: "maakpay" });
    const charge2 = `QI${tag()}`;
    await service.rpc("attach_payment_charge", { p_order: second.data.order_id, p_provider: "maakpay", p_charge_id: charge2 });
    const wrong = await service.rpc("record_payment_result", {
      p_provider: "maakpay", p_event_id: `${charge2}:CAPTURED`, p_charge_id: charge2, p_status: "CAPTURED",
      p_amount_fils: second.data.total_fils - 1, p_currency: "KWD", p_method: "knet", p_reference: "", p_signature_valid: true, p_payload: {},
    });
    expect(wrong.data).toBe("amount_mismatch");
    expect((await service.from("orders").select("status").eq("id", second.data.order_id).single()).data!.status).toBe("awaiting_payment");
    await service.from("store_settings").update({ online_payments_enabled: false }).eq("id", 1);
  });

  // KlickPay may confirm a payment after our window closed (the status API
  // "is not a final reconciliation"). Stock was released, so the money must
  // be flagged for refund instead of being silently kept.
  it("maakpay: a capture after the order expired is flagged for refund; stock is released once", async () => {
    await service.from("store_settings").update({ online_payments_enabled: true }).eq("id", 1);
    const variant = (await makeProduct("accessory", 6000, 10)).variant;
    const placed = await order([{ variant_id: variant, quantity: 2 }], { payment_method: "maakpay" });
    expect(placed.error).toBeNull();
    expect(await stock(variant)).toBe(8);
    const charge = `QI${tag()}`;
    await service.rpc("attach_payment_charge", { p_order: placed.data.order_id, p_provider: "maakpay", p_charge_id: charge });
    await service.from("orders").update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq("id", placed.data.order_id);
    expect((await service.rpc("expire_unpaid_orders")).error).toBeNull();
    expect((await service.from("orders").select("status").eq("id", placed.data.order_id).single()).data!.status).toBe("cancelled");
    expect(await stock(variant)).toBe(10);
    const late = await service.rpc("record_payment_result", {
      p_provider: "maakpay", p_event_id: `${charge}:CAPTURED`, p_charge_id: charge, p_status: "CAPTURED",
      p_amount_fils: placed.data.total_fils, p_currency: "KWD", p_method: "mpgs", p_reference: "", p_signature_valid: true, p_payload: {},
    });
    expect(late.data).toBe("captured");
    const { data: flagged } = await service.from("refund_requests").select("amount_fils, status").eq("order_id", placed.data.order_id);
    expect(flagged).toEqual([{ amount_fils: placed.data.total_fils, status: "requested" }]);
    expect(await stock(variant)).toBe(10);
    await service.from("store_settings").update({ online_payments_enabled: false }).eq("id", 1);
  });

  // MaakPay has no refund status API: INSUFFICIENT_BALANCE leaves the refund
  // pending until a signed refund.success / refund.failed webhook arrives.
  it("maakpay: a pending-balance refund completes on refund.success; late or repeated events change nothing", async () => {
    await service.from("store_settings").update({ online_payments_enabled: true }).eq("id", 1);
    const variant = (await makeProduct("accessory", 9700, 10)).variant;
    const placed = await order([{ variant_id: variant, quantity: 1 }], { payment_method: "maakpay" });
    const charge = `QI${tag()}`;
    await service.rpc("attach_payment_charge", { p_order: placed.data.order_id, p_provider: "maakpay", p_charge_id: charge });
    await service.rpc("record_payment_result", {
      p_provider: "maakpay", p_event_id: `${charge}:CAPTURED`, p_charge_id: charge, p_status: "CAPTURED",
      p_amount_fils: placed.data.total_fils, p_currency: "KWD", p_method: "knet", p_reference: "", p_signature_valid: true, p_payload: {},
    });
    const req = await support.client.rpc("request_refund", { p_order: placed.data.order_id, p_amount: 3000, p_reason: "Partial" });
    expect(req.error).toBeNull();
    const approved = await finance.client.rpc("approve_refund", { p_request: req.data });
    expect(approved.data).toMatchObject({ provider: "maakpay", charge_id: charge, amount_fils: 3000 });
    const ref = `RF${tag()}${tag()}`;
    const result = (status: string) =>
      service.rpc("record_refund_result", { p_request: req.data, p_provider_refund_id: ref, p_status: status, p_amount_fils: 3000, p_currency: "KWD" });
    expect((await result("PENDING")).data).toBe("pending"); // INSUFFICIENT_BALANCE
    expect((await result("PENDING")).data).toBe("pending"); // refund.pending_balance webhook
    expect((await result("REFUNDED")).data).toBe("processed"); // refund.success webhook
    expect((await result("REFUNDED")).data).toBe("already_final"); // re-delivery
    expect((await result("FAILED")).data).toBe("already_final"); // out of order
    const { data: o } = await service.from("orders").select("status, refunded_fils").eq("id", placed.data.order_id).single();
    expect(o).toEqual({ status: "paid", refunded_fils: 3000 });
    await service.from("store_settings").update({ online_payments_enabled: false }).eq("id", 1);
  });
});

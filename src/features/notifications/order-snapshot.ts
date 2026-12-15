import type { SupabaseClient } from "@supabase/supabase-js";
import type { Locale } from "@/i18n/config";
import type { Database } from "@/types/database";
import { formatMl } from "@/features/catalog/product-details";
import type { OwnerOrder } from "./owner-email";
import type { EmailOrder } from "./templates";

// Loads an order for an email from its purchase-time SNAPSHOT (order_items,
// free-fragrance choices, offer components, totals), never from the mutable
// catalogue. The only catalogue read is the product photo used as a
// thumbnail, which is decorative and has alt text.
//
// Takes the database client as a parameter (service role on the server, the
// local stack in tests), so it has no framework dependency.

type Db = SupabaseClient<Database>;

export type SnapshotContext = { origin: string; supabaseUrl: string };

const methodLabels: Record<string, string> = { knet: "KNET", card: "Visa / Mastercard", mpgs: "Visa / Mastercard", credit_debit_card: "Visa / Mastercard", apple_pay: "Apple Pay", google_pay: "Google Pay", samsung_pay: "Samsung Pay" };

function imageUrl(asset: { bucket: string; path: string } | null | undefined, ctx: SnapshotContext): string | null {
  if (!asset?.path || !/^[A-Za-z0-9][A-Za-z0-9/_.-]*$/.test(asset.path)) return null;
  if (asset.bucket === "static") return ctx.origin.startsWith("https://") ? `${ctx.origin}/${asset.path}` : null;
  if (asset.bucket === "media" && ctx.supabaseUrl.startsWith("https://")) return `${ctx.supabaseUrl}/storage/v1/object/public/media/${asset.path}`;
  return null;
}

async function thumbnails(db: Db, productIds: string[], ctx: SnapshotContext): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!productIds.length) return result;
  const { data } = await db
    .from("product_media")
    .select("product_id, position, media_assets(bucket, path, mime_type)")
    .in("product_id", productIds)
    .order("position");
  // Prefer JPEG/PNG: Outlook for Windows does not display WebP/AVIF.
  const rank = (mime: string | undefined) => (mime === "image/jpeg" || mime === "image/png" ? 0 : 1);
  const rows = [...(data ?? [])].sort(
    (a, b) => rank(a.media_assets?.mime_type) - rank(b.media_assets?.mime_type) || a.position - b.position,
  );
  for (const row of rows) {
    if (result.has(row.product_id)) continue;
    const url = imageUrl(row.media_assets, ctx);
    if (url) result.set(row.product_id, url);
  }
  return result;
}

export async function loadOwnerOrder(db: Db, orderId: string, locale: Locale, ctx: SnapshotContext): Promise<OwnerOrder | null> {
  const { data: o } = await db
    .from("orders")
    .select(
      "id, number, created_at, placed_at, customer_name, phone, email, shipping_address, delivery_instructions, customer_note, payment_method, subtotal_fils, discount_fils, shipping_fils, total_fils, discount_code_id, order_items(id, product_id, sku, name_ar, name_en, variant_label_ar, variant_label_en, unit_price_fils, quantity, line_total_fils, order_item_fragrances(device_no, slot, name_ar, name_en, size_ml)), payments(method, status, created_at)",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (!o) return null;
  const ar = locale === "ar";
  const items = o.order_items ?? [];
  const itemIds = items.map((i) => i.id);

  const [{ data: components }, { data: code }] = await Promise.all([
    itemIds.length
      ? db
          .from("order_item_components")
          .select("order_item_id, item_product_id, name_ar, name_en, variant_label_ar, variant_label_en, color_hex, quantity, position, order_item_component_fragrances(device_no, slot, name_ar, name_en, size_ml)")
          .in("order_item_id", itemIds)
          .order("position")
      : Promise.resolve({ data: [] as never[] }),
    o.discount_code_id
      ? db.from("discount_codes").select("code").eq("id", o.discount_code_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const images = await thumbnails(db, [...new Set(items.map((i) => i.product_id).filter((id): id is string => Boolean(id)))], ctx);

  const captured = (o.payments ?? []).filter((p) => p.status === "captured").sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
  const paymentMethod = o.payment_method === "cod" ? "cod" : "tap";

  return {
    id: o.id,
    number: o.number,
    placedAt: o.placed_at ?? o.created_at,
    customerName: o.customer_name,
    phone: o.phone,
    email: o.email ?? "",
    address: o.shipping_address as EmailOrder["address"],
    deliveryInstructions: o.delivery_instructions ?? "",
    customerNote: o.customer_note ?? "",
    paymentMethod,
    paymentLabel: withProvider(
      o.payment_method,
      captured?.method ? (methodLabels[captured.method] ?? captured.method.toUpperCase()) : null,
    ),
    // Online orders reach the owner only after a verified capture.
    paymentStatus: paymentMethod === "cod" ? "cod_unpaid" : "paid",
    subtotalFils: o.subtotal_fils,
    discountFils: o.discount_fils,
    discountCode: code?.code ?? null,
    shippingFils: o.shipping_fils,
    totalFils: o.total_fils,
    lines: items.map((i) => {
      const devices = [...new Set((i.order_item_fragrances ?? []).map((f) => f.device_no))].sort((a, b) => a - b);
      return {
        name: ar ? i.name_ar : i.name_en,
        variant: ar ? i.variant_label_ar : i.variant_label_en,
        sku: i.sku,
        quantity: i.quantity,
        unitFils: i.unit_price_fils,
        lineFils: i.line_total_fils,
        imageUrl: i.product_id ? (images.get(i.product_id) ?? null) : null,
        fragrances: devices.map((device) => ({
          device,
          names: (i.order_item_fragrances ?? [])
            .filter((f) => f.device_no === device)
            .sort((a, b) => a.slot - b.slot)
            .map((f) => (ar ? f.name_ar : f.name_en) + (f.size_ml ? ` (${formatMl(f.size_ml, locale)})` : "")),
        })),
        components: (components ?? [])
          .filter((c) => c.order_item_id === i.id)
          .map((c) => ({
            name: ar ? c.name_ar : c.name_en,
            variant: ar ? c.variant_label_ar : c.variant_label_en,
            quantity: c.quantity,
            colorHex: c.color_hex,
            fragrances: [...(c.order_item_component_fragrances ?? [])]
              .sort((a, b) => a.device_no - b.device_no || a.slot - b.slot)
              .map((f) => (ar ? f.name_ar : f.name_en) + (f.size_ml ? ` (${formatMl(f.size_ml, locale)})` : "")),
          })),
      };
    }),
  };
}

// Names the provider for MaakPay / deema orders ("MaakPay · KNET", "deema").
export function withProvider(paymentMethod: string, label: string | null): string | null {
  if (paymentMethod === "deema") return "deema";
  if (paymentMethod === "maakpay") return label ? `MaakPay · ${label}` : "MaakPay";
  return label;
}

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Locale } from "@/i18n/config";
import type { Database } from "@/types/database";
import { formatMl } from "@/features/catalog/product-details";
import { loadOwnerOrder, withProvider, type SnapshotContext } from "./order-snapshot";
import { renderOwnerOrderEmail, renderOwnerTestEmail } from "./owner-email";
import { renderEmail, type EmailKind, type EmailOrder, type RenderedEmail } from "./templates";

// Renders one outbox message. Runs once per message: the worker freezes the
// result in the database, so retries send exactly the same email (Resend
// rejects a reused idempotency key whose content changed).
// Returns null when the message can never be rendered (e.g. its order is gone).

type Db = SupabaseClient<Database>;
export type OutboxMessage = Database["public"]["Tables"]["email_messages"]["Row"];

type Fragrance = { device_no: number; slot: number; name_ar: string; name_en: string; size_ml: number | null };

function freeFragranceText(rows: Fragrance[], locale: Locale): string {
  if (!rows.length) return "";
  const devices = [...new Set(rows.map((r) => r.device_no))].sort((a, b) => a - b);
  const parts = devices.map((device) => {
    const names = rows
      .filter((r) => r.device_no === device)
      .sort((a, b) => a.slot - b.slot)
      .map((r) => (locale === "ar" ? r.name_ar : r.name_en) + (r.size_ml ? ` (${formatMl(r.size_ml, locale)})` : ""))
      .join(locale === "ar" ? "، " : ", ");
    return devices.length > 1 ? `${locale === "ar" ? "الجهاز" : "Device"} ${device}: ${names}` : names;
  });
  return `${locale === "ar" ? "عطور مجانية" : "Free fragrances"}: ${parts.join("; ")}`;
}

async function loadCustomerOrder(db: Db, orderId: string, locale: Locale) {
  const { data: o } = await db
    .from("orders")
    .select(
      "id, number, access_token, customer_name, phone, payment_method, subtotal_fils, discount_fils, shipping_fils, total_fils, refunded_fils, shipping_address, courier, tracking_number, estimated_delivery, order_items(name_ar, name_en, variant_label_ar, variant_label_en, quantity, line_total_fils, order_item_fragrances(device_no, slot, name_ar, name_en, size_ml)), payments(method, status, created_at)",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (!o) return null;
  const payments = [...(o.payments ?? [])].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const order: EmailOrder = {
    number: o.number,
    customerName: o.customer_name,
    phone: o.phone,
    paymentMethod: o.payment_method === "cod" ? "cod" : "tap",
    paymentLabel: withProvider(o.payment_method, payments[0]?.method ? payments[0].method.toUpperCase() : null),
    subtotalFils: o.subtotal_fils,
    discountFils: o.discount_fils,
    shippingFils: o.shipping_fils,
    totalFils: o.total_fils,
    refundedFils: o.refunded_fils,
    items: (o.order_items ?? []).map((i) => ({
      name: locale === "ar" ? i.name_ar : i.name_en,
      label: [locale === "ar" ? i.variant_label_ar : i.variant_label_en, freeFragranceText(i.order_item_fragrances ?? [], locale)]
        .filter(Boolean)
        .join(" · "),
      quantity: i.quantity,
      lineTotalFils: i.line_total_fils,
    })),
    address: o.shipping_address as EmailOrder["address"],
    courier: o.courier,
    trackingNumber: o.tracking_number,
    estimatedDelivery: o.estimated_delivery,
  };
  return { order, id: o.id, token: o.access_token as string };
}

export async function renderOutboxMessage(db: Db, m: OutboxMessage, ctx: SnapshotContext): Promise<RenderedEmail | null> {
  const locale: Locale = m.locale === "en" ? "en" : "ar";
  const origin = ctx.origin;
  const payload = (m.payload ?? {}) as Record<string, unknown>;

  if (m.kind === "owner_test") {
    return renderOwnerTestEmail({ locale, settingsUrl: `${origin}/${locale}/admin/settings#email-notifications`, sentAt: m.created_at });
  }
  if (m.kind === "owner_new_order" || m.kind === "staff_new_paid_order" || m.kind === "staff_new_cod_order") {
    if (!m.order_id) return null;
    const order = await loadOwnerOrder(db, m.order_id, locale, ctx);
    if (!order) return null;
    return renderOwnerOrderEmail(order, { locale, adminUrl: `${origin}/${locale}/admin/orders/${order.id}` });
  }

  const loaded = m.order_id ? await loadCustomerOrder(db, m.order_id, locale) : null;
  if (m.order_id && !loaded) return null;
  let refundFils: number | undefined;
  let reason: string | undefined = typeof payload.reason === "string" ? payload.reason : undefined;
  if (m.refund_id) {
    const { data: r } = await db.from("refund_requests").select("amount_fils, reason").eq("id", m.refund_id).maybeSingle();
    refundFils = r?.amount_fils;
    if (m.kind === "staff_refund_requested") reason = r?.reason;
  }
  let stock: { sku: string; name: string; onHand: number; threshold: number } | undefined;
  if (m.kind === "staff_low_stock" && typeof payload.variant_id === "string") {
    const { data: v } = await db
      .from("product_variants")
      .select("sku, label_ar, label_en, products(name_ar, name_en)")
      .eq("id", payload.variant_id)
      .maybeSingle();
    stock = {
      sku: v?.sku ?? "",
      name: v ? `${locale === "ar" ? v.products?.name_ar : v.products?.name_en} ${locale === "ar" ? v.label_ar : v.label_en}` : "",
      onHand: Number(payload.on_hand ?? 0),
      threshold: Number(payload.threshold ?? 0),
    };
  }
  try {
    return renderEmail(m.kind as EmailKind, {
      locale,
      order: loaded?.order,
      orderUrl: loaded ? `${origin}/${locale}/order?n=${loaded.order.number}&t=${loaded.token}` : undefined,
      adminUrl: m.kind === "staff_low_stock" ? `${origin}/${locale}/admin/inventory` : loaded ? `${origin}/${locale}/admin/orders/${loaded.id}` : undefined,
      storeUrl: `${origin}/${locale}/cart`,
      refundFils,
      reason,
      expired: payload.expired === true,
      stock,
    });
  } catch {
    // Unknown kind.
    return null;
  }
}

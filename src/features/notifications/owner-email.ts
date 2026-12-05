import type { Locale } from "@/i18n/config";
import { formatKWD } from "@/lib/money";
import { escapeHtml as esc, formatAddress, safeUrl, type EmailOrder, type RenderedEmail } from "./templates";

// The store owner's "new order" email and the settings test email.
// Pure functions (no I/O). Built for Gmail, Outlook (Windows and web) and
// Apple Mail:
//   * table layout, inline styles, an Outlook-only fixed-width wrapper;
//   * Arabic right-to-left by default, English left-to-right;
//   * readable with images blocked (text brand header, alt text, fixed
//     thumbnail boxes) and in dark mode (explicit colours);
//   * every customer-supplied value is HTML-escaped; links are http(s) only;
//   * a plain-text alternative with the same facts;
//   * never any card data: only the method name and the verified status.

export type OwnerOrderComponent = {
  name: string;
  variant: string;
  quantity: number;
  colorHex: string | null;
  fragrances: string[];
};

export type OwnerOrderLine = {
  name: string;
  variant: string;
  sku: string;
  quantity: number;
  unitFils: number;
  lineFils: number;
  imageUrl: string | null;
  // Free-fragrance choices per device.
  fragrances: Array<{ device: number; names: string[] }>;
  // Offer / bundle breakdown.
  components: OwnerOrderComponent[];
};

export type OwnerOrder = {
  id: string;
  number: number;
  placedAt: string;
  customerName: string;
  phone: string;
  email: string;
  address: EmailOrder["address"];
  deliveryInstructions: string;
  customerNote: string;
  paymentMethod: "cod" | "tap";
  paymentLabel: string | null;
  paymentStatus: "paid" | "cod_unpaid";
  subtotalFils: number;
  discountFils: number;
  discountCode: string | null;
  shippingFils: number;
  totalFils: number;
  lines: OwnerOrderLine[];
};

const C = {
  page: "#f4efe6",
  card: "#fffdf9",
  border: "#eadfcd",
  ink: "#352a24",
  soft: "#6b5d50",
  muted: "#8a7a6a",
  gold: "#7a5f33",
  goldLine: "#b69a65",
  totalBg: "#352a24",
  totalInk: "#fffdf9",
  paidBg: "#e5f1e8",
  paidInk: "#1f5b33",
  codBg: "#fbf1cf",
  codInk: "#5b4513",
  chip: "#f6efe2",
};

const T = {
  ar: {
    brand: "رنا سنت",
    brandLatin: "RANA SCENT",
    preheader: (n: number, total: string, status: string) => `طلب جديد رقم ${n} · ${total} · ${status}`,
    subject: (n: number, total: string, status: string) => `طلب جديد رقم ${n} — ${total} — ${status}`,
    heading: (n: number) => `طلب جديد رقم ${n}`,
    intro: "وصل طلب جديد إلى متجر رنا سنت. التفاصيل أدناه كما سُجّلت لحظة الطلب.",
    viewOrder: "عرض الطلب",
    total: "الإجمالي",
    orderNumber: "رقم الطلب",
    placedAt: "تاريخ الطلب",
    kuwaitTime: "بتوقيت الكويت",
    paymentMethod: "طريقة الدفع",
    paymentStatus: "حالة الدفع",
    cod: "الدفع عند الاستلام",
    online: "دفع إلكتروني",
    paid: "مدفوع (تم التحقق من بوابة الدفع)",
    paidShort: "مدفوع",
    codUnpaid: "غير مدفوع — يُحصّل نقدًا عند التوصيل",
    codShort: "دفع عند الاستلام",
    customer: "العميل",
    name: "الاسم",
    phone: "الهاتف",
    email: "البريد الإلكتروني",
    address: "عنوان التوصيل",
    instructions: "تعليمات التوصيل",
    note: "ملاحظة العميل",
    items: "المنتجات",
    qty: "الكمية",
    sku: "رمز المنتج",
    each: "للقطعة",
    freeFragrances: "العطور المجانية",
    device: "الجهاز",
    includes: "يتضمن العرض",
    color: "اللون",
    subtotal: "المجموع الفرعي",
    discount: "الخصم",
    code: "الرمز",
    delivery: "التوصيل",
    free: "مجاني",
    noImage: "بدون صورة",
    footer: "إشعار تلقائي من متجر رنا سنت. لتغيير مستلمي هذه الرسائل: لوحة الإدارة ← الإعدادات ← إشعارات البريد.",
    codHint: "يُنصح بالاتصال بالعميل لتأكيد الطلب قبل الشحن.",
    testSubject: "رسالة تجريبية من إشعارات رنا سنت",
    testHeading: "وصلت الرسالة التجريبية",
    testBody: [
      "إذا كنت تقرأ هذه الرسالة فإن إشعارات الطلبات تعمل وتصل إلى هذا العنوان.",
      "ستصلك رسالة مثل هذه عند كل طلب جديد مؤكد: طلبات الدفع عند الاستلام فور تسجيلها، والطلبات الإلكترونية بعد تأكيد الدفع من بوابة الدفع.",
    ],
    testCta: "فتح إعدادات الإشعارات",
    sentAt: "وقت الإرسال",
  },
  en: {
    brand: "Rana Scent",
    brandLatin: "RANA SCENT",
    preheader: (n: number, total: string, status: string) => `New order #${n} · ${total} · ${status}`,
    subject: (n: number, total: string, status: string) => `New order #${n} — ${total} — ${status}`,
    heading: (n: number) => `New order #${n}`,
    intro: "A new order has arrived at Rana Scent. The details below are exactly as recorded when it was placed.",
    viewOrder: "View order",
    total: "Total",
    orderNumber: "Order number",
    placedAt: "Order date",
    kuwaitTime: "Kuwait time",
    paymentMethod: "Payment method",
    paymentStatus: "Payment status",
    cod: "Cash on delivery",
    online: "Online payment",
    paid: "Paid (verified with the payment provider)",
    paidShort: "Paid",
    codUnpaid: "Unpaid — collect cash on delivery",
    codShort: "Cash on delivery",
    customer: "Customer",
    name: "Name",
    phone: "Phone",
    email: "Email",
    address: "Delivery address",
    instructions: "Delivery instructions",
    note: "Customer note",
    items: "Items",
    qty: "Qty",
    sku: "SKU",
    each: "each",
    freeFragrances: "Free fragrances",
    device: "Device",
    includes: "Offer includes",
    color: "Colour",
    subtotal: "Subtotal",
    discount: "Discount",
    code: "code",
    delivery: "Delivery",
    free: "Free",
    noImage: "No photo",
    footer: "Automatic notification from the Rana Scent store. To change who receives these emails: Admin → Settings → Email notifications.",
    codHint: "Consider calling the customer to confirm before dispatch.",
    testSubject: "Test email from Rana Scent notifications",
    testHeading: "Your test email arrived",
    testBody: [
      "If you are reading this, order notifications are working and reach this address.",
      "You will receive an email like this for every confirmed new order: cash-on-delivery orders as soon as they are placed, online orders once the payment provider confirms the payment.",
    ],
    testCta: "Open notification settings",
    sentAt: "Sent at",
  },
} as const;

export function formatKuwaitDateTime(iso: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-KW-u-nu-latn" : "en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Kuwait",
  }).format(date);
}

const hexPattern = /^#[0-9a-f]{6}$/i;

type Frame = { locale: Locale; title: string; preheader: string; body: string; footer: string };

// Shared outer frame: page background, Outlook wrapper, brand header, card.
function frame({ locale, title, preheader, body, footer }: Frame): string {
  const ar = locale === "ar";
  const dir = ar ? "rtl" : "ltr";
  const align = ar ? "right" : "left";
  const t = T[locale];
  const font = ar ? "Tahoma,'Segoe UI',Arial,sans-serif" : "'Helvetica Neue',Helvetica,Arial,sans-serif";
  return `<!DOCTYPE html>
<html lang="${locale}" dir="${dir}" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light">
<meta name="format-detection" content="telephone=no,address=no,email=no,date=no">
<title>${esc(title)}</title>
<style>
  @media only screen and (max-width:620px){
    .rs-pad{padding-left:18px!important;padding-right:18px!important}
    .rs-total{font-size:26px!important}
    .rs-stack{display:block!important;width:100%!important}
  }
  a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}
</style>
</head>
<body dir="${dir}" style="margin:0;padding:0;background-color:${C.page};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${esc(preheader)}&#8203;&#160;&#8203;&#160;&#8203;&#160;&#8203;&#160;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" style="background-color:${C.page}">
<tr><td align="center" style="padding:24px 10px">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" align="center"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${dir}" style="max-width:600px;margin:0 auto">
<tr><td align="center" style="padding:6px 0 18px;font-family:${font}">
<p style="margin:0;font-size:22px;line-height:1.3;letter-spacing:2px;color:${C.gold};font-family:${ar ? font : "Georgia,'Times New Roman',serif"}">${esc(t.brand)}</p>
${ar ? `<p style="margin:2px 0 0;font-size:11px;letter-spacing:3px;color:${C.muted};font-family:Georgia,'Times New Roman',serif">${t.brandLatin}</p>` : ""}
</td></tr>
<tr><td bgcolor="${C.card}" style="background-color:${C.card};border:1px solid ${C.border};border-radius:14px;border-top:3px solid ${C.goldLine}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${dir}">
<tr><td class="rs-pad" style="padding:26px 30px 30px;font-family:${font};text-align:${align};color:${C.ink}">
${body}
</td></tr></table>
</td></tr>
<tr><td style="padding:16px 18px 0;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:1.6;color:${C.muted};text-align:center">${esc(footer)}</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>`;
}

function button(label: string, url: string | null, locale: Locale): string {
  if (!url) return "";
  const font = locale === "ar" ? "Tahoma,Arial,sans-serif" : "Arial,Helvetica,sans-serif";
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px auto 4px">
<tr><td align="center" bgcolor="${C.ink}" style="background-color:${C.ink};border-radius:999px;mso-padding-alt:14px 36px">
<a href="${esc(url)}" target="_blank" rel="noopener" style="display:inline-block;padding:14px 36px;font-family:${font};font-size:16px;font-weight:bold;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:999px">${esc(label)}</a>
</td></tr></table>`;
}

function sectionTitle(text: string): string {
  return `<h2 style="margin:26px 0 10px;padding:0 0 6px;border-bottom:1px solid ${C.border};font-size:13px;line-height:1.4;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${C.gold}">${esc(text)}</h2>`;
}

function infoRows(rows: Array<[string, string]>, locale: Locale): string {
  const align = locale === "ar" ? "right" : "left";
  // Gap between label and value on the label's inline-end side.
  const gap = locale === "ar" ? "padding-left:12px" : "padding-right:12px";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows
    .map(
      ([label, valueHtml]) =>
        `<tr><td valign="top" style="padding:5px 0;${gap};width:38%;font-size:13px;line-height:1.5;color:${C.soft};text-align:${align}">${esc(label)}</td><td valign="top" style="padding:5px 0;font-size:14px;line-height:1.5;color:${C.ink};text-align:${align}">${valueHtml}</td></tr>`,
    )
    .join("")}</table>`;
}

function ltr(value: string): string {
  return `<span dir="ltr" style="unicode-bidi:embed">${esc(value)}</span>`;
}

function lineHtml(line: OwnerOrderLine, locale: Locale): string {
  const t = T[locale];
  const ar = locale === "ar";
  const align = ar ? "right" : "left";
  const end = ar ? "left" : "right";
  const money = (fils: number) => ltr(formatKWD(fils, locale));
  const image = safeUrl(line.imageUrl ?? undefined, true);
  const thumb = image
    ? `<img src="${esc(image)}" width="64" height="64" alt="${esc(line.name)}" style="display:block;width:64px;height:64px;border:0;border-radius:10px;object-fit:cover;background-color:${C.chip};font-size:10px;color:${C.muted}">`
    : `<table role="presentation" width="64" cellpadding="0" cellspacing="0" border="0"><tr><td width="64" height="64" align="center" valign="middle" bgcolor="${C.chip}" style="width:64px;height:64px;border-radius:10px;background-color:${C.chip};font-size:10px;color:${C.muted};text-align:center">${esc(t.noImage)}</td></tr></table>`;
  const sep = ar ? "، " : ", ";
  const fragrances = line.fragrances.length
    ? `<p style="margin:6px 0 0;padding:6px 8px;background-color:${C.codBg};border-radius:8px;font-size:12px;line-height:1.6;color:${C.codInk}"><strong>${esc(t.freeFragrances)}:</strong> ${line.fragrances
        .map((f) => `${line.fragrances.length > 1 ? `${esc(t.device)} ${f.device}: ` : ""}${esc(f.names.join(sep))}`)
        .join(" · ")}</p>`
    : "";
  const components = line.components.length
    ? `<p style="margin:6px 0 0;padding:6px 8px;background-color:${C.chip};border-radius:8px;font-size:12px;line-height:1.7;color:${C.soft}"><strong style="color:${C.ink}">${esc(t.includes)}:</strong><br>${line.components
        .map((c) => {
          const swatch = c.colorHex && hexPattern.test(c.colorHex)
            ? `<span style="display:inline-block;width:10px;height:10px;border-radius:5px;border:1px solid #cbbba3;background-color:${c.colorHex};vertical-align:middle"></span>&nbsp;`
            : "";
          return `${swatch}${c.quantity}× ${esc(c.name)}${c.variant ? ` (${esc(c.variant)})` : ""}${c.fragrances.length ? ` — ${esc(c.fragrances.join(sep))}` : ""}`;
        })
        .join("<br>")}</p>`
    : "";
  return `<tr><td style="padding:12px 0;border-bottom:1px solid ${C.border}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="64" valign="top" style="width:64px">${thumb}</td>
<td width="14" style="width:14px;font-size:0;line-height:0">&nbsp;</td>
<td valign="top" style="text-align:${align}">
<p style="margin:0;font-size:15px;line-height:1.4;font-weight:bold;color:${C.ink}">${esc(line.name)}</p>
${line.variant ? `<p style="margin:2px 0 0;font-size:13px;line-height:1.5;color:${C.soft}">${esc(line.variant)}</p>` : ""}
<p style="margin:2px 0 0;font-size:12px;line-height:1.5;color:${C.muted}">${esc(t.qty)}: <strong style="color:${C.ink}">${line.quantity}</strong> · ${money(line.unitFils)} ${esc(t.each)}${line.sku ? ` · ${esc(t.sku)} ${ltr(line.sku)}` : ""}</p>
${fragrances}${components}
</td>
<td valign="top" style="padding-${ar ? "right" : "left"}:10px;white-space:nowrap;text-align:${end};font-size:14px;font-weight:bold;color:${C.ink}">${money(line.lineFils)}</td>
</tr></table>
</td></tr>`;
}

export function paymentText(order: OwnerOrder, locale: Locale) {
  const t = T[locale];
  const method = order.paymentMethod === "cod" ? t.cod : order.paymentLabel ? `${t.online} (${order.paymentLabel})` : t.online;
  const status = order.paymentStatus === "paid" ? t.paid : t.codUnpaid;
  const short = order.paymentStatus === "paid" ? `${t.paidShort}${order.paymentLabel ? ` (${order.paymentLabel})` : ""}` : t.codShort;
  return { method, status, short };
}

export function renderOwnerOrderEmail(order: OwnerOrder, ctx: { locale: Locale; adminUrl: string }): RenderedEmail {
  const { locale } = ctx;
  const t = T[locale];
  const ar = locale === "ar";
  const total = formatKWD(order.totalFils, locale);
  const pay = paymentText(order, locale);
  const adminUrl = safeUrl(ctx.adminUrl);
  const placed = formatKuwaitDateTime(order.placedAt, locale);
  const paid = order.paymentStatus === "paid";
  const money = (fils: number) => ltr(formatKWD(fils, locale));
  const end = ar ? "left" : "right";
  const start = ar ? "right" : "left";
  const subject = t.subject(order.number, total, pay.short);

  const totalsRow = (label: string, valueHtml: string, strong = false) =>
    `<tr><td style="padding:4px 0;font-size:${strong ? 16 : 14}px;text-align:${start};color:${strong ? C.ink : C.soft};${strong ? "font-weight:bold" : ""}">${esc(label)}</td><td style="padding:4px 0;font-size:${strong ? 16 : 14}px;text-align:${end};white-space:nowrap;color:${C.ink};${strong ? "font-weight:bold" : ""}">${valueHtml}</td></tr>`;

  const customerRows: Array<[string, string]> = [
    [t.name, `<span dir="auto">${esc(order.customerName)}</span>`],
    [t.phone, `<a href="tel:${esc(order.phone.replace(/[^+0-9]/g, ""))}" style="color:${C.ink};text-decoration:underline">${ltr(order.phone)}</a>`],
    ...(order.email ? ([[t.email, `<a href="mailto:${esc(order.email)}" style="color:${C.ink};text-decoration:underline">${ltr(order.email)}</a>`]] as Array<[string, string]>) : []),
    [t.address, esc(formatAddress(order.address, locale))],
    ...(order.deliveryInstructions ? ([[t.instructions, `<span dir="auto">${esc(order.deliveryInstructions)}</span>`]] as Array<[string, string]>) : []),
  ];

  const body = `
<h1 style="margin:0 0 6px;font-size:24px;line-height:1.3;font-weight:bold;color:${C.ink}">${esc(t.heading(order.number))}</h1>
<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:${C.soft}">${esc(t.intro)}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px"><tr>
<td bgcolor="${paid ? C.paidBg : C.codBg}" style="background-color:${paid ? C.paidBg : C.codBg};border-radius:999px;padding:6px 14px;font-size:13px;font-weight:bold;line-height:1.3;color:${paid ? C.paidInk : C.codInk}">${paid ? "✓ " : ""}${esc(pay.status)}</td>
</tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.totalBg}" style="background-color:${C.totalBg};border-radius:12px">
<tr><td style="padding:16px 20px;text-align:${start};font-size:13px;letter-spacing:1px;color:#d9c9ab">${esc(t.total)}</td>
<td class="rs-total" style="padding:16px 20px;text-align:${end};font-size:30px;line-height:1.1;font-weight:bold;color:${C.totalInk};white-space:nowrap">${ltr(total)}</td></tr>
</table>
${button(t.viewOrder, adminUrl, locale)}
${sectionTitle(t.orderNumber)}
${infoRows(
  [
    [t.orderNumber, `<strong>${ltr(`#${order.number}`)}</strong>`],
    [t.placedAt, `${esc(placed)} <span style="color:${C.muted}">(${esc(t.kuwaitTime)})</span>`],
    [t.paymentMethod, esc(pay.method)],
    [t.paymentStatus, `<strong style="color:${paid ? C.paidInk : C.codInk}">${esc(pay.status)}</strong>`],
  ],
  locale,
)}
${sectionTitle(t.customer)}
${infoRows(customerRows, locale)}
${order.customerNote ? `<p style="margin:12px 0 0;padding:10px 12px;border-${start}:3px solid ${C.goldLine};background-color:${C.chip};font-size:14px;line-height:1.6;color:${C.ink}"><strong>${esc(t.note)}:</strong> <span dir="auto">${esc(order.customerNote)}</span></p>` : ""}
${order.paymentMethod === "cod" ? `<p style="margin:10px 0 0;font-size:12px;line-height:1.6;color:${C.soft}">${esc(t.codHint)}</p>` : ""}
${sectionTitle(`${t.items} (${order.lines.reduce((n, l) => n + l.quantity, 0)})`)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${order.lines.map((l) => lineHtml(l, locale)).join("")}</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:10px">
${totalsRow(t.subtotal, money(order.subtotalFils))}
${order.discountFils > 0 ? totalsRow(order.discountCode ? `${t.discount} (${t.code} ${order.discountCode})` : t.discount, `−${money(order.discountFils)}`) : ""}
${totalsRow(t.delivery, order.shippingFils === 0 ? esc(t.free) : money(order.shippingFils))}
<tr><td colspan="2" style="padding:6px 0 0;border-top:1px solid ${C.border};font-size:0;line-height:0">&nbsp;</td></tr>
${totalsRow(t.total, money(order.totalFils), true)}
</table>
${button(t.viewOrder, adminUrl, locale)}`;

  const html = frame({ locale, title: subject, preheader: t.preheader(order.number, total, pay.short), body, footer: t.footer });

  const sep = ar ? "، " : ", ";
  const text: string[] = [
    t.heading(order.number),
    "",
    `${t.total}: ${total}`,
    `${t.paymentStatus}: ${pay.status}`,
    `${t.paymentMethod}: ${pay.method}`,
    `${t.placedAt}: ${placed} (${t.kuwaitTime})`,
    ...(adminUrl ? [`${t.viewOrder}: ${adminUrl}`] : []),
    "",
    `— ${t.customer} —`,
    `${t.name}: ${order.customerName}`,
    `${t.phone}: ${order.phone}`,
    ...(order.email ? [`${t.email}: ${order.email}`] : []),
    `${t.address}: ${formatAddress(order.address, locale)}`,
    ...(order.deliveryInstructions ? [`${t.instructions}: ${order.deliveryInstructions}`] : []),
    ...(order.customerNote ? [`${t.note}: ${order.customerNote}`] : []),
    "",
    `— ${t.items} —`,
  ];
  for (const l of order.lines) {
    text.push(`• ${l.name}${l.variant ? ` (${l.variant})` : ""} × ${l.quantity} = ${formatKWD(l.lineFils, locale)}${l.sku ? ` [${l.sku}]` : ""}`);
    for (const f of l.fragrances) text.push(`  ${t.freeFragrances}${l.fragrances.length > 1 ? ` ${t.device} ${f.device}` : ""}: ${f.names.join(sep)}`);
    for (const c of l.components) text.push(`  - ${c.quantity}× ${c.name}${c.variant ? ` (${c.variant})` : ""}${c.fragrances.length ? ` — ${c.fragrances.join(sep)}` : ""}`);
  }
  text.push(
    "",
    `${t.subtotal}: ${formatKWD(order.subtotalFils, locale)}`,
    ...(order.discountFils > 0 ? [`${t.discount}${order.discountCode ? ` (${order.discountCode})` : ""}: −${formatKWD(order.discountFils, locale)}`] : []),
    `${t.delivery}: ${order.shippingFils === 0 ? t.free : formatKWD(order.shippingFils, locale)}`,
    `${t.total}: ${total}`,
    "",
    t.footer,
  );
  return { subject, html, text: text.join("\n") };
}

export function renderOwnerTestEmail(ctx: { locale: Locale; settingsUrl: string; sentAt: string }): RenderedEmail {
  const t = T[ctx.locale];
  const url = safeUrl(ctx.settingsUrl);
  const sent = formatKuwaitDateTime(ctx.sentAt, ctx.locale);
  const body = `
<h1 style="margin:0 0 12px;font-size:24px;line-height:1.3;font-weight:bold;color:${C.ink}">${esc(t.testHeading)}</h1>
${t.testBody.map((p) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.7;color:${C.ink}">${esc(p)}</p>`).join("")}
<p style="margin:0;font-size:13px;color:${C.soft}">${esc(t.sentAt)}: ${esc(sent)} (${esc(t.kuwaitTime)})</p>
${button(t.testCta, url, ctx.locale)}`;
  return {
    subject: t.testSubject,
    html: frame({ locale: ctx.locale, title: t.testSubject, preheader: t.testBody[0], body, footer: t.footer }),
    text: [t.testHeading, "", ...t.testBody, "", `${t.sentAt}: ${sent} (${t.kuwaitTime})`, ...(url ? ["", `${t.testCta}: ${url}`] : []), "", t.footer].join("\n"),
  };
}

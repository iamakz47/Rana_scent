import { describe, expect, it } from "vitest";
import { formatKuwaitDateTime, renderOwnerOrderEmail, renderOwnerTestEmail, type OwnerOrder } from "./owner-email";

const order: OwnerOrder = {
  id: "00000000-0000-4000-8000-000000000042",
  number: 1042,
  placedAt: "2026-12-05T18:05:00.000Z",
  customerName: "Sara <script>alert(1)</script>",
  phone: "+965 5512 3456",
  email: "sara@example.com",
  address: { governorate: "hawalli", area: "Salmiya", block: "10", street: "Salem Al Mubarak", building: "12" },
  deliveryInstructions: "Ring twice",
  customerNote: "Gift wrap <b>please</b>",
  paymentMethod: "cod",
  paymentLabel: null,
  paymentStatus: "cod_unpaid",
  subtotalFils: 47_000,
  discountFils: 4_700,
  discountCode: "WELCOME10",
  shippingFils: 2_000,
  totalFils: 44_300,
  lines: [
    {
      name: "Rana Aura",
      variant: "Champagne · 100 ml",
      sku: "RA-100-CH",
      quantity: 2,
      unitFils: 15_000,
      lineFils: 30_000,
      imageUrl: "https://cdn.example.com/aura.jpg",
      fragrances: [
        { device: 1, names: ["Oud", "Rose"] },
        { device: 2, names: ["Musk"] },
      ],
      components: [],
    },
    {
      name: "Eid Bundle",
      variant: "",
      sku: "BUNDLE-EID",
      quantity: 1,
      unitFils: 17_000,
      lineFils: 17_000,
      imageUrl: "javascript:alert(1)",
      fragrances: [],
      components: [
        { name: "Diffuser", variant: "Black", quantity: 1, colorHex: "#111111", fragrances: ["Amber"] },
        { name: "Refill", variant: "50 ml", quantity: 2, colorHex: "red;background:url(x)", fragrances: [] },
      ],
    },
  ],
};
const adminUrl = "https://ranascent.example/ar/admin/orders/00000000-0000-4000-8000-000000000042";

describe("owner order email", () => {
  it("renders Arabic right-to-left by default content with the admin button", () => {
    const email = renderOwnerOrderEmail(order, { locale: "ar", adminUrl });
    expect(email.html).toContain('dir="rtl"');
    expect(email.html).toContain('lang="ar"');
    expect(email.html).toContain("عرض الطلب");
    expect(email.html).toContain(`href="${adminUrl}"`);
    expect(email.subject).toContain("1042");
    expect(email.subject).toContain("44.300");
    expect(email.html).toContain("الدفع عند الاستلام");
  });

  it("renders English left-to-right", () => {
    const email = renderOwnerOrderEmail(order, { locale: "en", adminUrl });
    expect(email.html).toContain('dir="ltr"');
    expect(email.html).toContain("View order");
    expect(email.subject).toMatch(/^New order #1042/);
  });

  it("includes customer, items, variants, fragrances, bundle parts and accurate totals", () => {
    const { html, text } = renderOwnerOrderEmail(order, { locale: "en", adminUrl });
    for (const fragment of ["+965 5512 3456", "sara@example.com", "Salmiya", "Ring twice", "Rana Aura", "Champagne · 100 ml", "Oud", "Musk", "Eid Bundle", "Diffuser", "Amber", "Refill", "WELCOME10"]) {
      expect(html, fragment).toContain(fragment);
      expect(text, fragment).toContain(fragment);
    }
    for (const amount of ["47.000", "4.700", "2.000", "44.300", "30.000", "17.000"]) expect(html, amount).toContain(amount);
    expect(text).toContain("× 2");
    expect(html).toContain("#111111");
    // An invalid colour never reaches the CSS.
    expect(html).not.toContain("url(x)");
  });

  it("escapes customer text and uses only https images", () => {
    const { html } = renderOwnerOrderEmail(order, { locale: "en", adminUrl });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<b>please</b>");
    expect(html).toContain('src="https://cdn.example.com/aura.jpg"');
    expect(html).not.toContain("javascript:");
    expect(html).toMatch(/alt="[^"]+"/);
  });

  it("marks verified online payments as paid and never includes card data", () => {
    const paid: OwnerOrder = { ...order, paymentMethod: "tap", paymentStatus: "paid", paymentLabel: "KNET" };
    const en = renderOwnerOrderEmail(paid, { locale: "en", adminUrl });
    expect(en.html).toContain("Paid (verified with the payment provider)");
    expect(en.html).toContain("KNET");
    expect(en.html).not.toMatch(/\b\d{13,19}\b/);
    expect(renderOwnerOrderEmail(paid, { locale: "ar", adminUrl }).html).toContain("مدفوع");
  });

  it("shows Kuwait time", () => {
    expect(formatKuwaitDateTime("2026-12-05T18:05:00.000Z", "en")).toContain("21:05");
    expect(renderOwnerOrderEmail(order, { locale: "en", adminUrl }).text).toContain("21:05");
  });

  it("drops an unsafe admin URL", () => {
    expect(renderOwnerOrderEmail(order, { locale: "en", adminUrl: "javascript:alert(1)" }).html).not.toContain("javascript:");
  });
});

describe("owner test email", () => {
  it("renders in both languages with a link to the settings", () => {
    for (const locale of ["ar", "en"] as const) {
      const email = renderOwnerTestEmail({ locale, settingsUrl: "https://ranascent.example/admin/settings#email-notifications", sentAt: "2026-12-05T10:00:00Z" });
      expect(email.subject.length).toBeGreaterThan(5);
      expect(email.html).toContain("#email-notifications");
      expect(email.text).toContain(locale === "ar" ? "1:00 م" : "13:00");
    }
  });
});

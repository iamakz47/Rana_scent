import { describe, expect, it } from "vitest";
import { adminAr } from "@/features/admin/i18n/ar";
import { adminEn } from "@/features/admin/i18n/en";
import { readProductDetails } from "./details-schema";
import { describeFormIssues, describeSaveError, safeErrorTag } from "./save-errors";
import { readProductForm } from "./schema";

// The production "Rana Cube" save (2026-12-20): a diffuser saved with one
// complimentary bottle but no bottle size (set before the size became
// required). It was refused with only "Something went wrong."
function cubeForm(overrides: Record<string, string> = {}) {
  const form = new FormData();
  const fields: Record<string, string> = {
    locale: "en",
    entity_id: "14254cc4-b7b0-46fa-87aa-5195c129248a",
    slug: "rana-cube",
    type: "diffuser",
    name_ar: "رنا كيوب",
    name_en: "Rana Cube",
    position: "0",
    category_id: "",
    variants: JSON.stringify([
      { id: "9191635b-559b-45cf-86b7-cd2fa9212025", sku: "DEMO-CUBE-NOIR", label_ar: "أسود", label_en: "Noir", price: "89.000", compare_at: "", is_active: true, color_hex: "#141414", size_ml: "", stock: "18" },
      { id: "0d6f9866-b324-413b-846e-dc9f4c5f676e", sku: "DEMO-CUBE-ICE", label_ar: "أبيض ثلجي", label_en: "Ice White", price: "86.000", compare_at: "", is_active: true, color_hex: "#f2f2f2", size_ml: "", stock: "8" },
    ]),
    media: JSON.stringify(["6a51dfcb-dfe1-47a8-a078-d378b960bcf6", "392632c7-f592-4b5d-b6fd-60173c7d06cb"]),
    media_variants: "[]",
    scents: "[]",
    compatible: "[]",
    free_fragrances: "1",
    free_fragrance_size_ml: "",
    ...overrides,
  };
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

describe("product save explanations", () => {
  it("names the missing complimentary bottle size instead of a generic error (Rana Cube regression)", () => {
    const form = cubeForm();
    const parsed = readProductForm(form);
    expect(parsed.success).toBe(true);
    const details = readProductDetails(form, "diffuser");
    const result = describeFormIssues([], details.errors, [], adminEn);
    expect(result.fieldErrors.free_fragrance_size_ml).toBeTruthy();
    expect(result.problems).toEqual([adminEn.saveErrors.freeSize]);
    expect(describeFormIssues([], details.errors, [], adminAr).problems).toEqual([adminAr.saveErrors.freeSize]);
  });

  it("accepts the same save once the size is chosen", () => {
    const form = cubeForm({ free_fragrance_size_ml: "170" });
    expect(readProductForm(form).success).toBe(true);
    expect(readProductDetails(form, "diffuser").errors).toEqual({});
  });

  it("points to the exact colour with an invalid price, by name", () => {
    const variants = JSON.parse(String(cubeForm().get("variants")));
    variants[1].price = "abc";
    const form = cubeForm({ variants: JSON.stringify(variants), free_fragrance_size_ml: "170" });
    const parsed = readProductForm(form);
    expect(parsed.success).toBe(false);
    const result = describeFormIssues(parsed.success ? [] : parsed.error.issues, {}, variants, adminEn);
    expect(result.problems[0]).toContain("Colour/option 2 (أبيض ثلجي)");
    expect(result.problems[0]).toContain("valid price");
    expect(result.fieldErrors.variants).toBe(result.problems[0]);
  });

  it("lists every problem at once, without duplicates", () => {
    const form = cubeForm({ name_ar: "", media: JSON.stringify(Array.from({ length: 51 }, () => crypto.randomUUID())) });
    const parsed = readProductForm(form);
    const details = readProductDetails(form, "diffuser");
    const result = describeFormIssues(parsed.success ? [] : parsed.error.issues, details.errors, [], adminEn);
    expect(result.problems).toEqual([adminEn.saveErrors.nameAr, adminEn.saveErrors.tooManyPhotos, adminEn.saveErrors.freeSize]);
  });

  it("maps database refusals to safe explanations without leaking details", () => {
    const sku = { code: "23505", message: 'duplicate key value violates unique constraint "product_variants_sku_key"', details: "Key (sku)=(X) already exists." };
    expect(describeSaveError(sku, adminEn)).toBe(adminEn.saveErrors.skuTaken);
    expect(describeSaveError({ code: "23505", message: 'unique constraint "products_slug_key"' }, adminEn)).toBe(adminEn.saveErrors.slugTaken);
    expect(describeSaveError({ code: "23503", message: "fk" }, adminEn)).toBe(adminEn.saveErrors.missingReference);
    expect(describeSaveError({ code: "P0002" }, adminEn)).toBe(adminEn.saveErrors.notFound);
    expect(describeSaveError({ code: "42501" }, adminAr)).toBe(adminAr.saveErrors.noPermission);
    expect(describeSaveError(null, adminEn)).toBe(adminEn.saveErrors.unexpected);
    for (const message of Object.values(adminEn.saveErrors)) expect(message).not.toMatch(/constraint|sql|postgres|23505/i);
    expect(safeErrorTag(sku)).toBe("23505 product_variants_sku_key");
  });

  it("has an Arabic text for every English explanation", () => {
    expect(Object.keys(adminAr.saveErrors).sort()).toEqual(Object.keys(adminEn.saveErrors).sort());
  });
});

describe("free fragrance eligibility (fragrance editor)", () => {
  const form = (entries: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(entries)) f.set(k, v);
    return f;
  };
  it("an unticked box makes the fragrance ineligible (it was silently kept eligible)", () => {
    expect(readProductDetails(form({ free_fragrance_eligible_shown: "1" }), "refill").free_fragrance_eligible).toBe(false);
  });
  it("a ticked box keeps it eligible", () => {
    expect(readProductDetails(form({ free_fragrance_eligible_shown: "1", free_fragrance_eligible: "on" }), "refill").free_fragrance_eligible).toBe(true);
  });
  it("other types keep their hidden value, and nothing posted means eligible", () => {
    expect(readProductDetails(form({ free_fragrance_eligible: "off" }), "diffuser").free_fragrance_eligible).toBe(false);
    expect(readProductDetails(form({}), "accessory").free_fragrance_eligible).toBe(true);
  });
});

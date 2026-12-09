import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { accounts, PASSWORD } from "./accounts";

// Phase 8: the type-aware product editor (diffuser / fragrance bottle /
// accessory) and the fragrance-family system, against the LOCAL stack.

let service: SupabaseClient;
const tag = Math.random().toString(36).slice(2, 7);

async function staffSignIn(page: Page, email: string) {
  await page.goto("/en/admin/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/en\/admin$/);
}

test.beforeAll(() => {
  const raw = execFileSync("npx", ["supabase", "status", "-o", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const env = JSON.parse(raw.slice(raw.indexOf("{"))) as Record<string, string>;
  service = createClient(env.API_URL, env.SECRET_KEY, {
    auth: { persistSession: false },
  });
});

test.describe.serial("type-aware product editor", () => {
  test("a diffuser keeps its device fields: specifications, colours and a free-fragrance count", async ({
    page,
  }) => {
    await staffSignIn(page, accounts.owner);
    await page.goto("/en/admin/products/new");
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByRole("heading", { name: "4. Specifications & description" }),
    ).toBeVisible();
    await expect(page.locator("#spec_coverage_ar")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "+ Add colour" }),
    ).toBeVisible();
    await expect(page.getByLabel("Number of free fragrances")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Fragrance details" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Bottle size (ml)")).toHaveCount(0);
  });

  test("the owner creates a fragrance bottle with a family, notes and two sizes, without any diffuser fields", async ({
    page,
  }) => {
    await staffSignIn(page, accounts.owner);
    await page.goto("/en/admin/products/new");
    await page.waitForLoadState("networkidle");
    await page.locator("#type").selectOption("refill");

    // Diffuser-only fields are gone; the description stays.
    await expect(
      page.getByRole("heading", { name: "4. Specifications & description" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "4. Description" }),
    ).toBeVisible();
    await expect(page.locator("#spec_coverage_ar")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "+ Add colour" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Number of free fragrances")).toHaveCount(0);
    await expect(
      page.getByLabel("Can be chosen as a free fragrance"),
    ).toBeVisible();

    await page.getByLabel("Product name (Arabic)").fill("عطر الورد");
    await page.getByLabel("English name (optional)").fill(`Rose Bottle ${tag}`);

    // Fragrance family: a colour-coded pill, never a typed hex code.
    const fragrance = page
      .locator("section")
      .filter({
        has: page.getByRole("heading", { name: "Fragrance details" }),
      });
    await fragrance.getByRole("button", { name: "Rose" }).click();
    await expect(
      fragrance.getByRole("button", { name: "Rose" }),
    ).toHaveAttribute("aria-pressed", "true");

    await page.getByLabel("Top (Arabic)").fill("توت أحمر");
    await page.getByLabel("Top (English)").fill("Red berries");
    await page.getByLabel("Heart (Arabic)").fill("ورد دمشقي");
    await page.getByLabel("Heart (English)").fill("Damask rose");
    await page.getByLabel("Base (Arabic)").fill("مسك");
    await page.getByLabel("Base (English)").fill("Musk");

    // Two bottle sizes, reusing the existing option/variant model: a fixed
    // 170 ml / 500 ml picker rather than a free-text size.
    const sizes = page.getByTestId("option-row");
    await sizes.nth(0).getByLabel("Bottle size (ml)").selectOption("170");
    await sizes.nth(0).getByLabel("Price (KWD)", { exact: true }).fill("4.500");
    await page
      .getByRole("button", { name: "+ Add the other bottle size" })
      .click();
    await expect(sizes).toHaveCount(2);
    await sizes.nth(1).getByLabel("Bottle size (ml)").selectOption("500");
    await sizes.nth(1).getByLabel("Price (KWD)", { exact: true }).fill("9.000");
    // Both sizes used: the add-size action is gone, not merely disabled.
    await expect(
      page.getByRole("button", { name: "+ Add the other bottle size" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Both bottle sizes are already on this fragrance."),
    ).toBeVisible();

    await page.getByRole("button", { name: "Save and publish" }).click();
    await expect(page.getByText("Product published.")).toBeVisible();
    const productId = page.url().match(/products\/([0-9a-f-]{36})/)![1];

    const { data: product } = await service
      .from("products")
      .select("notes")
      .eq("id", productId)
      .single();
    expect(product!.notes).toMatchObject({
      top: { ar: "توت أحمر", en: "Red berries" },
      heart: { ar: "ورد دمشقي", en: "Damask rose" },
      base: { ar: "مسك", en: "Musk" },
    });

    const { data: scents } = await service
      .from("product_scents")
      .select("scent_families(slug)")
      .eq("product_id", productId);
    expect(scents).toHaveLength(1);
    expect(
      (scents![0] as unknown as { scent_families: { slug: string } })
        .scent_families.slug,
    ).toBe("rose");

    const { data: variants } = await service
      .from("product_variants")
      .select("size_ml, price_fils, color_hex")
      .eq("product_id", productId)
      .order("position");
    expect(variants).toEqual([
      { size_ml: 170, price_fils: 4500, color_hex: null },
      { size_ml: 500, price_fils: 9000, color_hex: null },
    ]);

    // Each size's label is generated from the size itself, in both languages.
    const { data: labels } = await service
      .from("product_variants")
      .select("label_ar, label_en")
      .eq("product_id", productId)
      .order("position");
    expect(labels).toEqual([
      { label_ar: "170 مل", label_en: "170 ml" },
      { label_ar: "500 مل", label_en: "500 ml" },
    ]);

    // Reopening shows the same family, notes and sizes.
    await page.reload();
    await expect(
      fragrance.getByRole("button", { name: "Rose" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("Top (Arabic)")).toHaveValue("توت أحمر");
    await expect(sizes.nth(0).getByLabel("Bottle size (ml)")).toHaveValue(
      "170",
    );
    await expect(sizes.nth(1).getByLabel("Bottle size (ml)")).toHaveValue(
      "500",
    );
  });

  test("an accessory gets a minimal editor: no device specs or free-fragrance fields", async ({
    page,
  }) => {
    await staffSignIn(page, accounts.owner);
    await page.goto("/en/admin/products/new");
    await page.waitForLoadState("networkidle");
    await page.locator("#type").selectOption("accessory");

    await expect(
      page.getByRole("heading", { name: "4. Specifications & description" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "4. Description" }),
    ).toBeVisible();
    // Accessories can still have colour variants (e.g. a stand in black or
    // white) — only the diffuser-specific and fragrance-bottle fields go.
    await expect(
      page.getByRole("button", { name: "+ Add colour" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "5. Free fragrances" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Fragrance details" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Bottle size (ml)")).toHaveCount(0);
  });
});

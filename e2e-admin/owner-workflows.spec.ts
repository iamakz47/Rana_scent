import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { accounts, PASSWORD } from "./accounts";

// Realistic owner workflows that combine several edits in one save, against
// the LOCAL stack. Starts from the shape of the production "Rana Cube" on
// 2026-12-20: four colours with photos per colour and one complimentary
// bottle whose size was never set (saved before it became required).

let service: SupabaseClient;
const tag = Math.random().toString(36).slice(2, 7);
const TAG = tag.toUpperCase();
let photos: string[] = [];

async function signIn(page: Page) {
  await page.goto("/en/admin/login");
  await page.getByLabel("Email").fill(accounts.owner);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/en\/admin$/);
}

async function hydrated(page: Page) {
  await page.waitForLoadState("networkidle");
  await expect(async () => {
    await page.locator("#name_ar").focus();
    await expect(page.locator("#name_ar")).toBeFocused({ timeout: 1_000 });
  }).toPass();
}

// A Cube-like diffuser: four colours, nine photos linked per colour, one
// complimentary bottle without a size.
async function makeCube(): Promise<string> {
  const { data: product, error } = await service
    .from("products")
    .insert({ slug: `e2e-cube-${tag}-${Math.random().toString(36).slice(2, 6)}`, type: "diffuser", status: "draft", name_ar: "مكعب اختبار", name_en: `Cube ${tag}`, free_fragrances: 1 })
    .select("id")
    .single();
  if (error) throw error;
  const colours = [
    ["NOIR", "أسود", "Noir", "#141414", 89000, 20],
    ["WALNUT", "جوزي", "Walnut", "#5b3a24", 95000, 12],
    ["PEARL", "لؤلؤي", "Pearl", "#d8cdb8", 89000, 11],
    ["ICE", "أبيض ثلجي", "Ice White", "#f2f2f2", 85000, 8],
  ] as const;
  const ids: string[] = [];
  for (const [i, [sku, ar, en, hex, price, stock]] of colours.entries()) {
    const { data: v } = await service
      .from("product_variants")
      .insert({ product_id: product.id, sku: `E2E-CUBE-${TAG}${Math.random().toString(36).slice(2, 4).toUpperCase()}-${sku}`, label_ar: ar, label_en: en, price_fils: price, position: i, color_hex: hex })
      .select("id")
      .single();
    await service.from("inventory").update({ on_hand: stock }).eq("variant_id", v!.id);
    ids.push(v!.id);
  }
  const links = [[0, 0], [1, 1], [2, 2], [3, 3], [4, 0], [5, 0], [6, 2], [7, 1], [8, 0]];
  await service.from("product_media").insert(links.map(([m, v], position) => ({ product_id: product.id, media_id: photos[m], position, variant_id: ids[v] })));
  await service.from("products").update({ status: "published" }).eq("id", product.id);
  return product.id as string;
}

test.beforeAll(async () => {
  const raw = execFileSync("npx", ["supabase", "status", "-o", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const env = JSON.parse(raw.slice(raw.indexOf("{"))) as Record<string, string>;
  service = createClient(env.API_URL, env.SECRET_KEY, { auth: { persistSession: false } });
  // Twelve named library photos (the existing local sample files).
  const { data: samples } = await service.from("media_assets").select("path, mime_type").eq("bucket", "static").limit(1);
  const sample = samples![0];
  const rows = Array.from({ length: 12 }, (_, i) => ({
    bucket: "static",
    path: `${sample.path.replace(/\.\w+$/, "")}-${tag}-${i + 1}.jpg`,
    mime_type: sample.mime_type,
    width: 1200,
    height: 1200,
    alt_ar: `صورة مكعب ${i + 1}`,
    alt_en: `Cube shot ${tag} ${i + 1}`,
  }));
  const { data, error } = await service.from("media_assets").insert(rows).select("id, alt_en");
  if (error) throw error;
  photos = data.sort((a, b) => Number(a.alt_en.split(" ").pop()) - Number(b.alt_en.split(" ").pop())).map((r) => r.id);
});

test.describe.serial("owner workflows", () => {
  test("Rana Cube regression: removing colours, editing and adding library photos explains the missing bottle size, keeps the edits, then saves", async ({ page }) => {
    const id = await makeCube();
    await signIn(page);
    page.on("dialog", (d) => d.accept());
    await page.goto(`/en/admin/products/${id}`);
    await hydrated(page);
    // Warned up front, before any save.
    await expect(page.getByText("5. Free fragrances: choose the bottle size")).toBeVisible();

    const cards = page.getByTestId("color-card");
    await expect(cards).toHaveCount(4);
    await cards.nth(1).getByRole("button", { name: "Remove colour" }).click();
    await cards.nth(1).getByRole("button", { name: "Remove colour" }).click();
    await expect(cards).toHaveCount(2);
    await cards.nth(0).getByLabel("Quantity in stock").fill("18");
    await cards.nth(1).getByLabel("Different price for this colour (optional)").fill("86.000");

    // The large library window: search, preview, select several.
    await cards.nth(0).getByRole("button", { name: "Choose from library" }).click();
    const dialog = page.locator("dialog[open][data-testid=library-dialog]");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("searchbox").fill(`shot ${tag}`);
    await expect(dialog.getByTestId("library-item")).toHaveCount(12);
    await dialog.getByRole("searchbox").fill(`${tag} 10`);
    await expect(dialog.getByTestId("library-item")).toHaveCount(1);
    await expect(dialog.getByTestId("library-item")).toContainText(`Cube shot ${tag} 10`);
    await dialog.getByRole("button", { name: `Preview: Cube shot ${tag} 10` }).click();
    await expect(dialog.getByTestId("library-preview")).toBeVisible();
    await dialog.getByTestId("library-preview").getByRole("button", { name: "Select" }).click();
    await dialog.getByRole("button", { name: "Back to all photos" }).click();
    await dialog.getByRole("searchbox").fill(`${tag} 11`);
    await dialog.getByTestId("library-item").first().locator("button[aria-pressed=false]").click();
    // Noir already had 4 photos: 4 + 2 selected, numbered in click order.
    await expect(dialog.getByTestId("library-count")).toHaveText("6 selected");
    await dialog.getByRole("button", { name: "Use 6 selected" }).click();
    await expect(dialog).toBeHidden();
    await expect(cards.nth(0).getByTestId("color-photos").locator("li")).toHaveCount(6);

    await page.getByRole("button", { name: "Save", exact: true }).click();
    const problems = page.getByTestId("save-problems");
    await expect(problems).toContainText("Not saved. Nothing was changed — your edits are still on this page.");
    await expect(problems).toContainText("5. Free fragrances: choose the bottle size (170 ml or 500 ml)");
    await expect(page.locator("#free_fragrance_size_ml")).toBeFocused();
    // Nothing typed was lost.
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0).getByLabel("Quantity in stock")).toHaveValue("18");
    await expect(cards.nth(0).getByTestId("color-photos").locator("li")).toHaveCount(6);

    await page.locator("#free_fragrance_size_ml").selectOption("170");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Product saved.")).toBeVisible();

    await page.reload();
    await hydrated(page);
    await expect(cards).toHaveCount(2);
    const { data: variants } = await service.from("product_variants").select("sku, price_fils, inventory(on_hand)").eq("product_id", id).order("position");
    expect(variants!.map((v) => [v.sku.split("-").pop(), v.price_fils, (v.inventory as unknown as { on_hand: number }).on_hand])).toEqual([
      ["NOIR", 89000, 18],
      ["ICE", 86000, 8],
    ]);
    const { data: media } = await service.from("product_media").select("media_id, product_variants(sku)").eq("product_id", id);
    expect(media!.filter((m) => (m.product_variants as unknown as { sku: string })?.sku.endsWith("NOIR"))).toHaveLength(6);
    expect((await service.from("products").select("free_fragrance_size_ml").eq("id", id).single()).data!.free_fragrance_size_ml).toBe(170);
  });

  test("the same refusal is explained in Arabic", async ({ page }) => {
    const id = await makeCube();
    await signIn(page);
    await page.goto(`/ar/admin/products/${id}`);
    await hydrated(page);
    await page.getByRole("button", { name: "حفظ", exact: true }).click();
    await expect(page.getByTestId("save-problems")).toContainText("٥. العطور المجانية: اختر حجم عبوة العطور المجانية المرفقة");
  });

  test("several changes in one save: default colour, photo order, a removed photo, a new colour, prices and stock", async ({ page }) => {
    const id = await makeCube();
    await service.from("products").update({ free_fragrance_size_ml: 500 }).eq("id", id);
    await signIn(page);
    page.on("dialog", (d) => d.accept());
    await page.goto(`/en/admin/products/${id}`);
    await hydrated(page);

    await page.locator("#price").fill("90.000");
    const cards = page.getByTestId("color-card");
    // Ice White becomes the default (first) colour.
    await cards.nth(3).getByRole("button", { name: "Make default colour" }).click();
    await expect(cards.nth(0)).toContainText("Default colour");
    await expect(cards.nth(0).getByLabel("Colour name")).toHaveValue("أبيض ثلجي");
    // Noir (now second): swap its first two photos, remove its last one.
    const noirPhotos = cards.nth(1).getByTestId("color-photos").locator("li");
    await expect(noirPhotos).toHaveCount(4);
    const firstBefore = await noirPhotos.nth(0).locator("img").getAttribute("src");
    await noirPhotos.nth(0).getByRole("button", { name: "Move down" }).click();
    await expect(noirPhotos.nth(1).locator("img")).toHaveAttribute("src", firstBefore!);
    await noirPhotos.nth(3).getByRole("button", { name: "Remove 4" }).click();
    await expect(noirPhotos).toHaveCount(3);
    await cards.nth(1).getByLabel("Quantity in stock").fill("25");
    // A new colour with its own price and stock.
    await page.getByRole("button", { name: "+ Add colour" }).click();
    await expect(cards).toHaveCount(5);
    await cards.nth(4).getByLabel("Colour name").fill("ذهبي");
    await cards.nth(4).getByLabel("In English (optional)").fill("Gold");
    await cards.nth(4).getByLabel("Different price for this colour (optional)").fill("99.500");
    await cards.nth(4).getByLabel("Quantity in stock").fill("5");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Product saved.")).toBeVisible();

    await page.reload();
    await hydrated(page);
    await expect(cards).toHaveCount(5);
    await expect(cards.nth(0)).toContainText("Default colour");
    const { data: variants } = await service.from("product_variants").select("label_en, price_fils, position, inventory(on_hand)").eq("product_id", id).order("position");
    expect(variants!.map((v) => [v.label_en, v.price_fils, (v.inventory as unknown as { on_hand: number }).on_hand])).toEqual([
      ["Ice White", 85000, 8],
      ["Noir", 90000, 25],
      ["Walnut", 95000, 12],
      ["Pearl", 90000, 11],
      ["Gold", 99500, 5],
    ]);
    const noirMedia = (await service.from("product_media").select("media_id, position, product_variants!inner(label_en)").eq("product_id", id).eq("product_variants.label_en", "Noir").order("position")).data!;
    expect(noirMedia.map((m) => m.media_id)).toEqual([photos[4], photos[0], photos[5]]);
  });

  test("a SKU used by another product is explained and the form is kept", async ({ page }) => {
    const id = await makeCube();
    await service.from("products").update({ free_fragrance_size_ml: 170 }).eq("id", id);
    await signIn(page);
    await page.goto(`/en/admin/products/${id}`);
    await hydrated(page);
    const cards = page.getByTestId("color-card");
    await page.locator("#name_ar").fill("مكعب معدل");
    await cards.nth(0).getByLabel("SKU").fill("RS-FIXTURE-AURA");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByTestId("save-problems")).toContainText("One of the SKUs is already used by another product.");
    await expect(page.locator("#name_ar")).toHaveValue("مكعب معدل");
    await expect(page.getByTestId("save-problems")).not.toContainText(/constraint|duplicate key|23505/);
  });

  test("cancelling an order returns the device and its complimentary bottle to stock", async ({ page }) => {
    const id = await makeCube();
    await service.from("products").update({ free_fragrance_size_ml: 170 }).eq("id", id);
    const { data: noir } = await service.from("product_variants").select("id").eq("product_id", id).eq("position", 0).single();
    // A refill with a 170 ml bottle in stock, eligible as a free fragrance.
    const { data: refill } = await service.from("products").insert({ slug: `e2e-free-${tag}`, type: "refill", name_ar: "عطر مجاني", name_en: `Free ${tag}` }).select("id").single();
    const { data: bottle } = await service.from("product_variants").insert({ product_id: refill!.id, sku: `E2E-FREE-${TAG}-170`, label_ar: "170 مل", label_en: "170 ml", price_fils: 6000, size_ml: 170 }).select("id").single();
    await service.from("inventory").update({ on_hand: 9 }).eq("variant_id", bottle!.id);
    await service.from("products").update({ status: "published" }).eq("id", refill!.id);
    await service.from("store_settings").update({ cod_enabled: true }).eq("id", 1);
    const stock = async (variant: string) => (await service.from("inventory").select("on_hand").eq("variant_id", variant).single()).data!.on_hand as number;

    const { data: placed, error } = await service.rpc("place_order", {
      p_payload: {
        idempotency_key: crypto.randomUUID(),
        customer_name: "Workflow Test",
        phone: `9${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`,
        email: "",
        locale: "en",
        payment_method: "cod",
        address: { governorate: "hawalli", area: "Salmiya", block: "10", street: "Salem", building: "12" },
        items: [{ variant_id: noir!.id, quantity: 2, fragrances: [refill!.id] }],
      },
    });
    expect(error).toBeNull();
    expect(await stock(noir!.id)).toBe(18);
    expect(await stock(bottle!.id)).toBe(7);

    await signIn(page);
    page.on("dialog", (d) => d.accept());
    await page.goto(`/en/admin/orders/${(placed as { order_id: string }).order_id}`);
    await page.getByRole("button", { name: "Cancel order" }).click();
    await expect(page.getByText("Received → Cancelled")).toBeVisible();
    await expect.poll(() => stock(noir!.id)).toBe(20);
    expect(await stock(bottle!.id)).toBe(9);
    // A second cancellation attempt changes nothing.
    await page.reload();
    await expect(page.getByRole("button", { name: "Cancel order" })).toHaveCount(0);
  });
});

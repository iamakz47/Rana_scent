import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { accounts, PASSWORD } from "./accounts";

// The media library's upload → process → delete cycle: a fresh photo gets
// WebP + fallback derivatives at upload time, and deleting it removes those
// derivatives too, not just the original (they'd otherwise orphan in
// Storage forever). LOCAL stack.

let db: SupabaseClient;

test.beforeAll(() => {
  const raw = execFileSync("npx", ["supabase", "status", "-o", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const env = JSON.parse(raw.slice(raw.indexOf("{"))) as Record<string, string>;
  db = createClient(env.API_URL, env.SECRET_KEY, { auth: { persistSession: false } });
});

test("uploading a photo generates derivatives, and deleting it removes the derivatives too", async ({ page }) => {
  await page.goto("/en/admin/login");
  await page.getByLabel("Email").fill(accounts.editor);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/en\/admin$/);

  await page.goto("/en/admin/media");
  await page.locator("#media-upload").setInputFiles("public/images/products/rana-tower.jpg");
  await expect(page.getByText("Uploaded.")).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState("networkidle");

  // The list is newest-first, so the just-uploaded asset is the first card.
  const card = page.locator("li").first();
  let path = "";
  await expect
    .poll(
      async () => {
        const src = await card.locator("img").first().getAttribute("data-src");
        path = src?.match(/library\/[0-9a-f-]{36}\.\w+/)?.[0] ?? "";
        return path;
      },
      { timeout: 20_000 },
    )
    .not.toBe("");

  const { data: asset } = await db.from("media_assets").select("id, variant_widths, has_alpha").eq("path", path).single();
  expect(asset!.variant_widths).toEqual(expect.arrayContaining([320]));
  expect(asset!.variant_widths!.length).toBeGreaterThan(0);

  const derivativePaths = asset!.variant_widths!.flatMap((w: number) => [
    path.replace(/\.\w+$/, `-${w}.webp`),
    path.replace(/\.\w+$/, `-${w}.${asset!.has_alpha ? "png" : "jpg"}`),
  ]);
  const { data: before } = await db.storage.from("media").list("library");
  const beforeNames = new Set((before ?? []).map((f) => `library/${f.name}`));
  for (const p of derivativePaths) {
    expect(beforeNames.has(p)).toBe(true);
  }

  page.once("dialog", (d) => d.accept());
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(card.getByText("Image deleted.")).toBeVisible({ timeout: 20_000 });

  const { data: after } = await db.storage.from("media").list("library");
  const afterNames = new Set((after ?? []).map((f) => `library/${f.name}`));
  for (const p of derivativePaths) {
    expect(afterNames.has(p)).toBe(false);
  }
  expect(afterNames.has(path)).toBe(false);
});

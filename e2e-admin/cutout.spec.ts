import { execFileSync } from "node:child_process";
import { cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { accounts, PASSWORD } from "./accounts";

// Background cleanup: an upload is cleaned automatically, the original stays
// untouched, the cut-out waits for review, the admin's choice decides what
// the site shows, and deleting the photo removes the cut-out's files too.
// The first cleanup on a fresh server downloads and loads the model, so it
// is given a few minutes (set CUTOUT_MODEL_PATH to a local copy to skip the
// download).

let db: SupabaseClient;
const tag = Math.random().toString(36).slice(2, 7);

test.beforeAll(() => {
  const raw = execFileSync("npx", ["supabase", "status", "-o", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const env = JSON.parse(raw.slice(raw.indexOf("{"))) as Record<string, string>;
  db = createClient(env.API_URL, env.SECRET_KEY, { auth: { persistSession: false } });
});

test("an upload is cleaned for review, and the admin chooses what the site shows", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/en/admin/login");
  await page.getByLabel("Email").fill(accounts.editor);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/en\/admin$/);

  await page.goto("/en/admin/media");
  await expect(page.getByLabel("Clean backgrounds after upload")).toBeChecked();
  const fixture = join(tmpdir(), `cutout-test-${tag}.jpg`);
  cpSync("public/images/products/rana-tower.jpg", fixture);
  await page.locator("#media-upload").setInputFiles(fixture);
  await expect(page.getByText("Background cleaned. Review it before it appears on the website.")).toBeVisible({ timeout: 240_000 });

  const { data: asset } = await db
    .from("media_assets")
    .select("id, path, cutout_path, cutout_widths, use_cutout")
    .ilike("alt_en", `%${tag}%`)
    .single();
  expect(asset!.cutout_path).toMatch(/^library\/[0-9a-f-]{36}\.webp$/);
  expect(asset!.cutout_widths!.length).toBeGreaterThan(0);
  expect(asset!.use_cutout).toBe(false);
  const cutoutFiles = [asset!.cutout_path, ...asset!.cutout_widths!.map((w: number) => asset!.cutout_path.replace(/\.webp$/, `-${w}.webp`))];
  const names = async () => new Set(((await db.storage.from("media").list("library", { limit: 1000 })).data ?? []).map((f) => `library/${f.name}`));
  const stored = await names();
  for (const f of cutoutFiles) expect(stored.has(f)).toBe(true);
  expect(stored.has(asset!.path)).toBe(true); // the original is kept

  await page.reload();
  const card = page.locator("li").filter({ has: page.locator(`input[name="alt_en"][value*="${tag}"]`) });
  await expect(card.getByText("Cleaned photo to review")).toBeVisible();
  await card.getByRole("button", { name: "Review" }).click();
  const dialog = page.getByRole("dialog", { name: "Review the cleaned photo" });
  await expect(dialog.getByRole("img")).toHaveCount(2);
  await dialog.getByRole("button", { name: "Actual size" }).click();
  await dialog.getByRole("button", { name: "Fit" }).click();
  await dialog.getByRole("button", { name: "Use cleaned photo" }).click();
  await expect.poll(async () => (await db.from("media_assets").select("use_cutout").eq("id", asset!.id).single()).data?.use_cutout).toBe(true);
  await expect(card.getByText("Cleaned photo shown")).toBeVisible();

  await card.getByRole("button", { name: "Review" }).click();
  await dialog.getByRole("button", { name: "Keep original" }).click();
  await expect.poll(async () => (await db.from("media_assets").select("use_cutout").eq("id", asset!.id).single()).data?.use_cutout).toBe(false);

  page.once("dialog", (d) => d.accept());
  await card.getByRole("button", { name: "Delete" }).click();
  await expect.poll(async () => (await db.from("media_assets").select("id").eq("id", asset!.id).maybeSingle()).data, { timeout: 20_000 }).toBeNull();
  const after = await names();
  for (const f of [asset!.path, ...cutoutFiles]) expect(after.has(f)).toBe(false);
});

import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { signWebhook } from "../src/features/notifications/webhook";
import { CRON_SECRET, RESEND_WEBHOOK_SECRET } from "../playwright.admin.config";
import { accounts, PASSWORD } from "./accounts";

// Owner email notifications: settings, test email, retry, health, the worker
// endpoint and the Resend webhook, against the LOCAL stack. Locally the
// email adapter records emails instead of sending them.

let service: SupabaseClient;

test.beforeAll(() => {
  const raw = execFileSync("npx", ["supabase", "status", "-o", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const env = JSON.parse(raw.slice(raw.indexOf("{"))) as Record<string, string>;
  service = createClient(env.API_URL, env.SECRET_KEY, { auth: { persistSession: false } });
});

async function staffSignIn(page: Page, email: string, lang: "en" | "ar" = "en") {
  await page.goto(`/${lang}/admin/login`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.locator("form button[type=submit]").click();
  await page.waitForURL(new RegExp(`/${lang}/admin$`));
}

async function waitForStatus(ids: string[], status: string) {
  await expect
    .poll(async () => {
      const { data } = await service.from("email_messages").select("status").in("id", ids);
      return (data ?? []).every((r) => r.status === status) && (data ?? []).length === ids.length;
    }, { timeout: 20_000 })
    .toBe(true);
}

test.describe("email notifications", () => {
  test.beforeEach(async () => {
    await service.from("email_messages").delete().eq("kind", "owner_test");
    await service.from("notification_settings").update({ staff_email: "", extra_recipients: [], order_notifications_enabled: true }).eq("id", 1);
  });

  test("the owner manages recipients, sends a test email and sees its status", async ({ page }) => {
    await staffSignIn(page, accounts.owner);
    await page.goto("/en/admin/settings#email-notifications");
    const section = page.locator("#email-notifications");
    await expect(section.getByRole("heading", { name: "Email service" })).toBeVisible();
    await expect(section.getByText("No notification email address is set.")).toBeVisible();

    // Nothing to send to yet.
    await section.getByRole("button", { name: "Send test email" }).click();
    await expect(section.getByText("Save at least one notification address first.")).toBeVisible();

    await section.getByLabel("Main notification email").fill("Owner@Example.test");
    await section.getByRole("button", { name: "Add another address" }).click();
    await section.getByRole("textbox", { name: "Additional email 1" }).fill("owner@localhost"); // the browser accepts it; the server does not
    await section.getByRole("button", { name: "Save", exact: true }).click();
    await expect(section.getByText("Check the email addresses: one of them isn't valid.").first()).toBeVisible();

    await section.getByRole("textbox", { name: "Additional email 1" }).fill("owner@example.test");
    await section.getByRole("button", { name: "Save", exact: true }).click();
    await expect(section.getByText("Each address can only be listed once.").first()).toBeVisible();

    await section.getByRole("textbox", { name: "Additional email 1" }).fill("partner@example.test");
    await section.getByLabel("Email language").selectOption("en");
    await section.getByRole("button", { name: "Save", exact: true }).click();
    await expect(section.getByText("Notification settings saved.")).toBeVisible();
    const { data: saved } = await service.from("notification_settings").select("staff_email, extra_recipients, staff_locale").eq("id", 1).single();
    expect(saved).toEqual({ staff_email: "owner@example.test", extra_recipients: ["partner@example.test"], staff_locale: "en" });

    await section.getByRole("button", { name: "Send test email" }).click();
    await expect(section.getByText(/Test email queued for 2 address/)).toBeVisible();
    const { data: tests } = await service.from("email_messages").select("id, to_email").eq("kind", "owner_test");
    expect(tests!.map((t) => t.to_email).sort()).toEqual(["owner@example.test", "partner@example.test"]);
    // Sent right after the request (test adapter locally).
    await waitForStatus(tests!.map((t) => t.id), "accepted");
    await page.reload();
    await expect(section.getByText("Test email").first()).toBeVisible();
    await expect(section.getByText("Sent", { exact: false }).first()).toBeVisible();
  });

  test("a failed notification is explained in plain language and can be retried", async ({ page }) => {
    await service.from("notification_settings").update({ staff_email: "owner@example.test" }).eq("id", 1);
    const address = `e2e-retry-${Date.now()}@example.test`;
    const { data: failed } = await service
      .from("email_messages")
      .insert({
        dedupe_key: `e2e-failed-${Date.now()}`,
        kind: "owner_test",
        audience: "staff",
        to_email: address,
        locale: "en",
        status: "failed",
        attempts: 3,
        error_category: "config",
        error_code: "domain_not_verified",
        last_error: "Resend 403 validation_error: domain not verified",
      })
      .select("id")
      .single();
    await staffSignIn(page, accounts.owner);
    await page.goto("/en/admin/settings#email-notifications");
    const section = page.locator("#email-notifications");
    const item = section.getByRole("listitem").filter({ hasText: address });
    await expect(item.getByText("The sending domain isn't verified in Resend.", { exact: false })).toBeVisible();
    await expect(section.getByText("Some notifications could not be sent.", { exact: false })).toBeVisible();

    // The dashboard shows the problem too.
    await page.goto("/en/admin");
    await expect(page.getByText("Order email notifications need attention.")).toBeVisible();
    await page.getByRole("link", { name: "Open notification settings" }).click();
    await page.waitForURL(/\/en\/admin\/settings/);

    await item.getByRole("button", { name: "Retry", exact: true }).click();
    await waitForStatus([failed!.id], "accepted");
    await page.reload();
    await expect(item.getByText("Sent", { exact: true })).toBeVisible();
    await expect(item.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
    const { data: row } = await service.from("email_messages").select("manual_retries, idempotency_generation").eq("id", failed!.id).single();
    expect(row).toEqual({ manual_retries: 1, idempotency_generation: 1 });
  });

  test("the Arabic settings screen is right-to-left", async ({ page }) => {
    await staffSignIn(page, accounts.owner, "ar");
    await page.goto("/ar/admin/settings#email-notifications");
    const section = page.locator("#email-notifications");
    await expect(section.getByRole("heading", { name: "خدمة البريد" })).toBeVisible();
    await expect(section.getByRole("button", { name: "إرسال رسالة تجريبية" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  });

  test("staff without settings access can't see or change notifications", async ({ page }) => {
    await staffSignIn(page, accounts.support);
    await page.goto("/en/admin/settings");
    await page.waitForURL(/\/en\/admin\?denied=1/);
    await expect(page.getByText("Order email notifications need attention.")).toHaveCount(0);
  });
});

test.describe("email endpoints", () => {
  test("the worker endpoint needs a secret", async ({ request }) => {
    expect((await request.post("/api/notifications/worker")).status()).toBe(401);
    expect((await request.post("/api/notifications/worker", { headers: { Authorization: "Bearer wrong-token-wrong-token-wrong-token-1234" } })).status()).toBe(401);
    const ok = await request.post("/api/notifications/worker", { headers: { Authorization: `Bearer ${CRON_SECRET}` } });
    expect(ok.status()).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true });
  });

  test("the public health check reveals nothing sensitive", async ({ request }) => {
    const res = await request.get("/api/notifications/health");
    expect([200, 503]).toContain(res.status());
    expect(Object.keys(await res.json()).sort()).toEqual(["ok", "status"]);
  });

  test("the Resend webhook accepts only signed events and records delivery once", async ({ request }) => {
    const { data: m } = await service
      .from("email_messages")
      .insert({
        dedupe_key: `e2e-webhook-${Date.now()}`,
        kind: "owner_test",
        audience: "staff",
        to_email: "owner@example.test",
        locale: "en",
        status: "accepted",
        provider: "resend",
        provider_message_id: `re_e2e_${Date.now()}`,
      })
      .select("id, provider_message_id")
      .single();
    const body = JSON.stringify({
      type: "email.delivered",
      created_at: new Date().toISOString(),
      data: { email_id: m!.provider_message_id, tags: { outbox_id: m!.id } },
    });
    const id = `msg_e2e_${Date.now()}`;
    const timestamp = Math.floor(Date.now() / 1000);
    const headers = { "svix-id": id, "svix-timestamp": String(timestamp), "svix-signature": signWebhook(RESEND_WEBHOOK_SECRET, id, timestamp, body), "content-type": "application/json" };

    expect((await request.post("/api/webhooks/resend", { data: body, headers: { ...headers, "svix-signature": "v1,bm90LXZhbGlk" } })).status()).toBe(401);
    expect((await request.post("/api/webhooks/resend", { data: body.replace("delivered", "bounced"), headers })).status()).toBe(401);
    const first = await request.post("/api/webhooks/resend", { data: body, headers });
    expect(first.status()).toBe(200);
    expect(await first.json()).toEqual({ ok: true, outcome: "delivered" });
    const again = await request.post("/api/webhooks/resend", { data: body, headers });
    expect(await again.json()).toEqual({ ok: true, outcome: "duplicate" });
    const { data: row } = await service.from("email_messages").select("status, delivered_at").eq("id", m!.id).single();
    expect(row!.status).toBe("delivered");
    expect(row!.delivered_at).not.toBeNull();
  });
});

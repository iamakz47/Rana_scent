"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { format } from "@/i18n/format";
import { localePath } from "@/i18n/config";
import { createClient } from "@/lib/supabase/server";
import { actionDictionary, actionLocale, dbErrorMessage } from "@/features/admin/action-locale";
import { authorize } from "@/features/admin/auth/dal";
import type { ActionResult } from "@/features/admin/ui/form";
import { scheduleEmailDispatch } from "@/features/notifications/dispatch";

// Owner-facing email notification actions. Every action re-checks the
// permission here and again in the database (RLS / security-definer checks).

const MAX_EXTRA = 5;
const emailSchema = z.email().max(254);

function refresh(formData: FormData) {
  revalidatePath(localePath(actionLocale(formData), "/admin/settings"));
  revalidatePath(localePath(actionLocale(formData), "/admin"));
}

export async function saveEmailNotificationSettings(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const t = actionDictionary(formData);
  const staff = await authorize("settings.write");
  if (!staff) return { status: "error", message: t.common.noPermissionAction };
  const n = t.notify;

  const primary = String(formData.get("staff_email") ?? "").trim().toLowerCase();
  const extra = formData
    .getAll("extra_recipients")
    .map((v) => String(v).trim().toLowerCase())
    .filter(Boolean);
  if (extra.length > MAX_EXTRA) return { status: "error", message: n.tooMany, fieldErrors: { extra_recipients: n.tooMany } };
  if (primary && !emailSchema.safeParse(primary).success) return { status: "error", message: n.invalidEmail, fieldErrors: { staff_email: n.invalidEmail } };
  const bad = extra.find((e) => !emailSchema.safeParse(e).success);
  if (bad) return { status: "error", message: n.invalidEmail, fieldErrors: { extra_recipients: n.invalidEmail } };
  const all = [primary, ...extra].filter(Boolean);
  if (new Set(all).size !== all.length) return { status: "error", message: n.duplicateEmail, fieldErrors: { extra_recipients: n.duplicateEmail } };

  const parsed = z
    .object({
      staff_locale: z.enum(["ar", "en"]),
      order_notifications_enabled: z.boolean(),
      customer_emails_enabled: z.boolean(),
      low_stock_alerts: z.boolean(),
    })
    .safeParse({
      staff_locale: formData.get("staff_locale"),
      order_notifications_enabled: formData.get("order_notifications_enabled") === "on",
      customer_emails_enabled: formData.get("customer_emails_enabled") === "on",
      low_stock_alerts: formData.get("low_stock_alerts") === "on",
    });
  if (!parsed.success) return { status: "error", message: t.common.error };

  // With no main address, the first additional one becomes the main one.
  const [first = "", ...rest] = all;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("notification_settings")
    .update({ ...parsed.data, staff_email: first, extra_recipients: rest, updated_by: staff.userId })
    .eq("id", 1)
    .select("id");
  if (error) return { status: "error", message: error.code === "23514" ? n.invalidEmail : dbErrorMessage(error, t) };
  if (!data?.length) return { status: "error", message: t.common.noPermissionAction };
  refresh(formData);
  return { status: "ok", message: n.saved };
}

export async function sendTestEmail(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const t = actionDictionary(formData);
  if (!(await authorize("settings.write"))) return { status: "error", message: t.common.noPermissionAction };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("send_test_email");
  if (error) {
    if (error.message === "test_rate_limited") return { status: "error", message: t.notify.testRateLimited };
    if (error.message === "no_recipients") return { status: "error", message: t.notify.testNoRecipient };
    return { status: "error", message: dbErrorMessage(error, t) };
  }
  scheduleEmailDispatch();
  refresh(formData);
  return { status: "ok", message: format(t.notify.testQueued, { count: data ?? 0 }) };
}

export async function retryNotification(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const t = actionDictionary(formData);
  if (!(await authorize("settings.write"))) return { status: "error", message: t.common.noPermissionAction };
  const parsed = z.uuid().safeParse(formData.get("email_id"));
  if (!parsed.success) return { status: "error", message: t.common.error };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("retry_email", { p_id: parsed.data });
  if (error) return { status: "error", message: dbErrorMessage(error, t) };
  if (!data) return { status: "error", message: t.notify.retryNotAllowed };
  scheduleEmailDispatch();
  refresh(formData);
  return { status: "ok", message: t.notify.retried };
}

export async function retryAllNotifications(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  const t = actionDictionary(formData);
  if (!(await authorize("settings.write"))) return { status: "error", message: t.common.noPermissionAction };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("retry_failed_emails");
  if (error) return { status: "error", message: dbErrorMessage(error, t) };
  if (data) scheduleEmailDispatch();
  refresh(formData);
  return { status: "ok", message: format(t.notify.retriedAll, { count: data ?? 0 }) };
}

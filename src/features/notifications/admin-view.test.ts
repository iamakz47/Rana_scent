import { describe, expect, it } from "vitest";
import { adminAr } from "@/features/admin/i18n/ar";
import { adminEn } from "@/features/admin/i18n/en";
import { canRetryEmail, emailProblemText, emailStatusTone } from "./admin-view";

const statuses = ["pending", "processing", "retry_scheduled", "accepted", "delayed", "delivered", "bounced", "complained", "suppressed", "failed", "skipped"];
const codes = ["not_configured", "invalid_api_key", "domain_not_verified", "invalid_recipient", "daily_quota_exceeded", "monthly_quota_exceeded", "rate_limited", "timeout", "network_error", "server_error", "outcome_unknown", "bounce_permanent", "complaint", "suppressed", "preview_blocked", "render_failed"];

describe("admin email view", () => {
  it("has Arabic and English text for every status and error code", () => {
    for (const t of [adminAr, adminEn]) {
      for (const s of statuses) expect(t.notify.statuses[s], s).toBeTruthy();
      for (const c of codes) expect(t.notify.errors[c], c).toBeTruthy();
      for (const k of ["owner_new_order", "owner_test"]) expect(t.notify.kinds[k], k).toBeTruthy();
    }
  });

  it("explains problems in plain language and stays quiet for healthy rows", () => {
    expect(emailProblemText({ status: "failed", error_code: "invalid_api_key", last_error: "Resend 403 ..." }, adminEn.notify)).toMatch(/API key/);
    expect(emailProblemText({ status: "failed", error_code: "provider_quota", last_error: "x" }, adminEn.notify)).toBe(adminEn.notify.errors.provider_failed);
    expect(emailProblemText({ status: "skipped", error_code: "", last_error: "Order notifications are turned off" }, adminAr.notify)).toBe("كانت إشعارات الطلبات متوقفة.");
    expect(emailProblemText({ status: "delivered", error_code: "", last_error: "" }, adminEn.notify)).toBeNull();
  });

  it("allows retry only for finished failures that are not account emails", () => {
    expect(canRetryEmail("failed", "owner_new_order")).toBe(true);
    expect(canRetryEmail("bounced", "order_confirmation")).toBe(true);
    expect(canRetryEmail("retry_scheduled", "owner_new_order")).toBe(false);
    expect(canRetryEmail("failed", "password_reset")).toBe(false);
    expect(emailStatusTone("delivered")).toBe("success");
    expect(emailStatusTone("failed")).toBe("danger");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const session = vi.hoisted(() => ({ value: { status: "signed_out" } as unknown }));
vi.mock("@/features/admin/auth/dal", () => ({
  getSession: async () => session.value,
  can: (staff: { permissions: Set<string> }, p: string) => staff.permissions.has(p),
}));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({}) }));

import { checkoutTester, checkoutTestersOnly } from "./testers";

afterEach(() => {
  vi.unstubAllEnvs();
  session.value = { status: "signed_out" };
});

const staff = (permissions: string[]) => ({
  status: "staff",
  staff: { userId: "u", email: "", role: "owner", displayName: "Owner", permissions: new Set(permissions) },
});

describe("testers-only checkout", () => {
  it("is off by default, on when asked, and forced on for a sandbox provider on the live deployment", () => {
    vi.stubEnv("CHECKOUT_TESTERS_ONLY", "");
    vi.stubEnv("PAYMENTS_PROVIDER", "");
    expect(checkoutTestersOnly()).toBe(false);
    vi.stubEnv("CHECKOUT_TESTERS_ONLY", "true");
    expect(checkoutTestersOnly()).toBe(true);
    vi.stubEnv("CHECKOUT_TESTERS_ONLY", "");
    vi.stubEnv("PAYMENTS_PROVIDER", "maakpay");
    vi.stubEnv("MAAKPAY_ACCESS_TOKEN", "t");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(checkoutTestersOnly()).toBe(false);
    vi.stubEnv("VERCEL_ENV", "production");
    expect(checkoutTestersOnly()).toBe(true);
  });

  it("lets only signed-in staff who can read orders through", async () => {
    vi.stubEnv("CHECKOUT_TESTERS_ONLY", "true");
    expect(await checkoutTester()).toEqual({ allowed: false, tester: null });
    session.value = { status: "not_staff", email: "customer@example.com" };
    expect((await checkoutTester()).allowed).toBe(false);
    session.value = staff(["dashboard.view"]);
    expect((await checkoutTester()).allowed).toBe(false);
    session.value = staff(["orders.read"]);
    expect(await checkoutTester()).toMatchObject({ allowed: true, tester: { displayName: "Owner" } });
  });

  it("is open to everyone (no tester) when the mode is off", async () => {
    vi.stubEnv("CHECKOUT_TESTERS_ONLY", "");
    vi.stubEnv("PAYMENTS_PROVIDER", "");
    expect(await checkoutTester()).toEqual({ allowed: true, tester: null });
  });
});

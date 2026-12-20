import "server-only";
import { can, getSession, type Staff } from "@/features/admin/auth/dal";
import { createServiceClient } from "@/lib/supabase/service";
import { getPaymentsConfig, isProductionDeployment } from "@/features/payments/config";

// Pre-launch testing on the live website: checkout is open only to signed-in
// staff (the admin login) while either
//   * CHECKOUT_TESTERS_ONLY=true, or
//   * the live deployment's online payment provider is a sandbox (MaakPay
//     staging): fake payments must never confirm a real customer's order.
// Everyone else sees "checkout unavailable", exactly as when it is switched off.
export function checkoutTestersOnly(): boolean {
  if (process.env.CHECKOUT_TESTERS_ONLY === "true") return true;
  const payments = getPaymentsConfig();
  return isProductionDeployment() && payments.kind === "maakpay" && !payments.live;
}

// The signed-in staff tester, or null when checkout is open to everyone.
// "orders.read" = staff who can see the orders they create.
export async function checkoutTester(): Promise<{ allowed: boolean; tester: Staff | null }> {
  if (!checkoutTestersOnly()) return { allowed: true, tester: null };
  const session = await getSession();
  if (session.status !== "staff" || !can(session.staff, "orders.read")) return { allowed: false, tester: null };
  return { allowed: true, tester: session.staff };
}

export const TEST_ORDER_NOTE = "TEST ORDER: placed by a staff tester while checkout is in testers-only mode";

// Marks an order placed in testers-only mode so it is easy to find and
// clean up. Never blocks the checkout.
export async function markTestOrder(orderId: string, tester: Staff): Promise<void> {
  const payments = getPaymentsConfig();
  const sandbox = payments.kind === "maakpay" && !payments.live ? " (MaakPay sandbox, no real money)" : "";
  try {
    await createServiceClient()
      .from("order_notes")
      .insert({ order_id: orderId, actor_id: tester.userId, body: `${TEST_ORDER_NOTE}${sandbox}. Tester: ${tester.displayName || tester.role}.` });
  } catch {
    // The order is still identifiable by its time and tester; see docs.
  }
}
